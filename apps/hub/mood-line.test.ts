import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, it } from "vitest";
import { loadAgents } from "./agents.ts";
import type { createAnthropic } from "./anthropic.ts";
import { loadConfig } from "./config.ts";
import { openDb, type Db } from "./db.ts";
import { createDirectiveGate } from "./directive-gate.ts";
import { createLiveSpeech } from "./live-speech.ts";
import { classifyLine, extractMoodLines } from "./mood-line.ts";
import { createTurnRunner } from "./run-turn.ts";
import { parseReply } from "./sentences.ts";
import { createSpeechCache } from "./speech-cache.ts";
import { createSpeechJobs } from "./speech-job.ts";
import { buildModelMessages } from "./turn.ts";
import { createUsageLog } from "./usage.ts";
import { createVoice } from "./voice.ts";

/** Reply, the speaker, what the owner must see, and the mood it gives (null: none). */
type Case = { reply: string; agent?: string; shown?: string; mood?: [string, number] | null };

const CASES: Case[] = [
  // The review's leaks: dressed-up first lines.
  { reply: "mood happy 0.6.\nHi there.", shown: "Hi there.", mood: ["happy", 0.6] },
  { reply: "mood happy, 0.6.\nHi there.", shown: "Hi there.", mood: ["happy", 0.6] },
  { reply: "mood: Happy (0.6)\nHi there.", shown: "Hi there.", mood: ["happy", 0.6] },
  { reply: "mood happy 60%\nHi there.", shown: "Hi there.", mood: ["happy", 0.6] },
  { reply: "mood happy 0,6\nHi there.", shown: "Hi there.", mood: ["happy", 0.6] },
  { reply: "mood happy 0.6 ✨\nHi there.", shown: "Hi there.", mood: ["happy", 0.6] },
  { reply: "mood happy — 0.6\nHi there.", shown: "Hi there.", mood: ["happy", 0.6] },
  { reply: "Mood: happy!\nHi there.", shown: "Hi there.", mood: ["happy", 0.5] },
  { reply: "mood happy 0.6 [emotion:bright]\nHi there.", shown: "Hi there.", mood: ["happy", 0.6] },
  { reply: "`mood tsundere 0.3`\nTch.", agent: "capella", shown: "Tch.", mood: ["tsundere", 0.3] },
  { reply: "**mood dreamy 0.5**\nMm.", shown: "Mm.", mood: null },
  { reply: "mood sad 0.9\n\nOh. I'm so sorry.", shown: "Oh. I'm so sorry.", mood: ["heartbroken", 0.9] },
  // The keyword left off (a live run stored "neutral 0.3\nHi…" for Amy).
  { reply: "neutral 0.3\nHi… you're up early.", agent: "amethyst", shown: "Hi… you're up early.", mood: ["neutral", 0.3] },
  { reply: "`happy: 0.6`\nHi there.", shown: "Hi there.", mood: ["happy", 0.6] },
  { reply: "(scared, 80%).\nAre you okay?", shown: "Are you okay?", mood: ["scared", 0.8] },
  { reply: "Neutral 0.3.\nHi.", shown: "Hi.", mood: ["neutral", 0.3] },
  { reply: "happy 0.6 ✨\nHi.", shown: "Hi.", mood: ["happy", 0.6] },
  { reply: "**sad 0.9**\nOh. I'm so sorry.", shown: "Oh. I'm so sorry.", mood: ["heartbroken", 0.9] },
  // Prose that starts like one stays prose, and a bare mood mid-reply is never taken.
  { reply: "Neutral ground, then.", shown: "Neutral ground, then.", mood: null },
  { reply: "Happy? me? always.", shown: "Happy? me? always.", mood: null },
  { reply: "Scared? Of course I'm scared.", shown: "Scared? Of course I'm scared.", mood: null },
  { reply: "Happy to help.", shown: "Happy to help.", mood: null },
  { reply: "mood happy 0.5\nYour score?\nneutral 0.3 out of 1, apparently.", shown: "Your score?\nneutral 0.3 out of 1, apparently.", mood: ["happy", 0.5] },
  // Speech on the same line.
  { reply: "mood whisper 0.5 Hey… you okay?", shown: "Hey… you okay?", mood: ["whisper", 0.5] },
  // Something before it.
  { reply: "\n\nmood happy 0.6\nHi.", shown: "Hi.", mood: ["happy", 0.6] },
  { reply: "<reasoning_effort>low</reasoning_effort>mood happy 0.6\nHi.", shown: "Hi.", mood: ["happy", 0.6] },
  { reply: "[emotion:bright] mood happy 0.6\nHi.", shown: "Hi.", mood: ["happy", 0.6] },
  { reply: "[Yuri] mood happy 0.6\nHi.", agent: "yuri", shown: "Hi.", mood: ["happy", 0.6] },
  { reply: "Yuri: mood happy 0.6\nHi.", agent: "yuri", shown: "Hi.", mood: ["happy", 0.6] },
  { reply: "Yuri:\nmood happy 0.6\nHi.", agent: "yuri", shown: "Hi.", mood: ["happy", 0.6] },
  { reply: "```\nmood happy 0.6\n```\nHi.", shown: "Hi.", mood: ["happy", 0.6] },
  { reply: "mood happy 0.6\n[Ellie] Hmph.", agent: "capella", shown: "Hmph.", mood: ["happy", 0.6] },
  { reply: "mood laughing 0.6\n\n[Sunny] Ha! A gummy bear.", agent: "sonora", shown: "Ha! A gummy bear.", mood: ["laughing", 0.6] },
  // A second one, or one mid-reply.
  { reply: "mood happy 0.6\nmood sad 0.8\nHi.", shown: "Hi.", mood: ["happy", 0.6] },
  { reply: "Ok.\n\nmood sad 0.4", shown: "Ok.", mood: null },
  { reply: "Hi.\nmood sad 0.4\nThere.", shown: "Hi.\nThere.", mood: null },
  // Japanese.
  { reply: "ムード 嬉しい 0.7\nやったね！", shown: "やったね！", mood: ["happy", 0.7] },
  { reply: "気分：悲しい 0.8\nそっか…", shown: "そっか…", mood: ["heartbroken", 0.8] },
  { reply: "mood 照れ 0.6\nえっと…", agent: "amethyst", shown: "えっと…", mood: ["flustered", 0.6] },
  { reply: "気分はどう？大丈夫？", shown: "気分はどう？大丈夫？", mood: null },
  // Directives still work after it.
  { reply: "mood neutral 0.2\nThat's Ellie's. On it.\nsummon capella rename files", agent: "nef", shown: "That's Ellie's. On it.", mood: ["neutral", 0.2] },
  // Prose that only looks like it.
  { reply: "Mood swings, huh? Fine.", shown: "Mood swings, huh? Fine.", mood: null },
  { reply: "Mood: honestly great.", shown: "Mood: honestly great.", mood: null },
  { reply: "Moody today, aren't we?", shown: "Moody today, aren't we?", mood: null },
  { reply: "No mood for that today, honestly.", shown: "No mood for that today, honestly.", mood: null },
  { reply: "Nope. Not doing that.\nAsk me later.", shown: "Nope. Not doing that.\nAsk me later.", mood: null },
  { reply: "Hi there.", shown: "Hi there.", mood: null },
  { reply: "mood happy 0.6", shown: "", mood: ["happy", 0.6] },
];

