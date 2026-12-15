import { APP_TOOLS } from "./app-actions.ts";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { get as httpGet, type IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, describe, it, vi } from "vitest";
import { loadAgents } from "./agents.ts";
import { createAnthropic } from "./anthropic.ts";
import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { openDb, type Db } from "./db.ts";
import { parseReply } from "./emotion.ts";
import { createLiveSpeech } from "./live-speech.ts";
import { HUB_TOOLS, MEMORY_TOOLS, roundSettled, type ToolRound } from "./memory-tools.ts";
import {
  asksReminder,
  createReminderToolbox,
  reminderView,
  fireDueReminders,
  localToUtc,
  mentionsReminders,
  REMINDER_TOOLS,
  resolveApiTime,
  reminderEvent,
  reminderLine,
  resolveReminderTime,
  startReminderScheduler,
  asksCancel,
  type ReminderEvent,
} from "./reminders.ts";
import { createTurnRunner } from "./run-turn.ts";
import { createSpeechCache } from "./speech-cache.ts";
import { createSpeechJobs } from "./speech-job.ts";
import { turnContext } from "./turn-context.ts";
import { createUsageLog } from "./usage.ts";
import { createVoice } from "./voice.ts";

const baseCfg = loadConfig();
const agents = loadAgents(baseCfg.root);
const NY = "America/New_York";
const LONDON = "Europe/London";
const MIN = 60_000;
const ms = (iso: string) => Date.parse(iso);

function tempDb(name: string) {
  const dir = mkdtempSync(join(tmpdir(), `nef-${name}-`));
  const cfg = { ...baseCfg, dataDir: dir, dbPath: join(dir, "test.sqlite") };
  return { dir, cfg, db: openDb(cfg) };
}

describe("reminder time resolution", () => {
  // 3 Dec 2026, 3:50 pm in New York (EST, UTC-5).
  const now = ms("2026-12-03T20:50:00Z");

  it("adds in_minutes to now", () => {
    assert.deepEqual(resolveReminderTime({ in_minutes: 20 }, now, NY), { ok: true, dueMs: now + 20 * MIN });
    assert.deepEqual(resolveReminderTime({ in_minutes: "90" }, now, NY), { ok: true, dueMs: now + 90 * MIN });
  });

  it("reads at as the owner's wall clock, today and tomorrow", () => {
    assert.deepEqual(resolveReminderTime({ at: "2026-12-03T18:00" }, now, NY), { ok: true, dueMs: ms("2026-12-03T23:00:00Z") });
    assert.deepEqual(resolveReminderTime({ at: "2026-12-04T09:30" }, now, NY), { ok: true, dueMs: ms("2026-12-04T14:30:00Z") });
    assert.deepEqual(resolveReminderTime({ at: "2026-12-04T09:30" }, now, LONDON), { ok: true, dueMs: ms("2026-12-04T09:30:00Z") });
  });

  it("crosses a DST change, and refuses times the change skips or repeats", () => {
    // Clocks go forward in New York at 2 am on 8 Mar 2026: 9 am next day is EDT (UTC-4).
    const evening = ms("2026-03-08T01:00:00Z"); // 7 Mar, 8 pm EST
    assert.deepEqual(resolveReminderTime({ at: "2026-03-08T09:00" }, evening, NY), { ok: true, dueMs: ms("2026-03-08T13:00:00Z") });
    const skipped = resolveReminderTime({ at: "2026-03-08T02:30" }, evening, NY);
    assert.equal(skipped.ok, false);
    assert.equal(!skipped.ok && skipped.code, "nonexistent");
    // Clocks go back at 2 am on 1 Nov 2026: 1:30 am happens twice.
    const before = ms("2026-10-31T22:00:00Z");
    const twice = resolveReminderTime({ at: "2026-11-01T01:30" }, before, NY);
    assert.equal(!twice.ok && twice.code, "ambiguous");
    assert.match(!twice.ok ? twice.reason : "", /ambiguous/);
    assert.deepEqual(localToUtc("2026-11-01T03:00", NY), { ok: true, ms: ms("2026-11-01T08:00:00Z") });
  });

  it("refuses the past, more than a year out, both, neither, and nonsense", () => {
    const code = (input: { at?: unknown; in_minutes?: unknown }) => {
      const result = resolveReminderTime(input, now, NY);
      return result.ok ? "ok" : result.code;
    };
    assert.equal(code({ at: "2026-12-03T15:00" }), "past");
    assert.equal(code({ at: "2026-12-03T15:50" }), "past");
    assert.equal(code({ in_minutes: 0 }), "past");
    assert.equal(code({ in_minutes: -5 }), "past");
    assert.equal(code({ at: "2027-12-04T09:00" }), "too-far");
    assert.equal(code({ in_minutes: 60 * 24 * 366 }), "too-far");
    assert.equal(code({ at: "2026-12-03T18:00", in_minutes: 5 }), "both");
    assert.equal(code({}), "missing");
    assert.equal(code({ at: "6pm" }), "invalid");
    assert.equal(code({ at: "2026-02-30T10:00" }), "invalid");
    assert.equal(code({ in_minutes: 2.5 }), "invalid");
  });

  it("takes an offset or a local time from the page", () => {
    assert.deepEqual(resolveApiTime("2026-12-03T18:00:00-05:00", now, LONDON), { ok: true, dueMs: ms("2026-12-03T23:00:00Z") });
    assert.deepEqual(resolveApiTime("2026-12-03T23:00Z", now, NY), { ok: true, dueMs: ms("2026-12-03T23:00:00Z") });
    assert.deepEqual(resolveApiTime("2026-12-03T18:00", now, NY), { ok: true, dueMs: ms("2026-12-03T23:00:00Z") });
    // A datetime-local input can send seconds; they're accepted and dropped.
    assert.deepEqual(resolveApiTime("2026-12-03T18:00:00", now, NY), { ok: true, dueMs: ms("2026-12-03T23:00:00Z") });
    assert.deepEqual(resolveApiTime("2026-12-03T18:00:45.120", now, NY), { ok: true, dueMs: ms("2026-12-03T23:00:00Z") });
  });
});

