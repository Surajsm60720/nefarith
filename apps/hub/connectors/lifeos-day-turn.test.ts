import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, it, vi } from "vitest";
import type { ToolCall } from "../memory-tools.ts";
import { createLifeosConnector } from "./builtin/lifeos.ts";
import { macCalendar, scriptedHub } from "./turn-harness.ts";

/**
 * Asking about a day, through whole turns (21 Dec, the owner's real chat): "do i have anything in LifeOS and the
 * calender apps on 23rd Dec??" made three reads of today (`upcoming {}`, `agenda {}` twice) and got "Nothing on
 * the 23rd in LifeOS", with nine LifeOS events and a film on both calendars that day. The snapshot here has the
 * real one's shape, with made-up titles (fixtures/lifeos-busy-days.json).
 */

const FIXTURE = readFileSync(join(import.meta.dirname, "builtin", "fixtures", "lifeos-busy-days.json"), "utf8");
/** Mon 21 Dec 2026, 11:43 in Kolkata: when they asked. */
const NOW = Date.parse("2026-12-21T06:13:12Z");
const base = realpathSync.native(mkdtempSync(join(tmpdir(), "nef-lifeos-day-")));
const folder = join(base, "Sync");
mkdirSync(folder);
writeFileSync(join(folder, "snapshot.json"), FIXTURE);
beforeAll(() => {
  // Only the clock: the hub reads "23rd Dec" and "today" from now, as it does live.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});
afterAll(() => {
  vi.useRealTimers();
  rmSync(base, { recursive: true, force: true });
});

const lifeos = createLifeosConnector({ now: () => NOW, timeZone: () => "Asia/Kolkata" });
/** The film on both calendars, added that morning: Wed 23 Dec 12:30–15:30 in Kolkata. */
const film = { id: "film|1", title: "Movie night", start: "2026-12-23T07:00:00.000Z", end: "2026-12-23T10:00:00.000Z", calendar: "Home" };
const apple = macCalendar("applecalendar", "Apple Calendar", [film]);
const google = macCalendar("googlecalendar", "Google Calendar", [{ ...film, id: "film|2" }]);

const read = (connector: string, action: string, params: Record<string, unknown> = {}, tag = ""): ToolCall => ({
  id: `toolu_${connector}_${action}${tag}`,
  name: "connector_invoke",
  input: { connector, action, params },
});

describe("asking about a day: LifeOS and the calendars", () => {
  const hub = scriptedHub([lifeos, apple.adapter, google.adapter], "lifeos-day");
  const { db, script, rounds, endTurns } = hub;
  assert.ok(db.connectors.patch("lifeos", { config: { folder } }, { native: true }).ok);
  const thread = db.createThread("lifeos-day-1", "New chat", new Date(NOW).toISOString(), "nef");
  const say = async (content: string) => {
    const before = rounds.length;
    const turnsBefore = endTurns.length;
    const shown: string[] = [];
    await hub.runTurn({
      thread: db.getThread(thread.id)!,
      content,
      source: "typed",
      speak: false,
      emit: (type: string, data: unknown) => {
        if (type === "delta") shown.push((data as { text: string }).text);
      },
    });
    return {
      shown: shown.join(""),
      saved: db.listMessages(thread.id).filter((message) => message.role === "assistant").at(-1)!.content,
      results: rounds.slice(before).flatMap((round) => round.results),
      endTurns: endTurns.slice(turnsBefore),
    };
  };
  const calls = (tag: string) => [read("lifeos", "upcoming", {}, tag), read("applecalendar", "agenda", {}, tag), read("googlecalendar", "agenda", {}, tag)];
  const calendarAsks = () => [...apple.asked, ...google.asked].filter((ask) => ask.op === "agenda");

  it("“on 23rd Dec”: her reads of today read the 23rd instead, and every one of its events reaches her", async () => {
    apple.asked.length = 0;
    google.asked.length = 0;
    script.push({ calls: calls("-1"), words: "mood happy 0.5\nOn the 23rd: Star Rail's 7.2 drops, with Arbitration Trial and the Nova Lin login reward; Siege of Echoes starts in Genshin; three new Warp banners. And Movie night at 12:30 on both calendars.", thenCalls: [] });
    const { results, endTurns: checks } = await say("do i have anything in LifeOS and the calender apps on 23rd Dec??");
    assert.deepEqual(results.map((result) => result.status), ["read", "read", "read"]);
    const [life, appleRead, googleRead] = results.map((result) => result.content);
    assert.match(life!, /"days": "Wed 23 Dec 2026"/);
    for (const title of ["7.2 release", "Arbitration Trial", "Log in to claim the collab character Nova Lin", "Siege of Echoes, until Tue 26 Jan", "Warp Banner — Slot 1 (Full Version), at 08:30", "Warp Banner — Slot 2 (Full Version), at 08:30", "Warp Banner — Slot 3 — Phase 1, at 08:30"]) {
      assert.ok(life!.includes(title), title);
    }
    assert.match(life!, /"count": 9/);
    assert.doesNotMatch(life!, /leftOut/);
    // The 22nd's eighteen and the windows already running stay out of the 23rd's list.
    assert.doesNotMatch(life!, /Golden Stampede|Old window/);
    assert.match(life!, /The hub read Wed 23 Dec 2026 here: the day their message asks about/);
    for (const content of [appleRead!, googleRead!]) {
      assert.match(content, /"days": "Wed 23 Dec 2026"/);
      assert.match(content, /Movie night/);
    }
    // The calendars were asked for that day, on their clock.
    assert.equal(calendarAsks().length, 2);
    assert.ok(calendarAsks().every((ask) => Date.parse(String(ask.params.from)) === Date.parse("2026-12-23T00:00:00+05:30")));
    // A brief list stands as she said it.
    assert.deepEqual(checks, [null]);
  });

  it("a “nothing on the 23rd” a read contradicts gets one more pass that reads the day and puts it right", async () => {
    script.push({
      calls: calls("-2"),
      words: "mood calm 0.4\nLet me see.\nNothing on the 23rd in LifeOS.",
      thenCalls: [read("lifeos", "upcoming", { date: "2026-12-23" }, "-2b")],
    });
    const { endTurns: checks, results, saved, shown } = await say("do i have anything in LifeOS and the calender apps on 23rd Dec??");
    // Held back, never shown or kept: the pass that reads the day stands in for it.
    assert.doesNotMatch(shown, /Nothing on the 23rd/);
    assert.doesNotMatch(saved, /Nothing on the 23rd/);
    assert.match(saved, /Let me see\./);
    assert.equal(checks.length, 1);
    const note = checks[0] as { note: string; requireTool: boolean };
    assert.equal(note.requireTool, true);
    assert.match(note.note, /You said there's nothing on Wed 23 Dec, but a read in this reply found 41 on Wed 23 Dec \(2026-12-23\)/);
    assert.match(note.note, /\{"date": "2026-12-23"\}/);
    assert.match(results.at(-1)!.content, /Arbitration Trial/);
  });

  it("a nothing with no read of that day behind it gets the same pass; one backed by an empty read stands", async () => {
    script.push({ calls: [read("applecalendar", "agenda", { date: "2026-12-24" }, "-3")], words: "mood calm 0.4\nYour calendar's empty on the 24th.", thenCalls: [] });
    const backed = await say("anything on my calendar on the 24th?");
    assert.equal(backed.endTurns[0], null);

    script.push({ calls: [], words: "mood calm 0.4\nNothing on the 23rd.", thenCalls: [] });
    const bare = await say("anything in LifeOS on the 23rd?");
    assert.match((bare.endTurns[0] as { note: string }).note, /no read in this reply looked at Wed 23 Dec/);
  });

  it("another pass at the end of her turn never shuts the nothing check out: both notes go together", async () => {
    script.push({ calls: [], words: "mood calm 0.4\nNothing on the 23rd, I think. Let me check LifeOS.", thenCalls: [] });
    const both = await say("anything in LifeOS on the 23rd?");
    const note = (both.endTurns[0] as { note: string; requireTool: boolean }).note;
    assert.match(note, /You made no connector call/);
    assert.match(note, /no read in this reply looked at Wed 23 Dec/);
  });

  it("a right answer about two days stands, nothing held back", async () => {
    script.push({ calls: [read("lifeos", "upcoming", { from: "2026-12-23", to: "2026-12-24" }, "-7")], words: "mood calm 0.4\nThe 23rd is packed with Star Rail's 7.2, but nothing new starts on the 24th.", thenCalls: [] });
    const two = await say("what's on in LifeOS on the 23rd and 24th?");
    assert.deepEqual(two.endTurns, [null]);
    assert.match(two.shown, /nothing new starts on the 24th/);
  });

  it("“are you sure there are no events today on life's??”: today's read, whole, and no talk of what she hasn't checked", async () => {
    script.push({
      calls: [read("lifeos", "upcoming", {}, "-4")],
      words: "mood calm 0.4\nI haven't actually checked LifeOS yet, so I can't say for sure. Let me look.\nToday three Wuthering Waves windows start: Weekly Trial and two Endless Drift cycles.",
    });
    const { results, saved } = await say("are you sure there are no events today on life’s??");
    assert.match(results[0]!.content, /"days": "Mon 21 Dec 2026"/);
    assert.match(results[0]!.content, /Weekly Trial — Week 1, until Mon 18 Jan/);
    assert.doesNotMatch(saved, /haven't actually checked/);
    assert.match(saved, /three Wuthering Waves windows/);
  });

  it("「23日にLifeOSで何かある？」: the 23rd in Japanese too", async () => {
    script.push({ calls: [read("lifeos", "upcoming", {}, "-5")], words: "mood happy 0.5\n23日はスターレイルの7.2リリースとワープが3つ、原神のSiege of Echoesが始まるよ。", thenCalls: [] });
    const { results, endTurns: checks } = await say("23日にLifeOSで何かある？");
    assert.match(results[0]!.content, /"days": "Wed 23 Dec 2026"/);
    assert.match(results[0]!.content, /"count": 9/);
    assert.deepEqual(checks, [null]);

    // Her false nothing in Japanese gets the pass too.
    script.push({ calls: [read("lifeos", "upcoming", {}, "-6")], words: "mood calm 0.4\n23日は何もないよ。", thenCalls: [] });
    const nothing = await say("23日にLifeOSで何かある？");
    assert.match((nothing.endTurns[0] as { note: string }).note, /found 41 on Wed 23 Dec/);
  });
});
