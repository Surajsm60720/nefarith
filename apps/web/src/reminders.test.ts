import { describe, expect, it } from "vitest";
import {
  addNudge,
  backoffMs,
  chipLabel,
  chipText,
  chipsFrom,
  createEventChannel,
  createSpeechLine,
  draftProblem,
  mergeChips,
  nudgeBody,
  nudgeLateNote,
  createSeenTracker,
  nudgeKey,
  nudgePlan,
  parseReminderEvent,
  readLists,
  recentTag,
  ReminderError,
  reminderErrorText,
  shortWhen,
  suggestedTime,
  undosFromLists,
  undoWords,
  untilWords,
  whenWords,
  withoutNudge,
  type EventSourceLike,
  type ReminderEvent,
} from "./reminders.ts";

const at = (local: string) => new Date(local).getTime();
const NOW = at("2026-12-03T15:50:00");
const names: Record<string, string> = { nef: "Nef", sonora: "Sunny", capella: "Ellie" };
const nameFor = (id: string) => names[id] ?? id;

const event = (partial: Partial<ReminderEvent> = {}): ReminderEvent => ({
  id: 4,
  text: "call mum",
  dueAt: new Date(at("2026-12-03T18:00:00")).toISOString(),
  late: false,
  agentId: "sonora",
  threadId: "t1",
  messageId: "m1",
  line: "It's time: call mum.",
  ...partial,
});

describe("reading reminder events", () => {
  it("reads the event's JSON and fills gaps", () => {
    const parsed = parseReminderEvent(JSON.stringify({ id: 7, text: "bins", dueAt: "2026-12-03T20:00:00.000Z", late: true }));
    expect(parsed).toEqual({
      id: 7,
      text: "bins",
      dueAt: "2026-12-03T20:00:00.000Z",
      late: true,
      agentId: "nef",
      threadId: "",
      messageId: "",
      line: "bins",
    });
  });

  it("ignores what isn't a reminder", () => {
    expect(parseReminderEvent("not json")).toBeNull();
    expect(parseReminderEvent(JSON.stringify({ text: "no id" }))).toBeNull();
    expect(parseReminderEvent(null)).toBeNull();
  });

  it("reads the panel's lists, with or without the restorable cancels", () => {
    const lists = readLists({
      now: "2026-12-03T15:50:00.000Z",
      pending: [{ id: 1, text: "a", dueAt: "2026-12-03T18:00:00.000Z", dueLocal: "today at 6:00 pm", status: "pending" }, { bad: true }],
      recent: [],
      cancelled: [{ id: 2, text: "b", dueAt: "x", status: "cancelled", restoreBefore: "2026-12-03T16:00:00.000Z" }],
    });
    expect(lists.pending.map((r) => r.id)).toEqual([1]);
    expect(lists.cancelled[0]).toMatchObject({ id: 2, restoreBefore: "2026-12-03T16:00:00.000Z" });
    expect(readLists({ pending: [], recent: [] }).cancelled).toEqual([]);
  });
});

describe("what a nudge does when it arrives", () => {
  it("shows once, even when the hub re-sends it on reconnect", () => {
    const first = addNudge([], event(), new Set());
    expect(first).toHaveLength(1);
    expect(addNudge(first, event(), new Set())).toHaveLength(1);
  });

  it("doesn't come back after it was handled on this page, but does when it goes off again after a snooze", () => {
    expect(addNudge([], event(), new Set([nudgeKey(event())]))).toEqual([]);
    const again = event({ messageId: "m2", line: "It's time: call mum." });
    expect(addNudge([], again, new Set([nudgeKey(event())]))).toEqual([again]);
    expect(addNudge([event()], again, new Set()).map((n) => n.messageId)).toEqual(["m2"]);
    expect(withoutNudge([event(), event({ id: 5 })], 4).map((n) => n.id)).toEqual([5]);
  });

  it("refreshes the open chat, but not mid-turn, and speaks only with voice on and a line to speak", () => {
    const page = { openThreadId: "t1", turnBusy: false, voiceOn: true };
    expect(nudgePlan(event(), page)).toEqual({ refreshChat: true, speak: true });
    expect(nudgePlan(event(), { ...page, turnBusy: true }).refreshChat).toBe(false);
    expect(nudgePlan(event({ threadId: "t2" }), page).refreshChat).toBe(false);
    expect(nudgePlan(event(), { ...page, voiceOn: false }).speak).toBe(false);
    expect(nudgePlan(event({ messageId: "" }), page).speak).toBe(false);
    expect(nudgePlan(event({ threadId: "" }), { ...page, openThreadId: "" })).toEqual({ refreshChat: false, speak: false });
  });

  it("shows her line, or for a late one what it was and when it was due", () => {
    expect(nudgeBody(event())).toBe("It's time: call mum.");
    expect(nudgeLateNote(event(), NOW)).toBe("");
    const late = event({ late: true, dueAt: new Date(at("2026-12-03T11:59:00")).toISOString(), line: "This was due at 11:59 am: call mum." });
    expect(nudgeBody(late)).toBe("Call mum");
    expect(nudgeLateNote(late, NOW)).toBe("Due at 11:59 am, went off late");
    const older = event({ late: true, dueAt: new Date(at("2026-12-02T09:00:00")).toISOString() });
    expect(nudgeLateNote(older, NOW)).toBe("Due yesterday at 9:00 am, went off late");
  });
});

