import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { loadAgents } from "./agents.ts";
import { createAnthropic } from "./anthropic.ts";
import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { openDb, type Db } from "./db.ts";
import { createSpeechCache } from "./speech-cache.ts";
import { summarizeDaily, ttsBillable } from "./usage.ts";
import type { createVoice } from "./voice.ts";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("speech cost: each render logged once, plays from the cache never billed", () => {
  const dir = mkdtempSync(join(tmpdir(), "nef-speech-cost-"));
  const cfg = { ...loadConfig(), dataDir: dir, dbPath: join(dir, "t.sqlite"), notesDir: join(dir, "notes"), speech: "elevenlabs" as const };
  let renders = 0;
  let db: Db;
  let app: FastifyInstance;

  beforeAll(async () => {
    db = openDb(cfg);
    const voice = {
      health: async () => ({ ok: true, detail: "test" }),
      speak: async (text: string, voiceId: string) => {
        renders += 1;
        return { audio: Buffer.from("RIFF"), contentType: "audio/mpeg", wallMs: 5, voiceId, chars: text.length };
      },
    } as unknown as ReturnType<typeof createVoice>;
    app = await createApp({ cfg, db, anthropic: createAnthropic(cfg), voice, speechCache: createSpeechCache(), agents: loadAgents(cfg.root) });
  });

  afterAll(async () => {
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("logs a prepared render (with provider, voice, characters) and not the Play that reuses it", async () => {
    const now = new Date().toISOString();
    db.createThread("t", "Chat", now);
    const content = "Instrumental it is. Low piano, nothing that asks for your attention.";
    db.addMessage({ id: "m1", thread_id: "t", role: "assistant", content, emotion: "default", model: "x", sentences: null, agent_id: "nef", created_at: now });

    assert.equal((await app.inject({ method: "POST", url: "/api/messages/m1/prepare-speech" })).statusCode, 200);
    await wait(20);
    assert.equal(renders, 1);
    const tts = () => db.listUsageEvents({ kind: "tts", limit: 50 }).filter((event) => event.message_id === "m1");
    const [render] = tts();
    assert.ok(render, "the background render is logged");
    assert.equal(render.provider, "elevenlabs");
    assert.equal(render.thread_id, "t");
    assert.ok(render.model, "voice id");
    assert.equal(render.chars, content.length);
    assert.ok(ttsBillable(render));

    const played = await app.inject({ method: "POST", url: "/api/threads/t/speak", payload: { messageId: "m1" } });
    assert.equal(played.statusCode, 200);
    assert.equal(played.headers["x-nef-speech-cache"], "hit");
    assert.equal(renders, 1, "no second render");
    const events = tts();
    assert.equal(events.length, 2);
    const play = events.find((event) => event !== events.find(ttsBillable));
    assert.ok(play && !ttsBillable(play), "the Play is a record, not a charge");

    const summary = summarizeDaily(events);
    assert.equal(summary.ttsCalls, 1);
    assert.equal(summary.ttsPlays, 1);
    assert.equal(summary.ttsChars, content.length);
    assert.deepEqual(summary.ttsCharsByProvider, { elevenlabs: content.length });
  });

  it("a Play that has to render logs one billable render and one non-billable play", async () => {
    const now = new Date().toISOString();
    db.addMessage({ id: "m2", thread_id: "t", role: "assistant", content: "Welcome back.", emotion: "default", model: "x", sentences: null, agent_id: "nef", created_at: now });
    const before = renders;
    const played = await app.inject({ method: "POST", url: "/api/threads/t/speak", payload: { messageId: "m2" } });
    assert.equal(played.headers["x-nef-speech-cache"], "miss");
    assert.equal(renders, before + 1);
    const events = db.listUsageEvents({ kind: "tts", limit: 50 }).filter((event) => event.message_id === "m2");
    assert.equal(events.filter(ttsBillable).length, 1);
    assert.equal(events.length, 2);
  });
});

describe("ttsBillable", () => {
  const tts = (meta: object | null, ok = 1) => ({ kind: "tts", ok, meta: meta ? JSON.stringify(meta) : null });
  it("follows the recorded flag, and older events by their cache", () => {
    assert.equal(ttsBillable(tts({ billable: true, live: true })), true);
    assert.equal(ttsBillable(tts({ billable: false, cache: "miss" })), false);
    assert.equal(ttsBillable(tts({ cache: "hit" })), false);
    assert.equal(ttsBillable(tts({ cache: "wait" })), false);
    assert.equal(ttsBillable(tts({ cache: "miss" })), true);
    assert.equal(ttsBillable(tts({ live: true })), true);
    assert.equal(ttsBillable(tts(null)), true);
    assert.equal(ttsBillable(tts({ billable: true }, 0)), false, "a failed render isn't counted");
    assert.equal(ttsBillable({ kind: "llm", ok: 1, meta: null }), false);
  });
});
