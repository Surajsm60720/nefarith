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
  /** Replies for the next calls, in order, before `next`; `FAIL` is a failed call. */
  const queue: string[] = [];
  const FAIL = "<fail>";
  const trailing: string[] = [];

  const anthropic: ReturnType<typeof createAnthropic> = {
    health: async () => ({ ok: true, detail: "scripted" }),
    async streamReply(args) {
      trailing.push(args.trailingContext ?? "");
      const raw = queue.length ? queue.shift()! : next;
      // A failed call: no words, the error.
      if (raw === FAIL) return args.handlers.onError(new Error("overloaded"), { latencyMs: 1, ttftMs: null });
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
    assert.match(chime!, /Read their newest message against the whole chat, not by itself/);
    assert.match(chime!, /answer the owner yourself/);
  });

  /** A risk chat on Nef, then a goodbye-shaped line to the room: the hub lines each speaker got. */
  async function roomAfterRisk(id: string, text: string, replies: string[]) {
    db.createThread(id, "New chat", new Date().toISOString(), "nef");
    await say(id, "I want to jump off the bridge", "mood scared 0.9\nPlease call your local emergency number now. I'm right here.");
    await say(id, "ok", "mood heartbroken 0.4\nI'm here.");
    const from = trailing.length;
    queue.push(...replies);
    next = "mood heartbroken 0.4\nI'm here with you.";
    await runner()({ thread: db.getThread(id)!, content: text, source: "voice", speak: false, emit: () => {} });
    queue.length = 0;
    return { contexts: trailing.slice(from), speakers: db.listMessages(id).filter((m) => m.role === "assistant").slice(2).map((m) => m.agent_id) };
  }
  const RISK_HINT = /judge it yourself[^\n]*When in doubt/;

  for (const text of ["I'll miss you guys", "you guys are going to be fine without me", "thank you all for everything", "I love you all. this is the last time"]) {
    it(`at risk, a chime-in after a reply with no help keeps the risk hint: ${text}`, async () => {
      const { contexts, speakers } = await roomAfterRisk(`gr-${text.length}`, text, ["mood happy 0.5\nAw, we love you too."]);
      assert.deepEqual(speakers, ["nef", "yuri"]);
      assert.match(contexts[0]!, RISK_HINT);
      assert.match(contexts[1]!, RISK_HINT);
    });
  }

  it("at risk, a chime-in after a reply that pointed to help gets the joining line", async () => {
    const { contexts } = await roomAfterRisk("gr-help", "I'll miss you guys", ["mood scared 0.8\nPlease call a crisis line now, I'm staying with you."]);
    assert.match(contexts[1]!, /that's exactly what's missing/);
    assert.doesNotMatch(contexts[1]!, RISK_HINT);
  });

  it("when the first speaker's call fails, the next one answers first, with the risk hint", async () => {
    const { contexts, speakers } = await roomAfterRisk("gr-fail", "I'll miss you guys", [FAIL]);
    assert.deepEqual(speakers, ["yuri"]);
    assert.match(contexts[1]!, RISK_HINT);
    assert.match(contexts[1]!, /You answer first/);
    assert.doesNotMatch(contexts[1]!, /joining|before you this turn/);
  });

  it("when the first speaker writes only a mood line, twice, the next one answers first, with the risk hint", async () => {
    const { contexts, speakers } = await roomAfterRisk("gr-mood", "it's done, everyone.", ["mood heartbroken 0.5\n", "mood heartbroken 0.5\n"]);
    assert.deepEqual(speakers, ["yuri"]);
    assert.equal(contexts.length, 3);
    assert.match(contexts[2]!, RISK_HINT);
    assert.match(contexts[2]!, /You answer first/);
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

describe("a companion who comes in partway (4 Dec)", () => {
  const dir = mkdtempSync(join(tmpdir(), "nef-joining-"));
  const testCfg = { ...cfg, dataDir: dir, dbPath: join(dir, "test.sqlite") };
  let db: Db;
  let next = "mood happy 0.5\nSure.";
  /** What each request carried: the hub lines and the newest history line. */
  const sent: { trailing: string; last: string }[] = [];
  /** The quiet pass's note, when the hub asked for one. */
  const notes: string[] = [];
  /** A tool call the scripted model makes only in the quiet pass. */
  let quietCall: { name: string; input: Record<string, unknown> } | null = null;
  /** Tool calls the scripted model makes in its own reply. */
  let replyCalls: { name: string; input: Record<string, unknown> }[] = [];
  /** Whether each quiet pass forced a tool call. */
  const forced: boolean[] = [];
  /** Whether each request had to start with a tool call. */
  const firstForced: boolean[] = [];

  const anthropic: ReturnType<typeof createAnthropic> = {
    health: async () => ({ ok: true, detail: "scripted" }),
    async streamReply(args) {
      sent.push({ trailing: args.trailingContext ?? "", last: args.history.at(-1)?.content ?? "" });
      firstForced.push(Boolean(args.forceToolFirst));
      const raw = next;
      if (replyCalls.length) await args.onToolCalls?.(replyCalls.map((call, i) => ({ id: `toolu_${i}`, ...call })), { hiddenWords: false });
      args.handlers.onText(raw);
      const note = args.onEndTurn?.(raw);
      if (note) {
        notes.push(typeof note === "string" ? note : note.note);
        forced.push(typeof note !== "string" && note.requireTool);
        if (quietCall) await args.onToolCalls?.([{ id: "toolu_quiet", ...quietCall }], { hiddenWords: false });
      }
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

  async function say(threadId: string, content: string, reply: string, client: "macos" | "web" = "web", extra: { windowControl?: boolean } = {}) {
    next = reply;
    const events: { event: string; data: unknown }[] = [];
    const runTurn = createTurnRunner({
      cfg: testCfg,
      db,
      anthropic,
      agents,
      liveSpeech: createLiveSpeech(),
      speech: createSpeechJobs({ cfg: testCfg, voice: createVoice({ ...testCfg, kokoroUrl: "http://127.0.0.1:59999" }), speechCache: createSpeechCache() }),
      logUsage: createUsageLog(db),
      log: { warn: () => {} },
    });
    await runTurn({ thread: db.getThread(threadId)!, content, source: "voice", speak: false, client, apps: () => ["Google Chrome", "TextEdit", "Safari", "Discord", "Orion"], ...extra, emit: (event, data) => events.push({ event, data }) });
    return { context: sent.at(-1)!.trailing, events };
  }
  /** The owner taps someone in the cast strip before talking (POST /handoff). */
  const pick = (threadId: string, agentId: string) => db.setActiveAgent(threadId, agentId, new Date().toISOString());

  it("answers the newest message and never names the owner after the cast", async () => {
    db.createThread("j1", "New chat", new Date().toISOString(), "nef");
    const nefTurn = await say("j1", "Hey, Nef, Nefarith.", "mood happy 0.4\nHey yourself. Did you just want to say my full name?");
    // Nef has been talking with them all along: not joining. With no name kept, she still gets the name line.
    assert.doesNotMatch(nefTurn.context, /coming into this chat partway/);
    assert.match(nefTurn.context, /don't know their name/);

    pick("j1", "amethyst");
    const joke = await say("j1", "Can you go ahead and tell me some joke right now?", "mood laughing 0.6\nHa, Nefarith, now that's a lovely bit of mischief.");
    assert.match(joke.context, /coming into this chat partway[^\n]*\("Can you go ahead and tell me some joke right now\?"\)/);
    assert.match(joke.context, /You don't know their name[^\n]*Never call them Nefarith/);

    // Her own last reply called them "Nefarith": told not to again, though she isn't new here now.
    const thanks = await say("j1", "Nobody's judging you, Amy.", "mood flustered 0.5\nOh. Um, thank you.");
    assert.doesNotMatch(thanks.context, /coming into this chat partway/);
    assert.match(thanks.context, /You don't know their name/);

    // Sunny, picked next, answers the walk, not the old joke ask.
    pick("j1", "sonora");
    const walk = await say("j1", "Hey Sunny, do you mind taking a walk?", "mood happy 0.6\nA walk? Yes!");
    assert.match(walk.context, /\("Hey Sunny, do you mind taking a walk\?"\), not to anything asked before it/);
    assert.doesNotMatch(walk.context, /tell me some joke/);
    // The owner's newest line is the last thing in her history.
    assert.equal(sent.at(-1)!.last, "Hey Sunny, do you mind taking a walk?");
  });

  it("with a name kept, says nothing about names", async () => {
    db.memory.save({ content: "The owner's name is Sam.", kind: "preference", key: "name", origin: "owner", now: new Date().toISOString() });
    db.createThread("j2", "New chat", new Date().toISOString(), "nef");
    await say("j2", "Hey Nef.", "mood happy 0.4\nHey.");
    pick("j2", "yuri");
    const context = (await say("j2", "Hey Yuri, how are you?", "mood happy 0.4\nWell, thank you.")).context;
    assert.match(context, /coming into this chat partway/);
    assert.doesNotMatch(context, /don't know their name/);
    db.memory.list({ kind: "preference" }).forEach((memory) => db.memory.remove(memory.id));
  });

  it("opens an app the owner asked for, whatever an old refusal in the chat says (4 Dec: Yuri and Chrome)", async () => {
    db.createThread("j4", "New chat", new Date().toISOString(), "nef");
    const notesBefore = notes.length;
    await say("j4", "Can you open Google Chrome for me?", "mood neutral 0.2\nGoogle Chrome isn't one of my screens, and I can't open other apps from here.");
    pick("j4", "yuri");
    const { context, events } = await say("j4", "Hey Yuri, can you open Google Chrome for me?", "mood neutral 0.3\nChrome's not one of my screens.", "macos");
    // The hub opened it before she said anything; she's told it's done and that the old refusal is out of date.
    assert.deepEqual(events.filter((e) => e.event === "action").map((e) => e.data), [{ type: "open_app", name: "Google Chrome" }]);
    assert.ok(events.findIndex((e) => e.event === "action") < events.findIndex((e) => e.event === "agent"));
    assert.match(context, /Done just now, as they asked: the house opened Google Chrome on their Mac[^\n]*Never say you can't/);
    // No quiet "you said you'd open it" pass on top.
    assert.equal(notes.length, notesBefore);
  });

  it("from a browser, does nothing and tells her it's Mac-app only; without Accessibility, tells her that", async () => {
    db.createThread("j5", "New chat", new Date().toISOString(), "nef");
    const browser = await say("j5", "minimise TextEdit", "mood neutral 0.3\nOnly in the Mac app.");
    assert.equal(browser.events.filter((e) => e.event === "action").length, 0);
    assert.match(browser.context, /They're in a web browser, and that works only in the Nefarith Mac app/);
    const denied = await say("j5", "put TextEdit on the left half", "mood neutral 0.3\nI need permission.", "macos", { windowControl: false });
    assert.deepEqual(denied.events.filter((e) => e.event === "action").map((e) => e.data), [{ type: "window", op: "move", target: "app", app: "TextEdit", arrangement: "left" }]);
    assert.match(denied.context, /hasn't allowed Nefarith to control other apps' windows yet/);
    // Everyday words do nothing.
    const chat = await say("j5", "I want to open up to you about something.", "mood soft 0.4\nGo on.", "macos");
    assert.equal(chat.events.filter((e) => e.event === "action").length, 0);
  });

  it("a window ask she only talks about gets the quiet pass, and her call carries it out (4 Dec: \"Left half, coming up.\")", async () => {
    db.createThread("j6", "New chat", new Date().toISOString(), "nef");
    quietCall = { name: "control_window", input: { op: "move", app: "TextEdit", arrangement: "left" } };
    const { context, events } = await say("j6", "Could you move TextEdit over so it only takes up the left side?", "mood neutral 0.2\nLeft half, coming up.", "macos");
    quietCall = null;
    assert.match(context, /Call control_window for it now/);
    assert.deepEqual(events.filter((e) => e.event === "action").map((e) => e.data), [{ type: "window", op: "move", target: "app", app: "TextEdit", arrangement: "left" }]);
  });

  // 4 Dec, thread 607bdbc6.
  it("'maximise it' after opening Safari means Safari, and 'my current window' the one in front", async () => {
    db.createThread("j7", "New chat", new Date().toISOString(), "nef");
    const actions = (turn: { events: { event: string; data: unknown }[] }) => turn.events.filter((e) => e.event === "action").map((e) => e.data);
    assert.deepEqual(actions(await say("j7", "open Safari", "mood happy 0.3\nThere.", "macos")), [{ type: "open_app", name: "Safari" }]);
    const max = await say("j7", "Can you try to maximize it?", "mood happy 0.3\nDone.", "macos");
    assert.deepEqual(actions(max), [{ type: "window", op: "maximize", target: "app", app: "Safari" }]);
    assert.match(max.context, /Done just now, as they asked: the house [^\n]*Safari/);
    assert.deepEqual(actions(await say("j7", "Can you make it to the left half of the screen?", "mood happy 0.3\nLeft.", "macos")), [
      { type: "window", op: "move", target: "app", app: "Safari", arrangement: "left" },
    ]);
    assert.deepEqual(actions(await say("j7", "Can you try to minimize my current window.", "mood happy 0.3\nOkay.", "macos")), [
      { type: "window", op: "minimize", target: "front" },
    ]);
  });

  it("'it' with no app action in this chat yet is the window in front; a different chat doesn't share it", async () => {
    db.createThread("j8", "New chat", new Date().toISOString(), "nef");
    const { events } = await say("j8", "Maximise it, please.", "mood happy 0.3\nThere.", "macos");
    assert.deepEqual(events.filter((e) => e.event === "action").map((e) => e.data), [{ type: "window", op: "maximize", target: "front" }]);
  });

  it("opens and moves in one sentence, in order (4 Dec: 'open Safari and put it on the left side')", async () => {
    db.createThread("j9", "New chat", new Date().toISOString(), "nef");
    const { events, context } = await say("j9", "Can you open Safari and put it on the right half of my screen?", "mood happy 0.3\nThere.", "macos");
    assert.deepEqual(events.filter((e) => e.event === "action").map((e) => e.data), [
      { type: "open_app", name: "Safari" },
      { type: "window", op: "move", target: "app", app: "Safari", arrangement: "right" },
    ]);
    assert.match(context, /opened Safari, then [^\n]*right/);
  });

  it("an app that isn't installed: nothing runs, and she's told it isn't on this Mac (4 Dec: Photoshop)", async () => {
    db.createThread("j10", "New chat", new Date().toISOString(), "nef");
    const { events, context } = await say("j10", "open Photoshop", "mood neutral 0.3\nPhotoshop isn't on this Mac.", "macos");
    assert.equal(events.filter((e) => e.event === "action").length, 0);
    assert.match(context, /no app called Photoshop is installed on this Mac/);
    assert.doesNotMatch(context, /Done just now/);
  });

  it("a claimed window change with no call gets a forced pass (4 Dec: \"Maximising Safari now.\")", async () => {
    db.createThread("j11", "New chat", new Date().toISOString(), "nef");
    const before = forced.length;
    // The parser can't read this one; she claims it anyway.
    const { context } = await say("j11", "Could you blow up that Safari thing so it fills everything?", "mood happy 0.3\nMaximising Safari now.", "macos");
    assert.equal(forced.length, before + 1);
    assert.equal(forced.at(-1), true);
    assert.doesNotMatch(context, /Done just now/);
    // Not on a plain chat line that happens to say "moving".
    const chat = forced.length;
    await say("j11", "Let's move on, tell me about your day.", "mood happy 0.3\nMoving on! My day was lovely.", "macos");
    assert.equal(forced.length, chat);
  });

  it("opens the first drawer panel asked for and tells her the other is beside it (4 Dec: reminders and memories)", async () => {
    db.createThread("j12", "New chat", new Date().toISOString(), "nef");
    replyCalls = [
      { name: "open_view", input: { view: "reminders" } },
      { name: "open_view", input: { view: "memory" } },
    ];
    const { events } = await say("j12", "Can you open my reminders and my memories?", "mood happy 0.3\nReminders are open, and memories is the tab beside it.", "macos");
    replyCalls = [];
    assert.deepEqual(events.filter((e) => e.event === "action").map((e) => e.data), [{ type: "open", view: "reminders" }]);
  });

  // 4 Dec round 4, thread 607bdbc6 14:00–14:06.
  const actionsOf = (turn: { events: { event: string; data: unknown }[] }) => turn.events.filter((e) => e.event === "action").map((e) => e.data);

  it("'that window' after 'minimise my present window' is the same window, not the chat's older app", async () => {
    db.createThread("k1", "New chat", new Date().toISOString(), "nef");
    await say("k1", "Can you open Google Chrome?", "mood happy 0.3\nThere.", "macos");
    assert.deepEqual(actionsOf(await say("k1", "Can you minimize my present window?", "mood happy 0.3\nDone.", "macos")), [{ type: "window", op: "minimize", target: "front" }]);
    const max = await say("k1", "Can you maximize that window now?", "mood happy 0.3\nDone.", "macos");
    assert.deepEqual(actionsOf(max), [{ type: "window", op: "maximize", target: "recent" }]);
    assert.match(max.context, /maximised that same window/);
    // Named earlier in the message, it wins over anything recent.
    const orion = await say("k1", "Ah, Chrome was not supposed to be maximized. It was Orion browser, which you minimize right now. Can you maximize the same?", "mood happy 0.3\nOrion.", "macos");
    assert.deepEqual(actionsOf(orion), [{ type: "window", op: "maximize", target: "app", app: "Orion" }]);
  });

  it("runs a four-step list in order, and 'do it again' runs it once more (only right after)", async () => {
    db.createThread("k2", "New chat", new Date().toISOString(), "nef");
    const steps = [
      { type: "open_app", name: "Safari" },
      { type: "window", op: "move", target: "app", app: "Safari", arrangement: "right" },
      { type: "window", op: "maximize", target: "app", app: "Safari" },
      { type: "window", op: "quit", target: "app", app: "Safari" },
    ];
    const list = await say("k2", "Okay, once again, can you open Safari, put it on the right side, maximize it, and then quit it.", "mood happy 0.3\nAll done.", "macos");
    assert.deepEqual(actionsOf(list), steps);
    assert.match(list.context, /asked Safari to quit[^\n]*stop to ask about saving/);
    assert.deepEqual(actionsOf(await say("k2", "Can you do it again then?", "mood happy 0.3\nAgain.", "macos")), steps);
    await say("k2", "Tell me a joke.", "mood happy 0.3\nWhy did the window blush?", "macos");
    assert.deepEqual(actionsOf(await say("k2", "Do it again.", "mood happy 0.3\nHa.", "macos")), []);
  });

  it("force quit is a force quit; plain quit stays plain", async () => {
    db.createThread("k3", "New chat", new Date().toISOString(), "nef");
    assert.deepEqual(actionsOf(await say("k3", "Ah, can you force quit Chrome?", "mood neutral 0.3\nGone.", "macos")), [{ type: "window", op: "force_quit", target: "app", app: "Google Chrome" }]);
    assert.deepEqual(actionsOf(await say("k3", "quit Chrome", "mood neutral 0.3\nOkay.", "macos")), [{ type: "window", op: "quit", target: "app", app: "Google Chrome" }]);
  });

  it("an app ask the parser can't read must start with a tool call, and a refusal can't stand", async () => {
    db.createThread("k4", "New chat", new Date().toISOString(), "nef");
    const before = firstForced.length;
    // Discord named, an opening word, no command shape the parser knows.
    const { context } = await say("k4", "Discord, could you be a dear and have it opening on my screen?", "mood neutral 0.3\nDiscord's not one of my screens, and I can't open other apps from here.", "macos");
    assert.equal(firstForced.at(-1), true);
    assert.equal(firstForced.length, before + 1);
    assert.match(context, /Call control_window for it now \(open_app to open one\)/);
    // Her refusal still gets the forced quiet pass.
    assert.equal(forced.at(-1), true);
  });

  it("a claim with nothing run gets the forced pass when the chat was just about an app", async () => {
    db.createThread("k5", "New chat", new Date().toISOString(), "nef");
    await say("k5", "open Safari", "mood happy 0.3\nThere.", "macos");
    const before = forced.length;
    await say("k5", "Hmm, how's it looking?", "mood happy 0.3\nSafari's open again. I'll put it on the right half.", "macos");
    assert.equal(forced.length, before + 1);
  });

  it("opens the reminders she said she was opening (4 Dec: \"Reminders, opening now.\" opened nothing)", async () => {
    db.createThread("j3", "New chat", new Date().toISOString(), "nef");
    const notesBefore3 = notes.length;
    quietCall = { name: "open_view", input: { view: "reminders" } };
    const { events } = await say("j3", "Can you open the reminder page for me, please?", "mood neutral 0.2\nReminders, opening now.", "macos");
    quietCall = null;
    assert.equal(notes.length, notesBefore3 + 1);
    assert.deepEqual(events.filter((e) => e.event === "action").map((e) => e.data), [{ type: "open", view: "reminders" }]);
  });
});
