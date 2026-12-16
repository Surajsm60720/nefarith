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
import { createMacResults, type MacResult } from "./mac-results.ts";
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
    assert.deepEqual(castFor("みんなはどう思う？", "nef"), ["nef", "yuri", "capella", "amethyst", "sonora"]);
    assert.deepEqual(castFor("みんなが言ってた", "nef"), []);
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
    // The reply pill's "Thinking…" goes out with the owner's message, before she comes on.
    assert.equal(seen[1], "status");
    assert.equal(seen[2], "agent");
    assert.equal(seen.at(-1), "done");
    // A quick reply: "Thinking…" and nothing more.
    assert.equal(seen.filter((event) => event === "status").length, 1);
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
  /** The tools each request offered, and what her tool calls got back. */
  const offered: string[][] = [];
  const toolResults: string[] = [];
  /** What the scripted Mac answers for each action it's sent (none: it never answers). */
  let macAnswer: ((action: Record<string, unknown>) => { status: MacResult["status"]; detail?: string } | null) | null = null;

  const anthropic: ReturnType<typeof createAnthropic> = {
    health: async () => ({ ok: true, detail: "scripted" }),
    async streamReply(args) {
      sent.push({ trailing: args.trailingContext ?? "", last: args.history.at(-1)?.content ?? "" });
      firstForced.push(Boolean(args.forceToolFirst));
      offered.push((args.tools ?? []).map((tool) => tool.name));
      const raw = next;
      if (replyCalls.length) {
        const round = await args.onToolCalls?.(replyCalls.map((call, i) => ({ id: `toolu_${i}`, ...call })), { hiddenWords: false });
        toolResults.push(...(round?.results ?? []).map((result) => result.content));
      }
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

  async function say(threadId: string, content: string, reply: string, client: "macos" | "web" = "web", extra: { windowControl?: boolean; reportsResults?: boolean } = {}) {
    next = reply;
    const events: { event: string; data: unknown }[] = [];
    const results = createMacResults(80);
    const runTurn = createTurnRunner({
      cfg: testCfg,
      db,
      anthropic,
      agents,
      liveSpeech: createLiveSpeech(),
      speech: createSpeechJobs({ cfg: testCfg, voice: createVoice({ ...testCfg, kokoroUrl: "http://127.0.0.1:59999" }), speechCache: createSpeechCache() }),
      logUsage: createUsageLog(db),
      log: { warn: () => {} },
      macResults: results,
    });
    const emit = (event: string, data: unknown) => {
      events.push({ event, data });
      // The scripted Mac: answers each action it's sent, a moment later.
      const action = data as Record<string, unknown>;
      const answer = event === "action" && typeof action.id === "string" ? macAnswer?.(action) : null;
      if (answer) setTimeout(() => results.report({ id: action.id as string, ...answer }), 5);
    };
    await runTurn({ thread: db.getThread(threadId)!, content, source: "voice", speak: false, client, apps: () => ["Google Chrome", "TextEdit", "Safari", "Discord", "Orion", "Notes", "Calculator"], ...extra, emit });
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

  it("says what she's doing in order: user, Thinking…, each tool's words, then done (15 Dec)", async () => {
    db.createThread("st1", "New chat", new Date().toISOString(), "nef");
    replyCalls = [
      { name: "add_note", input: { title: "Groceries", body: "milk" } },
      { name: "made_up_tool", input: {} },
    ];
    const { events } = await say("st1", "Write down milk for me.", "mood happy 0.3\nWritten down.");
    replyCalls = [];
    const order = events.map((e) => e.event).filter((event) => ["user", "status", "done", "error"].includes(event));
    assert.deepEqual(order, ["user", "status", "status", "status", "done"]);
    const statuses = events.filter((e) => e.event === "status").map((e) => e.data);
    assert.deepEqual(statuses, [
      { agentId: "nef", threadId: "st1", step: 1, label: "Thinking…", labelJa: "考えてる…" },
      { agentId: "nef", threadId: "st1", step: 2, label: "Writing it down…", labelJa: "メモしてる…", tool: "add_note" },
      { agentId: "nef", threadId: "st1", step: 3, label: "Working on it…", labelJa: "やってる…", tool: "made_up_tool" },
    ]);
    // Never a tool's id in the words.
    for (const status of statuses as { label: string }[]) assert.doesNotMatch(status.label, /_/);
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
    assert.match(context, /Call control_window for it now \(open_app to open one, arrange_windows to tile several\)/);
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

  // 5 Dec: she said things were done the Mac never did, and promised what nothing would do.
  describe("what the Mac really did", () => {
    const strip = (data: unknown) => {
      const { id: _id, ...rest } = data as Record<string, unknown>;
      return rest;
    };
    it("waits for the Mac and tells her what didn't happen", async () => {
      db.createThread("m1", "New chat", new Date().toISOString(), "nef");
      macAnswer = (action) => (action.type === "open_app" ? { status: "done" } : { status: "not_found", detail: "TextEdit has no window" });
      const { events, context } = await say("m1", "open TextEdit and put it on the right half", "mood neutral 0.3\nOpened, but no window to move.", "macos", { reportsResults: true });
      macAnswer = null;
      const actions = events.filter((e) => e.event === "action").map((e) => e.data as Record<string, unknown>);
      assert.ok(actions.every((action) => typeof action.id === "string"));
      assert.deepEqual(actions.map(strip), [{ type: "open_app", name: "TextEdit" }, { type: "window", op: "move", target: "app", app: "TextEdit", arrangement: "right" }]);
      assert.match(context, /Done just now, as they asked: the house opened TextEdit on their Mac/);
      assert.match(context, /It did NOT work on their Mac: moved TextEdit's window to the right half of the screen: nothing to act on[^\n]*TextEdit has no window/);
    });
    it("reads a sound or music command, waits for the Mac, and tells her what's playing", async () => {
      db.createThread("ms1", "New chat", new Date().toISOString(), "nef");
      macAnswer = (action) => (action.type === "system" && action.op === "now_playing" ? { status: "done", detail: "Spotify: “Blue” by Joni Mitchell, playing" } : { status: "done", detail: "now 40%" });
      const { events, context } = await say("ms1", "what's playing? and turn it down a bit", "mood happy 0.3\nJoni, and quieter now.", "macos", { reportsResults: true });
      macAnswer = null;
      const actions = events.filter((e) => e.event === "action").map((e) => e.data as Record<string, unknown>);
      assert.ok(actions.every((action) => typeof action.id === "string"));
      assert.deepEqual(actions.map(strip), [{ type: "system", op: "now_playing" }, { type: "system", op: "volume_down" }]);
      assert.match(context, /checked what's playing \(Spotify: “Blue” by Joni Mitchell, playing\), then turned the volume down \(now 40%\)/);
    });
    // 10 Dec, hands-free with Nef: the owner's own words, which got "I can't play media from here" and no call.
    it("sends the 10 Dec music asks to the Mac itself, and says nothing playing plainly", async () => {
      db.createThread("ms10", "New chat", new Date().toISOString(), "nef");
      macAnswer = (action) => (action.type === "system" && action.op === "now_playing" ? { status: "done", detail: "nothing is playing in Music or Spotify (neither is open)" } : { status: "not_found", detail: "nothing is playing or paused in Music or Spotify" });
      try {
        const song = await say("ms10", "Nef, uh, do you know which song is playing right now?", "mood neutral 0.3\nNothing's playing.", "macos", { reportsResults: true });
        assert.deepEqual(song.events.filter((e) => e.event === "action").map((e) => strip(e.data)), [{ type: "system", op: "now_playing" }]);
        assert.match(song.context, /checked what's playing \(nothing is playing in Music or Spotify/);
        assert.match(song.context, /if nothing is playing, say nothing is playing[^\n]*don't talk about the screen/);
        const last = await say("ms10", "Anyways, can you try playing the last media that was playing? Like, can you try to do so.", "mood neutral 0.3\nNothing to resume.", "macos", { reportsResults: true });
        assert.deepEqual(last.events.filter((e) => e.event === "action").map((e) => strip(e.data)), [{ type: "system", op: "play" }]);
        assert.match(last.context, /It did NOT work on their Mac: pressed play: nothing is playing or paused in Music or Spotify/);
        const quoted = await say("ms10", "I asked, \"Could you play the music or pause the music?\"", "mood neutral 0.3\nTried.", "macos", { reportsResults: true });
        assert.deepEqual(quoted.events.filter((e) => e.event === "action").map((e) => strip(e.data)), [{ type: "system", op: "play" }]);
      } finally {
        macAnswer = null;
      }
    });
    it("a music ask the hub can't read starts with her tool, and she's told it works", async () => {
      db.createThread("ms11", "New chat", new Date().toISOString(), "nef");
      const before = firstForced.length;
      const { events, context } = await say("ms11", "could you maybe get some music going on Spotify for me?", "mood neutral 0.3\nOn it.", "macos");
      assert.equal(events.filter((e) => e.event === "action").length, 0, "no plain command");
      assert.equal(firstForced.length, before + 1);
      assert.equal(firstForced.at(-1), true);
      assert.match(context, /control_system does it[^\n]*Never say you can't, that no connector covers it/);
    });
    it("answers \"do I have my AirPods on?\" from the Mac's last word, and leaves chat alone", async () => {
      const { audioOutputs } = await import("./system-controls.ts");
      audioOutputs.set({ name: "AirPods Pro", kind: "airpods", headphones: true });
      audioOutputs.take();
      db.createThread("ms12", "New chat", new Date().toISOString(), "nef");
      const asked = await say("ms12", "Do you recognize that I have my earphones on, like my AirPods?", "mood happy 0.3\nYep, AirPods.", "macos");
      assert.match(asked.context, /They're asking about their Mac's sound output\. From the hub: their Mac's sound goes to AirPods Pro \(headphones\)/);
      const chat = await say("ms12", "thanks", "mood happy 0.3\nAnytime.", "macos");
      assert.doesNotMatch(chat.context, /sound output/);
    });
    it("a sound command that didn't work says why", async () => {
      db.createThread("ms2", "New chat", new Date().toISOString(), "nef");
      macAnswer = () => ({ status: "unsupported", detail: "make a shortcut named “Nefarith Focus On” in Shortcuts first" });
      const { context } = await say("ms2", "turn on do not disturb", "mood neutral 0.3\nNot yet.", "macos", { reportsResults: true });
      macAnswer = null;
      assert.match(context, /It did NOT work on their Mac: turned on Do Not Disturb: make a shortcut named “Nefarith Focus On”/);
    });
    it("reads a bare \"next one\" only while the Mac says music is playing", async () => {
      const { musicState } = await import("./system-controls.ts");
      db.createThread("ms5", "New chat", new Date().toISOString(), "nef");
      const quiet = await say("ms5", "next one please", "mood neutral 0.3\nSure.", "macos");
      assert.equal(quiet.events.filter((e) => e.event === "action").length, 0);
      musicState.set(true);
      try {
        db.createThread("ms6", "New chat", new Date().toISOString(), "nef");
        const playing = await say("ms6", "next one please", "mood happy 0.3\nSkipped.", "macos");
        assert.deepEqual(playing.events.filter((e) => e.event === "action").map((e) => e.data), [{ type: "system", op: "next" }]);
      } finally {
        musicState.set(false);
      }
    });
    it("from a browser a sound command isn't sent, and she says it's on the Mac", async () => {
      db.createThread("ms3", "New chat", new Date().toISOString(), "nef");
      const { events, context } = await say("ms3", "pause the music", "mood neutral 0.3\nThat's on the Mac.", "web");
      assert.equal(events.filter((e) => e.event === "action").length, 0);
      assert.match(context, /works only in the Nefarith Mac app/);
    });
    it("with \"Sound, screen and music\" off nothing is read, and she says where to turn it on", async () => {
      db.createThread("ms4", "New chat", new Date().toISOString(), "nef");
      db.settings.apply({ systemControls: "off" });
      try {
        const { events, context } = await say("ms4", "volume to 30", "mood neutral 0.3\nIt's off.", "macos");
        assert.equal(events.filter((e) => e.event === "action").length, 0);
        assert.match(context, /Sound, screen and music/);
      } finally {
        db.settings.apply({ systemControls: null });
      }
    });
    it("a partly done arrange is said as partly done, not as a failure", async () => {
      db.createThread("m1b", "New chat", new Date().toISOString(), "nef");
      macAnswer = () => ({ status: "partial", detail: "Notes: placed, but it can't shrink to fit its space, so it overlaps a neighbour" });
      const { context } = await say("m1b", "Arrange TextEdit and Notes side by side", "mood neutral 0.3\nThere.", "macos", { reportsResults: true });
      macAnswer = null;
      assert.match(context, /Partly done on their Mac: arranged TextEdit and Notes side by side \(Notes: placed, but/);
      assert.doesNotMatch(context, /did NOT work/);
    });
    it("says so when the Mac doesn't answer in time", async () => {
      db.createThread("m2", "New chat", new Date().toISOString(), "nef");
      const { context } = await say("m2", "quit Safari", "mood neutral 0.3\nAsked.", "macos", { reportsResults: true });
      assert.match(context, /The Mac hasn't confirmed these yet: asked Safari to quit/);
      assert.doesNotMatch(context, /Done just now/);
    });
    it("her own call waits too, and a failure comes back to her as not done", async () => {
      db.createThread("m3", "New chat", new Date().toISOString(), "nef");
      macAnswer = () => ({ status: "partial", detail: "Notes: no window" });
      replyCalls = [{ name: "arrange_windows", input: { apps: ["TextEdit", "Notes"], layout: "columns" } }];
      const before = toolResults.length;
      await say("m3", "Can you tidy up my screen so TextEdit and Notes are both visible?", "mood neutral 0.3\nOnly TextEdit moved.", "macos", { reportsResults: true });
      replyCalls = [];
      macAnswer = null;
      assert.match(toolResults[before]!, /^Partly done on their Mac: arranged TextEdit and Notes side by side: Notes: no window\. Say plainly what worked/);
    });
    it("her call with no answer yet is asked for, not called a failure (an arrange may land seconds later)", async () => {
      db.createThread("m3b", "New chat", new Date().toISOString(), "nef");
      macAnswer = null;
      replyCalls = [{ name: "arrange_windows", input: { apps: ["TextEdit", "Notes"], layout: "columns" } }];
      const before = toolResults.length;
      await say("m3b", "Can you tidy up my screen so TextEdit and Notes are both visible?", "mood neutral 0.3\nAsked.", "macos", { reportsResults: true });
      replyCalls = [];
      assert.match(toolResults[before]!, /^Asked their Mac for it, but it hasn't confirmed yet: arranged TextEdit and Notes side by side\. Say you've asked for it/);
      assert.doesNotMatch(toolResults[before]!, /Not done/);
    });
    it("opens three, arranges them, and takes a layout from her own offer", async () => {
      db.createThread("m4", "New chat", new Date().toISOString(), "nef");
      const first = await say("m4", "can you open TextEdit, Notes and Calculator for me please and arrange them such that i can see them all in a single workspace??", "mood happy 0.3\nThere.", "macos");
      assert.deepEqual(first.events.filter((e) => e.event === "action").map((e) => e.data), [
        { type: "open_app", name: "TextEdit" },
        { type: "open_app", name: "Notes" },
        { type: "open_app", name: "Calculator" },
        { type: "arrange", apps: ["TextEdit", "Notes", "Calculator"] },
      ]);
      await say("m4", "Hmm, what do you think?", "mood happy 0.3\nSide by side, or one on the left and two stacked on the right?", "macos");
      const latter = await say("m4", "the latter option", "mood happy 0.3\nDone.", "macos");
      assert.deepEqual(latter.events.filter((e) => e.event === "action").map((e) => e.data), [{ type: "arrange", apps: ["TextEdit", "Notes", "Calculator"], layout: "main_left" }]);
      assert.match(latter.context, /arranged TextEdit, Notes and Calculator TextEdit on the left half and Notes and Calculator stacked on the right/);
    });
    it("a promise with nothing queued gets the forced pass", async () => {
      db.createThread("m5", "New chat", new Date().toISOString(), "nef");
      await say("m5", "open Safari and Notes", "mood happy 0.3\nThere.", "macos");
      const before = forced.length;
      await say("m5", "Hmm, they look messy.", "mood happy 0.3\nI'll set that up now: Safari on the left, Notes stacked on the right.", "macos");
      assert.equal(forced.length, before + 1);
      assert.equal(forced.at(-1), true);
    });
    it("options described for a question aren't a claim (5 Dec: the forced pass arranged the wrong apps)", async () => {
      db.createThread("m7", "New chat", new Date().toISOString(), "nef");
      await say("m7", "open TextEdit, Notes and Calculator", "mood happy 0.3\nThere.", "macos");
      const before = forced.length;
      await say("m7", "What layouts could you do for these three? Give me two options.", "mood happy 0.3\nOne: TextEdit on the left half, Notes and Calculator stacked on the right. Two: all three side by side.", "macos");
      assert.equal(forced.length, before);
      // A promise still counts, question or not.
      await say("m7", "Which one would you pick?", "mood happy 0.3\nThe first. I'll set that up now.", "macos");
      assert.equal(forced.length, before + 1);
    });
    it("with app control off: no Mac tools, nothing run, and she says where to turn it on", async () => {
      db.settings.apply({ bridges: "off" });
      try {
        db.createThread("m6", "New chat", new Date().toISOString(), "nef");
        const { events, context } = await say("m6", "open TextEdit", "mood neutral 0.3\nThat's off.", "macos");
        assert.equal(events.filter((e) => e.event === "action").length, 0);
        assert.match(context, /turned off[^\n]*Settings › Permissions, "Let her control apps and windows"/);
        assert.ok(!offered.at(-1)!.some((name) => ["open_app", "control_window", "arrange_windows"].includes(name)));
        assert.ok(offered.at(-1)!.includes("open_view"));
      } finally {
        db.settings.apply({ bridges: null });
      }
      const back = await say("m6", "open TextEdit", "mood neutral 0.3\nThere.", "macos");
      assert.deepEqual(back.events.filter((e) => e.event === "action").map((e) => e.data), [{ type: "open_app", name: "TextEdit" }]);
    });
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

describe("her live speech when a turn throws", () => {
  const dir = mkdtempSync(join(tmpdir(), "nef-live-throw-"));
  const testCfg = { ...cfg, dataDir: dir, dbPath: join(dir, "test.sqlite") };
  let db: Db;
  beforeAll(() => {
    db = openDb(testCfg);
  });
  afterAll(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("is still ended, so a client waiting on the next clip hears the end, not a long wait", async () => {
    const anthropic = {
      health: async () => ({ ok: true, detail: "scripted" }),
      async streamReply(args: Parameters<ReturnType<typeof createAnthropic>["streamReply"]>[0]) {
        args.handlers.onText("mood happy 0.4\nFirst she says this much, out loud and in full. ");
        throw new Error("the hub broke mid-turn");
      },
    } as unknown as ReturnType<typeof createAnthropic>;
    const liveSpeech = createLiveSpeech();
    const started: string[] = [];
    const start = liveSpeech.start.bind(liveSpeech);
    liveSpeech.start = (id, ...rest) => (started.push(id), start(id, ...rest));
    const runTurn = createTurnRunner({
      cfg: testCfg,
      db,
      anthropic,
      agents,
      liveSpeech,
      speech: createSpeechJobs({ cfg: testCfg, voice: createVoice({ ...testCfg, kokoroUrl: "http://127.0.0.1:59999" }), speechCache: createSpeechCache() }),
      logUsage: createUsageLog(db),
      log: { warn: () => {} },
    });
    db.createThread("lt1", "New chat", new Date().toISOString(), "nef");
    // The page's own handler throws on her first sentence: nothing in the turn catches that.
    const emit = (event: string) => {
      if (event === "sentence") throw new Error("the page went away");
    };
    await runTurn({ thread: db.getThread("lt1")!, content: "Hey Nef.", source: "voice", speak: true, client: "web", emit }).catch(() => {});
    assert.ok(started.length >= 1, "she started speaking");
    for (const id of started) assert.equal(liveSpeech.status(id)?.done, true, `speech ${id} ended`);
  });
});