describe("words for when", () => {
  it("matches the hub's way of saying it", () => {
    expect(whenWords(new Date(at("2026-12-03T18:00:00")).toISOString(), NOW)).toBe("today at 6:00 pm");
    expect(whenWords(new Date(at("2026-12-04T09:05:00")).toISOString(), NOW)).toBe("tomorrow at 9:05 am");
    expect(whenWords(new Date(at("2026-12-07T09:00:00")).toISOString(), NOW)).toBe("on Monday at 9:00 am");
    expect(whenWords(new Date(at("2026-12-25T09:00:00")).toISOString(), NOW)).toBe("on Fri 25 Dec at 9:00 am");
    expect(whenWords(new Date(at("2027-01-08T09:00:00")).toISOString(), NOW)).toBe("on Fri 8 Jan 2027 at 9:00 am");
  });

  it("shortens for chips and counts down", () => {
    expect(shortWhen("today at 6:00 pm")).toBe("today 6:00 pm");
    expect(shortWhen("on Friday at 9:00 am")).toBe("Friday 9:00 am");
    expect(untilWords(new Date(NOW + 5 * 60_000).toISOString(), NOW)).toBe("in 5 min");
    expect(untilWords(new Date(NOW + 130 * 60_000).toISOString(), NOW)).toBe("in 2 h 10 min");
    expect(untilWords(new Date(NOW + 3 * 86_400_000).toISOString(), NOW)).toBe("in 3 days");
    expect(untilWords(new Date(NOW + 10_000).toISOString(), NOW)).toBe("now");
  });

  it("suggests the next whole hour at least a quarter-hour out", () => {
    expect(suggestedTime(NOW)).toBe("2026-12-03T17:00");
    expect(suggestedTime(at("2026-12-03T15:30:00"))).toBe("2026-12-03T16:00");
  });

  it("tags recent ones", () => {
    expect(recentTag({ status: "done", late: true }).tone).toBe("done");
    expect(recentTag({ status: "fired", late: true }).label).toBe("Went off late");
    expect(recentTag({ status: "fired", late: false }).tone).toBe("missed");
  });
});

describe("error words", () => {
  const refused = (reason: string, message = "") => new ReminderError(400, reason, message);

  it("has a plain line for every time reason", () => {
    expect(reminderErrorText(refused("past"))).toBe("That time has passed. Pick a later one.");
    expect(reminderErrorText(refused("too-far"))).toBe("That's more than a year away. Pick a time within a year.");
    expect(reminderErrorText(refused("ambiguous"))).toMatch(/happens twice/);
    expect(reminderErrorText(refused("nonexistent"))).toMatch(/skipped/);
    expect(reminderErrorText(refused("missing"))).toBe("Pick a date and time.");
    expect(reminderErrorText(refused("invalid", "at must be…"))).toBe("Pick a date and time.");
  });

  it("tells a text problem from a time problem", () => {
    expect(reminderErrorText(refused("invalid", "text: text can't be empty"))).toBe("Write what to remind you about.");
    expect(reminderErrorText(refused("invalid", "text: text can be at most 200 characters"))).toMatch(/too long/);
  });

  it("covers the action refusals and a hub that's down", () => {
    expect(reminderErrorText(new ReminderError(409, "not-pending", "x"))).toMatch(/already gone off/);
    expect(reminderErrorText(new ReminderError(404, "expired", "x"))).toBe("Too late to bring that one back.");
    expect(reminderErrorText(new ReminderError(0, null, ""))).toBe("Couldn't reach Nefarith. Try again.");
    expect(reminderErrorText(new ReminderError(502, null, "Bad gateway"))).toBe("Couldn't reach Nefarith. Try again.");
    expect(reminderErrorText(new ReminderError(418, "odd", "The hub's own words"))).toBe("The hub's own words");
  });

  it("catches the obvious misses before sending", () => {
    expect(draftProblem(" ", "2026-12-03T18:00", NOW)).toBe("Write what to remind you about.");
    expect(draftProblem("bins", "", NOW)).toBe("Pick a date and time.");
    expect(draftProblem("bins", "2026-12-03T15:00", NOW)).toMatch(/passed/);
    expect(draftProblem("bins", "2026-12-03T18:00", NOW)).toBeNull();
  });
});

