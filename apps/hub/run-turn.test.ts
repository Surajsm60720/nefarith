import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, it } from "vitest";
import { loadAgents, requireAgent } from "./agents.ts";
import type { createAnthropic } from "./anthropic.ts";
import { loadConfig } from "./config.ts";
import { openDb, type Db } from "./db.ts";
import { createLiveSpeech } from "./live-speech.ts";
import { arrivalFor, castFor, createTurnRunner } from "./run-turn.ts";
import { parseReply } from "./sentences.ts";
import { createSpeechCache } from "./speech-cache.ts";
import { createSpeechJobs } from "./speech-job.ts";
import { createUsageLog } from "./usage.ts";
import { createVoice } from "./voice.ts";

const cfg = loadConfig();
const agents = loadAgents(cfg.root);
const nef = requireAgent(agents, "nef");
const capella = requireAgent(agents, "capella");
const amethyst = requireAgent(agents, "amethyst");

describe("castFor", () => {
  it("is empty when no one is called", () => {
    assert.deepEqual(castFor("thanks for the help", "nef"), []);
  });
  it("calls named companions in order", () => {
    assert.deepEqual(castFor("yuri and sunny, thoughts?", "nef"), ["yuri", "sonora"]);
  });
  it("brings the whole cast in with whoever is on stage first", () => {
    assert.deepEqual(castFor("hey everyone, morning!", "capella"), ["capella", "nef", "yuri", "amethyst", "sonora"]);
    assert.deepEqual(castFor("what do you guys think?", "nef"), ["nef", "yuri", "capella", "amethyst", "sonora"]);
  });
  // 3 Dec: these warm lines to the room each got all five companions.
  for (const line of [
    "Do you remember that I love being around all you guys?",
    "Oh, oh, that's so nice of you, that you guys actually remembered that.",
    "Yeah, I mean typical meat dishes, but yeah, I would love for you guys to remember that I really love non vegetarian food.",
    "thanks, everyone!",
  ]) {
    it(`a remark to the room gets the one on stage and one more: ${line.slice(0, 40)}`, () => {
      assert.deepEqual(castFor(line, "nef"), ["nef", "yuri"]);
      assert.deepEqual(castFor(line, "sonora"), ["sonora", "nef"]);
    });
  }
  it("a remark to the room that names someone brings her in second", () => {
    assert.deepEqual(castFor("love you guys! Amy, you especially.", "nef"), ["nef", "amethyst"]);
  });
});

describe("arrivalFor", () => {
  it("is undefined when the companion on stage answers alone", () => {
    assert.equal(arrivalFor(0, nef, nef, nef, []), undefined);
  });
  it("marks a companion called by name", () => {
    assert.deepEqual(arrivalFor(0, capella, nef, nef, ["Ellie"]), {
      from: nef,
      reason: "called by name",
      calledByOwner: true,
      together: undefined,
      first: false,
    });
  });
  it("marks later speakers as asked together, arriving from the one before", () => {
    assert.deepEqual(arrivalFor(1, amethyst, capella, nef, ["Ellie", "Amy"]), {
      from: capella,
      reason: "asked together",
      calledByOwner: true,
      together: ["Ellie", "Amy"],
    });
  });
});

