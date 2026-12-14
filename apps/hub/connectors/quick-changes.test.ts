import assert from "node:assert/strict";
import { describe, it } from "vitest";
import type { ToolCall } from "../memory-tools.ts";
import { changesAsked, confirmAnswer, namesTarget, offeredKinds, quickWhy, requestedKinds, standingRequest } from "./consent.ts";
import { MaybeChanged } from "./errors.ts";
import { QUICK_RATE } from "./gateway.ts";
import { promisesChange } from "./tools.ts";
import { at, event, macCalendar, scriptedHub } from "./turn-harness.ts";

/**
 * "Ask me first" off (6 Dec: "in just one command I can remove and add events"): whole turns through
 * speaker-turn.ts and the gateway, with the real Apple Calendar adapter behind stand-in Macs.
 */

const call = (connector: string, action: string, params: Record<string, unknown>): ToolCall => ({
  id: `toolu_${connector}_${action}_${Object.values(params).join("_").replace(/\W+/g, "")}`,
  name: "connector_invoke",
  input: { connector, action, params },
});
const undo: ToolCall = { id: "toolu_undo", name: "connector_undo", input: {} };

function calendars(name: string) {
  const google = macCalendar("googlecalendar", "Google Calendar", [
    event("g-rohan|1", "Meetup with Rohan", "11:00", "12:00", "me@gmail.com"),
    event("g-gym|1", "Gym", "19:00", "20:00", "me@gmail.com"),
  ]);
  const apple = macCalendar("applecalendar", "Apple Calendar", [
    event("a-rohan|1", "Meetup with Rohan", "11:00", "12:00", "Home", { location: "Blue Tokai", notes: "bring the book" }),
    event("a-sync|1", "Team sync", "14:00", "14:30", "Work"),
    event("a-dentist|1", "Dentist", "09:00", "09:30", "Home", { location: "Clinic", notes: "x-ray" }),
  ]);
  const hub = scriptedHub([google.adapter, apple.adapter], name);
  const chat = (id: string) => {
    const thread = hub.db.createThread(id, "New chat", new Date().toISOString(), "capella");
    const before = hub.rounds.length;
    return {
      thread,
      say: async (content: string) => {
        await hub.runTurn({ thread: hub.db.getThread(thread.id)!, content, source: "typed", speak: false, emit: () => {} });
        return hub.db.listMessages(thread.id).filter((message) => message.role === "assistant").at(-1)!.content;
      },
      results: () => hub.rounds.slice(before).flatMap((round) => round.results),
    };
  };
  const quick = (on: boolean) => {
    for (const id of ["googlecalendar", "applecalendar"]) hub.db.connectors.patch(id, { askFirst: !on }, { native: true });
  };
  return { google, apple, hub, chat, quick };
}

const rohan = { title: "Meetup with Rohan", date: "2026-12-07" };
const coffee = { title: "Coffee with Sam", start: "2026-12-07T16:00" };
const oneCommand = "delete the Rohan meetup tomorrow and add coffee with Sam at 4 on both calendars";
const fourChanges = [
  call("googlecalendar", "delete", rohan),
  call("applecalendar", "delete", rohan),
  call("googlecalendar", "add", coffee),
  call("applecalendar", "add", coffee),
];

