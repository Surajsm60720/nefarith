import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { createLifeosDrafts, nextQuestion, questionWords, startsLifeosAdd } from "./lifeos-draft.ts";
import { addEventInput, addFields, addReadBack, editEventInput } from "./lifeos-intents.ts";
import { clockText, durationSecondsOf, recurrenceOfInput, remindersOfInput, timeTextOf } from "./lifeos-normalise.ts";
import { CONTRACT_ENUMS } from "./lifeos-snapshot.ts";

/**
 * The LifeOS pipeline (13 Dec plan, item 3): what she sends is normalised and checked before anything is sent,
 * so LifeOS never turns a change down on its format, and a new event is asked about one question at a time.
 * No folder here: nothing is written.
 */

const TZ = "Asia/Kolkata";
const enums = { ...CONTRACT_ENUMS };
const fields = (params: Record<string, unknown>) => addFields(addEventInput.parse(params), enums, TZ);
const refuses = (params: Record<string, unknown>, pattern: RegExp) => assert.throws(() => fields(params), pattern);
/** LifeOS reads times with ISO8601DateFormatter's internet date-time: no fractions, a Z. */
const LIFEOS_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

describe("normalising what she sends", () => {
  it("reads times written loosely", () => {
    assert.equal(timeTextOf("2026-12-09 18:00"), "2026-12-09T18:00");
    assert.equal(timeTextOf("2026-12-09T6pm"), "2026-12-09T18:00");
    assert.equal(timeTextOf("2026-12-09 6:30 pm"), "2026-12-09T18:30");
    assert.equal(timeTextOf("2026-12-09T9:00+05:30"), "2026-12-09T09:00+05:30");
    assert.equal(clockText("12am"), "00:00");
    assert.equal(clockText("noon"), "12:00");
    assert.equal(clockText("13pm"), null);
  });

  it("reads lengths in words, minutes or h:mm", () => {
    for (const [said, seconds] of [["1h", 3600], ["90 min", 5400], ["1:30", 5400], ["2 hours 15 minutes", 8100], ["an hour", 3600], ["half an hour", 1800], ["1h30", 5400], ["2 and a half hours", 9000], [45, 2700]] as const) {
      assert.equal(durationSecondsOf(said), seconds, String(said));
    }
  });

  it("reads repeats the way people say them, in LifeOS's own names", () => {
    assert.deepEqual(recurrenceOfInput("every 2 weeks"), { frequency: "weekly", interval: 2 });
    assert.deepEqual(recurrenceOfInput("fortnightly"), { frequency: "weekly", interval: 2 });
    assert.deepEqual(recurrenceOfInput("every weekday"), { frequency: "weekly", daysOfWeek: [2, 3, 4, 5, 6] });
    assert.deepEqual(recurrenceOfInput("every monday and thursday"), { frequency: "weekly", daysOfWeek: [2, 5] });
    assert.deepEqual(recurrenceOfInput("quarterly"), { frequency: "everyNMonths", interval: 3 });
    assert.deepEqual(recurrenceOfInput("yearly"), { frequency: "everyNMonths", interval: 12 });
    assert.deepEqual(recurrenceOfInput({ frequency: "daily", daysOfWeek: ["Sat", "Sun"] }), { frequency: "weekly", daysOfWeek: [1, 7] });
    assert.deepEqual(recurrenceOfInput({ frequency: "everyNMonths", interval: 1 }), { frequency: "monthly" });
    assert.deepEqual(recurrenceOfInput({ days: ["mon"] }), { daysOfWeek: [2], frequency: "weekly" });
    assert.equal(recurrenceOfInput("no"), null);
  });

  it("reads reminders in words or shapes, as LifeOS's trigger kinds", () => {
    assert.deepEqual(remindersOfInput("30 minutes before"), [{ triggerKind: "relativeToStart", triggerInterval: -1800 }]);
    assert.deepEqual(remindersOfInput(["at 9pm", { ifNotDoneBy: "10pm" }, { minutesBefore: 15 }]), [
      { triggerKind: "fixedTime", at: "21:00" },
      { triggerKind: "ifNotCompletedBy", at: "22:00" },
      { triggerKind: "relativeToStart", triggerInterval: -900 },
    ]);
    assert.deepEqual(remindersOfInput("1 day before it ends at 8pm"), [{ triggerKind: "relativeToEnd", triggerInterval: -86_400, at: "20:00" }]);
    assert.deepEqual(remindersOfInput("none"), []);
    assert.deepEqual(remindersOfInput(null), []);
  });
});