describe("runTurn without a route", () => {
  const dir = mkdtempSync(join(tmpdir(), "nef-run-turn-"));
  const testCfg = { ...cfg, dataDir: dir, dbPath: join(dir, "test.sqlite") };
  let db: Db;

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

  beforeAll(() => {
    db = openDb(testCfg);
  });
  afterAll(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("runs a voice message through the same turn and streams events in order", async () => {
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
    const thread = db.createThread("t1", "New chat", new Date().toISOString(), "nef");
    const seen: string[] = [];
    await runTurn({
      thread,
      content: "good morning",
      source: "voice",
      speak: false,
      emit: (event) => seen.push(event),
    });
    assert.equal(seen[0], "user");
    assert.equal(seen[1], "agent");
    assert.equal(seen.at(-1), "done");
    const messages = db.listMessages(thread.id);
    assert.deepEqual(
      messages.map((m) => [m.role, m.content]),
      [
        ["user", "good morning"],
        ["assistant", "Heard you."],
      ],
    );
    assert.equal(db.getThread(thread.id)?.title, "good morning");
  });
});

describe("care and whisper across a chat", () => {
  const dir = mkdtempSync(join(tmpdir(), "nef-care-turn-"));
  const testCfg = { ...cfg, dataDir: dir, dbPath: join(dir, "test.sqlite") };
  let db: Db;
  /** What she writes next, mood line first, and the hub lines each request carried. */
  let next = "mood happy 0.7\nSure.";
  const trailing: string[] = [];

  const anthropic: ReturnType<typeof createAnthropic> = {
    health: async () => ({ ok: true, detail: "scripted" }),
    async streamReply(args) {
      trailing.push(args.trailingContext ?? "");
      const raw = next;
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

  beforeAll(() => {
    db = openDb(testCfg);
  });
  afterAll(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const runner = () =>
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

  /** One owner message; the stored reply's mood and the hub lines she got. */
  async function say(threadId: string, content: string, reply: string) {
    next = reply;
    await runner()({ thread: db.getThread(threadId)!, content, source: "typed", speak: false, emit: () => {} });
    const stored = db.listMessages(threadId).filter((m) => m.role === "assistant").at(-1)!;
    return { mood: stored.mood, intensity: stored.mood_intensity, context: trailing.at(-1) ?? "" };
  }

  it("whispers from the ask until they want the normal voice, whatever mood she writes", async () => {
    db.createThread("w1", "New chat", new Date().toISOString(), "sonora");
    assert.equal((await say("w1", "whisper to me", "mood laughing 0.8\nOkay, okay.")).mood, "whisper");
    const later = await say("w1", "how was your day?", "mood happy 0.7\nLovely.");
    assert.equal(later.mood, "whisper");
    assert.match(later.context, /your voice stays a whisper/);
    assert.equal((await say("w1", "you can talk normally now", "mood happy 0.7\nPhew!")).mood, "happy");
    // A new chat starts in her normal voice.
    db.createThread("w2", "New chat", new Date().toISOString(), "sonora");
    assert.equal((await say("w2", "hey", "mood happy 0.7\nHi!")).mood, "happy");
  });

  it("opens a risk session with the ask, then lets her judge each message, steady where it must be heard", async () => {
    // Pills in a calm chat: asked about, in a steady voice; the next turn is ordinary.
    db.createThread("c2", "New chat", new Date().toISOString(), "sonora");
    const meds = await say("c2", "I took all my meds this morning", "mood scared 0.8\nYour usual ones?");
    assert.match(meds.context, /their usual medication, a nosebleed/);
    assert.deepEqual([meds.mood, meds.intensity], ["neutral", 0.5]);
    // The answer is read in that light; the turn after is ordinary.
    const lunch = await say("c2", "what's for lunch", "mood happy 0.6\nNoodles!");
    assert.match(lunch.context, /Last turn they may have taken something/);
    assert.equal(lunch.mood, "happy");
    // A plain "ok" is still read in that light; the turn after that is ordinary.
    const ok = await say("c2", "ok", "mood happy 0.6\nGreat.");
    assert.match(ok.context, /Last turn they may have taken something/);
    const ordinary = await say("c2", "cool", "mood happy 0.6\nYep.");
    assert.doesNotMatch(ordinary.context, /emergency/);
    db.createThread("c1", "New chat", new Date().toISOString(), "sonora");
    const first = await say("c1", "I feel like I just want to jump off right now", "mood scared 0.9\nPlease call your local emergency number now.");
    assert.match(first.context, /reach real help now/);
    // Scared in a risk session: the steady, audible voice.
    assert.deepEqual([first.mood, first.intensity], ["neutral", 0.5]);
    const second = await say("c1", "it's done", "mood heartbroken 0.9\nI'm here.");
    assert.match(second.context, /judge it yourself[^\n]*When in doubt/);
    assert.deepEqual([second.mood, second.intensity], ["heartbroken", 0.5]);
    // "I'm safe" or a joke never ends it by regex: she reads it, with the whole chat.
    const joke = await say("c1", "lol I was joking", "mood happy 0.5\nGlad you're okay.");
    assert.match(joke.context, /When in doubt/);
    assert.deepEqual([joke.mood, joke.intensity], ["heartbroken", 0.35]);
    // A risk in another chat within a day watches a new one.
    db.createThread("c3", "New chat", new Date().toISOString(), "sonora");
    const fresh = await say("c3", "hey", "mood happy 0.6\nHi.");
    assert.match(fresh.context, /in this chat or another, they spoke of not wanting to live/);
  });

  it("gives the care notes to whoever answers the owner, not to the one chiming in after (3 Dec)", async () => {
    // Earlier, in another chat: risk. This chat is watched from its first message.
    db.createThread("g0", "New chat", new Date().toISOString(), "nef");
    await say("g0", "I want to jump off the bridge", "mood scared 0.9\nPlease call your local emergency number now.");
    db.createThread("g1", "New chat", new Date().toISOString(), "nef");
    await say("g1", "I am safe right now. Thanks for your concern, Nef. Also, I think you can stop the whisper mode.", "mood happy 0.5\nGood. Back to normal.");
    const from = trailing.length;
    next = "mood happy 0.6\nYeah, I remember.";
    await runner()({ thread: db.getThread("g1")!, content: "Do you remember that I love being around all you guys?", source: "voice", speak: false, emit: () => {} });
    const replies = db.listMessages("g1").filter((m) => m.role === "assistant").slice(-2);
    // One line to the room: Nef and one more, not the whole cast.
    assert.deepEqual(replies.map((m) => m.agent_id), ["nef", "yuri"]);
    const [lead, chime] = trailing.slice(from);
    assert.match(lead!, /in this chat or another, they spoke of not wanting to live/);
    assert.doesNotMatch(chime!, /in this chat or another|pointed them to real help|check on whether they're safe/);
    assert.match(chime!, /Leave crisis lines, the emergency number and safety checks to whoever answered first/);
    assert.match(chime!, /answer the owner yourself/);
  });

  it("a chime-in still gets the emergency hint when the owner's own message is one", async () => {
    db.createThread("g2", "New chat", new Date().toISOString(), "nef");
    const from = trailing.length;
    next = "mood scared 0.9\nPlease call your local emergency number now.";
    await runner()({ thread: db.getThread("g2")!, content: "hey everyone, I want to jump off the bridge", source: "voice", speak: false, emit: () => {} });
    const all = trailing.slice(from);
    assert.equal(all.length, 5);
    for (const context of all) assert.match(context, /reach real help now/);
  });
});