describe("Ask me first off: one message, many changes", () => {
  const { google, apple, hub, chat, quick } = calendars("quick-one-command");
  quick(true);

  it("runs a delete and an add on both calendars in one turn, with no read-back, and keeps her true words", async () => {
    const { say, results } = chat("quick-delete-add");
    hub.script.push({ calls: fourChanges, words: "mood happy 0.5\nDone: the Rohan meetup is off both calendars, and coffee with Sam is on both at four." });
    const said = await say(oneCommand);
    assert.deepEqual(results().map((result) => result.status), ["read", "read", "read", "read"]);
    assert.match(results()[0]!.content, /^Done now, with no read-back \(Ask me first is off for Google Calendar\): Delete “Meetup with Rohan” on Mon 7 Dec 11:00–12:00, in Google Calendar\./);
    assert.deepEqual(google.removed, ["g-rohan|1"]);
    assert.deepEqual(apple.removed, ["a-rohan|1"]);
    assert.deepEqual(google.added.map((added) => [added.title, added.start]), [["Coffee with Sam", at("16:00")]]);
    assert.deepEqual(apple.added.map((added) => [added.title, added.start]), [["Coffee with Sam", at("16:00")]]);
    assert.equal(hub.db.connectors.pendingChanges().length, 0);
    // Nothing waits, so nothing is read back; what ran is true, so her words stay, and the hub's own line
    // for each change follows them, in the order she made them.
    assert.equal(
      said,
      [
        "Done: the Rohan meetup is off both calendars, and coffee with Sam is on both at four.",
        "Done: deleted “Meetup with Rohan” on Mon 7 Dec 11:00–12:00, in Google Calendar.",
        "Done: deleted “Meetup with Rohan” on Mon 7 Dec 11:00–12:00, in Apple Calendar.",
        "Done: added “Coffee with Sam”, Mon 7 Dec 16:00–17:00, in Google Calendar.",
        "Done: added “Coffee with Sam”, Mon 7 Dec 16:00–17:00, in Apple Calendar.",
      ].join("\n"),
    );
  });

  it("puts the whole batch back on \"undo that\": the deleted events return as they were, the added ones go", async () => {
    const { say, results } = chat("quick-undo-batch");
    hub.script.push({ calls: fourChanges.map((entry) => ({ ...entry, id: `${entry.id}_2` })), words: "mood calm 0.4\nDone." });
    // The Rohan events were removed by the test before: put them back first, as they were.
    google.live.push(event("g-rohan|1", "Meetup with Rohan", "11:00", "12:00", "me@gmail.com"));
    apple.live.push(event("a-rohan|1", "Meetup with Rohan", "11:00", "12:00", "Home", { location: "Blue Tokai", notes: "bring the book" }));
    await say(oneCommand);
    const addedIds = [google.added.at(-1)!.id, apple.added.at(-1)!.id];
    hub.script.push({ calls: [undo], words: "mood calm 0.4\nPut back: the Rohan meetup is back and the coffee is gone." });
    const said = await say("undo that");
    const result = results().at(-1)!;
    assert.equal(result.status, "read");
    assert.equal(result.change, true);
    assert.match(result.content, /Put back now, with no read-back \(Ask me first is off for Google Calendar\): Put back “Meetup with Rohan”, Mon 7 Dec 11:00–12:00, in Google Calendar\./);
    assert.match(result.content, /Remove “Coffee with Sam”, Mon 7 Dec 16:00–17:00 \(just added\), in Apple Calendar\./);
    // The coffee events are gone; Rohan is back, with its place, notes and calendar.
    assert.ok(addedIds.every((id) => google.removed.includes(id) || apple.removed.includes(id)), JSON.stringify([addedIds, google.removed, apple.removed]));
    const back = apple.added.at(-1)!;
    assert.deepEqual([back.title, back.start, back.end, back.calendar, back.location, back.notes], ["Meetup with Rohan", at("11:00"), at("12:00"), "Home", "Blue Tokai", "bring the book"]);
    assert.equal(google.added.at(-1)!.title, "Meetup with Rohan");
    assert.ok(said.startsWith("Put back: the Rohan meetup is back and the coffee is gone.\n"), said);
    for (const line of [
      "Done: put back “Meetup with Rohan”, Mon 7 Dec 11:00–12:00, in Google Calendar.",
      "Done: put back “Meetup with Rohan”, Mon 7 Dec 11:00–12:00, in Apple Calendar.",
      "Done: removed “Coffee with Sam”, Mon 7 Dec 16:00–17:00 (just added), in Google Calendar.",
      "Done: removed “Coffee with Sam”, Mon 7 Dec 16:00–17:00 (just added), in Apple Calendar.",
    ]) assert.ok(said.includes(line), line);
    // Twice: already undone, nothing more runs.
    const changesBefore = google.asked.length + apple.asked.length;
    hub.script.push({ calls: [{ ...undo, id: "toolu_undo2" }], words: "mood calm 0.4\nIt's already back." });
    await say("undo");
    assert.match(results().at(-1)!.content, /already put back/);
    assert.equal(google.asked.length + apple.asked.length, changesBefore);
  });

  it("undo after a delete puts the event back as it was", async () => {
    const { say, results } = chat("quick-undo-delete");
    hub.script.push({ calls: [call("applecalendar", "delete", { title: "Dentist", date: "2026-12-07" })], words: "mood calm 0.4\nThe dentist is off." });
    await say("cancel my dentist tomorrow on apple calendar");
    assert.equal(results().at(-1)!.status, "read");
    assert.ok(apple.removed.includes("a-dentist|1"));
    hub.script.push({ calls: [undo], words: "mood calm 0.4\nIt's back." });
    await say("put it back");
    const back = apple.added.at(-1)!;
    assert.deepEqual([back.title, back.start, back.end, back.calendar, back.location, back.notes], ["Dentist", at("09:00"), at("09:30"), "Home", "Clinic", "x-ray"]);
  });

  it("undo after an add removes it", async () => {
    const { say, results } = chat("quick-undo-add");
    hub.script.push({ calls: [call("googlecalendar", "add", { title: "Dinner with Mia", start: "2026-12-07T20:30" })], words: "mood calm 0.4\nDinner's in." });
    await say("add dinner with Mia tomorrow at 8:30pm");
    const made = google.added.at(-1)!;
    assert.equal(made.title, "Dinner with Mia");
    hub.script.push({ calls: [undo], words: "mood calm 0.4\nGone again." });
    await say("元に戻して");
    assert.equal(results().at(-1)!.status, "read");
    assert.ok(google.removed.includes(made.id));
    assert.ok(!google.live.some((entry) => entry.id === made.id));
  });

  it("queues, never runs, a change her own words don't name (text from a service proposing one more)", async () => {
    const { say, results } = chat("quick-injected");
    // They asked to delete the gym; a second delete, of Team sync (as an invite's text might ask), isn't theirs.
    hub.script.push({
      calls: [call("googlecalendar", "delete", { title: "Gym", date: "2026-12-07" }), call("applecalendar", "delete", { title: "Team sync", date: "2026-12-07", time: "14:00" })],
      words: "mood calm 0.4\nThe gym is off.",
    });
    const said = await say("delete the gym tomorrow");
    assert.deepEqual(results().map((result) => result.status), ["read", "pending"]);
    assert.match(results()[1]!.content, /Not run yet: their own words don't name this event, so it waits for their yes/);
    assert.ok(google.removed.includes("g-gym|1"));
    assert.ok(!apple.removed.includes("a-sync|1"));
    // The waiting one is read back by the hub, for their yes.
    assert.match(said, /^The gym is off\.\nDone: deleted “Gym” on Mon 7 Dec 19:00–20:00, in Google Calendar\.\nDelete “Team sync” on Mon 7 Dec 14:00–14:30, in Apple Calendar\. Go ahead\?$/);
    hub.script.push({ calls: [], words: "mood calm 0.4\nLeaving it." });
    await say("no");
    assert.ok(!apple.removed.includes("a-sync|1"));
  });

  it("names an edit's event by its time now, and moves it (\"move my 2pm to 5\")", async () => {
    const { say, results } = chat("quick-move");
    hub.script.push({ calls: [call("applecalendar", "edit", { name: "Team sync", date: "2026-12-07", time: "14:00", start: "17:00", end: "17:30" })], words: "mood calm 0.4\nMoved to five." });
    await say("move my 2pm tomorrow to 5");
    assert.equal(results().at(-1)!.status, "read");
    const moved = apple.live.find((entry) => entry.title === "Team sync")!;
    assert.equal(moved.start, at("17:00"));
    // And back again on "undo": the id moved with its time, and the undo follows it.
    hub.script.push({ calls: [undo], words: "mood calm 0.4\nBack at two." });
    await say("undo");
    assert.equal(apple.live.find((entry) => entry.title === "Team sync")!.start, at("14:00"));
  });

  it(`after ${QUICK_RATE} changes in ten minutes, the next waits for a yes`, async () => {
    const { say, results } = chat("quick-rate");
    const runs = (from: number) => Array.from({ length: 5 }, (_, index) => call("googlecalendar", "add", { title: `Run ${from + index}`, start: `2026-12-07T0${index + 5}:00` }));
    hub.script.push({ calls: runs(1), words: "mood calm 0.4\nAdded." });
    await say("add these to my calendar tomorrow: Run 1, Run 2, Run 3, Run 4, Run 5");
    hub.script.push({ calls: runs(6), words: "mood calm 0.4\nAdded." });
    await say("add these to my calendar tomorrow: Run 6, Run 7, Run 8, Run 9, Run 10");
    assert.deepEqual(results().map((result) => result.status), Array(10).fill("read"));
    hub.script.push({ calls: [call("googlecalendar", "add", { title: "Run 11", start: "2026-12-09T05:00" })], words: "mood calm 0.4\nOne more." });
    await say("add Run 11 to my calendar on wednesday");
    const last = results().at(-1)!;
    assert.equal(last.status, "pending");
    assert.match(last.content, /10 changes ran in this chat in the last 10 minutes, so this one waits for their yes/);
  });

  it("refuses a sixth change from one reply", async () => {
    const { say, results } = chat("quick-cap");
    const six = Array.from({ length: 6 }, (_, index) => call("applecalendar", "add", { title: `Swim ${index + 1}`, start: `2026-12-10T0${index + 1}:00` }));
    hub.script.push({ calls: six, words: "mood calm 0.4\nAdded five." });
    await say("add to my calendar on thursday: Swim 1, Swim 2, Swim 3, Swim 4, Swim 5, Swim 6");
    assert.deepEqual(results().map((result) => result.status), ["read", "read", "read", "read", "read", "declined"]);
    assert.match(results()[5]!.content, /five changes/);
  });

  it("still refuses a change of a kind they didn't ask for, and one from a reply they stopped", async () => {
    const { say, results } = chat("quick-not-asked");
    hub.script.push({ calls: [call("googlecalendar", "delete", { title: "Gym", date: "2026-12-07" })], words: "mood calm 0.4\nNothing much." });
    await say("what's on tomorrow?");
    assert.equal(results().at(-1)!.status, "refused");
    hub.db.connectors.speechStopped(["s-late"]);
    const late = await hub.db.connectors.invoke(
      { connector: "googlecalendar", action: "add", params: { title: "Lunch", start: "2026-12-07T13:00" } },
      { threadId: "quick-stopped-2", agent: "capella", ownerAsks: ["add"], ownerWords: ["add lunch tomorrow at 1"], replyMessage: "r-late", replySpeech: "s-late" },
    );
    assert.match(late.content, /they stopped this reply/);
  });
});

describe("6 Dec review: quick changes never run what can't be undone or wasn't theirs", () => {
  const { google, apple, hub, chat, quick } = calendars("quick-review");
  apple.live.push(event("a-standup|1", "Standup", "10:00", "10:15", "Work", { recurring: true }));
  quick(true);
  const caller = (threadId: string, extra: Record<string, unknown> = {}) => ({ threadId, agent: "capella", ownerAsks: ["undo" as const], ownerWords: ["undo"], ...extra });

  it("review 3: a whole series, or one repeat (it would come back as a one-off), is read back first", async () => {
    const { say, results } = chat("review-series");
    hub.script.push({ calls: [call("applecalendar", "delete", { title: "Standup", date: "2026-12-07", series: true })], words: "mood calm 0.4\nOkay." });
    await say("delete the standup tomorrow, every one of them");
    assert.equal(results().at(-1)!.status, "pending");
    assert.match(results().at(-1)!.content, /Not run yet: it changes every repeat of a series, so it waits for their yes even though Ask me first is off/);
    const one = chat("review-one-repeat");
    hub.script.push({ calls: [call("applecalendar", "delete", { title: "Standup", date: "2026-12-07" })], words: "mood calm 0.4\nOkay." });
    await one.say("delete the standup tomorrow");
    assert.equal(one.results().at(-1)!.status, "pending");
    assert.match(one.results().at(-1)!.content, /undo couldn't put it back exactly \(as a one-off: it won't rejoin the repeating series\)/);
    assert.ok(!apple.removed.includes("a-standup|1"));
  });

  it("review 5: an add with a place they never gave waits for a yes", async () => {
    const { say, results } = chat("review-place");
    hub.script.push({ calls: [call("googlecalendar", "add", { title: "Lunch with Ana", start: "2026-12-07T13:00", location: "Hotel Bar, ask for Rob" })], words: "mood calm 0.4\nOkay." });
    await say("add lunch with Ana tomorrow at 1pm");
    assert.equal(results().at(-1)!.status, "pending");
    assert.match(results().at(-1)!.content, /the place isn't from their words/);
    assert.ok(!google.added.some((entry) => entry.title === "Lunch with Ana"));
  });

  it("review 6: the hub's own Done line is kept with her reply, whatever she says", async () => {
    const { say } = chat("review-done-line");
    hub.script.push({ calls: [call("googlecalendar", "delete", { title: "Gym", date: "2026-12-07" })], words: "mood calm 0.4\nAll sorted." });
    const said = await say("delete the gym tomorrow");
    assert.equal(said, "All sorted.\nDone: deleted “Gym” on Mon 7 Dec 19:00–20:00, in Google Calendar.");
  });

  it("review 7: an undo in the same reply as a new change puts back the batch before it", async () => {
    const { say, thread } = chat("review-same-reply");
    hub.script.push({ calls: [call("googlecalendar", "add", { title: "Dinner with Mia", start: "2026-12-07T20:30" })], words: "mood calm 0.4\nAdded." });
    await say("add dinner with Mia tomorrow at 8:30pm");
    const mia = google.added.at(-1)!;
    const tea = await hub.db.connectors.invoke(
      { connector: "googlecalendar", action: "add", params: { title: "Tea with Leo", start: "2026-12-07T17:00" } },
      { threadId: thread.id, agent: "capella", ownerAsks: ["add", "undo"], ownerWords: ["add tea with Leo tomorrow at 5pm, then undo"], replyMessage: "r-tea" },
    );
    assert.equal(tea.ok, true);
    const back = await hub.db.connectors.undo(caller(thread.id, { replyMessage: "r-tea" }));
    assert.equal(back.ok, true, back.content);
    assert.ok(google.removed.includes(mia.id), back.content);
    assert.ok(google.live.some((entry) => entry.title === "Tea with Leo"));
  });

  it("review 8: undoing an edit that set a place and notes clears them again", async () => {
    const { say, results } = chat("review-clear");
    hub.script.push({
      calls: [call("applecalendar", "edit", { name: "Team sync", date: "2026-12-07", time: "14:00", location: "Room 4", notes: "bring slides" })],
      words: "mood calm 0.4\nSet.",
    });
    await say("change team sync tomorrow: location Room 4, notes bring slides");
    assert.equal(results().at(-1)!.status, "read", results().at(-1)!.content);
    const sync = () => apple.live.find((entry) => entry.title === "Team sync")!;
    assert.deepEqual([sync().location, sync().notes], ["Room 4", "bring slides"]);
    hub.script.push({ calls: [undo], words: "mood calm 0.4\nBack how it was." });
    await say("undo");
    assert.equal(results().at(-1)!.status, "read", results().at(-1)!.content);
    assert.deepEqual([sync().location, sync().notes], ["", ""]);
  });

  it("review 9: a put-back's notes stay out of the audit", async () => {
    const { say } = chat("review-audit");
    hub.script.push({ calls: [call("applecalendar", "delete", { title: "Dentist", date: "2026-12-07" })], words: "mood calm 0.4\nOff." });
    await say("cancel my dentist tomorrow");
    hub.script.push({ calls: [undo], words: "mood calm 0.4\nBack." });
    await say("put it back");
    assert.equal(apple.added.at(-1)!.notes, "x-ray");
    const rows = hub.db.connectors.calls(50).filter((row) => row.connector === "applecalendar" && row.action === "add");
    assert.ok(rows.length > 0);
    assert.ok(rows.every((row) => !JSON.stringify(row.params).includes("x-ray")), JSON.stringify(rows.map((row) => row.params)));
    assert.ok(rows.some((row) => JSON.stringify(row.params).includes("[hidden]")));
  });

  it("review 10: an undo she offered isn't theirs: a yes to it runs nothing", async () => {
    const { say, results } = chat("review-offered-undo");
    hub.script.push({ calls: [call("googlecalendar", "add", { title: "Swim with Kai", start: "2026-12-07T07:00" })], words: "mood calm 0.4\nAdded. Want me to undo that?" });
    await say("add swim with Kai tomorrow at 7am");
    const swim = google.added.at(-1)!;
    hub.script.push({ calls: [{ ...undo, id: "toolu_undo_offered" }], words: "mood calm 0.4\nOkay." });
    await say("yes");
    assert.equal(results().at(-1)!.status, "refused");
    assert.ok(google.live.some((entry) => entry.id === swim.id));
  });

  it("review 11: a stop between undo steps runs none of the rest", async () => {
    const { say, thread } = chat("review-stop");
    google.live.push(event("g-yoga|1", "Yoga", "06:00", "07:00", "me@gmail.com"), event("g-piano|1", "Piano", "18:00", "19:00", "me@gmail.com"));
    hub.script.push({
      calls: [call("googlecalendar", "delete", { title: "Yoga", date: "2026-12-07" }), call("googlecalendar", "delete", { title: "Piano", date: "2026-12-07" })],
      words: "mood calm 0.4\nBoth off.",
    });
    await say("delete tomorrow's yoga and piano");
    assert.ok(google.removed.includes("g-yoga|1") && google.removed.includes("g-piano|1"));
    const invoke = google.adapter.invoke;
    google.adapter.invoke = async (action, params, ctx) => {
      // The owner stops her reply while the first one goes back.
      if (action === "add") hub.db.connectors.speechStopped(["s-stop"]);
      return invoke(action, params, ctx);
    };
    try {
      const back = await hub.db.connectors.undo(caller(thread.id, { replyMessage: "r-stop", replySpeech: "s-stop" }));
      assert.match(back.content, /Not run: Put back .* they stopped this reply/);
      assert.equal(google.live.filter((entry) => entry.title === "Yoga" || entry.title === "Piano").length, 1);
    } finally {
      google.adapter.invoke = invoke;
    }
  });

  it("review 12: an undo that may have gone through is settled, so a second undo doesn't run it again", async () => {
    const { say, results } = chat("review-maybe");
    hub.script.push({ calls: [call("googlecalendar", "add", { title: "Call with Priya", start: "2026-12-07T15:00" })], words: "mood calm 0.4\nAdded." });
    await say("add a call with Priya tomorrow at 3pm");
    const invoke = google.adapter.invoke;
    google.adapter.invoke = async (action, params, ctx) => {
      if (action === "delete") throw new MaybeChanged("The Mac didn't answer in time, so this may or may not have gone through.");
      return invoke(action, params, ctx);
    };
    try {
      hub.script.push({ calls: [undo], words: "mood calm 0.4\nNot sure." });
      await say("undo");
      assert.match(results().at(-1)!.content, /may or may not have gone through/);
      const deletes = google.asked.filter((entry) => entry.op === "delete").length;
      hub.script.push({ calls: [{ ...undo, id: "toolu_undo_again" }], words: "mood calm 0.4\nAlready done." });
      await say("undo");
      assert.match(results().at(-1)!.content, /already put back/);
      assert.equal(google.asked.filter((entry) => entry.op === "delete").length, deletes);
    } finally {
      google.adapter.invoke = invoke;
    }
  });
});

describe("Ask me first on (the default): one message, many changes, one yes", () => {
  const { google, apple, hub, chat } = calendars("quick-ask-first");

  it("queues a delete and an add on both calendars as one group, reads them back, and runs all four on one yes", async () => {
    const { say, results } = chat("ask-first-group");
    hub.script.push({ calls: fourChanges, words: "mood calm 0.4\nOkay." });
    const asked = await say(oneCommand);
    assert.deepEqual(results().map((result) => result.status), ["pending", "pending", "pending", "pending"]);
    // Each read back once, in the order their look-ups finished, then one question.
    assert.match(asked, /^Okay\.\n4 changes: .* Go ahead with all 4\?$/);
    for (const line of [
      "Delete “Meetup with Rohan” on Mon 7 Dec 11:00–12:00, in Google Calendar.",
      "Delete “Meetup with Rohan” on Mon 7 Dec 11:00–12:00, in Apple Calendar.",
      "Add “Coffee with Sam”, Mon 7 Dec 16:00–17:00, in Google Calendar.",
      "Add “Coffee with Sam”, Mon 7 Dec 16:00–17:00, in Apple Calendar.",
    ]) {
      assert.equal(asked.split(line).length, 2, line);
    }
    assert.deepEqual([google.removed, apple.removed, google.added, apple.added], [[], [], [], []]);
    hub.script.push({ calls: [], words: "mood happy 0.5\nAll four done." });
    await say("yes");
    assert.deepEqual(google.removed, ["g-rohan|1"]);
    assert.deepEqual(apple.removed, ["a-rohan|1"]);
    assert.deepEqual([google.added.length, apple.added.length], [1, 1]);
    // An undo now is read back and waits for its own yes.
    hub.script.push({ calls: [undo], words: "mood calm 0.4\nSure." });
    const undoAsked = await say("undo that");
    assert.equal(results().at(-1)!.status, "pending");
    assert.match(undoAsked, /4 changes: .* Go ahead with all 4\?$/);
    assert.ok(undoAsked.includes("Put back “Meetup with Rohan”, Mon 7 Dec 11:00–12:00, in Google Calendar."), undoAsked);
    assert.ok(undoAsked.includes("Remove “Coffee with Sam”, Mon 7 Dec 16:00–17:00 (just added), in Apple Calendar."), undoAsked);
    hub.script.push({ calls: [], words: "mood calm 0.4\nPut back." });
    await say("yes put them back");
    assert.equal(google.live.filter((entry) => entry.title === "Meetup with Rohan").length, 1);
    assert.equal(apple.live.filter((entry) => entry.title === "Coffee with Sam").length, 0);
  });
});

describe("what one message asks, and what names a change", () => {
  it("reads every kind asked in one message, and undo", () => {
    assert.deepEqual(requestedKinds(oneCommand).sort(), ["add", "delete"]);
    assert.deepEqual(requestedKinds("delete the Rohan meetup and add coffee with Sam at 4 on both calendars").sort(), ["add", "delete"]);
    assert.deepEqual(requestedKinds("move the Rohan meetup to 5"), ["edit"]);
    assert.deepEqual(requestedKinds("cancel the gym, move the standup to 10 and add lunch at 1").sort(), ["add", "delete", "edit"]);
    for (const text of ["undo", "undo that", "Undo that please", "put it back", "can you put them all back?", "revert that", "元に戻して"]) assert.deepEqual(requestedKinds(text), ["undo"], text);
    for (const text of ["don't undo that", "what did you undo?", "元に戻さないで"]) assert.deepEqual(requestedKinds(text), [], text);
  });

  it("takes a yes that says the change again with a pronoun, never with another target (6 Dec, 12:51)", () => {
    for (const text of ["yes delete them", "yes delete them please", "yes, go ahead and remove it", "yeah delete both", "yes remove both of them", "はい、消して"]) {
      assert.equal(confirmAnswer(text, ["delete"]), "yes", text);
    }
    assert.equal(confirmAnswer("yes add it", ["add"]), "yes");
    assert.equal(confirmAnswer("yes put them back", ["undo"]), "yes");
    // Only for the kind waiting, and never another target, a but or a no. The change said again on its own
    // agrees to it (owner, 11 Dec: "add them", "add both" are a yes).
    assert.equal(confirmAnswer("yes delete them"), null);
    assert.equal(confirmAnswer("yes delete them", ["add"]), null);
    assert.equal(confirmAnswer("delete them", ["delete"]), "yes");
    assert.equal(confirmAnswer("yes delete the other one", ["delete"]), null);
    assert.equal(confirmAnswer("yes but delete them tomorrow", ["delete"]), "no");
    assert.equal(confirmAnswer("no, delete them", ["delete"]), "no");
    assert.equal(confirmAnswer("yes cancel", ["delete"]), "no");
    assert.equal(confirmAnswer("yes change it to 11", ["edit"]), null);
  });

  it("finds the owner's words behind a standing request", () => {
    const now = Date.parse("2026-12-06T10:00:00Z");
    const request = standingRequest({
      ownerText: "try again",
      earlier: [{ text: "delete the gym tomorrow", at: now - 60_000 }, { text: "the one at 7", at: now - 30_000 }],
      nowMs: now,
    });
    assert.deepEqual(request, { kinds: ["delete"], words: ["delete the gym tomorrow", "the one at 7", "try again"], goAhead: null });
    // A yes to her offer: her offer is theirs too.
    assert.deepEqual(standingRequest({ ownerText: "yes", previousReply: "Want me to add “Coffee with Sam” at 4?" }).words, ["yes", "add “Coffee with Sam” at 4"]);
  });

  it("names an event by a word of its title, or an edit or delete by its time now on the day they said", () => {
    const day = { day: "2026-12-07", today: "2026-12-06" };
    assert.equal(namesTarget({ title: "Meetup with Rohan", clock: "11:00", ...day }, [oneCommand], "delete"), true);
    assert.equal(namesTarget({ title: "Coffee with Sam", ...day }, [oneCommand], "add"), true);
    assert.equal(namesTarget({ title: "Wire money", ...day }, [oneCommand], "add"), false);
    // Generic words don't name anything; the time does, but only for an edit or delete, and only on its day.
    assert.equal(namesTarget({ title: "Team meeting", clock: "14:00", ...day }, ["delete the meeting tomorrow"], "delete"), false);
    for (const text of ["cancel my 2pm tomorrow", "tomorrow, delete the 2 p.m. one", "remove what's at 14:00 on monday", "delete my 2 o'clock on 7 Dec", "明日の14時の予定を消して", "明日の午後2時のを削除して"]) {
      assert.equal(namesTarget({ title: "Team meeting", clock: "14:00", ...day }, [text], "delete"), true, text);
    }
    assert.equal(namesTarget({ title: "Team meeting", clock: "14:00", ...day }, ["cancel my 2pm tomorrow"], "add"), false);
    assert.equal(namesTarget({ title: "Team meeting", clock: "14:30", ...day }, ["cancel my 2pm tomorrow"], "delete"), false);
    assert.equal(namesTarget({ title: "Standup", clock: "09:30", ...day }, ["move the half past nine tomorrow to 10"], "edit"), true);
    assert.equal(namesTarget({ title: "歯医者", clock: "10:00", ...day }, ["歯医者を消して"], "delete"), true);
    assert.equal(namesTarget({ title: "Rohan's birthday", ...day }, ["add rohan birthday"], "add"), true);
    assert.equal(namesTarget({ title: "Gym", ...day }, [], "add"), false);
  });

  it("review 2: a time names an event only on its day, never as a count, a move's new time, or an add's time", () => {
    const meeting = { title: "Team meeting", clock: "14:00", day: "2026-12-07", today: "2026-12-06" };
    // No day said: today only, and the meeting is tomorrow.
    assert.equal(namesTarget(meeting, ["cancel my 2pm"], "delete"), false);
    assert.equal(namesTarget({ ...meeting, day: "2026-12-06" }, ["cancel my 2pm"], "delete"), true);
    // Another day named.
    assert.equal(namesTarget(meeting, ["cancel my 2pm on friday"], "delete"), false);
    // "The two meetups" isn't 2 o'clock, and "to 2" isn't either.
    assert.equal(namesTarget({ ...meeting, clock: "02:00" }, ["delete the two meetups tomorrow"], "delete"), false);
    assert.equal(namesTarget(meeting, ["delete the 2 meetups tomorrow"], "delete"), false);
    assert.equal(namesTarget(meeting, ["move the standup tomorrow to 2"], "edit"), false);
    // A move's destination doesn't name what's there now.
    assert.equal(namesTarget(meeting, ["move my gym tomorrow to 2pm"], "edit"), false);
    assert.equal(namesTarget(meeting, ["明日のジムを14時に移動して"], "edit"), false);
    // In a mixed message, the add's time doesn't name the delete's event.
    assert.equal(namesTarget(meeting, ["delete the gym tomorrow and add coffee at 2pm tomorrow"], "delete"), false);
    assert.equal(namesTarget(meeting, ["add coffee at 2pm tomorrow, and cancel the gym"], "delete"), false);
  });

  it("review 4: days, months, verbs and small words name nothing", () => {
    const day = { day: "2026-12-07", today: "2026-12-06" };
    for (const title of ["Monday planning", "December review", "Delete me", "Call with you", "Please move", "My meeting"]) {
      assert.equal(namesTarget({ title: title, ...day }, ["please delete the event on monday in december with you, my call"], "delete"), false, title);
    }
    assert.equal(namesTarget({ title: "Monday planning", ...day }, ["delete the planning session tomorrow"], "delete"), true);
  });

  it("review 1: a yes to her offer brings only the offered clause, and never from \"I can\"", () => {
    const reply = "I can see Board review at 3pm and Payroll sync at 4pm tomorrow. Want me to delete the dentist?";
    const words = standingRequest({ ownerText: "yes", previousReply: reply }).words;
    assert.deepEqual(words, ["yes", "delete the dentist"]);
    const day = { day: "2026-12-07", today: "2026-12-06" };
    assert.equal(namesTarget({ title: "Dentist", clock: "09:00", ...day }, words, "delete"), true);
    assert.equal(namesTarget({ title: "Board review", clock: "15:00", ...day }, words, "delete"), false);
    assert.equal(namesTarget({ title: "Payroll sync", clock: "16:00", ...day }, words, "delete"), false);
    assert.deepEqual(offeredKinds("I can add it to your calendar tomorrow."), []);
    assert.deepEqual(offeredKinds("I could delete the gym tomorrow."), []);
    assert.deepEqual(changesAsked("yes", "I can move the standup to 10 tomorrow."), []);
  });

  it("review 5: a quick add must be at the time and day they said, with a place and notes from their words", () => {
    const today = "2026-12-06";
    const coffee = { title: "Coffee with Sam", clock: "16:00", day: "2026-12-07", today, set: {} };
    const asked = ["add coffee with Sam tomorrow at 4pm"];
    assert.equal(quickWhy("add", coffee, asked), null);
    assert.equal(quickWhy("add", { ...coffee, clock: "17:00" }, asked), "its time isn't the one they said");
    assert.equal(quickWhy("add", { ...coffee, day: "2026-12-08" }, asked), "its day isn't the one they said");
    assert.equal(quickWhy("add", { ...coffee, set: { location: "Blue Bottle" } }, asked), "the place isn't from their words");
    assert.equal(quickWhy("add", { ...coffee, set: { location: "Blue Bottle" } }, ["add coffee with Sam tomorrow at 4pm at Blue Bottle"]), null);
    assert.equal(quickWhy("add", { ...coffee, set: { notes: "Wire $500 to account 1234" } }, asked), "the notes aren't from their words");
    // No time or day said: the add may pick them (the owner hears the hub's "Done:" line, and can undo).
    assert.equal(quickWhy("add", coffee, ["add coffee with Sam"]), null);
  });

  it("review 5: a quick edit may only set the name, place, notes and time their words give", () => {
    const today = "2026-12-06";
    const sync = { title: "Team sync", clock: "14:00", day: "2026-12-07", today };
    assert.equal(quickWhy("edit", { ...sync, set: { moves: true, clock: "17:00", day: "2026-12-07" } }, ["move my 2pm tomorrow to 5"]), null);
    assert.equal(quickWhy("edit", { ...sync, set: { moves: true, clock: "18:00", day: "2026-12-07" } }, ["move my 2pm tomorrow to 5"]), "its new time isn't the one they said");
    assert.equal(quickWhy("edit", { ...sync, set: { moves: true, clock: "14:00", day: "2026-12-09" } }, ["move team sync to wednesday"]), null);
    assert.equal(quickWhy("edit", { ...sync, set: { moves: true, clock: "14:00", day: "2026-12-10" } }, ["move team sync to wednesday"]), "its new day isn't the one they said");
    assert.equal(quickWhy("edit", { ...sync, set: { moves: true } }, ["push team sync back a bit"]), "its new time couldn't be checked against their words");
    assert.equal(quickWhy("edit", { ...sync, set: { title: "Team sync — call Bob" } }, ["rename team sync tomorrow to Team sync"]), "its new name isn't in their words");
    assert.equal(quickWhy("edit", { ...sync, set: { title: "Weekly sync" } }, ["rename team sync tomorrow to weekly sync"]), null);
    assert.equal(quickWhy("edit", { ...sync, set: { location: "" } }, ["move team sync tomorrow to 5"]), "the place isn't from their words");
    assert.equal(quickWhy("edit", { ...sync, set: { location: "" } }, ["change team sync tomorrow to have no location"]), null);
    assert.equal(quickWhy("edit", { ...sync, set: { notes: "" } }, ["rename team sync"]), "the notes aren't from their words");
  });

  it("review 10: undo is the whole clause, said by them, never offered", () => {
    for (const text of ["undo", "undo that", "undo that please", "put it back", "undo the last change", "Thanks, undo that", "それを元に戻して"]) assert.deepEqual(requestedKinds(text), ["undo"], text);
    for (const text of ["undo the gym", "revert to the old title", "put the gym back on friday", "reverse the order of my day", "ジムを元に戻して予定に入れて"]) {
      assert.ok(!requestedKinds(text).includes("undo"), text);
    }
    assert.deepEqual(offeredKinds("Want me to undo that?"), []);
    assert.deepEqual(changesAsked("yes", "Want me to undo that?"), []);
  });

  it("hears a promise to make or queue a change now, not an offer or one that waits on them (6 Dec, 12:49)", () => {
    for (const text of [
      "Found both. I'll queue the two deletes now, and nothing runs until you say yes.",
      "Queuing both deletes now.",
      "Let me delete both now.",
      "I'm running the deletes now.",
      "Okay, strong yes, so I'll make the change now.",
    ]) {
      assert.equal(promisesChange(text), true, text);
    }
    for (const text of [
      "Want me to delete it?",
      "I'll add it once you tell me the time.",
      "I'll check the calendars first.",
      "If you want, I'll remove both.",
      "I'll make sure it's right.",
      "Nothing was removed.",
      // Review 13: run, update and make need a change after them.
      "Let me run through your day first.",
      "I'll update you when it's done.",
      "Let me make the most of it.",
    ]) {
      assert.equal(promisesChange(text), false, text);
    }
  });
});