/** True when a line would read to the owner as a mood line. */
function looksLikeMoodLine(line: string): boolean {
  return classifyLine(line, true, true).kind === "mood";
}

function chunk(text: string, size: number | "random", seed: number): string[] {
  const chars = [...text];
  const out: string[] = [];
  let state = seed;
  for (let i = 0; i < chars.length; ) {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    const n = size === "random" ? 1 + (state % 6) : size;
    out.push(chars.slice(i, i + n).join(""));
    i += n;
  }
  return out;
}

function throughGate(reply: string, agent: string, sizes: number | "random", seed = 7) {
  const gate = createDirectiveGate({ moodFor: agent });
  let shown = "";
  const moods: unknown[] = [];
  for (const piece of chunk(reply, sizes, seed)) {
    shown += gate.push(piece);
    moods.push(gate.mood());
  }
  shown += gate.finish();
  return { shown, mood: gate.mood(), raw: gate.raw(), moods };
}

describe("mood lines", () => {
  it("shows exactly what it should, and reads the right mood, for every case", () => {
    for (const c of CASES) {
      const { shown, mood } = throughGate(c.reply, c.agent ?? "nef", 1000);
      if (c.shown != null) assert.equal(shown.trim(), c.shown, JSON.stringify(c.reply));
      if (c.mood !== undefined) {
        assert.deepEqual(mood ? [mood.mood, mood.intensity] : null, c.mood, JSON.stringify(c.reply));
      }
    }
  });

  it("gives the same output at every chunk size and never lets a mood line out", () => {
    for (const c of CASES) {
      const agent = c.agent ?? "nef";
      const whole = throughGate(c.reply, agent, 100_000);
      for (const size of [1, 2, 3, 5, 7, "random"] as const) {
        for (const seed of size === "random" ? [1, 2, 3, 4, 5] : [7]) {
          const got = throughGate(c.reply, agent, size, seed);
          const label = `${JSON.stringify(c.reply)} @${size}/${seed}`;
          assert.equal(got.shown, whole.shown, label);
          assert.deepEqual(got.mood, whole.mood, label);
          assert.equal(got.raw, whole.raw, label);
          for (const line of got.shown.split("\n")) assert.ok(!looksLikeMoodLine(line), `${label} leaked ${JSON.stringify(line)}`);
          // Once known, the mood never changes as more text arrives.
          const known = got.moods.filter((m) => m !== undefined);
          for (const m of known) assert.deepEqual(m, known[0], label);
        }
      }
    }
  });

  it("decides a line that never ends after 60 characters, the same at any chunk size", () => {
    const long = `mood happy 0.6 ${"la ".repeat(40)}`;
    assert.equal(throughGate(long, "sonora", 1).shown, throughGate(long, "sonora", 10_000).shown);
    assert.match(throughGate(long, "sonora", 3).shown, /^la la/);
    const prose = `Mood ${"x".repeat(80)}`;
    assert.equal(throughGate(prose, "nef", 1).shown, prose);
  });

  it("is a pure function of the text: a held line is simply not there yet", () => {
    assert.equal(extractMoodLines("Hi.\nmood hap", "nef", false).text, "Hi.");
    assert.equal(extractMoodLines("Hi.\nmood happy 0.6\nThere", "nef", false).text, "Hi.\nThere");
    assert.equal(extractMoodLines("mood happy 0.6", "nef", false).mood, undefined);
    assert.equal(extractMoodLines("mood happy 0.6", "nef", true).written, "happy 0.6");
    assert.equal(extractMoodLines("mood tsundere 0.7\nHi", "yuri", true).written, "flustered 0.7");
  });
});

