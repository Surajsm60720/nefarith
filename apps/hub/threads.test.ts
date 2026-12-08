import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { loadAgents } from "./agents.ts";
import { createAnthropic } from "./anthropic.ts";
import { createApp } from "./app.ts";
import { createGlosser } from "./gloss.ts";
import { createLiveSpeech } from "./live-speech.ts";
import { loadConfig } from "./config.ts";
import { openDb, type Db } from "./db.ts";
import { parseReply } from "./sentences.ts";
import { createSpeechCache } from "./speech-cache.ts";
import { createVoice } from "./voice.ts";

type Anthropic = ReturnType<typeof createAnthropic>;

/**
 * A model that answers "hi" at once, unless a gate is set: then it waits for
 * the gate, so a test can hold a chat mid-turn.
 */
function heldModel(control: { gate: Promise<void> | null; started: () => void }): Anthropic {
  return {
    health: async () => ({ ok: true, detail: "test" }),
    async streamReply(args) {
      if (control.gate) {
        control.started();
        await control.gate;
      }
      const raw = "Hi.";
      args.handlers.onText(raw);
      const parsed = parseReply(raw);
      args.handlers.onDone({
        text: raw,
        emotion: parsed.emotion,
        model: "claude-haiku-5-5",
        sentences: parsed.sentences,
        latencyMs: 1,
        ttftMs: 1,
        inputTokens: 10,
        outputTokens: 2,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        thinking: "off",
      });
    },
  };
}