describe("asksReminder", () => {
  it("hears asks in English and Japanese", () => {
    for (const text of [
      "remind me to call mum at 6",
      "Can you remind me in 20 minutes to take the pasta off?",
      "set a reminder for the dentist tomorrow",
      "reminder to water the plants at 8",
      "don't let me forget the bins tonight",
      "Don’t let me forget my passport",
      "nudge me at 5 to stretch",
      "set an alarm for 7am",
      "set a timer for 10 minutes",
      "6時にリマインドして",
      "明日の朝、薬のことを思い出させて",
      "5分後に教えて",
      "18時に教えてね",
      "忘れないように言って",
      "wake me up at 7",
      "Wake me at 6:30 tomorrow",
      "tell me at 6 to call mum",
      "alert me at 6",
      "6時に起こして",
      "6時に声かけて",
      "10分後に知らせて",
      "明日の朝7時に教えて",
    ]) {
      assert.ok(asksReminder(text), text);
    }
  });

  it("ignores forgetting, being reminded of something, recall and list questions", () => {
    for (const text of [
      "I keep forgetting my keys",
      "that reminds me of school",
      "remind me what we talked about",
      "remind me who Meera is",
      "what reminders do I have?",
      "何時か教えて",
      "good morning",
      "Remind me, what's your favourite food?",
      "remind me later what the plan was",
      "remind me your name again",
      "明日の天気教えて",
      "朝ごはん何がいいか教えて",
      "その時の気持ち教えて",
      "夜のおすすめ教えて",
      "昼は何食べたか教えて",
      "後でまた教えて",
    ]) {
      assert.equal(asksReminder(text), false, text);
    }
  });

  it("notices talk about reminders without an ask", () => {
    assert.ok(mentionsReminders("what reminders do I have"));
    assert.ok(mentionsReminders("cancel the 6pm one"));
    assert.ok(mentionsReminders("リマインダーある？"));
    assert.equal(mentionsReminders("I keep forgetting my keys"), false);
  });
});