describe("undo after a delete", () => {
  it("rebuilds Undo from the hub's list on this page's clock, soonest to end first", () => {
    const undos = undosFromLists(
      {
        hubNow: "2026-12-03T15:50:00.000Z",
        cancelled: [
          { restoreBefore: "2026-12-03T15:59:00.000Z", id: 2, text: "b" },
          { restoreBefore: "2026-12-03T15:55:00.000Z", id: 1, text: "a" },
          { restoreBefore: "2026-12-03T15:50:00.500Z", id: 3, text: "too late" },
        ] as never,
      },
      Date.parse("2026-12-03T15:50:02.000Z"), // this page's clock runs 2 s ahead
    );
    expect(undos.map((u) => u.id)).toEqual([1, 2]);
    expect(undos[0]!.endsAt).toBe(Date.parse("2026-12-03T15:55:01.000Z"));
    expect(undoWords(undos)).toBe("Deleted “b” and 1 more.");
  });
});

describe("chips under a reply", () => {
  const done = {
    id: "m9",
    reminders: {
      set: [{ id: 4, text: "call mum", dueAt: "2026-12-03T18:00:00.000Z", dueLocal: "today at 6:00 pm", status: "pending" }],
      cancelled: [{ id: 2, text: "stretch", dueAt: "2026-12-03T20:00:00.000Z", dueLocal: "today at 8:00 pm", status: "cancelled" }],
    },
  };

  it("makes one chip per reminder set or cancelled, under that reply", () => {
    const chips = chipsFrom(done, "m9");
    expect(chips.map(chipText)).toEqual(["Reminder set · today 6:00 pm", "Reminder cancelled · stretch"]);
    expect(chips.every((chip) => chip.afterId === "m9")).toBe(true);
    expect(chipLabel(chips[0]!)).toBe("Reminder set: call mum, today at 6:00 pm. Open Reminders.");
  });

  it("makes none for a reply without reminders, and doesn't double up", () => {
    expect(chipsFrom({ id: "m1" }, "m1")).toEqual([]);
    expect(chipsFrom({ reminders: { set: [], cancelled: [] } }, "m1")).toEqual([]);
    expect(chipsFrom(done, null)).toEqual([]);
    const chips = chipsFrom(done, "m9");
    expect(mergeChips(chips, chipsFrom(done, "m9"))).toHaveLength(2);
  });
});

