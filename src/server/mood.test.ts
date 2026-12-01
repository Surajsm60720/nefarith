import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, it } from "vitest";
import { loadAgents, requireAgent, voiceFor } from "./agents.ts";
import type { createAnthropic } from "./anthropic.ts";
import type { Appraisal, Appraise } from "./appraisal.ts";
import { loadConfig } from "./config.ts";
import { openDb, type Db } from "./db.ts";
import { deliveryFor, replyMoodOf, segmentsFor } from "./delivery.ts";
import { createLiveSpeech } from "./live-speech.ts";
import { clampIntensity, legacyEmotion, MOODS, moodFor, moodLine } from "./mood.ts";
import { createTurnRunner } from "./run-turn.ts";
import { parseReply } from "./sentences.ts";
import { createSpeechCache } from "./speech-cache.ts";
import { createSpeechJobs } from "./speech-job.ts";
import { turnContext } from "./turn-context.ts";
import { createUsageLog } from "./usage.ts";
import { createVoice } from "./voice.ts";

const cfg = loadConfig();
const agents = loadAgents(cfg.root);

describe("moods", () => {
  it("keeps tsundere for Ellie and clamps intensity", () => {
    assert.deepEqual(moodFor("capella", "tsundere", 0.8), { mood: "tsundere", intensity: 0.8 });
    assert.deepEqual(moodFor("sonora", "tsundere", 1.7), { mood: "flustered", intensity: 1 });
    assert.equal(clampIntensity(-1), 0);
    assert.equal(clampIntensity("nope"), 0.5);
  });

  it("maps every mood onto the old four emotions", () => {
    for (const mood of MOODS) assert.ok(["default", "quiet", "bright", "concerned"].includes(legacyEmotion(mood)), mood);
    assert.equal(legacyEmotion("whisper"), "quiet");
    assert.equal(legacyEmotion("laughing"), "bright");
  });

  it("tells the reply how she feels without naming a tag", () => {
    assert.equal(
      moodLine({ mood: "flustered", intensity: 0.8 }),
      "[context] You feel flustered, strongly. Let it show in how you answer, in your own way; don't name the feeling.",
    );
    assert.match(moodLine({ mood: "laughing", intensity: 0.3 }), /a little/);
  });

  it("puts the mood in the per-turn context, next to the owner's message", () => {
    const context = turnContext({ speakerId: "nef", language: "en", memories: [], notes: [], mood: { mood: "scared", intensity: 0.6 } }) ?? "";
    const lines = context.split("\n");
    assert.match(lines.at(-2) ?? "", /You feel scared, clearly/);
    assert.match(lines.at(-1) ?? "", /Reply in English/);
  });
});

describe("delivery", () => {
  it("makes a whisper clearly softer and slower, even a faint one", () => {
    const faint = deliveryFor({ mood: "whisper", intensity: 0.2 });
    assert.ok(faint.gain <= 0.65 && faint.tempo <= 0.9, JSON.stringify(faint));
    const full = deliveryFor({ mood: "whisper", intensity: 1 });
    assert.deepEqual(full, { tempo: 0.84, gain: 0.5 });
  });

  it("never boosts volume, and neutral changes nothing", () => {
    assert.deepEqual(deliveryFor({ mood: "neutral", intensity: 1 }), { tempo: 1, gain: 1 });
    for (const mood of MOODS) assert.ok(deliveryFor({ mood, intensity: 1 }).gain <= 1, mood);
    assert.ok(deliveryFor({ mood: "laughing", intensity: 0.9 }).tempo > 1);
  });

  it("paces Kokoro segments by the reply's mood, and old replies by their sentence emotions", () => {
    const capella = requireAgent(agents, "capella");
    const profile = voiceFor(capella, "en");
    const sentences = JSON.stringify([
      { index: 0, emotion: "bright", text: "Hmph.", charStart: 0 },
      { index: 1, emotion: "bright", text: "Fine.", charStart: 6 },
    ]);
    const whisper = segmentsFor(capella, "en", profile, "Hmph. Fine.", sentences, { mood: "whisper", intensity: 1 });
    assert.equal(whisper.length, 1);
    assert.equal(whisper[0]?.speed, Math.round(profile.speed * 0.84 * 100) / 100);
    const old = segmentsFor(capella, "en", profile, "Hmph. Fine.", sentences);
    assert.ok((old[0]?.speed ?? 0) > profile.speed);
    assert.deepEqual(replyMoodOf({ mood: "angry", mood_intensity: 0.4 }), { mood: "angry", intensity: 0.4 });
    assert.equal(replyMoodOf({ mood: null }), null);
    assert.equal(replyMoodOf({ mood: "bright" }), null);
  });
});