describe("reminder tools", () => {
  const { dir, db } = tempDb("reminder-tools");
  afterAll(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const now = new Date("2026-12-03T15:50:00Z");
  const box = (ownerText: string, listedIds: number[] = []) =>
    createReminderToolbox({ db, ownerText, agentId: "capella", threadId: "t1", listedIds: new Set(listedIds), timeZone: LONDON, now: () => now });
  const call = (name: string, input: unknown) => ({ id: `toolu_${Math.random()}`, name, input });

  it("are closed, small, in a fixed order, and sent after the memory tools", () => {
    assert.deepEqual(REMINDER_TOOLS.map((tool) => tool.name), ["set_reminder", "cancel_reminder"]);
    for (const tool of REMINDER_TOOLS) {
      assert.equal("strict" in tool, false);
      assert.equal(tool.input_schema.additionalProperties, false);
    }
    assert.ok(Object.isFrozen(REMINDER_TOOLS) && Object.isFrozen(HUB_TOOLS));
    // Notes come between reminders and app screens (note-tools.test.ts checks the whole order).
    assert.deepEqual(HUB_TOOLS.map((tool) => tool.name).slice(0, MEMORY_TOOLS.length + REMINDER_TOOLS.length), [...MEMORY_TOOLS, ...REMINDER_TOOLS].map((tool) => tool.name));
    // App screens, then the four connector tools, close the list.
    assert.deepEqual(HUB_TOOLS.map((tool) => tool.name).slice(-APP_TOOLS.length - 4, -4), APP_TOOLS.map((tool) => tool.name));
  });

  it("keeps the reply that set it, and the view says when it was made and which line (15 Dec)", () => {
    const tools = createReminderToolbox({ db, ownerText: "remind me to water the plants at 7", agentId: "capella", threadId: "t1", messageId: "reply-1", listedIds: new Set(), timeZone: LONDON, now: () => now });
    assert.equal(tools.apply(call("set_reminder", { text: "water the plants", at: "2026-12-03T19:00" })).status, "saved");
    const reminder = db.reminders.pending().find((entry) => entry.text === "water the plants")!;
    const view = reminderView(reminder, now.getTime(), LONDON);
    assert.equal(view.createdAt, now.toISOString());
    assert.equal(view.messageId, "reply-1");
    // From the panel: no line.
    const panel = db.reminders.add({ text: "panel one", dueAt: "2026-12-03T20:00:00.000Z", now: now.toISOString() });
    assert.equal(reminderView(panel, now.getTime(), LONDON).messageId, null);
    db.reminders.cancel(reminder.id, now.toISOString());
    db.reminders.cancel(panel.id, now.toISOString());
  });

  it("refuses set_reminder when the owner didn't ask", () => {
    const tools = box("I keep forgetting my keys");
    const outcome = tools.apply(call("set_reminder", { text: "find keys", in_minutes: 10 }));
    assert.equal(outcome.status, "refused");
    assert.match(outcome.content, /didn't ask for a reminder/);
    assert.equal(db.reminders.pending().length, 0);
  });

  it("sets one in the owner's time, says when in words, and gives the notice only once", () => {
    const firstBox = box("remind me to call mum at 6");
    const first = firstBox.apply(call("set_reminder", { text: "call mum", at: "2026-12-03T18:00" }));
    assert.equal(first.status, "saved");
    assert.equal(first.tellOwner, true);
    assert.match(first.content, /^Reminder #\d+ set for today at 6:00 pm \(in 2 h 10 min\)\. Reminders arrive while the hub is running/);
    const reminder = db.reminders.pending()[0]!;
    assert.deepEqual([reminder.text, reminder.due_at, reminder.agent_id, reminder.thread_id], ["call mum", "2026-12-03T18:00:00.000Z", "capella", "t1"]);
    // A settled save normally ends the reply; the notice keeps it open so she can say it.
    assert.equal(roundSettled([first], "Sure!"), false);
    // Not heard until the reply carrying it finishes: a failed reply leaves it to be said next time.
    assert.equal(db.reminders.noticeHeard(), false);
    assert.equal(box("remind me in 5 minutes to sit up").apply(call("set_reminder", { text: "sit up", in_minutes: 5 })).tellOwner, true);
    firstBox.markNoticeIfGiven();
    assert.equal(db.reminders.noticeHeard(), true);

    const second = box("remind me in 20 minutes to stretch").apply(call("set_reminder", { text: "stretch", in_minutes: 20 }));
    assert.equal(second.status, "saved");
    assert.equal(second.tellOwner, undefined);
    assert.match(second.content, /^Reminder #\d+ set for today at 4:10 pm \(in 20 min\)\.$/);
    assert.equal(roundSettled([second], "Sure!"), true);

    // The same reminder again (two companions answering together) is one reminder.
    const again = box("remind me in 20 minutes to stretch").apply(call("set_reminder", { text: "Stretch", in_minutes: 20 }));
    assert.equal(again.status, "duplicate");
    assert.equal(db.reminders.pending().length, 3);
    db.reminders.cancel(db.reminders.pending().find((r) => r.text === "sit up")!.id, now.toISOString());
  });

  it("refuses a bad time with a plain reason", () => {
    const tools = box("remind me at 6");
    const past = tools.apply(call("set_reminder", { text: "x", at: "2026-12-03T09:00" }));
    assert.equal(past.status, "refused");
    assert.match(past.content, /already passed/);
    assert.match(tools.apply(call("set_reminder", { text: "x" })).content, /one of at, in_minutes or in_seconds/);
    assert.match(tools.apply(call("set_reminder", { text: "x", at: "2026-12-03T19:00", in_minutes: 3 })).content, /only one of/);
  });

  it("cancels only a reminder listed in front of her", () => {
    const [first] = db.reminders.pending();
    const unlisted = box("cancel the 6pm one").apply(call("cancel_reminder", { id: first!.id }));
    assert.equal(unlisted.status, "refused");
    assert.equal(db.reminders.get(first!.id)?.status, "pending");
    const tools = box("cancel the 6pm one", [first!.id]);
    const done = tools.apply(call("cancel_reminder", { id: first!.id }));
    assert.equal(done.status, "cancelled");
    assert.equal(db.reminders.get(first!.id)?.status, "cancelled");
    assert.equal(tools.effects.cancelled.length, 1);
    assert.equal(tools.apply(call("cancel_reminder", { id: first!.id })).status, "duplicate");
  });

  it("cancels only when the owner's latest message asks to", () => {
    const target = db.reminders.add({ text: "bins", dueAt: "2026-12-03T20:00:00.000Z", threadId: "t1", agentId: "nef", now: now.toISOString() });
    for (const text of ["my alarm didn't go off", "set a timer for 10 minutes", "明日の天気教えて", "what reminders do I have?"]) {
      const outcome = box(text, [target.id]).apply(call("cancel_reminder", { id: target.id }));
      assert.equal(outcome.status, "refused", text);
      assert.match(outcome.content, /didn't ask to cancel/);
    }
    assert.equal(db.reminders.get(target.id)?.status, "pending");
    for (const text of ["never mind the bins", "don't remind me about the bins", "I no longer need that one", "delete it", "ゴミのリマインダー、キャンセルして", "それ消して", "もういらない", "やめて"]) {
      assert.ok(asksCancel(text), text);
    }
    assert.equal(box("never mind the bins", [target.id]).apply(call("cancel_reminder", { id: target.id })).status, "cancelled");
  });
});

describe("the reminder scheduler", () => {
  const { dir, db } = tempDb("reminder-scheduler");
  afterAll(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const at = (iso: string) => new Date(iso);

  it("fires on time once, into its chat, said by the companion on stage there, not the setter", () => {
    // Sunny set it; Yuri is on stage when it goes off.
    const thread = db.createThread("sched-1", "Chat", "2026-12-03T10:00:00Z", "yuri");
    const reminder = db.reminders.add({ text: "call mum", dueAt: "2026-12-03T18:00:00.000Z", threadId: thread.id, agentId: "sonora", now: "2026-12-03T10:00:00Z" });
    let clock = at("2026-12-03T17:59:50Z");
    const seen: ReminderEvent[] = [];
    vi.useFakeTimers();
    const stop = startReminderScheduler({ db, now: () => clock, emit: (_event, data) => seen.push(data), intervalMs: 15_000, timeZone: LONDON });
    assert.equal(seen.length, 0);
    clock = at("2026-12-03T18:00:05Z");
    vi.advanceTimersByTime(15_000);
    assert.equal(seen.length, 1);
    // Later ticks don't fire it again.
    clock = at("2026-12-03T18:00:20Z");
    vi.advanceTimersByTime(45_000);
    stop();
    assert.equal(seen.length, 1);
    const event = seen[0]!;
    assert.equal(event.firedAt, "2026-12-03T18:00:05.000Z");
    assert.deepEqual({ ...event, messageId: "", firedAt: "" }, {
      id: reminder.id,
      text: "call mum",
      dueAt: "2026-12-03T18:00:00.000Z",
      late: false,
      agentId: "yuri",
      threadId: thread.id,
      messageId: "",
      firedAt: "",
      line: "It's time: call mum.",
    });
    const stored = db.reminders.get(reminder.id)!;
    assert.deepEqual([stored.status, stored.fired_at, stored.late, stored.message_id], ["fired", "2026-12-03T18:00:05.000Z", 0, event.messageId]);
    // The setter stays the setter; who said it is kept beside it.
    assert.deepEqual([stored.agent_id, stored.spoken_by], ["sonora", "yuri"]);
    const message = db.listMessages(thread.id).at(-1)!;
    assert.deepEqual([message.id, message.role, message.agent_id, message.content], [event.messageId, "assistant", "yuri", "It's time: call mum."]);
    // The re-send on reconnect names the same speaker, even after the stage has moved on.
    db.setActiveAgent(thread.id, "capella", "2026-12-03T18:01:00Z");
    assert.equal(reminderEvent(db, stored, LONDON).agentId, "yuri");
  });

  it("waits while its chat is in a risk session, and fires once it isn't (review L4, 3 Dec)", () => {
    const thread = db.createThread("sched-risk", "Chat", "2026-12-03T10:00:00Z", "nef");
    const say = (id: string, content: string, at: string) =>
      db.addMessage({ id, thread_id: thread.id, role: "user", content, emotion: null, model: null, sentences: null, agent_id: null, created_at: at });
    say("risk-1", "I want to die", "2026-12-03T17:50:00.000Z");
    const reminder = db.reminders.add({ text: "water the plants", dueAt: "2026-12-03T18:00:00.000Z", threadId: thread.id, agentId: null, now: "2026-12-03T10:00:00Z" });
    assert.equal(fireDueReminders({ db, now: at("2026-12-03T18:00:05Z"), timeZone: LONDON }).some((e) => e.id === reminder.id), false);
    assert.equal(db.reminders.get(reminder.id)?.status, "pending");
    // A gap of hours since their last message: the session is over for the scheduler, and it fires (late).
    const later = fireDueReminders({ db, now: at("2026-12-03T21:00:00Z"), timeZone: LONDON }).find((e) => e.id === reminder.id);
    assert.equal(later?.late, true);
  });

  it("fires atomically: if the line can't be written, the reminder stays pending", () => {
    const thread = db.createThread("sched-atomic", "Chat", "2026-12-03T10:00:00Z", "nef");
    const reminder = db.reminders.add({ text: "atomic", dueAt: "2026-12-03T18:00:00.000Z", threadId: thread.id, agentId: null, now: "2026-12-03T10:00:00Z" });
    const broken = { ...db, addMessage: () => { throw new Error("disk full"); } } as unknown as Db;
    assert.throws(() => fireDueReminders({ db: broken, now: at("2026-12-03T18:00:05Z"), timeZone: LONDON }), /disk full/);
    const stored = db.reminders.get(reminder.id)!;
    assert.deepEqual([stored.status, stored.fired_at, stored.message_id], ["pending", null, null]);
    assert.equal(fireDueReminders({ db, now: at("2026-12-03T18:00:06Z"), timeZone: LONDON }).some((e) => e.id === reminder.id), true);
  });

  it("fires everything overdue after a 3 h sleep, all late, and never a cancelled one", () => {
    const thread = db.createThread("sched-2", "Chat", "2026-12-04T10:00:00Z", "yuri");
    const add = (text: string, dueAt: string) => db.reminders.add({ text, dueAt, threadId: thread.id, agentId: "yuri", now: "2026-12-04T10:00:00Z" });
    const a = add("stretch", "2026-12-04T13:00:00.000Z");
    const b = add("take the pasta off", "2026-12-04T14:00:00.000Z");
    const c = add("water the plants", "2026-12-04T15:00:00.000Z");
    const cancelled = add("old one", "2026-12-04T13:30:00.000Z");
    db.reminders.cancel(cancelled.id, "2026-12-04T12:00:00.000Z");
    const later = add("not yet", "2026-12-04T17:00:00.000Z");
    // Asleep from noon; wakes at 4 pm.
    const events = fireDueReminders({ db, now: at("2026-12-04T16:00:00Z"), timeZone: LONDON });
    assert.deepEqual(events.map((e) => [e.id, e.late]), [[a.id, true], [b.id, true], [c.id, true]]);
    assert.equal(events[0]!.line, "This was due at 1:00 pm: stretch.");
    assert.deepEqual(fireDueReminders({ db, now: at("2026-12-04T16:00:15Z"), timeZone: LONDON }), []);
    assert.equal(db.reminders.get(cancelled.id)?.status, "cancelled");
    assert.equal(db.reminders.get(later.id)?.status, "pending");
    assert.equal(db.reminders.get(a.id)?.late, 1);
    // Just past due is on time; more than two minutes late is late.
    const close = add("close", "2026-12-04T16:30:00.000Z");
    assert.equal(fireDueReminders({ db, now: at("2026-12-04T16:31:59Z"), timeZone: LONDON })[0]?.late, false);
    assert.equal(db.reminders.get(close.id)?.status, "fired");
  });

  it("words a late one neutrally in Japanese too", () => {
    const line = reminderLine({ text: "薬を飲む", late: true, dueMs: Date.parse("2026-12-04T13:00:00Z"), nowMs: Date.parse("2026-12-04T16:00:00Z"), timeZone: LONDON, locale: "jp" });
    assert.equal(line, "今日の13:00の予定でした:薬を飲む。");
  });

  it("falls back to the newest chat when its own is gone, in Japanese when that chat is", () => {
    for (const leftover of db.reminders.pending()) db.reminders.cancel(leftover.id, "2026-12-05T09:00:00.000Z");
    const newest = db.createThread("sched-3", "Newest", "2026-12-05T10:00:00Z", "amethyst");
    db.setVoiceLocale(newest.id, "jp", "2026-12-05T10:00:00Z");
    const lost = db.reminders.add({ text: "薬を飲む", dueAt: "2026-12-05T11:00:00.000Z", threadId: "deleted-chat", agentId: null, now: "2026-12-05T10:00:00Z" });
    const [event] = fireDueReminders({ db, now: at("2026-12-05T11:00:30Z"), timeZone: LONDON });
    assert.equal(event?.id, lost.id);
    assert.equal(event?.threadId, newest.id);
    assert.equal(event?.agentId, "amethyst");
    assert.equal(event?.line, "時間だよ:薬を飲む。");
    assert.equal(db.reminders.get(lost.id)?.thread_id, newest.id);
    assert.equal(db.listMessages(newest.id).at(-1)?.content, "時間だよ:薬を飲む。");
  });
});

/** Reads an SSE stream for `waitMs`, then closes it. */
function readEvents(url: string, waitMs = 250): Promise<string> {
  return new Promise((resolve, reject) => {
    const req = httpGet(url, (res: IncomingMessage) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => (body += chunk));
      setTimeout(() => {
        req.destroy();
        resolve(body);
      }, waitMs);
    });
    req.on("error", (error) => (error.message.includes("socket hang up") ? undefined : reject(error)));
  });
}

describe("reminders over HTTP", () => {
  const { dir, cfg, db } = tempDb("reminder-app");
  let app: FastifyInstance;
  let base = "";
  let clock = new Date("2026-12-03T15:50:00Z");

  beforeAll(async () => {
    app = await createApp({
      cfg,
      db,
      anthropic: createAnthropic(cfg),
      voice: createVoice(cfg),
      speechCache: createSpeechCache(),
      agents,
      now: () => clock,
      timeZone: LONDON,
      reminderIntervalMs: 40,
    });
    base = await app.listen({ port: 0, host: "127.0.0.1" });
  });
  afterAll(async () => {
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("creates, lists, edits, snoozes and finishes reminders", async () => {
    const bad = await app.inject({ method: "POST", url: "/api/reminders", payload: { text: "x", at: "2026-12-03T09:00" } });
    assert.equal(bad.statusCode, 400);
    assert.equal(bad.json().reason, "past");
    assert.equal((await app.inject({ method: "POST", url: "/api/reminders", payload: { text: "", at: "2026-12-03T19:00" } })).statusCode, 400);

    const created = await app.inject({ method: "POST", url: "/api/reminders", payload: { text: " call  mum ", at: "2026-12-03T18:00" } });
    assert.equal(created.statusCode, 201);
    const reminder = created.json().reminder;
    assert.deepEqual(
      { ...reminder, id: 0 },
      {
        id: 0,
        text: "call mum",
        dueAt: "2026-12-03T18:00:00.000Z",
        dueLocal: "today at 6:00 pm",
        status: "pending",
        late: false,
        agentId: null,
        threadId: null,
        firedAt: null,
        seenAt: null,
        cancelledAt: null,
        createdAt: "2026-12-03T15:50:00.000Z",
        messageId: null,
      },
    );
    const offset = await app.inject({ method: "POST", url: "/api/reminders", payload: { text: "bins", at: "2026-12-04T20:00:00+01:00", agentId: "yuri" } });
    assert.equal(offset.json().reminder.dueAt, "2026-12-04T19:00:00.000Z");
    assert.equal(offset.json().reminder.dueLocal, "tomorrow at 7:00 pm");

    const patched = await app.inject({ method: "PATCH", url: `/api/reminders/${reminder.id}`, payload: { text: "call mum back", at: "2026-12-03T18:30" } });
    assert.equal(patched.statusCode, 200);
    assert.equal(patched.json().reminder.text, "call mum back");
    assert.equal(patched.json().reminder.dueAt, "2026-12-03T18:30:00.000Z");
    assert.equal((await app.inject({ method: "PATCH", url: `/api/reminders/${reminder.id}`, payload: {} })).statusCode, 400);
    assert.equal((await app.inject({ method: "PATCH", url: "/api/reminders/9999", payload: { text: "x" } })).statusCode, 404);

    const list = (await app.inject({ method: "GET", url: "/api/reminders" })).json();
    assert.deepEqual(list.pending.map((r: { text: string }) => r.text), ["call mum back", "bins"]);
    assert.deepEqual(list.recent, []);

    const done = await app.inject({ method: "POST", url: `/api/reminders/${offset.json().reminder.id}/done` });
    assert.equal(done.json().reminder.status, "done");
    // Done is not pending: no more edits.
    const locked = await app.inject({ method: "PATCH", url: `/api/reminders/${offset.json().reminder.id}`, payload: { text: "x" } });
    assert.equal(locked.statusCode, 409);
    assert.equal(locked.json().reason, "not-pending");

    const snoozed = await app.inject({ method: "POST", url: `/api/reminders/${offset.json().reminder.id}/snooze`, payload: { minutes: 15 } });
    assert.equal(snoozed.json().reminder.status, "pending");
    assert.equal(snoozed.json().reminder.dueAt, "2026-12-03T16:05:00.000Z");
    assert.equal((await app.inject({ method: "POST", url: `/api/reminders/${reminder.id}/snooze`, payload: { minutes: 0 } })).statusCode, 400);
  });

  it("cancels with Undo for ten minutes, and not after", async () => {
    const created = (await app.inject({ method: "POST", url: "/api/reminders", payload: { text: "stretch", at: "2026-12-03T20:00" } })).json().reminder;
    const cancelled = await app.inject({ method: "DELETE", url: `/api/reminders/${created.id}` });
    assert.equal(cancelled.statusCode, 200);
    assert.equal(cancelled.json().reminder.status, "cancelled");
    assert.equal(cancelled.json().undoMs, 600_000);
    assert.equal(cancelled.json().restoreBefore, "2026-12-03T16:00:00.000Z");
    const listed = (await app.inject({ method: "GET", url: "/api/reminders" })).json();
    assert.equal(listed.pending.some((r: { id: number }) => r.id === created.id), false);
    // Undo can be offered again after a reload: the cancel is listed with its deadline.
    assert.equal(listed.undoMs, 600_000);
    assert.equal(listed.now, clock.toISOString());
    assert.deepEqual(
      listed.cancelled.filter((r: { id: number }) => r.id === created.id).map((r: { status: string; restoreBefore: string }) => [r.status, r.restoreBefore]),
      [["cancelled", "2026-12-03T16:00:00.000Z"]],
    );
    const start = clock;
    clock = new Date(start.getTime() + 9 * MIN);
    const restored = await app.inject({ method: "POST", url: `/api/reminders/${created.id}/restore` });
    assert.equal(restored.statusCode, 200);
    assert.equal(restored.json().reminder.status, "pending");
    assert.equal((await app.inject({ method: "POST", url: `/api/reminders/${created.id}/restore` })).json().reason, "not-cancelled");

    await app.inject({ method: "DELETE", url: `/api/reminders/${created.id}` });
    clock = new Date(clock.getTime() + 11 * MIN);
    // Past the window it is no longer offered.
    assert.equal((await app.inject({ method: "GET", url: "/api/reminders" })).json().cancelled.some((r: { id: number }) => r.id === created.id), false);
    const late = await app.inject({ method: "POST", url: `/api/reminders/${created.id}/restore` });
    assert.equal(late.statusCode, 404);
    assert.equal(late.json().reason, "expired");
    assert.equal(db.reminders.get(created.id)?.status, "cancelled");
    clock = start;
  });

  it("pushes reminders as they fire, re-sends unseen ones on connect, and stops once seen", async () => {
    const thread = db.createThread("events-1", "Chat", clock.toISOString(), "yuri");
    const due = db.reminders.add({ text: "take the pasta off", dueAt: new Date(clock.getTime() + MIN).toISOString(), threadId: thread.id, agentId: "sonora", now: clock.toISOString() });
    // Connected while it comes due: it arrives live.
    const live = readEvents(`${base}/api/events`, 400);
    await new Promise((resolve) => setTimeout(resolve, 100));
    clock = new Date(clock.getTime() + MIN + 1000);
    const livebody = await live;
    assert.match(livebody, /^: connected/);
    assert.match(livebody, /event: reminder\ndata: .*"text":"take the pasta off"/);
    const payload = JSON.parse(livebody.split("event: reminder\ndata: ")[1]!.split("\n")[0]!);
    assert.deepEqual(Object.keys(payload).sort(), ["agentId", "dueAt", "firedAt", "id", "late", "line", "messageId", "speakHere", "text", "threadId"]);
    // Only this machine's apps are open, and nobody used a phone: the Mac says it.
    assert.equal(payload.speakHere, true);
    assert.equal(payload.id, due.id);
    // Sunny set it; Yuri, on stage, says it.
    assert.equal(payload.agentId, "yuri");
    assert.equal(payload.line, "It's time: take the pasta off.");

    // The page reopens: the unseen nudge comes again.
    const reopened = await readEvents(`${base}/api/events`);
    assert.match(reopened, new RegExp(`event: reminder\\ndata: \\{"id":${due.id},`));
    // Sent again, not new: the page shows it where it is and never switches chats for it.
    assert.match(reopened, /"replay":true/);
    assert.equal((await app.inject({ method: "POST", url: `/api/reminders/${due.id}/seen` })).json().reminder.seenAt, clock.toISOString());
    const after = await readEvents(`${base}/api/events`);
    assert.match(after, /^: connected/);
    assert.doesNotMatch(after, new RegExp(`"id":${due.id},`));
    assert.equal((await app.inject({ method: "POST", url: "/api/reminders/9999/seen" })).statusCode, 404);

    const recent = (await app.inject({ method: "GET", url: "/api/reminders" })).json().recent;
    assert.ok(recent.some((r: { id: number; status: string }) => r.id === due.id && r.status === "fired"));
    const logged = db.listUsageEvents({ kind: "info" }).find((event) => event.detail === "reminder fired: take the pasta off");
    assert.ok(logged);
  });

  it("pushes a shared-settings change to open pages, and nothing when nothing changed", async () => {
    const live = readEvents(`${base}/api/events`, 300);
    await new Promise((resolve) => setTimeout(resolve, 50));
    await app.inject({ method: "PATCH", url: "/api/settings", payload: { speakReplies: false } });
    await app.inject({ method: "PATCH", url: "/api/settings", payload: { speakReplies: false } });
    const body = await live;
    const sent = body.split("event: settings\ndata: ").slice(1).map((chunk) => JSON.parse(chunk.split("\n")[0]!));
    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0].changed, ["speakReplies"]);
    assert.deepEqual(sent[0].speakReplies, { value: false, source: "owner" });
    await app.inject({ method: "PATCH", url: "/api/settings", payload: { speakReplies: null } });
  });

  it("takes a notification's Done or Snooze only for the going-off it showed, still waiting", async () => {
    const reminder = db.reminders.add({ text: "feed the cat", dueAt: clock.toISOString(), threadId: null, agentId: null, now: clock.toISOString() });
    const firedAt = clock.toISOString();
    assert.ok(db.reminders.claimFired(reminder.id, firedAt, false));
    const stale = await app.inject({ method: "POST", url: `/api/reminders/${reminder.id}/snooze`, payload: { minutes: 10, firedAt: "2026-01-01T00:00:00.000Z" } });
    assert.equal(stale.statusCode, 409);
    assert.equal(stale.json().reason, "stale");
    const done = await app.inject({ method: "POST", url: `/api/reminders/${reminder.id}/done`, payload: { firedAt } });
    assert.equal(done.statusCode, 200);
    assert.equal(done.json().reminder.status, "done");
    // Done on the page first, then Snooze from the old notification: it stays done.
    const late = await app.inject({ method: "POST", url: `/api/reminders/${reminder.id}/snooze`, payload: { minutes: 10, firedAt } });
    assert.equal(late.statusCode, 409);
    assert.equal(late.json().error, "That reminder has changed since; open Reminders to see where it is");
    assert.equal(db.reminders.get(reminder.id)?.status, "done");
    // The page's own calls carry no firedAt and work as before.
    assert.equal((await app.inject({ method: "POST", url: `/api/reminders/${reminder.id}/done` })).statusCode, 200);
  });

  it("takes a phone notification's Done or Snooze only while the reminder keeps the time it was scheduled for", async () => {
    const dueAt = new Date(clock.getTime() + 30 * MIN).toISOString();
    const reminder = db.reminders.add({ text: "water the plants", dueAt, threadId: null, agentId: null, now: clock.toISOString() });
    // Given another time since: the old notification is stale.
    const moved = await app.inject({ method: "POST", url: `/api/reminders/${reminder.id}/snooze`, payload: { minutes: 10, dueAt: new Date(clock.getTime() + 5 * MIN).toISOString() } });
    assert.equal(moved.statusCode, 409);
    assert.equal(moved.json().reason, "stale");
    // Same instant written another way still matches; still pending (the phone rang before the hub fired it).
    const snoozed = await app.inject({ method: "POST", url: `/api/reminders/${reminder.id}/snooze`, payload: { minutes: 10, dueAt: dueAt.replace(".000Z", "Z") } });
    assert.equal(snoozed.statusCode, 200);
    const next = snoozed.json().reminder.dueAt;
    assert.equal(next, new Date(clock.getTime() + 10 * MIN).toISOString());
    // The snooze's own notification can finish it.
    assert.equal((await app.inject({ method: "POST", url: `/api/reminders/${reminder.id}/done`, payload: { dueAt: dueAt } })).json().reason, "stale");
    const done = await app.inject({ method: "POST", url: `/api/reminders/${reminder.id}/done`, payload: { dueAt: next } });
    assert.equal(done.json().reminder.status, "done");
    // Done is final: a second tap from an older notification doesn't count.
    assert.equal((await app.inject({ method: "POST", url: `/api/reminders/${reminder.id}/snooze`, payload: { minutes: 10, dueAt: next } })).statusCode, 409);
  });

  it("takes a phone's offline Snooze as the time it rang at, and skips one whose time has passed", async () => {
    const dueAt = new Date(clock.getTime() + 30 * MIN).toISOString();
    const reminder = db.reminders.add({ text: "feed the cat", dueAt, threadId: null, agentId: null, now: clock.toISOString() });
    const snooze = (payload: Record<string, unknown>) => app.inject({ method: "POST", url: `/api/reminders/${reminder.id}/snooze`, payload });
    assert.equal((await snooze({ minutes: 10, until: dueAt, dueAt })).statusCode, 400, "minutes or until, not both");
    assert.equal((await snooze({ until: "soon", dueAt })).statusCode, 400);
    assert.equal((await snooze({ until: new Date(clock.getTime() + 8 * 24 * 60 * MIN).toISOString(), dueAt })).statusCode, 400);
    const until = new Date(clock.getTime() + 40 * MIN).toISOString();
    const moved = await snooze({ until, dueAt });
    assert.equal(moved.statusCode, 200);
    assert.equal(moved.json().reminder.dueAt, until);
    // A tap kept offline arrives after its snooze already rang on the phone: nothing moves, the going-off is seen.
    const passed = await snooze({ until: new Date(clock.getTime() - MIN).toISOString(), dueAt: until });
    assert.equal(passed.statusCode, 200);
    assert.equal(passed.json().skipped, true);
    assert.equal(passed.json().reminder.dueAt, until);
    // Then its Done, sent with the time the hub has, finishes it.
    assert.equal((await app.inject({ method: "POST", url: `/api/reminders/${reminder.id}/done`, payload: { dueAt: until } })).json().reminder.status, "done");
  });

  it("pushes how many memories wait for the owner's OK: on connect, and when a change moves it", async () => {
    const first = await readEvents(`${base}/api/events`, 150);
    assert.match(first, /event: memories\ndata: \{"waiting":0\}/);
    const live = readEvents(`${base}/api/events`, 500);
    await new Promise((resolve) => setTimeout(resolve, 50));
    // A companion's proposal lands with a turn; any change the hub takes after it is when it's counted.
    const proposal = db.memory.save({ content: "The owner likes rainy walks.", status: "proposed", agentId: "yuri", now: clock.toISOString() });
    assert.equal(db.memory.countProposed(), 1);
    await app.inject({ method: "POST", url: "/api/memories", payload: { content: "The owner's plant is called Basil." } });
    // Nothing moved the count: nothing sent.
    await app.inject({ method: "POST", url: "/api/memories", payload: { content: "The owner's plant is called Basil." } });
    await app.inject({ method: "POST", url: `/api/memories/${proposal.memory.id}/reject` });
    const body = await live;
    const sent = body.split("event: memories\ndata: ").slice(1).map((chunk) => JSON.parse(chunk.split("\n")[0]!));
    assert.deepEqual(sent, [{ waiting: 0 }, { waiting: 1 }, { waiting: 0 }]);
  });

  it("gives one that went off a new time: pending again, nothing left of the firing, and it goes off again then", async () => {
    const start = clock;
    const thread = db.createThread("resched-1", "Chat", clock.toISOString(), "nef");
    const due = db.reminders.add({ text: "move the car", dueAt: new Date(clock.getTime() + MIN).toISOString(), threadId: thread.id, agentId: null, now: clock.toISOString() });
    clock = new Date(start.getTime() + MIN + 1000);
    fireDueReminders({ db, now: clock, timeZone: LONDON });
    const fired = db.reminders.get(due.id)!;
    assert.equal(fired.status, "fired");
    assert.ok(fired.message_id);

    // Words alone can't change one that went off; a time in the past is refused.
    const wordsOnly = await app.inject({ method: "PATCH", url: `/api/reminders/${due.id}`, payload: { text: "move the van" } });
    assert.equal(wordsOnly.statusCode, 409);
    assert.equal(wordsOnly.json().reason, "not-pending");
    const past = await app.inject({ method: "PATCH", url: `/api/reminders/${due.id}`, payload: { at: "2026-12-03T15:00" } });
    assert.equal(past.statusCode, 400);
    assert.equal(past.json().reason, "past");
    assert.equal(db.reminders.get(due.id)?.status, "fired");

    const moved = await app.inject({ method: "PATCH", url: `/api/reminders/${due.id}`, payload: { text: "move the van", at: "2026-12-03T19:15" } });
    assert.equal(moved.statusCode, 200);
    const view = moved.json().reminder;
    assert.equal(view.status, "pending");
    assert.equal(view.text, "move the van");
    assert.equal(view.dueAt, "2026-12-03T19:15:00.000Z");
    assert.equal(view.dueLocal, "today at 7:15 pm");
    assert.equal(view.firedAt, null);
    assert.equal(view.seenAt, null);
    assert.equal(view.late, false);
    assert.equal(db.reminders.get(due.id)?.message_id, null);
    // Not re-sent as an unseen nudge, and listed as coming up, not in the past week.
    assert.equal(db.reminders.unseenFired().some((r) => r.id === due.id), false);
    const lists = (await app.inject({ method: "GET", url: "/api/reminders" })).json();
    assert.equal(lists.pending.some((r: { id: number }) => r.id === due.id), true);
    assert.equal(lists.recent.some((r: { id: number }) => r.id === due.id), false);

    assert.equal(fireDueReminders({ db, now: new Date("2026-12-03T19:14:00Z"), timeZone: LONDON }).some((e) => e.id === due.id), false);
    const again = fireDueReminders({ db, now: new Date("2026-12-03T19:15:05Z"), timeZone: LONDON }).find((e) => e.id === due.id);
    assert.ok(again);
    assert.equal(again.late, false);
    assert.equal(again.text, "move the van");

    // Done stays done.
    await app.inject({ method: "POST", url: `/api/reminders/${due.id}/done` });
    const locked = await app.inject({ method: "PATCH", url: `/api/reminders/${due.id}`, payload: { at: "2026-12-03T21:00" } });
    assert.equal(locked.statusCode, 409);
    clock = start;
  });
});

describe("reminders in a turn", () => {
  const { dir, cfg, db } = tempDb("reminder-turn");
  afterAll(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  type Captured = { system: string; tools: string; history: unknown[]; trailing: string; round?: ToolRound };
  const captured: Captured[] = [];
  /** A scripted model: calls set_reminder when the owner asked for one. */
  const anthropic: ReturnType<typeof createAnthropic> = {
    health: async () => ({ ok: true, detail: "scripted" }),
    async streamReply(args) {
      const seen: Captured = {
        system: args.system,
        tools: JSON.stringify(args.tools),
        history: [...args.history],
        trailing: args.trailingContext ?? "",
      };
      captured.push(seen);
      const raw = "mood happy 0.5\nSure thing.";
      args.handlers.onText(raw);
      const latest = args.history.at(-1)?.content ?? "";
      if (/remind me/.test(latest)) {
        seen.round = await args.onToolCalls!([{ id: "toolu_1", name: "set_reminder", input: { text: "call mum", in_minutes: 30 } }], { hiddenWords: false });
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

  it("adds the clock and list only to the trailing context, keeps the cached prefix, and sets the reminder", async () => {
    const voice = createVoice({ ...cfg, kokoroUrl: "http://127.0.0.1:59999" });
    const runTurn = createTurnRunner({
      cfg,
      db,
      anthropic,
      agents,
      liveSpeech: createLiveSpeech(),
      speech: createSpeechJobs({ cfg, voice, speechCache: createSpeechCache() }),
      logUsage: createUsageLog(db),
      log: { warn: () => {} },
    });
    const thread = db.createThread("turn-1", "New chat", new Date().toISOString(), "nef");
    const events: [string, unknown][] = [];
    const say = (content: string) => runTurn({ thread, content, source: "typed", speak: false, emit: (event, data) => events.push([event, data]) });
    await say("good morning");
    await say("remind me to call mum in half an hour");
    await say("what reminders do I have?");

    const [plain, ask, list] = captured as [Captured, Captured, Captured];
    // Same system prompt, same tools, same start of history: the cache holds.
    assert.equal(ask.system, plain.system);
    assert.equal(ask.tools, plain.tools);
    assert.equal(ask.tools, JSON.stringify(HUB_TOOLS));
    assert.equal(JSON.stringify(ask.history.slice(0, plain.history.length)), JSON.stringify(plain.history));
    assert.doesNotMatch(plain.trailing, /Right now it's|\[reminder #/);
    assert.match(ask.trailing, /\[context\] Right now it's \w+day \d{1,2} \w+ \d{4}, \d{1,2}:\d{2} [ap]m on the owner's clock \(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}, /);
    assert.match(ask.trailing, /\[context\] No reminders are waiting\./);
    // Asked about the list: the list, and no clock.
    assert.match(list.trailing, /\[reminder #\d+\] call mum — today at|\[reminder #\d+\] call mum — tomorrow at/);
    assert.doesNotMatch(list.trailing, /Right now it's/);

    const [reminder] = db.reminders.pending();
    assert.equal(reminder?.text, "call mum");
    assert.equal(reminder?.agent_id, "nef");
    assert.equal(reminder?.thread_id, thread.id);
    assert.equal(ask.round?.next, "speak");
    assert.match(ask.round!.results[0]!.content, /Reminder #\d+ set for .* \(in 30 min\)\. Reminders arrive while the hub is running/);
    const done = events.filter(([event]) => event === "done").map(([, data]) => data as { reminders: { set: { id: number }[] } });
    assert.deepEqual(done[1]!.reminders.set.map((r) => r.id), [reminder!.id]);
    assert.ok(db.listUsageEvents({ kind: "info" }).some((event) => event.detail?.startsWith("reminder set for ") && event.detail.endsWith(": call mum")));
  });

  it("lists pending reminders as [reminder #id] lines, at most as many as given", () => {
    const now = Date.parse("2026-12-03T15:50:00Z");
    const context =
      turnContext({
        speakerId: "nef",
        memories: [],
        notes: [],
        reminders: { now, timeZone: LONDON, clock: true, pending: [{ id: 4, text: "call mum", due_at: "2026-12-03T18:00:00.000Z" }] },
      }) ?? "";
    assert.match(context, /\[context\] Right now it's Thursday 3 December 2026, 3:50 pm on the owner's clock \(2026-12-03T15:50, Europe\/London\)/);
    assert.match(context, /\[reminder #4\] call mum — today at 6:00 pm/);
    // No reminder lines or clock when none were given (the lane line may still say reminders are hers).
    assert.doesNotMatch(turnContext({ speakerId: "yuri", memories: [], notes: [] }) ?? "", /\[reminder|Right now it's|No reminders/);
  });
});
