import assert from "node:assert/strict";
import Fastify from "fastify";
import { describe, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadAgents } from "./agents.ts";
import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { openDb } from "./db.ts";
import { createSpeechCache } from "./speech-cache.ts";
import { createStartLimit, registerTurnLimits, TOO_FAST, TOO_MANY, TURN_LIMITS } from "./turn-limit.ts";
import { createVoice } from "./voice.ts";
import { HISTORY_STEP, recentHistory } from "./turn.ts";

describe("turn limits", () => {
  it("has room per minute and per hour, counting only what started", () => {
    let at = 0;
    const limit = createStartLimit({ perMinute: 2, perHour: 3 }, () => at);
    // Asking for room counts nothing.
    for (let i = 0; i < 5; i++) assert.deepEqual(limit.room(), { ok: true });
    limit.count();
    limit.count();
    assert.deepEqual(limit.room(), { ok: false, retryAfterS: 60 });
    at = 61_000;
    assert.deepEqual(limit.room(), { ok: true });
    limit.count();
    at = 130_000;
    // Three in the hour already: the next one waits for the first to age out.
    assert.deepEqual(limit.room(), { ok: false, retryAfterS: 3470 });
    at = 3_600_000;
    assert.deepEqual(limit.room(), { ok: true });
  });

  it("refuses past the minute's turns and while too many chats answer, with distinct reasons", async () => {
    const app = Fastify();
    let running = 0;
    const limits = registerTurnLimits(app, { isBusy: (id) => id === "busy", running: () => running });
    // A real turn counts once it has its chat; a missing chat (404) never does.
    app.post("/api/threads/:id/messages", async (request, reply) => {
      if ((request.params as { id: string }).id === "missing") return reply.code(404).send({ error: "Thread not found" });
      limits.turnStarted();
      return { ok: true };
    });
    app.post("/api/threads/:id/handoff", async () => ({ ok: true }));
    const send = (id = "a", path = "messages") => app.inject({ method: "POST", url: `/api/threads/${id}/${path}`, payload: {} });

    running = TURN_LIMITS.parallel;
    const crowded = await send("a");
    assert.equal(crowded.statusCode, 429);
    assert.deepEqual(crowded.json(), TOO_MANY);
    assert.equal(crowded.json().reason, "limit");
    // Interrupting the chat that is answering takes that chat over: not one more.
    assert.equal((await send("busy")).statusCode, 200);
    running = 0;
    for (let i = 0; i < 2 * TURN_LIMITS.perMinute; i++) assert.equal((await send("missing")).statusCode, 404);
    for (let i = 1; i < TURN_LIMITS.perMinute; i++) assert.equal((await send()).statusCode, 200);
    const refused = await send();
    assert.equal(refused.statusCode, 429);
    assert.deepEqual(refused.json(), TOO_FAST);
    assert.ok(Number(refused.headers["retry-after"]) >= 1);
    // Routes that don't call the model are never counted.
    assert.equal((await send("a", "handoff")).statusCode, 200);
    await app.close();
  });

  it("doesn't count missing chats or clips with nothing heard in the hub", async () => {
    const cfg = loadConfig();
    const dir = mkdtempSync(join(tmpdir(), "nef-limit-"));
    const testCfg = { ...cfg, dataDir: dir, dbPath: join(dir, "test.sqlite") };
    const db = openDb(testCfg);
    let heard = 0;
    const app = await createApp({
      cfg: testCfg,
      db,
      anthropic: {} as never,
      voice: createVoice({ ...testCfg, kokoroUrl: "http://127.0.0.1:59999" }),
      speechCache: createSpeechCache(),
      agents: loadAgents(cfg.root),
      // Noise: nothing heard, so no turn.
      transcriber: { transcribe: async () => (heard++, { text: "", lang: "en", ms: 1 }) } as never,
      turnLimits: { perMinute: 2, perHour: 2 },
    });
    try {
      const thread = (await app.inject({ method: "POST", url: "/api/threads", payload: {} })).json().thread.id;
      for (let i = 0; i < 5; i++) {
        assert.equal((await app.inject({ method: "POST", url: "/api/threads/nope/messages", payload: { content: "hi" } })).statusCode, 404);
        const clip = await app.inject({ method: "POST", url: `/api/threads/${thread}/listen`, headers: { "content-type": "audio/wav" }, payload: wav(0.5) });
        assert.equal(clip.statusCode, 200);
      }
      assert.equal(heard, 5);
    } finally {
      await app.close();
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/** A 16 kHz mono 16-bit PCM WAV of silence. */
function wav(seconds: number): Buffer {
  const samples = Math.round(16_000 * seconds);
  const out = Buffer.alloc(44 + samples * 2);
  out.write("RIFF", 0, "ascii");
  out.writeUInt32LE(36 + samples * 2, 4);
  out.write("WAVEfmt ", 8, "ascii");
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(1, 22);
  out.writeUInt32LE(16_000, 24);
  out.writeUInt32LE(32_000, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write("data", 36, "ascii");
  out.writeUInt32LE(samples * 2, 40);
  return out;
}

describe("history window", () => {
  const line = (index: number) => ({ role: (index % 2 ? "assistant" : "user") as "user" | "assistant", content: `${index} ${"word ".repeat(40)}` });

  it("sends a short chat whole", () => {
    const history = Array.from({ length: 10 }, (_, index) => line(index));
    assert.equal(recentHistory(history, 10_000), history);
  });

  it("drops the oldest in steps, starting on an owner message, and keeps the cut between turns", () => {
    const history = Array.from({ length: 400 }, (_, index) => line(index));
    const sent = recentHistory(history, 3_000);
    assert.ok(sent.length < history.length);
    assert.equal(sent[0]!.role, "user");
    const cut = history.length - sent.length;
    assert.equal(cut % HISTORY_STEP, 0);
    // Two more messages: the same start, so the cached prefix still matches.
    const next = recentHistory([...history, line(400), line(401)], 3_000);
    assert.equal(next[0], sent[0]);
  });

  it("never starts on her side, even when one giant message is over the budget", () => {
    const huge = (role: "user" | "assistant") => ({ role, content: "x".repeat(40_000) });
    const short = (role: "user" | "assistant") => ({ role, content: "hi" });
    // A giant reply last: the owner message before it is kept.
    const endsOnHer = [short("user"), short("assistant"), short("user"), huge("assistant")];
    assert.deepEqual(recentHistory(endsOnHer, 100), endsOnHer.slice(2));
    // A giant owner message last: just it.
    const endsOnOwner = [short("user"), huge("assistant"), huge("user")];
    assert.deepEqual(recentHistory(endsOnOwner, 100), endsOnOwner.slice(2));
    // Many replies after the cut and no owner message among them: back to the last one before.
    const replies = [short("user"), ...Array.from({ length: 100 }, () => huge("assistant"))];
    assert.equal(recentHistory(replies, 100)[0]!.role, "user");
    for (const history of [endsOnHer, endsOnOwner, replies]) assert.equal(recentHistory(history, 100)[0]!.role, "user");
  });
});
