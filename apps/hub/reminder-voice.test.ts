import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, it, vi } from "vitest";
import { loadAgents } from "./agents.ts";
import type { Translate, TranslateResult } from "./anthropic.ts";
import { loadConfig } from "./config.ts";
import { openDb } from "./db.ts";
import { cleanReminderLine, createReminderComposer, LINES_PER_HOUR, reminderLinePrompt } from "./reminder-voice.ts";
import {
  COMPOSE_MAX_PER_TICK,
  COMPOSE_PARALLEL,
  firingPlan,
  inWords,
  mentionsTime,
  REMINDER_TICK_MS,
  REMINDER_TOOLS,
  resolveReminderTime,
  startReminderScheduler,
  type ComposeReminder,
  type ReminderEvent,
} from "./reminders.ts";
import { turnContext } from "./turn-context.ts";
import type { UsageLogInput } from "./usage.ts";

const baseCfg = loadConfig();
const agents = loadAgents(baseCfg.root);
const LONDON = "Europe/London";

function tempDb(name: string) {
  const dir = mkdtempSync(join(tmpdir(), `nef-${name}-`));
  const cfg = { ...baseCfg, dataDir: dir, dbPath: join(dir, "test.sqlite") };
  return { dir, db: openDb(cfg) };
}

const answer = (text: string, extra: Partial<TranslateResult> = {}): TranslateResult => ({
  text,
  model: "claude-haiku-5-5",
  latencyMs: 400,
  inputTokens: 1200,
  outputTokens: 30,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  ...extra,
});

describe("short reminders land on time (owner, 3 Dec: \"in the next fifteen seconds\" became a minute)", () => {
  const now = Date.parse("2026-12-03T11:59:29Z");
  it("in_seconds is seconds, at least ten", () => {
    assert.deepEqual(resolveReminderTime({ in_seconds: 15 }, now, LONDON), { ok: true, dueMs: now + 15_000 });
    assert.deepEqual(resolveReminderTime({ in_seconds: "90" }, now, LONDON), { ok: true, dueMs: now + 90_000 });
    assert.deepEqual(resolveReminderTime({ in_seconds: 3 }, now, LONDON), { ok: true, dueMs: now + 10_000 });
    assert.equal(resolveReminderTime({ in_seconds: 0 }, now, LONDON).ok, false);
    assert.equal(resolveReminderTime({ in_seconds: 1.5 }, now, LONDON).ok, false);
    assert.equal(resolveReminderTime({ in_seconds: 15, in_minutes: 1 }, now, LONDON).ok, false);
    assert.equal(inWords(15_000), "in 15 s");
  });
  it("the tool offers it", () => {
    const set = REMINDER_TOOLS.find((tool) => tool.name === "set_reminder")!;
    assert.ok("in_seconds" in set.input_schema.properties);
    assert.match(set.description, /in_seconds/);
  });
  it("ticks every 5 s", () => assert.equal(REMINDER_TICK_MS, 5_000));
});

