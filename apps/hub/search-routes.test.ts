import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, it } from "vitest";
import { loadConfig } from "./config.ts";
import { openDb, type Db } from "./db.ts";
import { registerSearchRoutes, snippet } from "./search-routes.ts";

type Result = {
  thread: { id: string; title: string };
  titleMatch: boolean;
  hits: number;
  message: { id: string; role: string; snippet: string } | null;
};

describe("searching chats", () => {
  const dir = mkdtempSync(join(tmpdir(), "nef-search-"));
  const cfg = { ...loadConfig(), dataDir: dir, dbPath: join(dir, "test.sqlite") };
  let db: Db;
  let app: FastifyInstance;
  let n = 0;
  const say = (threadId: string, role: "user" | "assistant", content: string, minute: number) =>
    db.addMessage({
      id: `m${++n}`,
      thread_id: threadId,
      role,
      content,
      emotion: null,
      model: null,
      sentences: null,
      agent_id: role === "assistant" ? "yuri" : null,
      created_at: `2026-12-05T10:${String(minute).padStart(2, "0")}:00.000Z`,
    });

  beforeAll(async () => {
    db = openDb(cfg);
    db.createThread("kyoto", "Kyoto trip", "2026-12-05T09:00:00.000Z");
    db.createThread("dinner", "Dinner ideas", "2026-12-05T09:00:00.000Z");
    db.createThread("gone", "Kyoto, deleted", "2026-12-05T09:00:00.000Z");
    db.createThread("odd", "Odd one", "2026-12-05T09:00:00.000Z");
    say("kyoto", "user", "Where should we stay?", 1);
    say("dinner", "user", "Ramen tonight? I miss the place in Kyoto.", 2);
    say("dinner", "assistant", "The Kyoto ramen place near the station closes at nine.", 3);
    say("gone", "user", "Kyoto again", 4);
    say("odd", "user", "Saving 100% of it, under_score too", 5);
    db.softDeleteThreads(["gone"], "2026-12-05T11:00:00.000Z");
    app = Fastify();
    registerSearchRoutes(app, { db });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const search = async (q: string) => {
    const res = await app.inject({ method: "GET", url: `/api/search?q=${encodeURIComponent(q)}` });
    assert.equal(res.statusCode, 200, res.body);
    return (res.json() as { results: Result[] }).results;
  };

  it("finds titles first, then messages, newest match per chat, never deleted chats", async () => {
    const results = await search("kyoto");
    assert.deepEqual(results.map((result) => result.thread.id), ["kyoto", "dinner"]);
    assert.equal(results[0]!.titleMatch, true);
    assert.equal(results[0]!.message, null);
    const dinner = results[1]!;
    assert.equal(dinner.titleMatch, false);
    assert.equal(dinner.hits, 2);
    assert.equal(dinner.message?.role, "assistant");
    assert.equal(dinner.message?.snippet, "The Kyoto ramen place near the station closes at nine.");
  });

  it("treats % and _ as plain characters", async () => {
    assert.deepEqual((await search("100%")).map((result) => result.thread.id), ["odd"]);
    assert.deepEqual((await search("ng_1")).map((result) => result.thread.id), []);
    assert.deepEqual((await search("under_score")).map((result) => result.thread.id), ["odd"]);
  });

  it("returns nothing for an empty search and refuses a missing one", async () => {
    assert.deepEqual(await search("   "), []);
    assert.equal((await app.inject({ method: "GET", url: "/api/search" })).statusCode, 400);
  });

  it("cuts a snippet around the match", () => {
    const long = `${"a ".repeat(80)}needle${" b".repeat(80)}`;
    const cut = snippet(long, "NEEDLE");
    assert.ok(cut.startsWith("…") && cut.endsWith("…"));
    assert.ok(cut.includes("needle"));
    assert.ok(cut.length < 140);
  });
});
