import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, it } from "vitest";
import { loadAgents } from "./agents.ts";
import type { createAnthropic } from "./anthropic.ts";
import { loadConfig } from "./config.ts";
import { openDb, type Db } from "./db.ts";
import { createLiveSpeech } from "./live-speech.ts";
import { askedByName, DAILY_SPEND_USD, invitedBy, MAX_REPLIES, pickSpeakers, tableNote, UNPRICED_REPLY_USD } from "./roundtable.ts";
import { createTurnRunner } from "./run-turn.ts";
import { parseReply } from "./sentences.ts";
import { createSpeechCache } from "./speech-cache.ts";
import { createSpeechJobs } from "./speech-job.ts";
import { createUsageLog } from "./usage.ts";
import { createVoice } from "./voice.ts";

/** Always the same draw, so a test reads the scores alone. */
const fixed = (value: number) => () => value;
const owner = (content: string) => ({ role: "user" as const, agent_id: null, content });
const said = (agent_id: string, content: string) => ({ role: "assistant" as const, agent_id, content });

describe("pickSpeakers", () => {
  it("lets the companions the owner names answer, in the order named", () => {
    const pick = pickSpeakers({ content: "Yuri and Ellie, what do you think?", onStage: "nef", history: [], spentUsd: 0 });
    assert.deepEqual(pick.speakers, ["yuri", "capella"]);
    assert.equal(pick.why, "named");
  });

  it("caps named companions at three", () => {
    const pick = pickSpeakers({ content: "Nef, Yuri, Ellie and Amy, ready?", onStage: "nef", history: [], spentUsd: 0 });
    assert.equal(pick.speakers.length, MAX_REPLIES);
  });

  it("brings in the whole table when everyone is asked, in an order that isn't fixed", () => {
    const one = pickSpeakers({ content: "what do you all think?", onStage: "nef", history: [], spentUsd: 0, random: fixed(0.1) });
    assert.equal(one.why, "everyone");
    assert.equal(one.speakers.length, 5);
    // The draw breaks ties: a different draw, a different order.
    let n = 0;
    const draws = [0.9, 0.1, 0.5, 0.3, 0.7, 0.2];
    const two = pickSpeakers({ content: "what do you all think?", onStage: "nef", history: [owner("hi"), said("nef", "Hey.")], spentUsd: 0, random: () => draws[n++ % draws.length]! });
    assert.notDeepEqual(one.speakers, two.speakers);
    assert.equal(new Set(two.speakers).size, 5);
  });

  it("starts with whoever's lane it is, and lets others in it add to it", () => {
    const pick = pickSpeakers({ content: "I need to clean the flat and sort my files this weekend", onStage: "nef", history: [owner("hi"), said("nef", "Hey.")], spentUsd: 0, random: fixed(0) });
    assert.equal(pick.speakers[0], "capella");
    // "weekend" is Sunny's too.
    assert.ok(pick.speakers.includes("sonora"));
    assert.ok(pick.speakers.length <= MAX_REPLIES);
  });

  it("gives a worry to Yuri first", () => {
    const pick = pickSpeakers({ content: "I'm really anxious about tomorrow", onStage: "sonora", history: [owner("hi"), said("sonora", "Heyy!")], spentUsd: 0, random: fixed(0.99) });
    assert.equal(pick.speakers[0], "yuri");
  });

  it("lets the seat the owner tapped answer first", () => {
    // Nef spoke last; the owner then tapped Amy's seat.
    const pick = pickSpeakers({ content: "so what now", onStage: "amethyst", history: [owner("hi"), said("nef", "Hey.")], spentUsd: 0, random: fixed(0.99) });
    assert.equal(pick.speakers[0], "amethyst");
  });

  it("lets the companion someone just asked by name answer first", () => {
    const history = [owner("should I take the job?"), said("nef", "Take it. Yuri, what do you think?")];
    const pick = pickSpeakers({ content: "go on", onStage: "nef", history, spentUsd: 0, random: fixed(0.99) });
    assert.equal(pick.speakers[0], "yuri");
  });

  it("sends a short reaction back to whoever just spoke, alone", () => {
    const history = [owner("tell me a joke"), said("nef", "No."), said("sonora", "A penguin walks into a bar…")];
    const pick = pickSpeakers({ content: "hahaha", onStage: "sonora", history, spentUsd: 0 });
    assert.deepEqual(pick.speakers, ["sonora"]);
    assert.equal(pick.why, "reaction");
  });

  it("gives an open remark one voice or two, never more without a reason", () => {
    const history = [owner("hi"), said("nef", "Hey.")];
    const quietDraw = pickSpeakers({ content: "the sky was pretty tonight", onStage: "nef", history, spentUsd: 0, random: fixed(0.95) });
    assert.equal(quietDraw.speakers.length, 1);
    const second = pickSpeakers({ content: "the sky was pretty tonight", onStage: "nef", history, spentUsd: 0, random: fixed(0.1) });
    assert.equal(second.speakers.length, 2);
    // Nef just spoke: someone else leads.
    assert.notEqual(second.speakers[0], "nef");
  });

  it("asks everyone when the named one is asked what everyone thinks, her first", () => {
    const pick = pickSpeakers({ content: "Yuri, what does everyone think?", onStage: "nef", history: [], spentUsd: 0, random: fixed(0.5) });
    assert.equal(pick.why, "everyone");
    assert.equal(pick.speakers[0], "yuri");
    assert.equal(pick.speakers.length, 5);
  });

  it("lets the one whose question waits hear the answer first, and a plain yes is hers alone", () => {
    const history = [owner("I love ramen"), said("sonora", "Want me to remember that?")];
    const yes = pickSpeakers({ content: "yes please", onStage: "sonora", history, spentUsd: 0, waitingOn: "sonora" });
    assert.deepEqual(yes.speakers, ["sonora"]);
    assert.equal(yes.why, "waiting");
    const more = pickSpeakers({ content: "Yuri, should I?", onStage: "sonora", history, spentUsd: 0, waitingOn: "sonora" });
    assert.deepEqual(more.speakers, ["sonora", "yuri"]);
  });

  it("gives a hard moment one voice", () => {
    const pick = pickSpeakers({ content: "what do you all think?", onStage: "nef", history: [], spentUsd: 0, calm: false });
    assert.equal(pick.speakers.length, 1);
    assert.equal(pick.cap, 1);
    assert.equal(pick.quiet, false);
  });

  it("goes down to one answer once the table has spent its day", () => {
    const pick = pickSpeakers({ content: "what do you all think?", onStage: "nef", history: [], spentUsd: DAILY_SPEND_USD });
    assert.equal(pick.speakers.length, 1);
    assert.equal(pick.cap, 1);
    assert.equal(pick.quiet, true);
  });
});

