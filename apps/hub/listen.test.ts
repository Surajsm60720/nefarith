import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, it } from "vitest";
import { loadAgents } from "./agents.ts";
import type { createAnthropic } from "./anthropic.ts";
import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { openDb, type Db } from "./db.ts";
import { createTranscriber, LISTEN_BODY_LIMIT, readWav } from "./listen.ts";
import { parseReply } from "./sentences.ts";
import { createSpeechCache } from "./speech-cache.ts";
import { createVoice } from "./voice.ts";

/** A 16 kHz mono 16-bit PCM WAV of `seconds` of a quiet tone. */
function wav(seconds: number, { rate = 16_000, channels = 1 } = {}): Buffer {
  const samples = Math.round(rate * seconds) * channels;
  const out = Buffer.alloc(44 + samples * 2);
  out.write("RIFF", 0, "ascii");
  out.writeUInt32LE(36 + samples * 2, 4);
  out.write("WAVE", 8, "ascii");
  out.write("fmt ", 12, "ascii");
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(channels, 22);
  out.writeUInt32LE(rate, 24);
  out.writeUInt32LE(rate * channels * 2, 28);
  out.writeUInt16LE(channels * 2, 32);
  out.writeUInt16LE(16, 34);
  out.write("data", 36, "ascii");
  out.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i += 1) out.writeInt16LE(Math.round(Math.sin(i / 8) * 3000), 44 + i * 2);
  return out;
}

/** Event names and payloads from an SSE body. */
function events(body: string): Array<{ event: string; data: Record<string, unknown> }> {
  return body
    .split("\n\n")
    .filter(Boolean)
    .map((chunk) => {
      const event = /^event: (.*)$/m.exec(chunk)?.[1] ?? "message";
      const data = JSON.parse(/^data: (.*)$/m.exec(chunk)?.[1] ?? "{}") as Record<string, unknown>;
      return { event, data };
    });
}

describe("readWav", () => {
  it("accepts 16 kHz mono 16-bit PCM and measures the data chunk", () => {
    assert.deepEqual(readWav(wav(0.5)), { seconds: 0.5 });
  });
  it("measures audio from the data chunk, not the file size", () => {
    // An extra chunk before the data would throw off a 44-byte header guess.
    const plain = wav(1);
    const extra = Buffer.alloc(8 + 100);
    extra.write("LIST", 0, "ascii");
    extra.writeUInt32LE(100, 4);
    const withList = Buffer.concat([plain.subarray(0, 36), extra, plain.subarray(36)]);
    assert.deepEqual(readWav(withList), { seconds: 1 });
  });
  it("rejects other formats and clips that are too short", () => {
    const error = (body: Buffer) => ("error" in readWav(body) ? (readWav(body) as { error: string }).error : "");
    assert.match(error(wav(0.5, { rate: 48_000 })), /16 kHz mono/);
    assert.match(error(wav(0.5, { channels: 2 })), /16 kHz mono/);
    assert.match(error(wav(0.05)), /shorter/);
    assert.equal(error(Buffer.from("not audio at all, really not")), "Not a WAV file");
  });
});

