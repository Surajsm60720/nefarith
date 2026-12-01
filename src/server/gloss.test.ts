import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { loadAgents } from "./agents.ts";
import type { createAnthropic, Translate } from "./anthropic.ts";
import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { openDb, type Db } from "./db.ts";
import { GLOSS_SYSTEM, looksLikeGloss, needsGloss } from "./gloss.ts";
import { parseReply } from "./sentences.ts";
import { createSpeechCache } from "./speech-cache.ts";
import { buildModelMessages } from "./turn.ts";
import { createVoice } from "./voice.ts";

const ENGLISH = "GLOSS-MARKER: I'm a little tired today.";

describe("needsGloss", () => {
  it("glosses Japanese lines, not English ones with a stray word", () => {
    assert.equal(needsGloss("今日はちょっと疲れた。"), true);
    assert.equal(needsGloss("[emotion:quiet] うん、わかった。"), true);
    assert.equal(needsGloss("I had 寿司 for lunch, it was great."), false);
    assert.equal(needsGloss("Good morning!"), false);
  });
});

describe("looksLikeGloss", () => {
  it("refuses a reply in Japanese (the model answered instead of translating)", () => {
    assert.equal(looksLikeGloss("I'm a bit worn out today."), true);
    assert.equal(looksLikeGloss("Pardon, I'll respond in Japanese. 今日はちょっと疲れたんですね。"), false);
    assert.equal(looksLikeGloss(""), false);
    assert.equal(looksLikeGloss("<line>Hi</line>"), false);
  });
});

describe("gloss route", () => {
  const dir = mkdtempSync(join(tmpdir(), "nef-gloss-"));
  const cfg = { ...loadConfig(), dataDir: dir, dbPath: join(dir, "test.sqlite"), notesDir: join(dir, "notes") };
  const calls: { system: string; text: string }[] = [];
  /** What each model turn was sent: system, history after building, trailing context. */
  const sent: string[] = [];
  let failNext = false;
  let db: Db;
  let app: FastifyInstance;
  let threadId = "";

  const translate: Translate = async ({ system, text }) => {
    calls.push({ system, text });
    await new Promise((resolve) => setTimeout(resolve, 5));
    if (failNext) {
      failNext = false;
      throw new Error("overloaded");
    }
    return { text: ENGLISH, model: "claude-haiku-5-5", latencyMs: 5, inputTokens: 40, outputTokens: 12, cacheReadTokens: 0, cacheWriteTokens: 0 };
  };

  const anthropic: ReturnType<typeof createAnthropic> = {
    health: async () => ({ ok: true, detail: "scripted" }),
    async streamReply(args) {
      const built = buildModelMessages(args.history, new Date(), "UTC", args.speaker);
      sent.push([args.system, JSON.stringify(built), args.trailingContext ?? ""].join("\n"));
      const raw = "[emotion:bright] うん、わかった。今日はゆっくりしてね。";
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

  const turn = async (content: string) => {
    const body = (await app.inject({ method: "POST", url: `/api/threads/${threadId}/messages`, payload: { content } })).body;
    const done = body.split("\n\n").find((chunk) => chunk.startsWith("event: done"));
    const user = body.split("\n\n").find((chunk) => chunk.startsWith("event: user"));
    return {
      reply: JSON.parse(/data: (.*)/.exec(done ?? "")?.[1] ?? "{}"),
      user: JSON.parse(/data: (.*)/.exec(user ?? "")?.[1] ?? "{}"),
    };
  };
  const gloss = (id: string) => app.inject({ method: "POST", url: `/api/messages/${id}/gloss` });

  beforeAll(async () => {
    db = openDb(cfg);
    app = await createApp({
      cfg,
      db,
      anthropic,
      translate,
      voice: createVoice({ ...cfg, kokoroUrl: "http://127.0.0.1:59999" }),
      speechCache: createSpeechCache(),
      agents: loadAgents(cfg.root),
    });
    threadId = (await app.inject({ method: "POST", url: "/api/threads", payload: {} })).json().thread.id;
  });

  afterAll(async () => {
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("translates a Japanese line once, stores it, and serves it again without a call", async () => {
    const { reply, user } = await turn("今日はちょっと疲れた。");
    const [first, second] = await Promise.all([gloss(user.id), gloss(user.id)]);
    assert.equal(first.statusCode, 200);
    assert.equal(first.json().gloss, ENGLISH);
    assert.equal(second.json().gloss, ENGLISH);
    assert.equal(calls.length, 1, "two requests at once share one call");
    assert.equal(calls[0]!.system, GLOSS_SYSTEM);
    assert.equal(calls[0]!.text, "<line>今日はちょっと疲れた。</line>");

    const again = await gloss(user.id);
    assert.equal(again.json().cached, true);
    assert.equal(calls.length, 1);

    assert.equal((await gloss(reply.id)).json().gloss, ENGLISH);
    assert.equal(calls.length, 2);

    const usage = db.listUsageEvents({ kind: "llm" }).filter((event) => event.detail?.startsWith("gloss"));
    assert.equal(usage.length, 2);
    assert.match(usage[0]!.detail ?? "", /~\$0\.0000/);
    assert.equal(JSON.parse(usage[0]!.meta ?? "{}").gloss, true);

    const thread = (await app.inject({ method: "GET", url: `/api/threads/${threadId}` })).json();
    assert.equal(thread.glosses[user.id], ENGLISH);
    assert.equal(thread.glosses[reply.id], ENGLISH);
    for (const message of thread.messages) assert.equal(JSON.stringify(message).includes("GLOSS-MARKER"), false);
  });

  it("never puts a gloss into the next model turn", async () => {
    sent.length = 0;
    await turn("ありがとう。");
    assert.equal(sent.length, 1);
    assert.equal(sent[0]!.includes("GLOSS-MARKER"), false);
    assert.match(sent[0]!, /今日はちょっと疲れた/, "the Japanese itself is still there");
    const built = buildModelMessages(db.listMessages(threadId), new Date(), "UTC");
    assert.equal(JSON.stringify(built).includes("GLOSS-MARKER"), false);
  });

  it("says when a line isn't Japanese, and 404s an unknown id", async () => {
    const before = calls.length;
    const now = new Date().toISOString();
    db.addMessage({ id: "en-line", thread_id: threadId, role: "user", content: "Good morning!", emotion: null, model: null, sentences: null, agent_id: null, created_at: now });
    const res = await gloss("en-line");
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json(), { messageId: "en-line", gloss: null, reason: "not-japanese" });
    assert.equal((await gloss("nope")).statusCode, 404);
    assert.equal(calls.length, before);
  });

  it("reports a failed call and stores nothing, so the next try translates", async () => {
    const now = new Date().toISOString();
    db.addMessage({ id: "jp-fail", thread_id: threadId, role: "user", content: "明日は雨らしい。", emotion: null, model: null, sentences: null, agent_id: null, created_at: now });
    failNext = true;
    const failed = await gloss("jp-fail");
    assert.equal(failed.statusCode, 502);
    assert.equal(db.glosses.get("jp-fail"), null);
    const retry = await gloss("jp-fail");
    assert.equal(retry.json().gloss, ENGLISH);
  });
});
