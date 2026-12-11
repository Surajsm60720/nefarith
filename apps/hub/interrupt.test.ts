import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, it } from "vitest";
import { loadAgents } from "./agents.ts";
import type { createAnthropic } from "./anthropic.ts";
import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { openDb, type Db } from "./db.ts";
import { CUT_MARK, cutAtBoundary, interruptFromHeader } from "./interrupt.ts";
import { parseReply } from "./sentences.ts";
import { createSpeechCache } from "./speech-cache.ts";
import { createVoice } from "./voice.ts";

describe("cutAtBoundary", () => {
  it("keeps what was heard, back to the last sentence or clause", () => {
    const full = "I booked it for Tuesday at 3. Then I told Sam. And then we left.";
    assert.equal(cutAtBoundary(full, "I booked it for Tuesday at 3. Then I to"), `I booked it for Tuesday at 3.${CUT_MARK}`);
    assert.equal(cutAtBoundary("Sure, the meeting is on Friday, at noon, in room 4.", "Sure, the meeting is on Friday, at no"), `Sure, the meeting is on Friday${CUT_MARK}`);
    assert.equal(cutAtBoundary("明日は雨です。傘を持って行ってね。", "明日は雨です。傘を"), `明日は雨です。${CUT_MARK}`);
    assert.equal(cutAtBoundary("Okay so the thing is long", "Okay so the th"), `Okay so the${CUT_MARK}`);
    assert.equal(cutAtBoundary("Okay so the thing is long", "Okay so the"), `Okay so the${CUT_MARK}`);
  });

  it("keeps the whole reply when all of it was heard, and nothing when none was", () => {
    assert.equal(cutAtBoundary("All of it. Really.", "All of it.  Really."), "All of it. Really.");
    assert.equal(cutAtBoundary("Anything at all.", ""), "");
  });

  it("goes by what the client heard when it doesn't line up with the stored reply", () => {
    assert.equal(cutAtBoundary("Stored words entirely.", "Different words. And mo"), `Different words.${CUT_MARK}`);
  });

  it("reads the listen header", () => {
    const payload = { speechIds: ["s1"], heardText: "ちょっと待って, okay" };
    assert.deepEqual(interruptFromHeader(encodeURIComponent(JSON.stringify(payload))), payload);
    assert.equal(interruptFromHeader(undefined), null);
    assert.equal(interruptFromHeader("%%%"), "bad");
    assert.equal(interruptFromHeader(encodeURIComponent(JSON.stringify({ speechIds: "x" }))), "bad");
  });
});