describe("POST /api/threads/:id/listen", () => {
  const cfg = loadConfig();
  const dir = mkdtempSync(join(tmpdir(), "nef-listen-"));
  const testCfg = { ...cfg, dataDir: dir, dbPath: join(dir, "test.sqlite") };
  const agents = loadAgents(cfg.root);
  let db: Db;
  let app: FastifyInstance;
  let voiceServer: Server;
  /** What the mock voice server answers next, and what it was asked. */
  type Answer = { status: number; body: unknown; delayMs?: number };
  let next: Answer = { status: 200, body: { text: "", lang: "en", ms: 5 } };
  /** Answers for the next requests, in order, before falling back to `next`. */
  const queue: Answer[] = [];
  const asked: Array<{ url: string; bytes: number; type: string }> = [];

  const anthropic: ReturnType<typeof createAnthropic> = {
    health: async () => ({ ok: true, detail: "scripted" }),
    async streamReply(args) {
      const raw = "Heard you.";
      args.handlers.onText(raw);
      const parsed = parseReply(raw);
      args.handlers.onDone({
        text: raw,
        emotion: parsed.emotion,
        model: "claude-haiku-5-5",
        sentences: parsed.sentences,
        latencyMs: 1,
        ttftMs: 1,
        inputTokens: 1,
        outputTokens: 1,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        thinking: "off",
      });
    },
  };

  beforeAll(async () => {
    voiceServer = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        asked.push({
          url: req.url ?? "",
          bytes: Buffer.concat(chunks).length,
          type: String(req.headers["content-type"]),
        });
        const answer = queue.shift() ?? next;
        setTimeout(() => {
          res.writeHead(answer.status, { "content-type": "application/json" });
          res.end(JSON.stringify(answer.body));
        }, answer.delayMs ?? 0);
      });
    });
    await new Promise<void>((resolve) => voiceServer.listen(0, "127.0.0.1", resolve));
    const port = (voiceServer.address() as AddressInfo).port;
    db = openDb(testCfg);
    app = await createApp({
      cfg: testCfg,
      db,
      anthropic,
      // Speech for the reply goes nowhere; this test is about hearing.
      voice: createVoice({ ...testCfg, kokoroUrl: "http://127.0.0.1:59999" }),
      speechCache: createSpeechCache(),
      agents,
      transcriber: createTranscriber({ kokoroUrl: `http://127.0.0.1:${port}` }),
    });
  });

  afterAll(async () => {
    await app.close();
    await new Promise<void>((resolve) => voiceServer.close(() => resolve()));
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  beforeEach(() => {
    asked.length = 0;
    queue.length = 0;
  });

  const path = (url: string) => url.split("?")[0];
  const query = (url: string) => new URLSearchParams(url.split("?")[1] ?? "");

  async function newThread(): Promise<string> {
    const res = await app.inject({ method: "POST", url: "/api/threads", payload: {} });
    return res.json().thread.id as string;
  }

  function listen(threadId: string, body: Buffer, type = "audio/wav") {
    return app.inject({
      method: "POST",
      url: `/api/threads/${threadId}/listen`,
      headers: { "content-type": type },
      payload: body,
    });
  }

  it("transcribes without a language hint, runs a spoken turn and logs it as the owner's message", async () => {
    const id = await newThread();
    // A JP thread still doesn't send ?lang=ja: a wrong hint translates English speech.
    await app.inject({ method: "PATCH", url: `/api/threads/${id}`, payload: { voiceLocale: "jp" } });
    next = { status: 200, body: { text: "おはよう", lang: "ja", ms: 120 } };
    const clip = wav(1);

    const res = await listen(id, clip);
    assert.equal(res.statusCode, 200);
    assert.match(String(res.headers["content-type"]), /text\/event-stream/);
    assert.equal(asked.length, 1);
    assert.deepEqual({ ...asked[0], url: path(asked[0]!.url) }, { url: "/v1/audio/transcribe", bytes: clip.length, type: "audio/wav" });
    // The thread's language breaks ties and the cast's names are hotwords.
    assert.equal(query(asked[0]!.url).get("lang"), null);
    assert.equal(query(asked[0]!.url).get("prefer"), "ja");
    assert.match(query(asked[0]!.url).get("names") ?? "", /Nef,.*Yuri,.*Ellie,.*Amy,.*Sunny,.*ユリ/);

    const seen = events(res.body);
    assert.deepEqual(seen[0], { event: "heard", data: { text: "おはよう", lang: "ja", ms: 120 } });
    assert.equal(seen[1]?.event, "user");
    assert.equal(seen[1]?.data.content, "おはよう");
    assert.equal(seen[1]?.data.source, "voice");
    // The reply pill: heard, then "Thinking…" before she comes on; done ends it.
    assert.equal(seen[2]?.event, "status");
    assert.equal(seen[2]?.data.label, "Thinking…");
    assert.equal(seen[3]?.event, "agent");
    assert.equal(seen.at(-1)?.event, "done");

    const thread = await app.inject({ method: "GET", url: `/api/threads/${id}` });
    const messages = thread.json().messages as Array<{ role: string; content: string; source: string }>;
    assert.deepEqual(
      messages.map((m) => [m.role, m.content, m.source]),
      [
        ["user", "おはよう", "voice"],
        ["assistant", "Heard you.", "typed"],
      ],
    );
    assert.equal(thread.json().thread.title, "おはよう");

    const stt = db.listUsageEvents({ kind: "stt", limit: 5 });
    assert.equal(stt[0]?.thread_id, id);
    assert.equal(stt[0]?.chars, "おはよう".length);
  });

  it("treats a detected language other than en or ja as unknown", async () => {
    const id = await newThread();
    next = { status: 200, body: { text: "hello there", lang: "english", ms: 80, wait_ms: 4 } };
    const res = await listen(id, wav(0.6));
    assert.equal(res.statusCode, 200);
    assert.equal(path(asked[0]?.url ?? ""), "/v1/audio/transcribe");
    assert.equal(query(asked[0]?.url ?? "").get("prefer"), "en");
    assert.deepEqual(events(res.body)[0], { event: "heard", data: { text: "hello there", lang: null, ms: 80 } });
    // Latin text is no sign of a mishearing: heard once.
    assert.equal(asked.length, 1);
  });

  it("hears Chinese-looking text again kept to English, and calls the companion it names", async () => {
    const id = await newThread();
    queue.push(
      { status: 200, body: { text: "有 Amy，有 Rick。", lang: null, ms: 90 } },
      { status: 200, body: { text: "Hey Amy, hi Yuri.", lang: "en", ms: 110 } },
    );
    const res = await listen(id, wav(1));
    assert.equal(res.statusCode, 200);
    assert.equal(asked.length, 2);
    assert.equal(query(asked[0]!.url).get("lang"), null);
    assert.equal(query(asked[1]!.url).get("lang"), "en");
    const seen = events(res.body);
    assert.deepEqual(seen[0], { event: "heard", data: { text: "Hey Amy, hi Yuri.", lang: "en", ms: 200 } });
    const thread = await app.inject({ method: "GET", url: `/api/threads/${id}` });
    assert.equal(thread.json().messages[0].content, "Hey Amy, hi Yuri.");
    // Amy and Yuri were both called and answer in that order.
    const speakers = seen.filter((e) => e.event === "agent").map((e) => e.data.id);
    assert.deepEqual(speakers, ["amethyst", "yuri"]);
  });

  it("keeps a JP thread's mishearing to Japanese", async () => {
    const id = await newThread();
    await app.inject({ method: "PATCH", url: `/api/threads/${id}`, payload: { voiceLocale: "jp" } });
    queue.push(
      { status: 200, body: { text: "油资料看看", lang: null, ms: 50 } },
      { status: 200, body: { text: "ユリ、ちょっと見て", lang: "ja", ms: 60 } },
    );
    const res = await listen(id, wav(1));
    assert.equal(query(asked[1]!.url).get("lang"), "ja");
    assert.deepEqual(events(res.body)[0]?.data, { text: "ユリ、ちょっと見て", lang: "ja", ms: 110 });
  });

  it("a hang-up calls off the hearing and never hears it a second time", async () => {
    const port = (voiceServer.address() as AddressInfo).port;
    const transcriber = createTranscriber({ kokoroUrl: `http://127.0.0.1:${port}` });
    queue.push({ status: 200, body: { text: "有 Amy。", lang: null, ms: 5 }, delayMs: 400 });
    const hangUp = new AbortController();
    const started = Date.now();
    setTimeout(() => hangUp.abort(), 50);
    await assert.rejects(transcriber.transcribe(wav(0.5), {}, hangUp.signal), (error: { status: number }) => {
      assert.equal(error.status, 499);
      return true;
    });
    assert.ok(Date.now() - started < 350);
    await new Promise((resolve) => setTimeout(resolve, 450));
    assert.equal(asked.length, 1);
  });

  it("keeps the first hearing when the second is worse or fails", async () => {
    const id = await newThread();
    queue.push(
      { status: 200, body: { text: "嗨，Amy。", lang: null, ms: 50 } },
      { status: 500, body: { error: "boom" } },
    );
    const res = await listen(id, wav(1));
    assert.equal(res.statusCode, 200);
    assert.equal(asked.length, 2);
    assert.deepEqual(events(res.body)[0]?.data, { text: "嗨，Amy。", lang: null, ms: 50 });
  });

  it("runs no turn when nothing was heard", async () => {
    const id = await newThread();
    next = { status: 200, body: { text: "  ", lang: "en", ms: 3 } };
    const res = await listen(id, wav(0.5));
    assert.equal(res.statusCode, 200);
    assert.deepEqual(
      events(res.body).map((e) => e.event),
      ["heard", "unheard"],
    );
    const thread = await app.inject({ method: "GET", url: `/api/threads/${id}` });
    assert.equal(thread.json().messages.length, 0);
  });

  it("says the transcriber is loading instead of hanging", async () => {
    const id = await newThread();
    next = { status: 503, body: { error: "Transcription is not ready", status: "loading" } };
    const res = await listen(id, wav(0.5));
    assert.equal(res.statusCode, 503);
    assert.equal(res.json().reason, "loading");
    const thread = await app.inject({ method: "GET", url: `/api/threads/${id}` });
    assert.equal(thread.json().messages.length, 0);
  });

  it("reports transcription the owner switched off as off", async () => {
    const id = await newThread();
    next = { status: 503, body: { error: "Transcription is not ready", status: "off" } };
    const res = await listen(id, wav(0.5));
    assert.equal(res.statusCode, 503);
    assert.equal(res.json().reason, "off");
  });

  it("reports a voice server that isn't running", async () => {
    const dead = createTranscriber({ kokoroUrl: "http://127.0.0.1:59999" });
    await assert.rejects(dead.transcribe(wav(0.5)), (error: { status: number; reason: string }) => {
      assert.equal(error.status, 503);
      assert.equal(error.reason, "down");
      return true;
    });
  });

  it("times out a voice server that never answers", async () => {
    const silent = createServer(() => {
      // Never replies.
    });
    await new Promise<void>((resolve) => silent.listen(0, "127.0.0.1", resolve));
    const port = (silent.address() as AddressInfo).port;
    try {
      const slow = createTranscriber({ kokoroUrl: `http://127.0.0.1:${port}` }, 100);
      await assert.rejects(slow.transcribe(wav(0.5)), (error: { status: number; reason: string }) => {
        assert.equal(error.status, 504);
        assert.equal(error.reason, "failed");
        return true;
      });
    } finally {
      silent.closeAllConnections();
      await new Promise<void>((resolve) => silent.close(() => resolve()));
    }
  });

  it("turns away a second message while the chat is mid-turn, spoken or typed", async () => {
    const id = await newThread();
    next = { status: 200, body: { text: "first", lang: "en", ms: 5 }, delayMs: 150 };
    const first = listen(id, wav(0.5));
    await new Promise((resolve) => setTimeout(resolve, 30));
    const spoken = await listen(id, wav(0.5));
    assert.equal(spoken.statusCode, 409);
    assert.equal(spoken.json().reason, "busy");
    const typed = await app.inject({ method: "POST", url: `/api/threads/${id}/messages`, payload: { content: "hi" } });
    assert.equal(typed.statusCode, 409);
    assert.equal((await first).statusCode, 200);
    // Free again once the turn is over.
    next = { status: 200, body: { text: "second", lang: "en", ms: 5 } };
    assert.equal((await listen(id, wav(0.5))).statusCode, 200);
    const thread = await app.inject({ method: "GET", url: `/api/threads/${id}` });
    const said = (thread.json().messages as Array<{ role: string; content: string }>)
      .filter((m) => m.role === "user")
      .map((m) => m.content);
    assert.deepEqual(said, ["first", "second"]);
  });

  it("logs success and failure the same way, with wall time and model time apart", async () => {
    const id = await newThread();
    next = { status: 200, body: { text: "", lang: "en", ms: 7 } };
    await listen(id, wav(0.5));
    next = { status: 503, body: { error: "Transcription is not ready", status: "loading" } };
    await listen(id, wav(0.5));
    const events = db.listUsageEvents({ kind: "stt", limit: 50 }).filter((e) => e.thread_id === id);
    assert.equal(events.length, 2);
    assert.deepEqual(new Set(events.map((e) => e.provider)), new Set(["local"]));
    assert.deepEqual(events.map((e) => e.ok).sort(), [0, 1]);
    const ok = events.find((e) => e.ok === 1)!;
    assert.equal(JSON.parse(ok.meta ?? "{}").modelMs, 7);
    assert.equal(JSON.parse(ok.meta ?? "{}").seconds, 0.5);
  });

  it("rejects bad audio, other content types, oversized clips and unknown threads", async () => {
    const id = await newThread();
    const wrongRate = await listen(id, wav(0.5, { rate: 44_100 }));
    assert.equal(wrongRate.statusCode, 400);
    assert.equal(wrongRate.json().reason, "bad-audio");

    const json = await app.inject({
      method: "POST",
      url: `/api/threads/${id}/listen`,
      payload: { content: "hi" },
    });
    assert.equal(json.statusCode, 415);

    const huge = await listen(id, Buffer.alloc(LISTEN_BODY_LIMIT + 1));
    assert.equal(huge.statusCode, 413);

    const missing = await listen("no-such-thread", wav(0.5));
    assert.equal(missing.statusCode, 404);
    assert.equal(asked.length, 0);
  });
});