describe("she knows what already went off (owner, 3 Dec: \"the reminder never got set\")", () => {
  it("hears talk of the time", () => {
    for (const text of ["I didn't get my reminder through. Although it's five thirty already.", "what time is it", "it's 5:30", "already 6pm", "今何時？"]) {
      assert.equal(mentionsTime(text), true, text);
    }
    for (const text of ["I had a nice time", "it's fine", "one more thing"]) assert.equal(mentionsTime(text), false, text);
  });
  it("lists recent ones in the context, and says they worked", () => {
    const context = turnContext({
      speakerId: "nef",
      memories: [],
      notes: [],
      reminders: {
        now: Date.parse("2026-12-03T12:00:41Z"),
        timeZone: "Asia/Kolkata",
        clock: true,
        pending: [],
        recent: [{ id: 2, text: "drink some water", due_at: "2026-12-03T12:00:29.494Z", fired_at: "2026-12-03T12:00:39.365Z", status: "fired" }],
      },
    })!;
    assert.match(context, /\[reminder #2 went off today at 5:30 pm\] drink some water/);
    assert.match(context, /they were set and they worked/);
  });
  it("talk of the time alone doesn't claim nothing is waiting", () => {
    const context = turnContext({ speakerId: "nef", memories: [], notes: [], reminders: { now: Date.now(), timeZone: LONDON, clock: true, pending: null, recent: [] } })!;
    assert.doesNotMatch(context, /No reminders are waiting/);
    assert.match(context, /Right now it's/);
  });
});

describe("her words for a reminder", () => {
  const sunny = agents.get("sonora")!;
  it("prompts in character, with the late time when late", () => {
    const prompt = reminderLinePrompt({ agent: sunny, text: "game night", late: true, dueMs: Date.parse("2026-12-03T14:30:00Z"), nowMs: Date.parse("2026-12-03T15:10:00Z"), timeZone: "Asia/Kolkata", locale: "en" });
    assert.ok(prompt.system.startsWith("# Sonora"));
    assert.match(prompt.system, /only the words you say/);
    assert.match(prompt.text, /"game night"/);
    assert.match(prompt.text, /due today at 8:00 pm/);
  });
  it("cleans what comes back, and refuses words that don't name the thing", () => {
    assert.equal(cleanReminderLine("mood happy 0.6\n\"Ooh, water time! Go drink some water!\" 💧", { agentId: "sonora", text: "drink some water", locale: "en" }), "Ooh, water time! Go drink some water!");
    assert.equal(cleanReminderLine("*bounces* Hey! Time's up!", { agentId: "sonora", text: "drink some water", locale: "en" }), null);
    assert.equal(cleanReminderLine("set_reminder: water", { agentId: "sonora", text: "drink some water", locale: "en" }), null);
    assert.equal(cleanReminderLine("", { agentId: "sonora", text: "x", locale: "en" }), null);
    assert.equal(cleanReminderLine("お水の時間だよ！", { agentId: "sonora", text: "drink water", locale: "jp" }), "お水の時間だよ！");
  });

  it("puts at most LINES_PER_HOUR reminders an hour in her words; the rest use the template", async () => {
    let made = 0;
    const call: Translate = async () => (made++, answer("Hey, water! Go drink some water, now."));
    const compose = createReminderComposer({ call, agents, model: "m", logUsage: ((event: UsageLogInput) => event) as never });
    const reminder = { id: 7, text: "drink some water", due_at: "2026-12-03T12:00:29.494Z" } as never;
    const lines = [];
    for (let i = 0; i <= LINES_PER_HOUR; i++) lines.push(await compose({ reminder, agentId: "nef", late: false, nowMs: Date.now(), timeZone: LONDON, locale: "en", threadId: "t" }));
    assert.equal(made, LINES_PER_HOUR);
    assert.equal(lines.at(-1), null);
  });

  it("logs the call's cost; falls back on an error or after the timeout", async () => {
    const logged: UsageLogInput[] = [];
    const logUsage = ((event: UsageLogInput) => {
      logged.push(event);
      return event;
    }) as never;
    const reminder = { id: 7, text: "drink some water", due_at: "2026-12-03T12:00:29.494Z" } as never;
    const ok: Translate = async () => answer("Hey, water! Go drink some water, now.");
    const line = await createReminderComposer({ call: ok, agents, model: "claude-haiku-5-5", logUsage })({ reminder, agentId: "nef", late: false, nowMs: Date.now(), timeZone: LONDON, locale: "en", threadId: "t" });
    assert.equal(line, "Hey, water! Go drink some water, now.");
    assert.equal(logged[0]!.kind, "llm");
    assert.match(logged[0]!.detail!, /reminder line \d+ chars ~\$0\.\d+/);
    assert.equal(JSON.parse(logged[0]!.meta!).reminderId, 7);

    const slow: Translate = ({ signal }) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => resolve(answer("too late")), 1000);
        signal?.addEventListener("abort", () => {
          clearTimeout(timer);
          reject(new Error("aborted"));
        });
      });
    const started = Date.now();
    const none = await createReminderComposer({ call: slow, agents, model: "m", logUsage, timeoutMs: 50 })({ reminder, agentId: "nef", late: false, nowMs: Date.now(), timeZone: LONDON, locale: "en", threadId: "t" });
    assert.equal(none, null);
    assert.ok(Date.now() - started < 500);
    assert.equal(logged.at(-1)!.kind, "error");
    assert.match(logged.at(-1)!.detail!, /template used: no words within 50 ms/);
  });
});