describe("mood plumbing through a turn", () => {
  const dir = mkdtempSync(join(tmpdir(), "nef-mood-"));
  const testCfg = { ...cfg, dataDir: dir, dbPath: join(dir, "test.sqlite") };
  let db: Db;
  beforeAll(() => {
    db = openDb(testCfg);
  });
  afterAll(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("appraises before she speaks, sends one mood event, and stores the mood with the reply", async () => {
    const contexts: string[] = [];
    // The model tags a sentence "concerned"; the appraised mood must win anyway.
    const raw = "[emotion:concerned] W-what? Don't just say that. …Idiot.";
    const anthropic: ReturnType<typeof createAnthropic> = {
      health: async () => ({ ok: true, detail: "scripted" }),
      async streamReply(args) {
        contexts.push(args.trailingContext ?? "");
        args.handlers.onText(raw);
        const parsed = parseReply(raw);
        args.handlers.onDone({
          text: parsed.text,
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
    const asked: string[] = [];
    const appraise: Appraise = async (input) => {
      asked.push(`${input.agentId}:${input.ownerText}:${input.friendship ?? "-"}`);
      return {
        mood: "tsundere",
        intensity: 0.8,
        source: "model",
        latencyMs: 5,
        model: "claude-haiku-5-5",
        inputTokens: 10,
        outputTokens: 5,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        estimatedUsd: 0.00001,
      } satisfies Appraisal;
    };
    const voice = createVoice({ ...testCfg, kokoroUrl: "http://127.0.0.1:59999" });
    const runTurn = createTurnRunner({
      cfg: testCfg,
      db,
      anthropic,
      agents,
      liveSpeech: createLiveSpeech(),
      speech: createSpeechJobs({ cfg: testCfg, voice, speechCache: createSpeechCache() }),
      logUsage: createUsageLog(db),
      log: { warn: () => {} },
      appraise,
    });
    const thread = db.createThread("m1", "New chat", new Date().toISOString(), "capella");
    const events: { event: string; data: unknown }[] = [];
    await runTurn({
      thread,
      content: "you look cute when you concentrate",
      source: "typed",
      speak: false,
      emit: (event, data) => events.push({ event, data }),
    });

    assert.deepEqual(asked, ["capella:you look cute when you concentrate:guarded"]);
    const order = events.map((e) => e.event);
    assert.deepEqual(order.slice(0, 3), ["user", "agent", "mood"]);
    assert.ok(order.indexOf("mood") < order.indexOf("delta"));
    assert.equal(order.filter((e) => e === "mood").length, 1);
    assert.deepEqual(events.find((e) => e.event === "mood")?.data, { agentId: "capella", mood: "tsundere", intensity: 0.8 });

    assert.match(contexts[0] ?? "", /You're pleased and flustered, and you'd rather die than admit it, strongly/);
    for (const e of events.filter((e) => e.event === "sentence")) {
      assert.equal((e.data as { emotion: string }).emotion, "bright", "the face follows the mood, not the tag");
    }
    const done = events.find((e) => e.event === "done")?.data as Record<string, unknown>;
    assert.equal(done.mood, "tsundere");
    assert.equal(done.mood_intensity, 0.8);
    assert.equal(done.emotion, "bright");
    assert.doesNotMatch(String(done.content), /emotion/);

    const stored = db.listMessages(thread.id).find((m) => m.role === "assistant");
    assert.equal(stored?.mood, "tsundere");
    assert.equal(stored?.mood_intensity, 0.8);
    assert.equal(db.listMessages(thread.id).find((m) => m.role === "user")?.mood, null);

    const usage = db.listUsageEvents({ limit: 20 }).find((e) => e.detail?.startsWith("appraisal"));
    assert.ok(usage, "appraisal logged with its cost");
    assert.equal(usage.kind, "llm");
    assert.match(usage.detail ?? "", /appraisal model tsundere 0\.8 ~\$0\.000010/);
  });

  it("uses the heuristic when no appraiser is wired, so stubs never reach the API", async () => {
    const anthropic: ReturnType<typeof createAnthropic> = {
      health: async () => ({ ok: true, detail: "scripted" }),
      async streamReply(args) {
        args.handlers.onText("Ha.");
        args.handlers.onDone({
          text: "Ha.",
          emotion: "default",
          model: "claude-haiku-5-5",
          sentences: parseReply("Ha.").sentences,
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
    const voice = createVoice({ ...testCfg, kokoroUrl: "http://127.0.0.1:59999" });
    const runTurn = createTurnRunner({
      cfg: testCfg,
      db,
      anthropic,
      agents,
      liveSpeech: createLiveSpeech(),
      speech: createSpeechJobs({ cfg: testCfg, voice, speechCache: createSpeechCache() }),
      logUsage: createUsageLog(db),
      log: { warn: () => {} },
    });
    const thread = db.createThread("m2", "New chat", new Date().toISOString(), "sonora");
    const moods: unknown[] = [];
    await runTurn({
      thread,
      content: "What do you call a bear with no teeth? A gummy bear.",
      source: "typed",
      speak: false,
      emit: (event, data) => event === "mood" && moods.push(data),
    });
    assert.deepEqual(moods, [{ agentId: "sonora", mood: "laughing", intensity: 0.8 }]);
  });
});
