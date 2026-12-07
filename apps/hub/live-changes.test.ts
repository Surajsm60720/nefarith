import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, it } from "vitest";
import { loadConfig } from "./config.ts";
import { openDb, type Db } from "./db.ts";
import { registerLiveChanges } from "./live-changes.ts";
import { registerReminderRoutes } from "./reminder-routes.ts";
import type { EventStream } from "./sse.ts";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("live changes", () => {
  const dir = mkdtempSync(join(tmpdir(), "nef-live-changes-"));
  const cfg = { ...loadConfig(), dataDir: dir, dbPath: join(dir, "test.sqlite") };
  const sent: [string, unknown][] = [];
  const events = { broadcast: (event: string, data: unknown) => sent.push([event, data]), connect: () => {} } as unknown as EventStream;
  let db: Db;
  let app: FastifyInstance;
  let release: (() => void) | null = null;
  let made = 0;
  const at = () => new Date().toISOString();

  beforeAll(async () => {
    db = openDb(cfg);
    app = Fastify();
    registerLiveChanges(app, { db, events, pollMs: 20 });
    registerReminderRoutes(app, { db, events, now: () => new Date(), timeZone: () => "Europe/London" });
    // Stand-ins for the hub's own routes: each writes the way the real one does.
    app.post("/t", async () => db.createThread(`t${++made}`, "New chat", at()));
    app.post("/t/:id/rename", async (request) => db.renameThread((request.params as { id: string }).id, "Ramen in Kyoto"));
    app.post("/t/:id/say", async (request) => {
      const { id } = request.params as { id: string };
      db.addMessage({ id: `m${++made}`, thread_id: id, role: "user", content: "hi", emotion: null, model: null, sentences: null, agent_id: null, created_at: at() });
      // A turn: the message is in, the reply is still being written.
      await new Promise<void>((resolve) => (release = resolve));
      return { ok: true };
    });
    app.post("/t/:id/delete", async (request) => db.softDeleteThreads([(request.params as { id: string }).id], at()));
    app.post("/m", async () => db.memory.save({ content: "Likes oolong", kind: "fact", status: "active", agentId: null, origin: "owner", now: at() }));
    app.post("/noop", async () => ({ ok: true }));
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const after = () => sent.length;
  const since = (mark: number) => sent.slice(mark);

  it("tells open apps when a chat is made, renamed, written in and deleted", async () => {
    let mark = after();
    const id = ((await app.inject({ method: "POST", url: "/t" })).json() as { id: string }).id;
    assert.deepEqual(since(mark), [["threads", { changed: [id], removed: [] }]]);

    mark = after();
    await app.inject({ method: "POST", url: `/t/${id}/rename` });
    assert.deepEqual(since(mark), [["threads", { changed: [id], removed: [] }]]);

    // The owner's message shows while the reply is still coming.
    mark = after();
    const turn = app.inject({ method: "POST", url: `/t/${id}/say` });
    await wait(150);
    assert.deepEqual(since(mark), [["threads", { changed: [id], removed: [] }]]);
    release?.();
    await turn;

    mark = after();
    await app.inject({ method: "POST", url: `/t/${id}/delete` });
    assert.deepEqual(since(mark), [["threads", { changed: [], removed: [id] }]]);
  });

  it("says nothing when a write changed nothing", async () => {
    const mark = after();
    await app.inject({ method: "POST", url: "/noop" });
    await app.inject({ method: "GET", url: "/api/reminders" });
    assert.deepEqual(since(mark), []);
  });

  it("tells open apps about memories, with the waiting count", async () => {
    const mark = after();
    await app.inject({ method: "POST", url: "/m" });
    assert.deepEqual(since(mark), [["memory", { waiting: 0 }]]);
  });

  it("tells open apps about reminders added, snoozed and cancelled", async () => {
    let mark = after();
    const added = await app.inject({ method: "POST", url: "/api/reminders", payload: { text: "Call the dentist", at: new Date(Date.now() + 2 * 3_600_000).toISOString() } });
    assert.equal(added.statusCode, 201, added.body);
    const id = (added.json() as { reminder: { id: number } }).reminder.id;
    assert.deepEqual(since(mark), [["reminders", { changed: true }]]);

    mark = after();
    await app.inject({ method: "POST", url: `/api/reminders/${id}/snooze`, payload: { minutes: 10 } });
    assert.deepEqual(since(mark), [["reminders", { changed: true }]]);

    mark = after();
    await app.inject({ method: "DELETE", url: `/api/reminders/${id}` });
    assert.deepEqual(since(mark), [["reminders", { changed: true }]]);
  });
});