describe("interrupting her over HTTP", () => {
  const cfg = loadConfig();
  const dir = mkdtempSync(join(tmpdir(), "nef-interrupt-"));
  const testCfg = { ...cfg, dataDir: dir, dbPath: join(dir, "test.sqlite") };
  let db: Db;
  let app: FastifyInstance;

  type Step = { words: string; waitForAbort?: boolean };
  const script: Step[] = [];
  const seen: { trailing: string; history: string[]; speaker: string }[] = [];
  /** Resolves once a reply is waiting to be called off. */
  let waiting: () => void = () => {};
  const anthropic: ReturnType<typeof createAnthropic> = {
    health: async () => ({ ok: true, detail: "scripted" }),
    async streamReply(args) {
      seen.push({ trailing: args.trailingContext ?? "", history: args.history.map((message) => message.content), speaker: args.speaker?.id ?? "?" });
      const step = script.shift() ?? { words: "mood calm 0.4\nOkay." };
      args.handlers.onText(step.words);
      if (step.waitForAbort) {
        waiting();
        await new Promise<void>((done) => {
          if (args.signal?.aborted) return done();
          args.signal?.addEventListener("abort", () => done(), { once: true });
          setTimeout(done, 4000);
        });
        args.handlers.onError(new Error("Request was aborted."), { latencyMs: 1, ttftMs: 1 });
        return;
      }
      const parsed = parseReply(step.words);
      args.handlers.onDone({ text: step.words, emotion: parsed.emotion, model: "claude-haiku-5-5", sentences: parsed.sentences, latencyMs: 1, ttftMs: 1, inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, thinking: "off" });
    },
  };

  beforeAll(async () => {
    db = openDb(testCfg);
    app = await createApp({
      cfg: testCfg,
      db,
      anthropic,
      voice: createVoice({ ...testCfg, kokoroUrl: "http://127.0.0.1:59999" }),
      speechCache: createSpeechCache(),
      agents: loadAgents(cfg.root),
    });
  });
  afterAll(async () => {
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  beforeEach(() => {
    script.length = 0;
    seen.length = 0;
  });

  const newThread = async () => (await app.inject({ method: "POST", url: "/api/threads", payload: {} })).json().thread.id as string;
  const say = (id: string, content: string, interrupted?: { speechIds: string[]; heardText: string }) =>
    app.inject({ method: "POST", url: `/api/threads/${id}/messages`, payload: { content, ...(interrupted ? { interrupted } : {}) } });

  it("keeps only what they heard, marked cut off, and her next reply follows the correction", async () => {
    const id = await newThread();
    script.push({ words: "mood happy 0.5\nYour flight is on Tuesday at nine. You land at noon in Osaka. Pack light." });
    await say(id, "when's my flight?");
    script.push({ words: "mood calm 0.4\nAh, Wednesday then. Got it." });
    const res = await say(id, "no, it's Wednesday", { speechIds: ["not-a-live-id"], heardText: "Your flight is on Tuesday at nine. You land at no" });
    assert.equal(res.statusCode, 200);

    const messages = db.listMessages(id);
    const cut = messages[1]!;
    assert.equal(cut.content, `Your flight is on Tuesday at nine.${CUT_MARK}`);
    assert.equal(cut.cut_off, 1);
    assert.deepEqual(JSON.parse(cut.sentences!).map((sentence: { text: string }) => sentence.text).join(" "), `Your flight is on Tuesday at nine.${CUT_MARK}`);
    // Her next reply: told, and her history never has the words they didn't hear.
    const next = seen.at(-1)!;
    assert.match(next.trailing, /They cut you off while you were talking; they heard only: "Your flight is on Tuesday at nine\.—"/);
    assert.ok(!next.history.some((line) => /Osaka|Pack light/.test(line)));
    // Cut once: the next turn is plain.
    await say(id, "thanks");
    assert.ok(!/cut you off/.test(seen.at(-1)!.trailing));
  });

  it("calls off a reply still being written and takes the chat without a busy error", async () => {
    const id = await newThread();
    script.push({ words: "mood happy 0.5\nThe answer is forty two. And here's why that matters a lot", waitForAbort: true });
    const started = new Promise<void>((done) => (waiting = done));
    const first = say(id, "what's the answer?");
    await started;
    // A plain second message still waits its turn.
    assert.equal((await say(id, "hello?")).statusCode, 409);
    script.push({ words: "mood calm 0.4\nOh, sorry. Go on." });
    const second = await say(id, "wait, stop", { speechIds: [], heardText: "The answer is forty two. And here's" });
    assert.equal(second.statusCode, 200);
    assert.equal((await first).statusCode, 200);
    const messages = db.listMessages(id);
    assert.deepEqual(
      messages.map((message) => [message.role, message.content]),
      [
        ["user", "what's the answer?"],
        ["assistant", `The answer is forty two.${CUT_MARK}`],
        ["user", "wait, stop"],
        ["assistant", "Oh, sorry. Go on."],
      ],
    );
  });

  it("stops a group turn: nobody after the one cut off speaks, and replies nobody heard are dropped", async () => {
    const id = await newThread();
    script.push({ words: "mood happy 0.5\nI think pizza is great. Also pasta", waitForAbort: true });
    const started = new Promise<void>((done) => (waiting = done));
    const first = say(id, "Everyone, what do you all think about pizza?");
    await started;
    script.push({ words: "mood calm 0.4\nSure." });
    const second = await say(id, "actually never mind", { speechIds: [], heardText: "I think pizza" });
    assert.equal(second.statusCode, 200);
    await first;
    // One reply in the first round (the one cut off), then the new turn's.
    assert.equal(seen.length, 2);
    const replies = db.listMessages(id).filter((message) => message.role === "assistant");
    assert.deepEqual(replies.map((message) => message.content), [`I think pizza${CUT_MARK}`, "Sure."]);
  });

  it("drops a reply they heard none of", async () => {
    const id = await newThread();
    script.push({ words: "mood happy 0.5\nLet me tell you a long story." });
    await say(id, "tell me a story");
    await say(id, "no wait", { speechIds: [], heardText: "" });
    assert.deepEqual(db.listMessages(id).map((message) => message.content).slice(0, 2), ["tell me a story", "no wait"]);
    assert.match(seen.at(-1)!.trailing, /cut you off before you'd said anything/);
  });
});