/** A pretend EventSource the test drives by hand. */
class FakeSource implements EventSourceLike {
  static made: FakeSource[] = [];
  readyState = 0;
  onopen: ((event: unknown) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  closed = false;
  listeners = new Map<string, ((event: { data: string }) => void)[]>();
  constructor(readonly url: string) {
    FakeSource.made.push(this);
  }
  addEventListener(type: string, listener: (event: { data: string }) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  close() {
    this.closed = true;
    this.readyState = 2;
  }
  emit(type: string, data: unknown) {
    for (const listener of this.listeners.get(type) ?? []) listener({ data: JSON.stringify(data) });
  }
}

function channel() {
  FakeSource.made = [];
  const timers: { run: () => void; ms: number; cleared: boolean }[] = [];
  const got: ReminderEvent[] = [];
  const handle = createEventChannel({
    url: "/api/events",
    open: (url) => new FakeSource(url),
    onReminder: (e) => got.push(e),
    setTimer: (run, ms) => {
      const timer = { run, ms, cleared: false };
      timers.push(timer);
      return timer;
    },
    clearTimer: (timer) => {
      (timer as { cleared: boolean }).cleared = true;
    },
    random: () => 0.5,
  });
  return { handle, timers, got, last: () => FakeSource.made.at(-1)! };
}

describe("the push channel", () => {
  it("passes reminder events on", () => {
    const t = channel();
    t.last().emit("reminder", event());
    t.last().emit("reminder", { nope: true });
    expect(t.got.map((e) => e.id)).toEqual([4]);
  });

  it("reconnects after an error with a growing wait, reset once it opens", () => {
    const t = channel();
    const first = t.last();
    first.onerror?.({});
    expect(first.closed).toBe(true);
    expect(t.handle.connected()).toBe(false);
    expect(t.timers.map((x) => x.ms)).toEqual([1000]);
    t.timers[0]!.run();
    t.last().onerror?.({});
    expect(t.timers.map((x) => x.ms)).toEqual([1000, 2000]);
    t.timers[1]!.run();
    t.last().onopen?.({});
    t.last().onerror?.({});
    expect(t.timers.at(-1)!.ms).toBe(1000);
    expect(FakeSource.made).toHaveLength(3);
  });

  it("keeps one source: a late event from a closed one is ignored, and retryNow skips the wait", () => {
    const t = channel();
    const old = t.last();
    old.onerror?.({});
    t.handle.retryNow();
    expect(t.timers[0]!.cleared).toBe(true);
    expect(FakeSource.made).toHaveLength(2);
    old.emit("reminder", event());
    expect(t.got).toEqual([]);
    t.handle.retryNow(); // already connected: nothing new
    expect(FakeSource.made).toHaveLength(2);
  });

  it("stops for good", () => {
    const t = channel();
    t.last().onerror?.({});
    t.handle.stop();
    expect(t.timers[0]!.cleared).toBe(true);
    t.timers[0]!.run();
    expect(FakeSource.made).toHaveLength(1);
  });

  it("caps the wait at 30 seconds", () => {
    expect(backoffMs(0, () => 0.5)).toBe(1000);
    expect(backoffMs(10, () => 0.5)).toBe(30_000);
    expect(backoffMs(10, () => 1)).toBe(36_000);
  });
});

describe("speaking nudges in turn", () => {
  /** A clock the sleeps move forward, so waiting is instant. */
  function line(busy: () => boolean, maxWaitMs?: number) {
    let clock = 0;
    const said: string[] = [];
    const queue = createSpeechLine({
      busy,
      maxWaitMs,
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
        await Promise.resolve();
      },
    });
    const speak = (text: string, ms = 0) => () =>
      new Promise<void>((resolve) => {
        said.push(`start ${text}`);
        setTimeout(() => {
          said.push(`end ${text}`);
          resolve();
        }, ms);
      });
    return { queue, said, speak };
  }

  it("speaks one line after another, never two at once", async () => {
    const t = line(() => false);
    const a = t.queue.add(t.speak("a", 5));
    const b = t.queue.add(t.speak("b"));
    expect(t.queue.size()).toBe(2);
    await Promise.all([a, b]);
    expect(t.said).toEqual(["start a", "end a", "start b", "end b"]);
    expect(t.queue.size()).toBe(0);
  });

  it("waits while something else is speaking, then speaks", async () => {
    let busyFor = 3;
    const t = line(() => busyFor-- > 0);
    expect(await t.queue.add(t.speak("a"))).toBe(true);
    expect(busyFor).toBeLessThan(0);
    expect(t.said).toEqual(["start a", "end a"]);
  });

  it("gives up on a line that waited too long", async () => {
    const t = line(() => true, 1000);
    expect(await t.queue.add(t.speak("a"))).toBe(false);
    expect(t.said).toEqual([]);
  });

  it("drops what hasn't started when speech is stopped, and keeps going after a failure", async () => {
    let busy = true;
    const t = line(() => busy);
    const waiting = t.queue.add(t.speak("a"));
    t.queue.clear();
    busy = false;
    expect(await waiting).toBe(false);
    const failed = t.queue.add(() => Promise.reject(new Error("voice down")));
    const after = t.queue.add(t.speak("b"));
    await expect(failed).rejects.toThrow("voice down");
    expect(await after).toBe(true);
    expect(t.said).toEqual(["start b", "end b"]);
  });
});

describe("when a nudge counts as seen", () => {
  function tracker() {
    const posted: number[] = [];
    return { posted, seen: createSeenTracker({ post: (id) => posted.push(id), afterMs: 4000 }) };
  }

  it("after four seconds on screen with the tab visible, once", () => {
    const t = tracker();
    t.seen.tick([4], true, 2000);
    expect(t.posted).toEqual([]);
    t.seen.tick([4], true, 2000);
    t.seen.tick([4], true, 2000);
    expect(t.posted).toEqual([4]);
  });

  it("not while the tab is in the background, so it comes back on the next connect", () => {
    const t = tracker();
    t.seen.tick([4], false, 60_000);
    expect(t.posted).toEqual([]);
    t.seen.tick([4], true, 3000);
    expect(t.posted).toEqual([]);
  });

  it("at once when acted on, and again after it goes off again", () => {
    const t = tracker();
    t.seen.acted(4);
    t.seen.tick([4], true, 5000);
    expect(t.posted).toEqual([4]);
    t.seen.reset(4);
    t.seen.tick([4], true, 4000);
    expect(t.posted).toEqual([4, 4]);
  });

  it("forgets time shown for a nudge that left the screen", () => {
    const t = tracker();
    t.seen.tick([4], true, 3000);
    t.seen.tick([], true, 100);
    t.seen.tick([4], true, 3000);
    expect(t.posted).toEqual([]);
  });
});