describe("checking a whole event before it's sent", () => {
  const ley = { title: "Ley line", subCategory: "genshin", category: "game", eventType: "in-game event", start: "2026-12-09 6pm", duration: "1h" };

  it("sends times, a repeat's end and reminders in the exact form LifeOS reads", () => {
    const { fields: out, whole } = fields({ ...ley, recurrence: { frequency: "weekly", until: "2026-12-31" }, reminders: ["30 minutes before", "at 9pm if not done"] });
    assert.equal(out.start, "2026-12-09T12:30:00Z");
    assert.equal(out.durationSeconds, 3600);
    // The end of their last day, on their clock.
    assert.equal(out.recurrence!.end, "2026-12-31T18:29:59Z");
    assert.match(out.recurrence!.end!, LIFEOS_TIME);
    assert.deepEqual(out.notifications, [
      { triggerKind: "relativeToStart", triggerInterval: -1800, messageTemplate: "Reminder: {title}", isActive: true },
      { triggerKind: "ifNotCompletedBy", triggerDate: "2026-12-09T15:30:00Z", messageTemplate: "Reminder: {title}", isActive: true },
    ]);
    assert.match(addReadBack(whole, TZ), /repeating every week, reminders 30 min before the start and at 21:00 if not done$/);
  });

  it("puts an all-day event at their midnight, whatever time came with it", () => {
    const { fields: out } = fields({ title: "Trip", category: "irl", start: "2026-12-12T15:00", isAllDay: true });
    assert.equal(out.start, "2026-12-11T18:30:00Z");
  });

  it("refuses what LifeOS would turn down, before anything is sent", () => {
    refuses({ ...ley, recurrence: { frequency: "weekly", end: "2026-12-01" } }, /The repeat has to end after the event starts/);
    refuses({ ...ley, recurrence: { frequency: "weekly", end: "2026-12-31", count: 3 } }, /an end day or a number of times, not both/);
    refuses({ title: "Manga", category: "entertainment", subCategory: "Manga", start: "2026-12-09", reminders: "at 9pm" }, /reminders are only for IRL plans/);
    refuses({ title: "Gym", category: "irl", start: "2026-12-09T07:00", reminders: "at 6am if not done" }, /only for game events/);
    refuses({ ...ley, reminders: "1 day before it ends" }, /runs more than a day and doesn't repeat/);
    refuses({ title: "Gym", category: "irl", start: "2026-12-09T07:00", reminders: [{ at: "sometime" }] }, /day and time/);
    refuses({ title: "x", category: "irl", start: "2026-12-10", recurrence: "every blue moon" }, /isn't a repeat LifeOS knows/);
  });

  it("accepts a reminder change on an edit", () => {
    const parsed = editEventInput.parse({ ref: "abc123", reminders: "an hour before" });
    assert.deepEqual(parsed.notifications, [{ triggerKind: "relativeToStart", triggerInterval: -3600 }]);
  });
});

describe("one question at a time", () => {
  const ask = (params: Record<string, unknown>, asked = new Set<never>()) => nextQuestion(addEventInput.parse(params), enums, asked)?.field ?? null;

  it("asks what LifeOS needs first, then what it supports, in order", () => {
    assert.equal(ask({}), "title");
    assert.equal(ask({ title: "x" }), "category");
    assert.equal(ask({ title: "x", category: "game" }), "subCategory");
    assert.equal(ask({ title: "x", subCategory: "Genshin Impact" }), "eventType");
    assert.equal(ask({ title: "x", subCategory: "Other" }), "start");
    assert.equal(ask({ title: "x", category: "irl", start: "2026-12-09T10:00" }), "durationSeconds");
    assert.equal(ask({ title: "x", category: "irl", start: "2026-12-09" }), "recurrence");
    assert.equal(ask({ title: "x", category: "irl", start: "2026-12-09", recurrence: null }), "notifications");
    assert.equal(ask({ title: "x", category: "irl", start: "2026-12-09", recurrence: null, notifications: [] }), "locations");
    assert.equal(ask({ title: "x", category: "irl", start: "2026-12-09", recurrence: null, notifications: [], locations: [] }), "expenses");
    assert.equal(ask({ title: "x", category: "irl", start: "2026-12-09", recurrence: null, notifications: [], locations: [], expenses: null }), null);
    // Entertainment takes no reminder; a game without reminders in LifeOS ("Other") isn't asked one.
    assert.equal(ask({ title: "x", category: "entertainment", subCategory: "Anime", start: "2026-12-09", recurrence: null }), null);
    assert.equal(ask({ title: "x", subCategory: "Other", start: "2026-12-09", recurrence: "weekly" }), null);
    // A repeating IRL event isn't asked about expenses (LifeOS keeps them for one-off plans).
    assert.equal(ask({ title: "x", category: "irl", start: "2026-12-09", recurrence: "weekly", notifications: [], locations: [] }), null);
  });

  it("never asks an optional detail twice: a second call without it means they didn't want it", () => {
    let t = 0;
    const drafts = createLifeosDrafts(() => t);
    const first = drafts.merge("t1", "nef", { title: "Gym", category: "irl", start: "2026-12-09T07:00" });
    const q1 = nextQuestion(addEventInput.parse(first.params), enums, first.draft!.asked)!;
    assert.equal(q1.field, "durationSeconds");
    assert.match(questionWords(q1), /For anything they don't want, call again with durationSeconds: null/);
    drafts.asking(first.draft!, q1);
    // Their answer is the next owner turn: a call in it without the field means they didn't want it.
    drafts.newTurn(first.draft!);
    t += 1000;
    const second = drafts.merge("t1", "nef", {});
    assert.equal(second.params.title, "Gym");
    assert.equal(second.params.durationSeconds, null);
    assert.equal(nextQuestion(addEventInput.parse(second.params), enums, second.draft!.asked)!.field, "recurrence");
    // A different title is another event: nothing carries over.
    const other = drafts.merge("t1", "nef", { title: "Dentist" });
    assert.equal(other.params.start, undefined);
    // After 30 minutes it starts over.
    t += 31 * 60_000;
    assert.equal(drafts.get("t1", "nef"), null);
  });

  it("knows when they want to add an event to LifeOS", () => {
    for (const text of ["I want to add an event to LifeOS", "add an event to lifeos", "can you add something to my LifeOS?", "put a new entry in LifeOS", "new LifeOS event", "I'd like to create a LifeOS event", "LifeOSに予定を追加して"]) {
      assert.equal(startsLifeosAdd(text), true, text);
    }
    for (const text of ["what's in LifeOS today?", "what's my pity?", "add milk to the shopping list", "did LifeOS get my event?"]) assert.equal(startsLifeosAdd(text), false, text);
  });
});

describe("16 Dec, a real-model run: the params she guessed", () => {
  // The connector log's rows 209, 210, 216, 219 and 223: every one failed on a key, and she narrated the retry.
  const base = { title: "Lantern Rite", category: "game" };
  it("takes each guess as the field it meant", () => {
    const parse = (params: Record<string, unknown>) => addEventInput.parse(params);
    assert.deepEqual(parse({ ...base, game: "Genshin Impact", type: "bannerWindow", date: "2026-12-17", oneOff: true }), { ...base, subCategory: "Genshin Impact", eventType: "bannerWindow", start: "2026-12-17", recurrence: null });
    assert.deepEqual(parse({ ...base, game: "Honkai Star Rail", gameEventType: "bannerWindow", date: "2026-12-19", oneOff: true, reminder: false }), {
      ...base,
      subCategory: "Honkai Star Rail",
      eventType: "bannerWindow",
      start: "2026-12-19",
      recurrence: null,
      notifications: [],
    });
    assert.deepEqual(parse({ title: "海灯祭", date: "2026-12-17", category: "game", game: "Genshin Impact", type: "bannerWindow", recurring: false, notify: false }), {
      title: "海灯祭",
      category: "game",
      subCategory: "Genshin Impact",
      eventType: "bannerWindow",
      start: "2026-12-17",
      recurrence: null,
      notifications: [],
    });
    assert.deepEqual(parse({ ...base, game: "Genshin Impact", gameEventType: "bannerWindow", date: "2026-12-17", recurrence: "none", reminder: "30 minutes before" }), {
      ...base,
      subCategory: "Genshin Impact",
      eventType: "bannerWindow",
      start: "2026-12-17",
      recurrence: null,
      notifications: [{ triggerKind: "relativeToStart", triggerInterval: -1800 }],
    });
    assert.deepEqual(parse({ ...base, subCategory: "Genshin Impact", eventType: "bannerWindow", start: "2026-12-17T00:00:00", isAllDay: true, recurrence: null, notifications: [{ offsetSeconds: -1800 }] }).notifications, [
      { triggerKind: "relativeToStart", triggerInterval: -1800 },
    ]);
  });

  it("reads a bare yes to a repeat or a reminder as not yet said, and a time beside a day as one start", () => {
    const parsed = addEventInput.parse({ ...base, subCategory: "Genshin Impact", eventType: "bannerWindow", start: "2026-12-17", time: "18:00", recurring: true, reminder: true });
    assert.equal(parsed.start, "2026-12-17T18:00");
    assert.equal(parsed.recurrence, undefined);
    assert.equal(parsed.notifications, undefined);
    assert.deepEqual(addEventInput.parse({ ...base, game: "wuwa", eventType: "livestream", startDate: "2026-12-20", all_day: true }), { ...base, subCategory: "wuwa", eventType: "livestream", start: "2026-12-20", isAllDay: true });
  });
});