describe("mood lines through a whole turn", () => {
  const cfg = loadConfig();
  const agents = loadAgents(cfg.root);
  const dir = mkdtempSync(join(tmpdir(), "nef-mood-line-"));
  const testCfg = { ...cfg, dataDir: dir, dbPath: join(dir, "test.sqlite") };
  let db: Db;
  beforeAll(() => {
    db = openDb(testCfg);
  });
  afterAll(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  function scripted(replies: string[][]): ReturnType<typeof createAnthropic> {
    let call = 0;
    return {
      health: async () => ({ ok: true, detail: "scripted" }),
      async streamReply(args) {
        const chunks = replies[Math.min(call, replies.length - 1)]!;
        call += 1;
        for (const piece of chunks) args.handlers.onText(piece);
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
    };
  }

  async function turn(agentId: string, replies: string[][], content = "hey") {
    const runTurn = createTurnRunner({
      cfg: testCfg,
      db,
      anthropic: scripted(replies),
      agents,
      liveSpeech: createLiveSpeech(),
      speech: createSpeechJobs({ cfg: testCfg, voice: createVoice({ ...testCfg, kokoroUrl: "http://127.0.0.1:59999" }), speechCache: createSpeechCache() }),
      logUsage: createUsageLog(db),
      log: { warn: () => {} },
    });
    const thread = db.createThread(`t-${Math.random()}`, "New chat", new Date().toISOString(), agentId);
    const events: { event: string; data: Record<string, unknown> }[] = [];
    await runTurn({ thread, content, source: "typed", speak: false, emit: (event, data) => events.push({ event, data: data as Record<string, unknown> }) });
    return { thread, events };
  }

  it("never shows, speaks, stores or replays a mood line, at chunk size 1 or whole", async () => {
    for (const c of CASES.filter((x) => x.shown)) {
      const agent = c.agent ?? "nef";
      for (const size of [1, 1000]) {
        const { thread, events } = await turn(agent, [chunk(c.reply, size, 3)]);
        const label = `${JSON.stringify(c.reply)} @${size}`;
        const said = events.filter((e) => e.event === "delta").map((e) => e.data.text).join("");
        const spoken = events.filter((e) => e.event === "sentence").map((e) => String(e.data.text));
        const stored = db.listMessages(thread.id).filter((m) => m.role === "assistant");
        const replay = buildModelMessages(db.listMessages(thread.id), new Date(), "UTC", { id: "someone-else", names: {} });
        for (const text of [said, ...spoken, ...stored.map((m) => m.content), ...stored.map((m) => m.sentences ?? ""), ...replay.map((m) => String(m.content))]) {
          for (const line of text.split("\n")) assert.ok(!looksLikeMoodLine(line), `${label} leaked ${JSON.stringify(line)}`);
        }
        assert.ok(stored.length >= 1, label);
      }
    }
  });

  it("retries a reply that was only a mood line, then reports an error instead of an empty bubble", async () => {
    const retried = await turn("sonora", [["mood happy 0.6\n"], ["mood happy 0.6\n", "Ha! Okay."]]);
    const done = retried.events.find((e) => e.event === "done")?.data;
    assert.equal(done?.content, "Ha! Okay.");
    assert.equal(db.listMessages(retried.thread.id).filter((m) => m.role === "assistant").length, 1);

    const empty = await turn("sonora", [["mood happy 0.6"]]);
    assert.ok(empty.events.some((e) => e.event === "error"));
    assert.ok(!empty.events.some((e) => e.event === "done"));
    assert.equal(db.listMessages(empty.thread.id).filter((m) => m.role === "assistant").length, 0);
  });
});

describe("the mood keyword in the prompts", () => {
  it("the stage rules and the per-turn reminder both say the line starts with the word mood", async () => {
    const { moodGuide } = await import("./mood.ts");
    const { turnContext } = await import("./turn-context.ts");
    assert.match(moodGuide("amethyst"), /always starts with the word `mood`/);
    assert.match(turnContext({ speakerId: "amethyst", memories: [], notes: [], moodLine: true }) ?? "", /starting with the word mood: `mood </);
  });
});
