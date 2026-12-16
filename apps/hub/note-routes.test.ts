import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, it } from "vitest";
import { loadConfig } from "./config.ts";
import { openDb, type Db } from "./db.ts";
import { registerNoteRoutes } from "./note-routes.ts";
import type { EventStream } from "./sse.ts";

describe("notes routes", () => {
  const dir = mkdtempSync(join(tmpdir(), "nef-note-routes-"));
  const cfg = { ...loadConfig(), dataDir: dir, dbPath: join(dir, "test.sqlite") };
  const sent: [string, unknown][] = [];
  let db: Db;
  let app: FastifyInstance;
  let clock = Date.parse("2026-12-05T10:00:00Z");

  beforeAll(async () => {
    db = openDb(cfg);
    app = Fastify();
    const events = { broadcast: (event: string, data: unknown) => sent.push([event, data]) } as unknown as EventStream;
    registerNoteRoutes(app, { db, events, now: () => new Date((clock += 1000)) });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("adds, lists newest first, edits and deletes, telling open pages each time", async () => {
    const first = await app.inject({ method: "POST", url: "/api/notes", payload: { text: "  Boiler code 4417  " } });
    assert.equal(first.statusCode, 201);
    const a = (first.json() as { note: { id: number; text: string; agentId: string | null } }).note;
    assert.equal(a.text, "Boiler code 4417");
    assert.equal(a.agentId, null);
    const second = await app.inject({ method: "POST", url: "/api/notes", payload: { text: "Shopping:\n- oat milk\n- eggs" } });
    const b = (second.json() as { note: { id: number; text: string } }).note;
    assert.equal(b.text, "Shopping:\n- oat milk\n- eggs");

    const list = (await app.inject({ method: "GET", url: "/api/notes" })).json() as { notes: { id: number }[]; total: number };
    assert.deepEqual(list.notes.map((note) => note.id), [b.id, a.id]);
    assert.equal(list.total, 2);

    const edited = await app.inject({ method: "PATCH", url: `/api/notes/${a.id}`, payload: { text: "Boiler code 4471" } });
    assert.equal(edited.statusCode, 200);
    assert.equal((edited.json() as { note: { text: string } }).note.text, "Boiler code 4471");
    // Edited moves it to the top.
    const after = (await app.inject({ method: "GET", url: "/api/notes" })).json() as { notes: { id: number }[] };
    assert.equal(after.notes[0]!.id, a.id);

    assert.equal((await app.inject({ method: "DELETE", url: `/api/notes/${b.id}` })).statusCode, 204);
    assert.equal((await app.inject({ method: "DELETE", url: `/api/notes/${b.id}` })).statusCode, 404);
    assert.deepEqual(
      sent.filter(([event]) => event === "notes").map(([, data]) => data),
      [
        { change: "added", id: a.id },
        { change: "added", id: b.id },
        { change: "edited", id: a.id },
        { change: "deleted", id: b.id },
      ],
    );
  });

  it("searches through the index, and short words still find something", async () => {
    await app.inject({ method: "POST", url: "/api/notes", payload: { text: "Packing list: passport, charger, TV remote" } });
    await app.inject({ method: "POST", url: "/api/notes", payload: { text: "Wifi password is on the router" } });
    const search = async (q: string) =>
      ((await app.inject({ method: "GET", url: `/api/notes?q=${encodeURIComponent(q)}` })).json() as { notes: { text: string }[]; total: number }).notes.map((note) => note.text);
    assert.deepEqual(await search("passport"), ["Packing list: passport, charger, TV remote"]);
    assert.deepEqual(await search("router password"), ["Wifi password is on the router"]);
    assert.deepEqual(await search("tv"), ["Packing list: passport, charger, TV remote"]);
    assert.deepEqual((await search("pass")).sort(), ["Packing list: passport, charger, TV remote", "Wifi password is on the router"]);
    assert.deepEqual(await search("nothing like this"), []);
    assert.deepEqual(await search("100%"), []);
    // 16 Dec: several words, short ones too, each found anywhere in the note (not the whole text as one substring).
    await app.inject({ method: "POST", url: "/api/notes", payload: { text: "買い物リスト: 牛乳、卵、パン\nshopping: milk" } });
    const shopping = "買い物リスト: 牛乳、卵、パン\nshopping: milk";
    assert.deepEqual(await search("卵 パン"), [shopping]);
    assert.deepEqual(await search("パン　卵"), [shopping]);
    assert.deepEqual(await search("牛乳"), [shopping]);
    assert.deepEqual(await search("milk shopping"), [shopping]);
    assert.deepEqual(await search("milk 卵"), [shopping]);
    assert.deepEqual(await search("tv passport"), ["Packing list: passport, charger, TV remote"]);
    assert.deepEqual(await search("the router"), ["Wifi password is on the router"]);
    // Every word must be there: one missing finds nothing.
    assert.deepEqual(await search("卵 チーズ"), []);
    assert.deepEqual(await search("milk passport"), []);
    assert.deepEqual(await search("tv router"), []);
    // Short words outside ASCII fold the same way on both sides.
    await app.inject({ method: "POST", url: "/api/notes", payload: { text: "ÄB Größe" } });
    assert.deepEqual(await search("äb"), ["ÄB Größe"]);
    assert.deepEqual(await search("ÄB größe"), ["ÄB Größe"]);
    // A long search is cut to 200 characters, never a raw validation error.
    const long = await app.inject({ method: "GET", url: `/api/notes?q=${"passport ".repeat(40)}` });
    assert.equal(long.statusCode, 200);
    assert.equal((long.json() as { query: string }).query.length <= 200, true);
  });

  it("says plainly what's wrong", async () => {
    const empty = await app.inject({ method: "POST", url: "/api/notes", payload: { text: "   " } });
    assert.equal(empty.statusCode, 400);
    assert.equal((empty.json() as { error: string }).error, "A note can't be empty");
    assert.equal((await app.inject({ method: "POST", url: "/api/notes", payload: { text: "x".repeat(4001) } })).statusCode, 400);
    assert.equal((await app.inject({ method: "PATCH", url: "/api/notes/999", payload: { text: "hi" } })).statusCode, 404);
    assert.equal((await app.inject({ method: "PATCH", url: "/api/notes/abc", payload: { text: "hi" } })).statusCode, 404);
    assert.equal((await app.inject({ method: "POST", url: "/api/notes", payload: { text: "hi", agentId: "nobody" } })).statusCode, 400);
  });
});
