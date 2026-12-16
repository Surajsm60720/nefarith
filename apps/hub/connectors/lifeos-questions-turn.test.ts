import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, it } from "vitest";
import type { ToolCall } from "../memory-tools.ts";
import { createLifeosConnector } from "./builtin/lifeos.ts";
import { createLifeosDrafts, DONE_MS, DRAFT_MS } from "./builtin/lifeos-draft.ts";
import { macCalendar, scriptedHub } from "./turn-harness.ts";

/**
 * 13 Dec (owner): "I want to add an event to LifeOS" starts a question flow, one short question at a time,
 * until the event is complete; then one read-back, and after the yes one complete intent. Dry run on a temp
 * folder with a made-up snapshot: never the owner's real LifeOS.
 */

const FIXTURE = readFileSync(join(import.meta.dirname, "builtin", "fixtures", "lifeos-snapshot.json"), "utf8");
const base = realpathSync.native(mkdtempSync(join(tmpdir(), "nef-lifeos-questions-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const folder = join(base, "Sync");
mkdirSync(folder);
writeFileSync(join(folder, "snapshot.json"), FIXTURE);
const pending = () => (existsSync(join(folder, "intents", "pending")) ? readdirSync(join(folder, "intents", "pending")) : []);

/** Tue 8 Dec 2026, 11:30 in Kolkata: "tomorrow" is Wed 9 Dec. */
const lifeos = createLifeosConnector({ now: () => Date.parse("2026-12-08T06:00:00Z"), timeZone: () => "Asia/Kolkata" });
let tag = 0;
const add = (params: Record<string, unknown>): ToolCall => ({ id: `toolu_q_${(tag += 1)}`, name: "connector_invoke", input: { connector: "lifeos", action: "add_event", params } });

describe("adding a LifeOS event, one question at a time", () => {
  const hub = scriptedHub([lifeos], "lifeos-questions");
  const { db, script, rounds, trailing } = hub;
  assert.ok(db.connectors.patch("lifeos", { config: { folder } }, { native: true }).ok);
  assert.ok(db.connectors.patch("lifeos", { enabled: true, allowChanges: true }, { native: true }).ok);
  const thread = db.createThread("lifeos-q", "New chat", new Date().toISOString(), "nef");
  const turn = async (content: string, call: ToolCall | null, words: string) => {
    script.push({ calls: call ? [call] : [], words: `mood calm 0.4\n${words}` });
    const before = rounds.length;
    await hub.runTurn({ thread: db.getThread(thread.id)!, content, source: "typed", speak: false, emit: () => {} });
    return { results: rounds.slice(before).flatMap((round) => round.results), context: trailing.at(-1) ?? "" };
  };

  it("starts on “I want to add an event to LifeOS”, asks what's missing as one question, and sends one complete entry after the yes", async () => {
    // 14 Dec (owner): one question for everything missing, never one at a time, and never an answered one again.
    const start = await turn("I want to add an event to LifeOS", add({}), "What's it called, when, and is it IRL or a game?");
    assert.match(start.context, /\[context\] They want to add an event to LifeOS/);
    assert.match(start.results[0]!.content, /Ask them all of this at once, as one short question/);
    assert.match(start.results[0]!.content, /“What's it called\?” “Is it an IRL plan, a game event, or something to watch or read\?” “When does it start/);

    const named = await turn("Ley line", add({ title: "Ley line" }), "Game, IRL or something to watch? And when?");
    assert.match(named.context, /filling in a LifeOS event/);
    assert.doesNotMatch(named.results[0]!.content, /What's it called/);
    assert.match(named.results[0]!.content, /“Is it an IRL plan, a game event, or something to watch or read\?” “When does it start/);

    // The game alone says it's a game event.
    const kind = await turn("Genshin, an in-game event", add({ subCategory: "genshin", eventType: "in-game event" }), "When?");
    assert.match(kind.results[0]!.content, /Ask them only this, in a few words of your own: “When does it start/);

    // 16 Dec review: what LifeOS supports but doesn't need is never asked. One read-back says each default.
    const when = await turn("tomorrow at 6pm", add({ start: "2026-12-09 6pm" }), "Shall I?");
    assert.equal(when.results[0]!.status, "pending");
    assert.match(when.results[0]!.content, /Add “Ley line”, Wed 9 Dec 18:00, Genshin Impact, in-game event, one-off, no reminder, no note; LifeOS adds it when it next opens/);

    // A correction to it ("an hour, and remind me 30 minutes before") is one new read-back.
    const readBack = await turn("make it an hour, and remind me 30 minutes before", add({ duration: "1h", reminders: "30 minutes before" }), "Shall I?");
    assert.equal(readBack.results[0]!.status, "pending", readBack.results[0]!.content);
    assert.match(readBack.results[0]!.content, /Add “Ley line”, Wed 9 Dec 18:00–19:00, Genshin Impact, in-game event, one-off, a reminder 30 min before the start, no note; LifeOS adds it when it next opens/);
    assert.deepEqual(pending(), []);

    await turn("yep that's right", null, "Sent.");
    const files = pending();
    assert.equal(files.length, 1);
    const intent = JSON.parse(readFileSync(join(folder, "intents", "pending", files[0]!), "utf8"));
    assert.deepEqual(intent.fields, {
      title: "Ley line",
      category: "game",
      subCategory: "Genshin Impact",
      eventType: "inGameEvents",
      start: "2026-12-09T12:30:00Z",
      isAllDay: false,
      durationSeconds: 3600,
      notes: "",
      locations: [],
      expenses: null,
      recurrence: null,
      notifications: [{ triggerKind: "relativeToStart", triggerInterval: -1800, messageTemplate: "Reminder: {title}", isActive: true }],
    });
  });

  it("“never mind” ends it; a new start begins fresh", async () => {
    await turn("I want to add something to my LifeOS", add({}), "What's it called?");
    const stopped = await turn("never mind", null, "Okay.");
    assert.doesNotMatch(stopped.context, /filling in a LifeOS event/);
    const again = await turn("add an event to LifeOS", add({ title: "Dentist", category: "irl", start: "2026-12-10T10:00", durationSeconds: 1800 }), "Shall I?");
    // Nothing optional is asked: the one read-back says each default (and the length she made up isn't kept).
    assert.equal(again.results[0]!.status, "pending");
    assert.match(again.results[0]!.content, /Add “Dentist”, Thu 10 Dec 10:00, IRL, no place, no expenses, one-off, no reminder, no note;/);
    assert.doesNotMatch(again.results[0]!.content, /What's it called/);
  });
});

describe("a LifeOS draft asks LifeOS only (review, 13 Dec)", () => {
  const apple = macCalendar("applecalendar", "Apple Calendar", []);
  const hub = scriptedHub([lifeos, apple.adapter], "lifeos-scope");
  const { db, script, rounds, trailing } = hub;
  assert.ok(db.connectors.patch("lifeos", { config: { folder } }, { native: true }).ok);
  const thread = db.createThread("lifeos-scope", "New chat", new Date().toISOString(), "nef");
  const turn = async (content: string, calls: ToolCall[], words: string) => {
    script.push({ calls, words: `mood calm 0.4\n${words}` });
    const before = rounds.length;
    await hub.runTurn({ thread: db.getThread(thread.id)!, content, source: "typed", speak: false, emit: () => {} });
    return { results: rounds.slice(before).flatMap((round) => round.results), context: trailing.at(-1) ?? "" };
  };
  const other = (): ToolCall => ({ id: `toolu_cal_${(tag += 1)}`, name: "connector_invoke", input: { connector: "applecalendar", action: "add", params: { title: "Ley line", start: "2026-12-09T18:00:00", end: "2026-12-09T19:00:00" } } });

  it("an answer to her question never adds to another connector", async () => {
    await turn("I want to add an event to LifeOS", [add({})], "What's it called?");
    const answered = await turn("Ley line", [add({ title: "Ley line" }), other()], "Game or IRL?");
    assert.equal(answered.results[1]!.status, "refused");
    assert.equal(apple.added.length, 0);
  });

  it("a message that moves on isn't an answer, and the one after isn't either", async () => {
    const moved = await turn("What do you think about the new Genshin banner, is it worth pulling on?", [], "Hmm.");
    assert.doesNotMatch(moved.context, /filling in a LifeOS event/);
    const after = await turn("ok", [add({ category: "game" })], "…");
    assert.doesNotMatch(after.context, /filling in a LifeOS event/);
    assert.equal(after.results[0]!.status, "refused");
  });
});

describe("LifeOS drafts end (review, 13 Dec)", () => {
  it("a new title drops the old words; a read-back ends it; expired drafts are swept", () => {
    let now = 0;
    const drafts = createLifeosDrafts(() => now);
    drafts.start("t", "nef", "add an event to LifeOS");
    drafts.merge("t", "nef", { title: "Dentist" });
    drafts.heard("t", "nef", "at the clinic on Main St");
    drafts.heard("t", "nef", "actually call it Ley line");
    const { draft } = drafts.merge("t", "nef", { title: "Ley line" });
    assert.deepEqual(draft!.words, ["actually call it Ley line"]);
    drafts.complete(draft!);
    assert.equal(drafts.get("t", "nef"), null);
    now += DONE_MS + 1;
    assert.equal(drafts.size(), 0);
    drafts.start("a", "nef", "x");
    drafts.start("b", "nef", "y");
    now += DRAFT_MS + 1;
    drafts.get("c", "nef");
    assert.equal(drafts.size(), 0);
  });
});
