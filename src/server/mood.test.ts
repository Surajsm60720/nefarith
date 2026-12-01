import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, it } from "vitest";
import { loadAgents, requireAgent, systemPromptFor, voiceFor } from "./agents.ts";
import type { createAnthropic } from "./anthropic.ts";
import { createDirectiveGate } from "./directive-gate.ts";
import { buildModelMessages } from "./turn.ts";
import { loadConfig } from "./config.ts";
import { openDb, type Db } from "./db.ts";
import { deliveryFor, replyMoodOf, segmentsFor } from "./delivery.ts";
import { createLiveSpeech } from "./live-speech.ts";
import { clampIntensity, legacyEmotion, mayBeMoodLine, MOODS, moodFor, parseMoodLine, settleMood, stripMoodLine } from "./mood.ts";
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

  it("reads a mood line, maps tsundere off Ellie, and spots one still arriving", () => {
    assert.deepEqual(parseMoodLine("capella", "mood tsundere 0.8"), { mood: "tsundere", intensity: 0.8 });
    assert.deepEqual(parseMoodLine("sonora", " mood: tsundere, .6 "), { mood: "flustered", intensity: 0.6 });
    assert.equal(parseMoodLine("nef", "mood ecstatic 0.9"), null);
    assert.equal(parseMoodLine("nef", "Mood swings, huh."), null);
    for (const partial of ["", "m", "Mo", "mood", "mood ", "mood hap", "mood happy", "mood happy 0", "mood happy 0."]) {
      assert.ok(mayBeMoodLine(partial), partial);
    }
    for (const speech of ["Mm, yeah.", "Mood swings, huh", "Morning!", "Hmph."]) assert.ok(!mayBeMoodLine(speech), speech);
    assert.equal(stripMoodLine("mood happy 0.5\n\nHi there."), "Hi there.");
    assert.equal(stripMoodLine("Hi there."), "Hi there.");
  });

  it("lets precise keywords for heavy news overrule a light mood line, and nothing else", () => {
    const grief = { mood: "heartbroken" as const, intensity: 0.7 };
    assert.deepEqual(settleMood({ mood: "tsundere", intensity: 0.6 }, grief), grief);
    assert.deepEqual(settleMood({ mood: "whisper", intensity: 0.6 }, grief), { mood: "whisper", intensity: 0.6 });
    const joke = { mood: "laughing" as const, intensity: 0.55 };
    assert.deepEqual(settleMood({ mood: "happy", intensity: 0.4 }, joke), { mood: "happy", intensity: 0.4 });
    assert.deepEqual(settleMood(null, joke), joke);
  });

  it("teaches the mood line in the stage rules, with tsundere only for Ellie", () => {
    const ellie = systemPromptFor(requireAgent(agents, "capella"), "en", agents);
    const sunny = systemPromptFor(requireAgent(agents, "sonora"), "jp", agents);
    assert.match(ellie, /`mood <id> <intensity>`/);
    assert.match(ellie, /`tsundere`/);
    assert.doesNotMatch(sunny, /`tsundere`/);
    assert.match(sunny, /flirt back/);
    assert.match(sunny, /opening mood line/);
    const context = turnContext({ speakerId: "nef", language: "en", memories: [], notes: [], moodLine: true }) ?? "";
    assert.match(context.split("\n").at(-1) ?? "", /First line, exactly like `mood happy 0.6`/);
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

describe("the gate and the mood line", () => {
  const run = (chunks: string[], agentId = "capella") => {
    const gate = createDirectiveGate({ moodFor: agentId });
    let shown = "";
    const moodAt: number[] = [];
    chunks.forEach((chunk, i) => {
      shown += gate.push(chunk);
      if (gate.mood() !== undefined && !moodAt.length) moodAt.push(i);
    });
    shown += gate.finish();
    return { shown, mood: gate.mood(), raw: gate.raw(), moodAt: moodAt[0] };
  };

  it("holds a mood line split across chunks and never lets any of it out", () => {
    const chunks = ["m", "oo", "d tsun", "dere 0", ".8", "\n", "W-what? ", "Don't say that."];
    const gate = createDirectiveGate({ moodFor: "capella" });
    for (const [i, chunk] of chunks.entries()) {
      const out = gate.push(chunk);
      if (i < 6) assert.equal(out, "", `chunk ${i} leaked ${JSON.stringify(out)}`);
      assert.doesNotMatch(out, /mood|tsundere|0\.8/);
    }
    assert.deepEqual(gate.mood(), { mood: "tsundere", intensity: 0.8 });
    const result = run(chunks);
    assert.equal(result.shown, "W-what? Don't say that.");
    assert.equal(result.raw, "W-what? Don't say that.");
    assert.equal(result.moodAt, 5, "known on the newline, before any words");
  });

  it("knows at once when there is no mood line, and lets the reply through untouched", () => {
    const result = run(["Mood swings", ", huh? Fine."]);
    assert.equal(result.shown, "Mood swings, huh? Fine.");
    assert.equal(result.mood, null);
    assert.equal(result.moodAt, 1, "held only until the comma shows it isn't one");
    assert.equal(run(["Hmph. ", "Fine."]).shown, "Hmph. Fine.");
  });

  it("reads dressed-up mood lines and stand-in words, and never says one it can't read", () => {
    assert.deepEqual(run(["`mood tsun", "dere 0.3`\n", "Tch."]).mood, { mood: "tsundere", intensity: 0.3 });
    assert.equal(run(["`mood tsundere 0.3`\nTch."]).shown, "Tch.");
    const sad = run(["mood sa", "d 0.9\n\nOh. I'm so sorry."], "nef");
    assert.deepEqual(sad.mood, { mood: "heartbroken", intensity: 0.9 });
    assert.equal(sad.shown, "Oh. I'm so sorry.");
    const odd = run(["**mood dreamy 0.5**\n", "Mm."], "yuri");
    assert.equal(odd.mood, null);
    assert.equal(odd.shown, "Mm.");
  });

  it("drops a malformed mood line instead of saying it, and still strips a name tag after it", () => {
    const bad = run(["mood happy\n", "Ha, nice."]);
    assert.equal(bad.mood, null);
    assert.equal(bad.shown, "Ha, nice.");
    const tagged = run(["mood laughing 0.6\n\n[Sunny] ", "Ha! A gummy bear."], "sonora");
    assert.deepEqual(tagged.mood, { mood: "laughing", intensity: 0.6 });
    assert.equal(tagged.shown, "Ha! A gummy bear.");
  });

  it("keeps directives working after a mood line, and a mood line alone says nothing", () => {
    const handoff = run(["mood neutral 0.2\nThat's Ellie's. On it, Ellie.\nsummon capella rename screenshots"], "nef");
    assert.equal(handoff.shown, "That's Ellie's. On it, Ellie.");
    assert.match(handoff.raw, /^That's Ellie's\.[\s\S]*summon capella/);
    assert.equal(run(["mood happy 0.4"]).shown, "");
  });

  it("replays her own past replies with their mood line, never other companions' or the owner's", () => {
    const history = [
      { role: "user" as const, content: "hi", agent_id: null },
      { role: "assistant" as const, content: "Hmph. Hi.", agent_id: "capella", mood: "tsundere", mood_intensity: 0.5 },
      { role: "assistant" as const, content: "Heyy!", agent_id: "sonora", mood: "happy", mood_intensity: 0.6 },
      { role: "user" as const, content: "ok", agent_id: null },
    ];
    const messages = buildModelMessages(history, new Date(), "UTC", { id: "capella", names: { sonora: "Sunny" } });
    assert.match(messages[1]!.content as string, /^mood tsundere 0\.5\nHmph\. Hi\./);
    assert.doesNotMatch(messages[2]!.content as string, /mood/);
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

  const scripted = (chunks: string[], contexts: string[] = []): ReturnType<typeof createAnthropic> => ({
    health: async () => ({ ok: true, detail: "scripted" }),
    async streamReply(args) {
      contexts.push(args.trailingContext ?? "");
      for (const chunk of chunks) args.handlers.onText(chunk);
      const parsed = parseReply(chunks.join(""));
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
  });
  const runner = (anthropic: ReturnType<typeof createAnthropic>) =>
    createTurnRunner({
      cfg: testCfg,
      db,
      anthropic,
      agents,
      liveSpeech: createLiveSpeech(),
      speech: createSpeechJobs({ cfg: testCfg, voice: createVoice({ ...testCfg, kokoroUrl: "http://127.0.0.1:59999" }), speechCache: createSpeechCache() }),
      logUsage: createUsageLog(db),
      log: { warn: () => {} },
    });

  it("reacts at once with a provisional mood, then takes the reply's own mood line before any words", async () => {
    const contexts: string[] = [];
    // The model also tags a sentence "concerned"; the mood line must win anyway.
    const chunks = ["mood fl", "ustered 0.9\n", "[emotion:concerned] W-what? ", "Don't just say that. …Idiot."];
    const thread = db.createThread("m1", "New chat", new Date().toISOString(), "capella");
    const events: { event: string; data: unknown }[] = [];
    await runner(scripted(chunks, contexts))({
      thread,
      content: "you look cute when you concentrate",
      source: "typed",
      speak: false,
      emit: (event, data) => events.push({ event, data }),
    });

    const order = events.map((e) => e.event);
    assert.deepEqual(order.slice(0, 3), ["user", "agent", "mood"]);
    const moods = events.filter((e) => e.event === "mood").map((e) => e.data);
    assert.deepEqual(moods, [
      { agentId: "capella", mood: "tsundere", intensity: 0.8, provisional: true },
      { agentId: "capella", mood: "flustered", intensity: 0.9 },
    ]);
    assert.ok(order.lastIndexOf("mood") < order.indexOf("delta"), "final mood before the first words");
    const said = events.filter((e) => e.event === "delta").map((e) => (e.data as { text: string }).text).join("");
    assert.doesNotMatch(said, /mood|flustered|0\.9/);
    assert.match(contexts[0] ?? "", /First line, exactly like `mood happy 0.6`/);
    for (const e of events.filter((e) => e.event === "sentence")) {
      assert.equal((e.data as { emotion: string }).emotion, "bright", "the face follows the mood, not the tag");
    }
    const done = events.find((e) => e.event === "done")?.data as Record<string, unknown>;
    assert.equal(done.mood, "flustered");
    assert.equal(done.mood_intensity, 0.9);
    assert.equal(done.emotion, "bright");
    assert.equal(done.content, "W-what? Don't just say that. …Idiot.");
    assert.equal((done.usage as { moodSource: string }).moodSource, "reply");

    const stored = db.listMessages(thread.id).find((m) => m.role === "assistant");
    assert.equal(stored?.mood, "flustered");
    assert.equal(stored?.mood_intensity, 0.9);
    assert.doesNotMatch(stored?.content ?? "", /mood/);
    assert.equal(db.listMessages(thread.id).find((m) => m.role === "user")?.mood, null);
  });

  it("falls back to the keyword read when the reply has no mood line", async () => {
    const thread = db.createThread("m2", "New chat", new Date().toISOString(), "sonora");
    const moods: unknown[] = [];
    let done: Record<string, unknown> = {};
    await runner(scripted(["Ha! ", "Gummy bear. Love it."]))({
      thread,
      content: "What do you call a bear with no teeth? A gummy bear.",
      source: "typed",
      speak: false,
      emit: (event, data) => {
        if (event === "mood") moods.push(data);
        if (event === "done") done = data as Record<string, unknown>;
      },
    });
    assert.deepEqual(moods, [
      { agentId: "sonora", mood: "laughing", intensity: 0.8, provisional: true },
      { agentId: "sonora", mood: "laughing", intensity: 0.8 },
    ]);
    assert.equal(done.content, "Ha! Gummy bear. Love it.");
    assert.equal((done.usage as { moodSource: string }).moodSource, "heuristic");
  });
});