describe("invitedBy", () => {
  it("brings in a companion asked something by name", () => {
    assert.equal(invitedBy("I'd go. Ellie, can you make the list?", "nef", ["nef"]), "capella");
  });
  it("ignores a mention that asks nothing, herself, and anyone already in the round", () => {
    assert.equal(invitedBy("Ellie would love that.", "nef", ["nef"]), null);
    assert.equal(invitedBy("Yuri, are you sure?", "nef", ["nef", "yuri"]), null);
  });
  it("needs the question put to her, not just her name in one", () => {
    assert.equal(invitedBy("Did Yuri tell you about it?", "nef", ["nef"]), null);
    assert.equal(invitedBy("Should we ask Amy? I would.", "nef", ["nef"]), null);
    assert.equal(invitedBy("Sounds fun. What do you think, Ellie?", "nef", ["nef"]), "capella");
    assert.deepEqual(askedByName("Yuri what's your take?"), ["yuri"]);
  });
});

describe("tableNote", () => {
  it("tells the first who's here and keeps it short", () => {
    const note = tableNote({ self: "Nef", others: ["Yuri", "Ellie", "Amy", "Sunny"], order: ["Nef", "Yuri"], index: 0, canInvite: true });
    assert.match(note, /roundtable/);
    assert.match(note, /You answer first/);
    assert.match(note, /Yuri may come in after you/);
    assert.match(note, /ask her by name/);
  });
  it("tells a later voice who just spoke, and not to call on anyone when the round is full", () => {
    const note = tableNote({ self: "Yuri", others: ["Nef", "Ellie", "Amy", "Sunny"], order: ["Nef", "Yuri", "Amy"], index: 1, previous: "Nef", canInvite: false });
    assert.match(note, /Nef just spoke/);
    assert.match(note, /Don't ask any of the others/);
  });
});

describe("a turn at the roundtable", () => {
  const cfg = loadConfig();
  const agents = loadAgents(cfg.root);
  const dir = mkdtempSync(join(tmpdir(), "nef-roundtable-"));
  const testCfg = { ...cfg, dataDir: dir, dbPath: join(dir, "test.sqlite") };
  let db: Db;
  /** Replies in order; each request's trailing context and whether it asked for full thinking. */
  const replies: string[] = [];
  const calls: { context: string; full: boolean; speaker: string }[] = [];

  const anthropic: ReturnType<typeof createAnthropic> = {
    health: async () => ({ ok: true, detail: "scripted" }),
    async streamReply(args) {
      calls.push({ context: args.trailingContext ?? "", full: Boolean(args.fullThinking), speaker: args.speaker?.id ?? "" });
      const raw = replies.shift() ?? "mood happy 0.5\nSure.";
      args.handlers.onText(raw);
      const parsed = parseReply(raw);
      args.handlers.onDone({
        text: raw,
        emotion: parsed.emotion,
        model: "claude-haiku-5-5",
        sentences: parsed.sentences,
        latencyMs: 1,
        ttftMs: 1,
        inputTokens: 1000,
        outputTokens: 100,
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

  const run = (threadId: string, content: string, events: { event: string; data: unknown }[] = [], now?: () => Date) =>
    createTurnRunner({
      cfg: testCfg,
      db,
      anthropic,
      agents,
      liveSpeech: createLiveSpeech(),
      speech: createSpeechJobs({ cfg: testCfg, voice: createVoice({ ...testCfg, kokoroUrl: "http://127.0.0.1:59999" }), speechCache: createSpeechCache() }),
      logUsage: createUsageLog(db),
      log: { warn: () => {} },
      now,
    })({ thread: db.getThread(threadId)!, content, source: "typed", speak: false, emit: (event, data) => events.push({ event, data }) }).then(() => events);

  it("is a chat of its own kind", () => {
    const thread = db.createThread("rt0", "Roundtable", new Date().toISOString(), "nef", "en", true);
    assert.equal(thread.roundtable, 1);
    assert.equal(db.listThreads().find((chat) => chat.id === "rt0")?.roundtable, 1);
    assert.equal(db.createThread("plain", "New chat", new Date().toISOString()).roundtable, 0);
  });

  it("answers in turn, says who's coming, and a question by name brings one more in", async () => {
    db.createThread("rt1", "Roundtable", new Date().toISOString(), "nef", "en", true);
    calls.length = 0;
    replies.push("mood happy 0.6\nTake the job. Amy, what do you think?", "mood calm 0.5\nI'd read the contract first.");
    const events = await run("rt1", "Nef, should I take the new job");
    const rounds = events.filter((entry) => entry.event === "round").map((entry) => (entry.data as { speakers: string[] }).speakers);
    assert.deepEqual(rounds, [["nef"], ["nef", "amethyst"]]);
    const agentEvents = events.filter((entry) => entry.event === "agent").map((entry) => entry.data as { id: string; arriving: boolean });
    assert.deepEqual(agentEvents.map((entry) => entry.id), ["nef", "amethyst"]);
    // Everyone's already at the table: nobody "walks in".
    assert.ok(agentEvents.every((entry) => entry.arriving === false));
    const kept = db.listMessages("rt1").filter((message) => message.role === "assistant");
    assert.deepEqual(kept.map((message) => message.agent_id), ["nef", "amethyst"]);
    // Each was told she's at the table; the later voice that she follows Nef, on the fast model.
    assert.match(calls[0]!.context, /You're at a roundtable/);
    assert.match(calls[1]!.context, /Nef just spoke/);
    assert.equal(calls[1]!.full, false);
  });

  it("never runs past the cap, however much they ask each other", async () => {
    db.createThread("rt2", "Roundtable", new Date().toISOString(), "nef", "en", true);
    replies.push(
      "mood happy 0.5\nYes. Yuri, agree?",
      "mood calm 0.5\nMostly. Sunny, thoughts?",
      "mood happy 0.5\nTotally! Ellie, you?",
      "mood annoyed 0.5\nHmph.",
    );
    await run("rt2", "Nef, quick question about dinner");
    const kept = db.listMessages("rt2").filter((message) => message.role === "assistant");
    assert.deepEqual(kept.map((message) => message.agent_id), ["nef", "yuri", "sonora"]);
    replies.length = 0;
  });

  it("ends the round on a question waiting for a yes, and that companion hears the answer first", async () => {
    db.createThread("rt4", "Roundtable", new Date().toISOString(), "nef", "en", true);
    replies.push("mood happy 0.6\nRamen, nice. Want me to remember that?", "mood calm 0.5\nNoted it.");
    const events = await run("rt4", "Sunny, Yuri, I love ramen");
    assert.deepEqual(
      db.listMessages("rt4").filter((message) => message.role === "assistant").map((message) => message.agent_id),
      ["sonora"],
    );
    const rounds = events.filter((entry) => entry.event === "round").map((entry) => (entry.data as { speakers: string[] }).speakers);
    assert.deepEqual(rounds.at(-1), ["sonora"]);
    // Yuri's seat was tapped meanwhile; the answer still goes to Sunny, and only her.
    db.setActiveAgent("rt4", "yuri", new Date().toISOString());
    await run("rt4", "yes please");
    const kept = db.listMessages("rt4").filter((message) => message.role === "assistant");
    assert.deepEqual(kept.map((message) => message.agent_id), ["sonora", "sonora"]);
    replies.length = 0;
  });

  it("doesn't tell the lead she's coming in partway, and a summon the round drops leaves the stage alone", async () => {
    db.createThread("rt5", "Roundtable", new Date().toISOString(), "nef", "en", true);
    db.addMessage({ id: "rt5-u", thread_id: "rt5", role: "user", content: "hi all", emotion: null, model: null, sentences: null, agent_id: null, created_at: new Date(Date.now() - 2000).toISOString() });
    db.addMessage({ id: "rt5-a", thread_id: "rt5", role: "assistant", content: "Hey.", emotion: null, model: null, sentences: null, agent_id: "yuri", created_at: new Date(Date.now() - 1000).toISOString() });
    calls.length = 0;
    // Nef answers alone (named) and asks for Amy with a summon line; the cap (3) has room, so Amy is invited.
    // With the cap full, the summon must not move the stage: name three, the last summons a fourth.
    replies.push("mood calm 0.5\nSure.", "mood calm 0.5\nYes.", "mood calm 0.5\nOkay.\nsummon amethyst plan it");
    await run("rt5", "Nef, Yuri, Ellie, thoughts?");
    assert.doesNotMatch(calls[0]!.context, /partway/);
    assert.equal(db.getThread("rt5")?.active_agent_id, "capella");
    assert.deepEqual(
      db.listMessages("rt5").filter((message) => message.role === "assistant").map((message) => message.agent_id),
      ["yuri", "nef", "yuri", "capella"],
    );
    replies.length = 0;
  });

  it("counts every table's spend together, unpriced replies at a flat rate, on the hub's clock", async () => {
    const at = new Date();
    db.createThread("rt6", "Roundtable", at.toISOString(), "nef", "en", true);
    db.createThread("rt7", "Roundtable", at.toISOString(), "nef", "en", true);
    db.createThread("plain-spend", "New chat", at.toISOString(), "nef");
    const usage = (id: string, thread: string, meta: object | null) =>
      db.addUsageEvent({
        id,
        created_at: at.toISOString(),
        kind: "llm",
        thread_id: thread,
        message_id: null,
        agent_id: "nef",
        provider: "openai",
        model: "some-local-model",
        ok: 1,
        latency_ms: 1,
        ttft_ms: 1,
        input_tokens: 1,
        output_tokens: 1,
        chars: 1,
        detail: null,
        meta: meta ? JSON.stringify(meta) : null,
      });
    const since = new Date(at.getTime() - 60_000).toISOString();
    const base = db.roundtableSpendSince(since, UNPRICED_REPLY_USD);
    usage("plain-cost", "plain-spend", { estimatedUsd: 5 });
    usage("unpriced", "rt6", { estimatedUsd: null });
    assert.ok(Math.abs(db.roundtableSpendSince(since, UNPRICED_REPLY_USD) - base - UNPRICED_REPLY_USD) < 1e-9);
    // Another table spends the day's limit: this one goes quiet too.
    usage("spent", "rt6", { estimatedUsd: DAILY_SPEND_USD });
    const events = await run("rt7", "what do you all think?");
    const rounds = events.filter((entry) => entry.event === "round").map((entry) => entry.data as { speakers: string[]; quiet: boolean });
    assert.equal(rounds[0]!.speakers.length, 1);
    assert.equal(rounds[0]!.quiet, true);
    // A day later by the hub's clock, the window has moved on.
    const later = await run("rt7", "what do you all think?", [], () => new Date(at.getTime() + 2 * 86_400_000));
    const next = later.filter((entry) => entry.event === "round").map((entry) => entry.data as { speakers: string[]; quiet: boolean });
    assert.equal(next[0]!.quiet, false);
    assert.equal(next[0]!.speakers.length, 5);
  });

  it("leaves an ordinary chat as it was", async () => {
    db.createThread("plain2", "New chat", new Date().toISOString(), "nef");
    const events = await run("plain2", "hello");
    assert.equal(events.some((entry) => entry.event === "round"), false);
  });
});