const UNDO_MS = 120;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("managing chats", () => {
  const dir = mkdtempSync(join(tmpdir(), "nef-threads-"));
  const cfg = { ...loadConfig(), dataDir: dir, dbPath: join(dir, "test.sqlite"), notesDir: join(dir, "notes") };
  const agents = loadAgents(cfg.root);
  const control: { gate: Promise<void> | null; started: () => void } = { gate: null, started: () => {} };
  const speechCache = createSpeechCache();
  let db: Db;
  let app: FastifyInstance;

  beforeAll(async () => {
    db = openDb(cfg);
    app = await createApp({
      cfg,
      db,
      anthropic: heldModel(control),
      voice: createVoice({ ...cfg, kokoroUrl: "http://127.0.0.1:59999" }),
      speechCache,
      agents,
      undoMs: UNDO_MS,
    });
  });

  afterAll(async () => {
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const create = async (title = "New chat") =>
    (await app.inject({ method: "POST", url: "/api/threads", payload: { title } })).json().thread.id as string;
  const say = (id: string, content = "hello there") =>
    app.inject({ method: "POST", url: `/api/threads/${id}/messages`, payload: { content } });
  const listed = async () =>
    ((await app.inject({ method: "GET", url: "/api/threads" })).json().threads as Array<{ id: string; title: string; last_active_at: string; message_count: number }>);

  it("lists chats with last activity and a message count", async () => {
    const id = await create();
    await say(id);
    const row = (await listed()).find((thread) => thread.id === id);
    assert.ok(row);
    assert.equal(row.message_count, 2);
    assert.ok(Date.now() - Date.parse(row.last_active_at) < 60_000);
  });

  it("opens a roundtable on request, listed as one", async () => {
    const res = await app.inject({ method: "POST", url: "/api/threads", payload: { roundtable: true } });
    assert.equal(res.statusCode, 201);
    const thread = res.json().thread as { id: string; title: string; roundtable: number };
    assert.equal(thread.title, "Roundtable");
    assert.equal(thread.roundtable, 1);
    const row = (await listed()).find((chat) => chat.id === thread.id) as { roundtable?: number } | undefined;
    assert.equal(row?.roundtable, 1);
    assert.equal((await app.inject({ method: "POST", url: "/api/threads", payload: {} })).json().thread.roundtable, 0);
  });

  it("deletes a chat, hides it everywhere during the undo window, and restores it", async () => {
    const id = await create();
    await say(id);
    const reply = db.lastAssistantMessage(id)!;

    const res = await app.inject({ method: "DELETE", url: `/api/threads/${id}` });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json().deleted, [id]);
    assert.equal(res.json().undoMs, UNDO_MS);

    assert.ok(!(await listed()).some((thread) => thread.id === id));
    assert.equal((await app.inject({ method: "GET", url: `/api/threads/${id}` })).statusCode, 404);
    assert.equal((await say(id)).statusCode, 404, "no new turns in a deleted chat");
    assert.equal(db.getMessage(reply.id), undefined, "its messages read as missing too");
    assert.equal((await app.inject({ method: "GET", url: `/api/messages/${reply.id}/speech` })).statusCode, 404);
    assert.equal((await app.inject({ method: "DELETE", url: `/api/threads/${id}` })).statusCode, 404);

    const restored = await app.inject({ method: "POST", url: `/api/threads/${id}/restore` });
    assert.equal(restored.statusCode, 200);
    assert.deepEqual(restored.json().restored, [id]);
    const back = await app.inject({ method: "GET", url: `/api/threads/${id}` });
    assert.equal(back.statusCode, 200);
    assert.equal(back.json().messages.length, 2);

    // Restoring a live chat is a clear no.
    const again = await app.inject({ method: "POST", url: `/api/threads/${id}/restore` });
    assert.equal(again.statusCode, 409);
    assert.equal(again.json().reason, "not-deleted");
  });

  it("purges after the undo window: messages, glosses, failures and audio go; memories and usage stay", async () => {
    const id = await create();
    await say(id, "remember my sister is called Asha");
    const messages = db.listMessages(id);
    assert.equal(messages.length, 2);
    const [userLine, replyLine] = messages as [(typeof messages)[0], (typeof messages)[0]];

    db.glosses.set(replyLine.id, "Hi (English).", "test", new Date().toISOString());
    db.glosses.fail(userLine.id, new Date().toISOString(), "test failure");
    assert.ok(db.glosses.failedAt(userLine.id));
    const memory = db.memory.save({
      content: "Sister is Asha",
      kind: "fact",
      key: null,
      status: "active",
      agentId: "nef",
      threadId: id,
      messageId: replyLine.id,
      origin: "companion",
      now: new Date().toISOString(),
    });
    const proposal = db.memory.save({
      content: "Asha lives in Pune",
      kind: "fact",
      key: null,
      status: "proposed",
      agentId: "nef",
      threadId: id,
      messageId: replyLine.id,
      origin: "companion",
      now: new Date().toISOString(),
    });
    assert.equal(proposal.memory.status, "proposed");
    const usageBefore = db.listUsageEvents({ limit: 500 }).filter((event) => event.thread_id === id);
    assert.ok(usageBefore.length > 0, "the turn logged usage");

    // Cached audio for the reply, in two voices, and one for an unrelated message.
    const ok = async () => ({ audio: Buffer.from("x"), contentType: "audio/wav", wallMs: 1, voiceId: "v", chars: 1 });
    speechCache.prepare(`${replyLine.id}:af_heart:en-us:1`, "Hi.", ok);
    speechCache.prepare(`${replyLine.id}:jf_alpha:ja:1:qwen`, "Hi.", ok);
    speechCache.prepare("other-message:af_heart:en-us:1", "Hi.", ok);
    await wait(5);
    assert.equal(speechCache.status(`${replyLine.id}:af_heart:en-us:1`).status, "ready");

    assert.equal((await app.inject({ method: "DELETE", url: `/api/threads/${id}` })).statusCode, 200);
    // Still there (only hidden) inside the window, but its audio is already let go.
    assert.ok(db.findThread(id)?.deleted_at);
    assert.equal(speechCache.status(`${replyLine.id}:af_heart:en-us:1`).status, "idle", "audio goes at delete");
    await wait(UNDO_MS + 150);

    assert.equal(db.findThread(id), undefined, "the chat row is gone");
    assert.equal(db.listMessages(id).length, 0);
    assert.deepEqual(db.glosses.forThread(id), {});
    assert.equal(db.glosses.get(replyLine.id), null);
    assert.equal(db.glosses.failedAt(userLine.id), null);
    const raw = new DatabaseSync(cfg.dbPath);
    const count = (table: string) =>
      (raw.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE message_id IN (?, ?)`).get(userLine.id, replyLine.id) as { n: number }).n;
    assert.equal(count("glosses"), 0);
    assert.equal(count("gloss_failures"), 0);
    raw.close();
    assert.equal(speechCache.status(`${replyLine.id}:af_heart:en-us:1`).status, "idle");
    assert.equal(speechCache.status(`${replyLine.id}:jf_alpha:ja:1:qwen`).status, "idle");
    assert.equal(speechCache.status("other-message:af_heart:en-us:1").status, "ready", "other audio stays");

    const kept = db.memory.get(memory.memory.id);
    assert.ok(kept, "memories belong to the house and stay");
    assert.equal(kept.thread_id, null);
    assert.equal(memoryMessageId(cfg.dbPath, memory.memory.id), null, "its link to the deleted reply is cleared");
    assert.equal(kept.content, "Sister is Asha");
    assert.equal(db.memory.get(proposal.memory.id) ?? null, null, "an unanswered proposal from the chat goes");

    const usageAfter = db.listUsageEvents({ limit: 500 }).filter((event) => event.thread_id === id);
    assert.equal(usageAfter.length, usageBefore.length, "cost history keeps every event");

    const late = await app.inject({ method: "POST", url: `/api/threads/${id}/restore` });
    assert.equal(late.statusCode, 404);
    assert.equal(late.json().reason, "gone");
  });

  it("won't delete a chat that is mid-turn", async () => {
    const id = await create();
    let release = () => {};
    let started = () => {};
    const running = new Promise<void>((resolve) => (started = resolve));
    control.gate = new Promise<void>((resolve) => (release = resolve));
    control.started = started;
    const turn = say(id);
    await running;

    const single = await app.inject({ method: "DELETE", url: `/api/threads/${id}` });
    assert.equal(single.statusCode, 409);
    assert.equal(single.json().reason, "busy");
    assert.match(single.json().error, /still answering/i);

    const other = await create();
    const many = await app.inject({ method: "POST", url: "/api/threads/delete", payload: { ids: [other, id] } });
    assert.equal(many.statusCode, 409);
    assert.deepEqual(many.json().busy, [id]);
    assert.ok((await listed()).some((thread) => thread.id === other), "nothing is deleted when one is busy");

    control.gate = null;
    release();
    assert.equal((await turn).statusCode, 200);
    assert.equal((await app.inject({ method: "DELETE", url: `/api/threads/${id}` })).statusCode, 200);
  });

  it("deletes several chats at once and brings them back together", async () => {
    const a = await create();
    const b = await create();
    const keep = await create();
    const res = await app.inject({ method: "POST", url: "/api/threads/delete", payload: { ids: [a, b, a] } });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json().deleted.sort(), [a, b].sort());
    const ids = (await listed()).map((thread) => thread.id);
    assert.ok(!ids.includes(a) && !ids.includes(b) && ids.includes(keep));

    const back = await app.inject({ method: "POST", url: "/api/threads/restore", payload: { ids: [a, b] } });
    assert.equal(back.statusCode, 200);
    assert.deepEqual(back.json().restored.sort(), [a, b].sort());
  });

  it("rejects bad bulk requests with a clear reason", async () => {
    const empty = await app.inject({ method: "POST", url: "/api/threads/delete", payload: { ids: [] } });
    assert.equal(empty.statusCode, 400);
    const both = await app.inject({ method: "POST", url: "/api/threads/delete", payload: { ids: ["x"], olderThanDays: 7 } });
    assert.equal(both.statusCode, 400);
    const zero = await app.inject({ method: "POST", url: "/api/threads/delete", payload: { olderThanDays: 0 } });
    assert.equal(zero.statusCode, 400);
    const fraction = await app.inject({ method: "POST", url: "/api/threads/delete", payload: { olderThanDays: 1.5 } });
    assert.equal(fraction.statusCode, 400);
    assert.match(zero.json().error, /olderThanDays/);

    const real = await create();
    const missing = await app.inject({ method: "POST", url: "/api/threads/delete", payload: { ids: [real, "nope"] } });
    assert.equal(missing.statusCode, 404);
    assert.deepEqual(missing.json().missing, ["nope"]);
    assert.ok((await listed()).some((thread) => thread.id === real), "nothing deleted when one is missing");
  });

  it("deletes chats older than N days by last activity", async () => {
    const old = await create();
    const oldButActive = await create();
    const recent = await create();
    const days = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
    // Made long ago; one had nothing since, one was talked in yesterday.
    backdate(cfg.dbPath, old, days(40));
    backdate(cfg.dbPath, oldButActive, days(40));
    db.addMessage({
      id: `m-${oldButActive}`,
      thread_id: oldButActive,
      role: "user",
      content: "still here",
      emotion: null,
      model: null,
      sentences: null,
      agent_id: null,
      created_at: days(1),
    });

    const res = await app.inject({ method: "POST", url: "/api/threads/delete", payload: { olderThanDays: 30 } });
    assert.equal(res.statusCode, 200);
    const deleted = res.json().deleted as string[];
    assert.ok(deleted.includes(old));
    assert.ok(!deleted.includes(oldButActive), "last activity counts, not when it was made");
    assert.ok(!deleted.includes(recent));

    const none = await app.inject({ method: "POST", url: "/api/threads/delete", payload: { olderThanDays: 30 } });
    assert.equal(none.statusCode, 200);
    assert.deepEqual(none.json().deleted, []);
  });

  it("renames a chat, and the first message no longer overwrites the name", async () => {
    const id = await create();
    const res = await app.inject({ method: "PATCH", url: `/api/threads/${id}`, payload: { title: "  Trip   to Kyoto " } });
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().thread.title, "Trip to Kyoto");
    await say(id, "what should I pack for the weekend");
    assert.equal(db.getThread(id)?.title, "Trip to Kyoto");

    const blank = await app.inject({ method: "PATCH", url: `/api/threads/${id}`, payload: { title: "   " } });
    assert.equal(blank.statusCode, 400);
    assert.match(blank.json().error, /empty/);
    const long = await app.inject({ method: "PATCH", url: `/api/threads/${id}`, payload: { title: "x".repeat(81) } });
    assert.equal(long.statusCode, 400);
    const nothing = await app.inject({ method: "PATCH", url: `/api/threads/${id}`, payload: {} });
    assert.equal(nothing.statusCode, 400);
    const gone = await app.inject({ method: "PATCH", url: "/api/threads/nope", payload: { title: "x" } });
    assert.equal(gone.statusCode, 404);
  });

  it("an unnamed chat still takes its first message as the title", async () => {
    const id = await create();
    await say(id, "plan the garden");
    assert.equal(db.getThread(id)?.title, "plan the garden");
  });
});

describe("work that finishes after a chat is deleted", () => {
  it("live speech stops rendering a deleted chat's reply and its clips 404", async () => {
    const live = createLiveSpeech();
    const rendered: string[] = [];
    let finishFirst = () => {};
    const session = live.start("speech-1", async (text, _emotion, onStart, onChunk) => {
      rendered.push(text);
      onStart({ contentType: "audio/pcm", sampleRate: 24000 });
      if (rendered.length === 1) await new Promise<void>((resolve) => (finishFirst = resolve));
      onChunk(Buffer.from(text));
      return { wallMs: 1, voiceId: "v", chars: text.length };
    });
    session.push({ text: "This first sentence is long enough to make a clip of its own.", emotion: "default" });
    session.push({ text: "And here is a second one that should never be spoken at all.", emotion: "default" });
    session.finish();
    live.alias("message-1", "speech-1");
    await wait(5);
    const first = await live.get("speech-1", 0);
    assert.ok(first);

    live.forget(["message-1"]);
    finishFirst();
    await wait(5);
    assert.equal(first.chunks.length, 0, "the render under way keeps nothing");
    assert.equal(rendered.length, 1, "the next clip never renders");
    assert.equal(await live.get("speech-1", 0), undefined);
    assert.equal(live.has("message-1"), false);
  });

  it("a gloss that lands after its chat is gone is dropped, not a 500", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nef-late-gloss-"));
    const cfg = { ...loadConfig(), dataDir: dir, dbPath: join(dir, "t.sqlite") };
    const db = openDb(cfg);
    try {
      const now = new Date().toISOString();
      db.createThread("t", "Chat", now);
      db.addMessage({ id: "m", thread_id: "t", role: "assistant", content: "今日はゆっくりしてね。", emotion: null, model: null, sentences: null, agent_id: "nef", created_at: now });
      for (const outcome of ["ok", "fail"] as const) {
        let land = () => {};
        const glosser = createGlosser({
          store: db.glosses,
          getMessage: (id) => db.getMessage(id),
          translate: async () => {
            await new Promise<void>((resolve) => (land = resolve));
            if (outcome === "fail") throw new Error("overloaded");
            return { text: "Take it easy today.", model: "m", stopReason: "end_turn", latencyMs: 1, inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 };
          },
          logUsage: (() => ({})) as never,
        });
        const job = glosser.glossFor("m");
        await wait(5);
        db.softDeleteThreads(["t"], new Date().toISOString());
        if (outcome === "fail") db.purgeDeletedThreads();
        land();
        assert.deepEqual(await job, { status: "not-found" }, outcome);
        if (outcome === "ok") {
          assert.equal(db.glosses.get("m"), null);
          db.restoreThreads(["t"]);
        }
      }
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("Undo across a page reload or a hub restart", () => {
  const dir = mkdtempSync(join(tmpdir(), "nef-restart-"));
  const cfg = { ...loadConfig(), dataDir: dir, dbPath: join(dir, "test.sqlite"), notesDir: join(dir, "notes") };
  const agents = loadAgents(cfg.root);
  const WINDOW = 600;
  const start = async (db: Db) =>
    createApp({
      cfg,
      db,
      anthropic: heldModel({ gate: null, started: () => {} }),
      voice: createVoice({ ...cfg, kokoroUrl: "http://127.0.0.1:59999" }),
      speechCache: createSpeechCache(),
      agents,
      undoMs: WINDOW,
    });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("lists what can still be undone, with when each one goes", async () => {
    const db = openDb(cfg);
    const app = await start(db);
    try {
      const now = new Date().toISOString();
      db.createThread("r1", "Kept for undo", now);
      db.createThread("r2", "Live", now);
      await app.inject({ method: "DELETE", url: "/api/threads/r1", payload: {} });
      const res = await app.inject({ method: "GET", url: "/api/threads/deleted" });
      assert.equal(res.statusCode, 200);
      const body = res.json() as { now: string; undoMs: number; deleted: { id: string; title: string; deleted_at: string; purgeAt: string }[] };
      assert.equal(body.undoMs, WINDOW);
      assert.deepEqual(body.deleted.map((row) => [row.id, row.title]), [["r1", "Kept for undo"]]);
      const left = Date.parse(body.deleted[0]!.purgeAt) - Date.parse(body.now);
      assert.ok(left > WINDOW - 200 && left <= WINDOW, `time left ${left}`);
      // The chat list route isn't shadowed by it.
      assert.equal((await app.inject({ method: "GET", url: "/api/threads/r2" })).statusCode, 200);

      // Undone in another tab: gone from the pending list, and a second Undo says so.
      assert.equal((await app.inject({ method: "POST", url: "/api/threads/restore", payload: { ids: ["r1"] } })).statusCode, 200);
      assert.deepEqual((await app.inject({ method: "GET", url: "/api/threads/deleted" })).json().deleted, []);
      const again = await app.inject({ method: "POST", url: "/api/threads/restore", payload: { ids: ["r1"] } });
      assert.equal(again.statusCode, 404);
      assert.equal(again.json().error, "Already back, or gone for good.");
    } finally {
      await app.close();
      db.close();
    }
  });

  it("a restart keeps each deletion's remaining time, and purges only what ran out", async () => {
    let db = openDb(cfg);
    let app = await start(db);
    db.createThread("expired", "Ran out while down", new Date().toISOString());
    db.createThread("pending", "Still undoable", new Date().toISOString());
    db.softDeleteThreads(["expired"], new Date(Date.now() - WINDOW - 1000).toISOString());
    await app.inject({ method: "DELETE", url: "/api/threads/pending", payload: {} });
    await app.close();
    db.close();

    await wait(200); // the hub is down for part of the window
    db = openDb(cfg);
    assert.ok(db.findThread("pending")?.deleted_at, "opening the database purges nothing");
    app = await start(db);
    try {
      assert.equal(db.findThread("expired"), undefined, "past its window: purged on start");
      assert.ok(db.findThread("pending"), "inside its window: kept");
      const pending = (await app.inject({ method: "GET", url: "/api/threads/deleted" })).json().deleted;
      assert.deepEqual(pending.map((row: { id: string }) => row.id), ["pending"]);

      await wait(WINDOW - 200 + 200);
      assert.equal(db.findThread("pending"), undefined, "purged when its own window ended");
    } finally {
      await app.close();
      db.close();
    }
  });
});

/** Backdate a chat's creation (tests only), through a second connection. */
function backdate(dbPath: string, id: string, at: string) {
  const raw = new DatabaseSync(dbPath);
  raw.prepare(`UPDATE threads SET created_at = ?, updated_at = ? WHERE id = ?`).run(at, at, id);
  raw.close();
}

function memoryMessageId(dbPath: string, id: number): string | null {
  const raw = new DatabaseSync(dbPath);
  const row = raw.prepare(`SELECT message_id FROM memories WHERE id = ?`).get(id) as { message_id: string | null };
  raw.close();
  return row.message_id;
}
