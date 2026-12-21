import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { askedDays, claimsNothing, coverAskedDays, readCoverage, unbackedNothing, type Coverage } from "./asked-days.ts";

/**
 * The days a message asks about, filled into her reads of what's on, and her "nothing" held to a read of that day
 * (21 Dec: "do i have anything in LifeOS and the calender apps on 23rd Dec??" read today three times, then
 * "Nothing on the 23rd in LifeOS." with nine events on it).
 */

const TZ = "Asia/Kolkata";
/** Mon 21 Dec 2026, 11:43 in Kolkata: the morning of the real chat. */
const NOW = Date.parse("2026-12-21T06:13:12Z");
const days = (text: string) => askedDays(text, NOW, TZ);

describe("askedDays: the days a message names", () => {
  it("reads dates, ordinals and words for a day, in English", () => {
    assert.deepEqual(days("do i have anything in LifeOS and the calender apps on 23rd Dec??"), ["2026-12-23"]);
    assert.deepEqual(days("anything on the 23rd?"), ["2026-12-23"]);
    assert.deepEqual(days("what about December 23"), ["2026-12-23"]);
    assert.deepEqual(days("and Dec 23rd, 2027?"), ["2027-12-23"]);
    assert.deepEqual(days("are you sure there are no events today on life's??"), ["2026-12-21"]);
    assert.deepEqual(days("what's on tomorrow and the day after tomorrow"), ["2026-12-22", "2026-12-23"]);
    assert.deepEqual(days("anything Wednesday?"), ["2026-12-23"]);
    assert.deepEqual(days("next monday"), ["2026-12-28"]);
    assert.deepEqual(days("this weekend"), ["2026-12-26", "2026-12-27"]);
    assert.deepEqual(days("2026-12-24 please"), ["2026-12-24"]);
    // Early January from late December is next year's.
    assert.deepEqual(days("anything on 3rd Jan?"), ["2027-01-03"]);
  });

  it("reads them in Japanese", () => {
    assert.deepEqual(days("23日にLifeOSとカレンダーに何かある？"), ["2026-12-23"]);
    assert.deepEqual(days("１２月２３日の予定は？"), ["2026-12-23"]);
    assert.deepEqual(days("明日の予定は？"), ["2026-12-22"]);
    assert.deepEqual(days("明後日は？"), ["2026-12-23"]);
    assert.deepEqual(days("今日は何かある？"), ["2026-12-21"]);
    assert.deepEqual(days("水曜日は？"), ["2026-12-23"]);
    // A length is not a day.
    assert.deepEqual(days("3日間のイベント"), []);
  });

  it("finds no day where there's none", () => {
    for (const text of ["what's my pity?", "is the 2nd banner good?", "the 4.8 release looks big", "I may 2x it", "how was your day"]) assert.deepEqual(days(text), [], text);
  });
});

describe("coverAskedDays: her read made to cover their day", () => {
  const cover = (connector: string, action: string, params: unknown, asked = ["2026-12-23"]) => coverAskedDays(connector, action, params, asked, NOW, TZ);

  it("fills the day into a calendar agenda of today (21 Dec, both calendars)", () => {
    assert.deepEqual(cover("googlecalendar", "agenda", {})?.params, { date: "2026-12-23" });
    assert.deepEqual(cover("applecalendar", "agenda", {})?.params, { date: "2026-12-23" });
    assert.match(cover("applecalendar", "agenda", {})!.note, /The hub read Wed 23 Dec 2026 here: the day their message asks about/);
    // A stretch that misses it reads both, when that's short.
    assert.deepEqual(cover("googlecalendar", "agenda", { date: "2026-12-22" })?.params, { from: "2026-12-22", to: "2026-12-23" });
    // Already covered: left as she made it.
    assert.equal(cover("googlecalendar", "agenda", { date: "2026-12-23" }), null);
    assert.equal(cover("googlecalendar", "agenda", { days: 7 }), null);
    // Her guessed names are read the same way.
    assert.equal(cover("googlecalendar", "agenda", { day: "2026-12-23" }), null);
  });

  it("reads just their days in LifeOS when she gave none, and keeps the game", () => {
    assert.deepEqual(cover("lifeos", "upcoming", {})?.params, { date: "2026-12-23" });
    assert.deepEqual(cover("lifeos", "upcoming", { game: "star rail" })?.params, { game: "star rail", date: "2026-12-23" });
    assert.deepEqual(cover("lifeos", "upcoming", {}, ["2026-12-21"])?.params, { date: "2026-12-21" });
    assert.equal(cover("lifeos", "upcoming", { date: "2026-12-23" }), null);
    assert.equal(cover("lifeos", "upcoming", { date: "Wednesday" }), null);
    assert.deepEqual(cover("lifeos", "events", {})?.params, { from: "2026-12-23", to: "2026-12-23" });
    assert.equal(cover("lifeos", "events", { from: "2026-12-23", to: "2026-12-23" }), null);
    // A search by word looks at every day.
    assert.equal(cover("lifeos", "events", { query: "banner" }), null);
  });

  it("leaves everything else alone", () => {
    assert.equal(cover("lifeos", "pity", {}), null);
    assert.equal(cover("googlecalendar", "search", { query: "dune" }), null);
    assert.equal(cover("lifeos", "upcoming", {}, []), null);
    // A broken call is the gateway's to refuse.
    assert.equal(cover("googlecalendar", "agenda", { date: "soon" }), null);
  });
});