describe("the scheduler says it in her words", () => {
  const { dir, db } = tempDb("reminder-voice");
  afterAll(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  afterEach(() => vi.useRealTimers());

  it("a composed line becomes her chat line and the event's line", async () => {
    const thread = db.createThread("voice-1", "Chat", "2026-12-03T10:00:00Z", "nef");
    const reminder = db.reminders.add({ text: "drink some water", dueAt: "2026-12-03T12:00:29.494Z", threadId: thread.id, agentId: "nef", now: "2026-12-03T11:59:29Z" });
    assert.deepEqual(firingPlan(db, reminder, new Date("2026-12-03T12:00:30Z")), { agentId: "nef", late: false, locale: "en", threadId: thread.id });
    const asked: Parameters<ComposeReminder>[0][] = [];
    const compose: ComposeReminder = async (args) => {
      asked.push(args);
      return "Water. Now. Drink some water before you forget again.";
    };
    const seen: ReminderEvent[] = [];
    const stop = startReminderScheduler({ db, now: () => new Date("2026-12-03T12:00:31Z"), emit: (_e, data) => seen.push(data), intervalMs: 60_000, timeZone: LONDON, compose });
    await vi.waitFor(() => assert.equal(seen.length, 1));
    stop();
    assert.equal(asked[0]!.agentId, "nef");
    assert.equal(seen[0]!.line, "Water. Now. Drink some water before you forget again.");
    assert.equal(db.getMessage(seen[0]!.messageId)?.content, seen[0]!.line);
  });

  it("after downtime: two lines at a time, her words for the first few, the template after", async () => {
    const thread = db.createThread("voice-3", "Chat", "2026-12-03T10:00:00Z", "nef");
    for (let i = 0; i < 9; i += 1) db.reminders.add({ text: `task ${i}`, dueAt: "2026-12-03T14:00:00.000Z", threadId: thread.id, agentId: "nef", now: "2026-12-03T11:00:00Z" });
    let running = 0;
    let most = 0;
    let calls = 0;
    const compose: ComposeReminder = async ({ reminder }) => {
      calls += 1;
      running += 1;
      most = Math.max(most, running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running -= 1;
      return `Hey, ${reminder.text} now.`;
    };
    const seen: ReminderEvent[] = [];
    const stop = startReminderScheduler({ db, now: () => new Date("2026-12-03T16:00:00Z"), emit: (_e, data) => seen.push(data), intervalMs: 60_000, timeZone: LONDON, compose });
    await vi.waitFor(() => assert.equal(seen.length, 9));
    stop();
    assert.equal(most, COMPOSE_PARALLEL);
    assert.equal(calls, COMPOSE_MAX_PER_TICK);
    assert.equal(seen.filter((event) => event.line.startsWith("Hey,")).length, COMPOSE_MAX_PER_TICK);
  });

  it("no words: the template", async () => {
    const thread = db.createThread("voice-2", "Chat", "2026-12-03T10:00:00Z", "yuri");
    db.reminders.add({ text: "stretch", dueAt: "2026-12-03T13:00:00.000Z", threadId: thread.id, agentId: "yuri", now: "2026-12-03T11:00:00Z" });
    const seen: ReminderEvent[] = [];
    const stop = startReminderScheduler({ db, now: () => new Date("2026-12-03T13:00:02Z"), emit: (_e, data) => seen.push(data), intervalMs: 60_000, timeZone: LONDON, compose: async () => null });
    await vi.waitFor(() => assert.equal(seen.length, 1));
    stop();
    assert.equal(seen[0]!.line, "It's time: stretch.");
  });
});