describe("unbackedNothing: her “nothing” held to a read of that day", () => {
  const lifeos23 = (count: number, cut = false): Coverage => ({ connector: "lifeos", first: "2026-12-23", last: "2026-12-23", count, perDay: { "2026-12-23": count }, cut });
  const today = (connector: string): Coverage => ({ connector, first: "2026-12-21", last: "2026-12-21", count: 0, perDay: { "2026-12-21": 0 }, cut: false });
  const check = (said: string, reads: Coverage[], asked = ["2026-12-23"]) => unbackedNothing(said, asked, reads, NOW, TZ);

  it("catches the 21 Dec replies", () => {
    const reads = [lifeos23(9), today("applecalendar"), today("googlecalendar")];
    assert.deepEqual(check("Let me check both.\nNothing on the 23rd in LifeOS.", reads), { day: "2026-12-23", connectors: ["lifeos"], found: 9 });
    // The calendars read today only: nothing about the 23rd is from a result.
    assert.deepEqual(check("Both calendars are empty for today, and I didn't look at the 23rd there.", [today("applecalendar"), today("googlecalendar")]), {
      day: "2026-12-23",
      connectors: ["applecalendar", "googlecalendar"],
      found: null,
    });
  });

  it("lets a nothing stand on a read of that day that found none and wasn't cut", () => {
    assert.equal(check("Nothing on the 23rd in LifeOS.", [lifeos23(0)]), null);
    assert.deepEqual(check("Nothing on the 23rd in LifeOS.", [lifeos23(0, true)]), { day: "2026-12-23", connectors: ["lifeos"], found: 0 });
    // A list isn't a nothing; nor is "nothing else".
    assert.equal(check("On the 23rd: the 4.8 release and three banners.", [lifeos23(9)]), null);
    assert.equal(check("Nothing else on the 23rd.", [lifeos23(9)]), null);
  });

  it("reads only a nothing about what's on (a live run, 21 Dec: “nothing was added” sent her back to read again)", () => {
    for (const said of ["I called the wrong thing there, and nothing was added.", "Nothing changed.", "Don't worry, nothing's wrong.", "There's nothing to it."]) assert.equal(claimsNothing(said), false, said);
    for (const said of ["Nothing on the 23rd.", "You've got nothing planned today.", "Your calendar's empty then.", "There are no events on Wednesday.", "Nothing's on in LifeOS."]) assert.equal(claimsNothing(said), true, said);
  });

  it("reads Japanese nothings too", () => {
    assert.ok(claimsNothing("23日は何もないよ。"));
    assert.ok(claimsNothing("予定はありません。"));
    assert.deepEqual(check("23日のLifeOSには何もないよ。", [lifeos23(9)]), { day: "2026-12-23", connectors: ["lifeos"], found: 9 });
  });
});

describe("readCoverage: what a read covered and found", () => {
  it("reads a calendar agenda, counting each day", () => {
    const agenda = { days: "Wed 23 Dec 2026", from: "2026-12-23T00:00+05:30", to: "2026-12-24T00:00+05:30", count: 1, events: [{ id: "x", title: "Movie night", when: "Wed 23 Dec 12:30–15:30", start: "2026-12-23T12:30+05:30", end: "2026-12-23T15:30+05:30" }] };
    assert.deepEqual(readCoverage("googlecalendar", "agenda", agenda, TZ), { connector: "googlecalendar", first: "2026-12-23", last: "2026-12-23", count: 1, cut: false, perDay: { "2026-12-23": 1 } });
    assert.equal(readCoverage("googlecalendar", "agenda", { ...agenda, more: 3 }, TZ)!.cut, true);
  });

  it("reads LifeOS's days, a day it doesn't list having none", () => {
    const week = { from: "2026-12-22T00:00+05:30", to: "2026-12-24T00:00+05:30", count: 9, byDay: [{ day: "Wed 23 Dec", count: 9 }] };
    assert.deepEqual(readCoverage("lifeos", "upcoming", week, TZ)!.perDay, { "2026-12-22": 0, "2026-12-23": 9 });
    assert.equal(readCoverage("lifeos", "upcoming", { ...week, leftOut: 2 }, TZ)!.cut, true);
    assert.equal(readCoverage("lifeos", "pity", week, TZ), null);
  });
});
