import { describe, expect, it } from "vitest";
import { createLifeosConnector } from "../connectors/builtin/lifeos.ts";
import type { ReminderEvent } from "../reminders.ts";
import { hoursAhead } from "./personal-day.ts";
import { goesOut } from "./personal-calendar.ts";
import { agenda, event, ist, ok, personal, silent } from "./personal-harness.ts";
import { sayClock, sayClockFully } from "./personal-words.ts";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const secondsOf = (at: string) => String(ist(at).getTime() / 1000);

describe("words", () => {
  it("says the time as she would", () => {
    expect(["11:00", "16:15", "09:30", "11:45", "12:45", "12:00", "00:00", "16:20"].map(sayClock)).toEqual(["eleven", "quarter past four", "half past nine", "quarter to twelve", "quarter to one", "noon", "midnight", "4:20"]);
    expect(sayClockFully("03:30")).toBe("half past three in the morning");
    expect(sayClockFully("22:00")).toBe("ten at night");
  });
});

describe("reminders", () => {
  const add = (t: ReturnType<typeof personal>, text: string, at: string, agentId: string | null = "yuri") => t.db.reminders.add({ text, dueAt: ist(at).toISOString(), agentId, now: t.now().toISOString() });

  it("waits at ntfy when no phone rings for it, once, across a restart", async () => {
    const t = personal("2026-12-26T10:00");
    const reminder = add(t, "call mum", "2026-12-26T18:00");
    add(t, "renew the passport", "2027-01-05T10:00");
    await t.run("reminders");
    await t.run("reminders");
    t.restart();
    await t.run("reminders");
    expect(t.calls).toHaveLength(1);
    expect(t.calls[0]!.body).toMatchObject({ title: "Yuri", message: "It's time: call mum.", priority: 4, click: "nefarith://reminders", sequence_id: `reminder-${reminder.id}`, delay: secondsOf("2026-12-26T18:00") });
  });

  it("leaves one the phone rings for, and takes it back when the phone learns of it", async () => {
    const t = personal("2026-12-26T10:00");
    const phone = t.phone();
    const reminder = add(t, "call mum", "2026-12-26T18:00", null);
    await t.run("reminders");
    expect(t.calls[0]!.body!.title).toBe("Nefarith");
    t.speaker.reportAlerts(phone.id, [{ id: reminder.id, dueAt: reminder.due_at, ring: true }]);
    await t.run("reminders");
    expect(t.cancels()).toEqual([`reminder-${reminder.id}`]);
    // A quiet one on the phone isn't heard, so it counts as not covered.
    t.speaker.reportAlerts(phone.id, [{ id: reminder.id, dueAt: reminder.due_at, ring: false }]);
    await t.run("reminders");
    expect(t.said()).toHaveLength(2);
  });

  it("follows new words, a new time, one too far off, done and cancelled", async () => {
    const t = personal("2026-12-26T10:00");
    const one = add(t, "call mum", "2026-12-26T18:00");
    const two = add(t, "water the plants", "2026-12-26T19:00");
    const three = add(t, "bins", "2026-12-26T20:00");
    await t.run("reminders");
    t.db.reminders.update(one.id, { text: "call dad", dueAt: ist("2026-12-26T17:00").toISOString() });
    t.db.reminders.done(two.id, t.now().toISOString());
    t.db.reminders.update(three.id, { dueAt: ist("2027-01-20T20:00").toISOString() });
    await t.run("reminders");
    expect(t.calls.at(3)!.body).toMatchObject({ message: "It's time: call dad.", sequence_id: `reminder-${one.id}`, delay: secondsOf("2026-12-26T17:00") });
    expect(t.cancels()).toEqual([`reminder-${two.id}`, `reminder-${three.id}`]);
    t.db.reminders.cancel(one.id, t.now().toISOString());
    await t.run("reminders");
    expect(t.cancels()).toHaveLength(3);
  });

  it("keeps it on the phone when the Mac app is open but its screen is locked", async () => {
    const t = personal("2026-12-26T17:00");
    t.open();
    t.atMac.is = false;
    add(t, "call mum", "2026-12-26T18:00");
    await t.run("reminders");
    t.go("2026-12-26T17:59");
    t.later(20);
    await t.run("reminders");
    expect(t.said()).toHaveLength(1);
    expect(t.cancels()).toEqual([]);
  });

  it("lets the Mac say it when the owner is there, but not from the start", async () => {
    const t = personal("2026-12-26T17:00");
    t.open();
    const reminder = add(t, "call mum", "2026-12-26T18:00");
    await t.run("reminders");
    expect(t.said()).toHaveLength(1);
    t.go("2026-12-26T17:59");
    t.later(20);
    await t.run("reminders");
    expect(t.cancels()).toEqual([`reminder-${reminder.id}`]);
    // The Mac app went away in the last seconds: back to the phone.
    t.close();
    t.later(15);
    await t.run("reminders");
    expect(t.said()).toHaveLength(2);
  });

  it("goes to the phone when the Mac is on but the owner left with the phone", async () => {
    const t = personal("2026-12-26T17:59");
    const phone = t.phone();
    t.open();
    t.speaker.claim(phone.id);
    add(t, "call mum", "2026-12-26T18:00");
    t.later(30);
    await t.run("reminders");
    expect(t.said()).toHaveLength(1);
    expect(t.cancels()).toHaveLength(0);
  });

  it("keeps one quiet hours moved to the morning after it went off in the hub", async () => {
    const t = personal("2026-12-26T22:00");
    t.db.notify.patch({ quiet: { on: true, reminders: false } });
    const reminder = add(t, "pills", "2026-12-26T23:30");
    await t.run("reminders");
    expect(t.calls[0]!.body!.delay).toBe(secondsOf("2026-12-27T07:00"));
    t.go("2026-12-26T23:31");
    t.db.reminders.claimFired(reminder.id, t.now().toISOString(), false);
    await t.run("reminders");
    expect(t.cancels()).toHaveLength(0);
    t.db.reminders.done(reminder.id, t.now().toISOString());
    await t.run("reminders");
    expect(t.cancels()).toHaveLength(1);
  });

  it("tells the phone at once about one that went off with nothing at ntfy", async () => {
    const t = personal("2026-12-26T10:00");
    const fire = (reminder: { id: number; text: string; due_at: string }, late = false) =>
      ({ id: reminder.id, text: reminder.text, dueAt: reminder.due_at, late, agentId: "nef", threadId: "", messageId: "", firedAt: t.now().toISOString(), line: "" }) satisfies ReminderEvent;
    const soon = add(t, "check the oven", "2026-12-26T10:00");
    t.hooks.reminderFired(fire(soon));
    await t.settle();
    expect(t.said()).toEqual(["It's time: check the oven."]);
    t.open();
    t.hooks.reminderFired(fire(add(t, "stretch", "2026-12-26T10:00")));
    await t.settle();
    expect(t.said()).toHaveLength(1);
    t.close();
    const known = add(t, "call mum", "2026-12-26T11:00");
    await t.run("reminders");
    t.go("2026-12-26T11:00");
    t.hooks.reminderFired(fire(known));
    await t.settle();
    expect(t.said()).toEqual(["It's time: check the oven.", "It's time: call mum."]);
  });

  it("is taken back when notifications or the kind go off, and sent again when they're on", async () => {
    const t = personal("2026-12-26T10:00");
    add(t, "call mum", "2026-12-26T18:00");
    await t.run("reminders");
    t.db.notify.patch({ kinds: { reminder: "off" } });
    await t.center.sweep();
    expect(t.cancels()).toHaveLength(1);
    t.db.notify.patch({ kinds: { reminder: "silent" } });
    await t.run("reminders");
    expect(t.calls.at(-1)!.body!.priority).toBe(2);
    t.db.notify.patch({ on: false });
    await t.center.sweep();
    expect(t.cancels()).toHaveLength(2);
  });
});

describe("her answers and questions after the phone left", () => {
  function away(t: ReturnType<typeof personal>, lines: [string, string] = ["what's the plan?", "Here's the plan."]) {
    const phone = t.phone();
    t.speaker.claim(phone.id);
    t.close(phone.id);
    const { ids } = t.chat("c1", [["user", lines[0]], ["assistant", lines[1]]]);
    return { phone, reply: ids[1]! };
  }
  const ended = (phone: { id: string }, cancelled = false) => ({ deviceId: phone.id, threadId: "c1", cancelled });

  it("says an answer is ready, without its words", async () => {
    const t = personal("2026-12-26T10:00");
    const { phone } = away(t);
    t.hooks.turnEnded(ended(phone));
    await t.run("phone");
    expect(t.calls).toHaveLength(0);
    t.later(21);
    t.restart();
    t.speaker.claim(phone.id);
    await t.run("phone");
    await t.run("phone");
    expect(t.calls).toHaveLength(1);
    expect(t.calls[0]!.body).toMatchObject({ title: "Yuri", message: "Your answer's ready. It's waiting in our chat.", click: "nefarith://thread/c1" });
  });

  it("stays silent when the phone is there, came back, moved on, or the turn was called off", async () => {
    for (const change of ["open", "back", "mac", "cancelled", "web", "wrote"] as const) {
      const t = personal("2026-12-26T10:00");
      const { phone } = away(t);
      if (change === "open") t.open(phone.id);
      const web = t.db.devices.create({ name: "Browser", platform: "web", now: t.now() }).device;
      t.hooks.turnEnded(change === "web" ? ended(web) : ended(phone, change === "cancelled"));
      if (change === "back") t.open(phone.id);
      if (change === "mac") t.speaker.claim("mac");
      if (change === "wrote") t.chat("c1", [["user", "never mind"]]);
      t.later(60);
      await t.run("phone");
      expect(t.calls, change).toHaveLength(0);
    }
  });

  it("drops one quiet hours held once the owner opens the app", async () => {
    const t = personal("2026-12-26T23:30");
    t.db.notify.patch({ quiet: { on: true } });
    const { phone } = away(t);
    t.hooks.turnEnded(ended(phone));
    t.later(30);
    await t.run("phone");
    expect(t.center.view().waiting).toBe(1);
    t.open(phone.id);
    await t.run("phone");
    expect(t.center.view().waiting).toBe(0);
  });

  it("asks for a yes instead of saying the answer is ready, and stops when it's answered or expired", async () => {
    const t = personal("2026-12-26T10:00");
    const { phone, reply } = away(t, ["add the dentist", "Shall I add it?"]);
    let waiting = ["Add “Dentist” to Work, Tue 29 Dec 10:00–11:00."];
    t.db.connectors.readBacks = (thread, id) => (thread === "c1" && id === reply ? waiting : []);
    // Read back while the app was open; the phone leaves a minute later.
    t.open(phone.id);
    t.hooks.turnEnded(ended(phone));
    t.later(60);
    await t.run("phone");
    t.close(phone.id);
    t.later(10);
    await t.run("phone");
    expect(t.calls).toHaveLength(0);
    t.later(11);
    await t.run("phone");
    await t.run("phone");
    expect(t.said()).toEqual(["I need your yes before I go ahead. Tell me in our chat."]);
    expect(t.db.notify.live(`approval:${reply}`)).not.toBeNull();
    waiting = [];
    await t.run("phone");
    expect(t.db.notify.live(`approval:${reply}`)).toBeNull();
    expect(t.calls).toHaveLength(1);
  });

  it("covers a note she's holding for a yes", async () => {
    const t = personal("2026-12-26T10:00");
    const { phone, reply } = away(t);
    t.db.heldSaves.hold({ threadId: "c1", reply, summary: "the note “buy stamps”", apply: () => null });
    t.hooks.turnEnded(ended(phone));
    t.later(30);
    await t.run("phone");
    expect(t.said()).toEqual(["I need your yes before I go ahead. Tell me in our chat."]);
  });

  it("names a new device on one plain line", async () => {
    const t = personal("2026-12-26T10:00");
    const { device } = t.db.devices.create({ name: "Sur\u202Eaj's\nphone “x” with a very very very long name indeed", platform: "ios", now: t.now() });
    t.hooks.devicePaired(device);
    await t.settle();
    expect(t.said()).toEqual(["A new iPhone can talk to me now: “Sur aj's phone 'x' with a very very ver…”. If that wasn't you, unlink it in the Mac app, under Settings › iPhone."]);
    expect(t.calls[0]!.body!.click).toBe("nefarith://notifications");
  });
});

describe("the morning summary", () => {
  const rainy = ok({ summary: { rain: { umbrella: "yes", firstLikely: "16:00" }, temperature: { highC: 29 } }, hours: { "16:00": "rain 80% 2 mm, rain" } });
  const dry = ok({ summary: { rain: { umbrella: "no" }, temperature: { highC: 31 } }, hours: {} });

  it("gives the day in one notice, once, at the owner's time, with no titles", async () => {
    const t = personal("2026-12-26T07:29");
    const lunch = event("Lunch with Priya", "2026-12-26T13:00", "2026-12-26T14:00");
    t.answers["googlecalendar.agenda"] = agenda(event("Therapy", "2026-12-26T11:00", "2026-12-26T12:00"), lunch, event("Boxing Day", "2026-12-26T00:00", "2026-12-27T00:00", { allDay: true, free: true }));
    t.answers["applecalendar.agenda"] = agenda({ ...lunch, id: "other" });
    t.answers["weather.forecast"] = rainy;
    await t.run("summary");
    expect(t.calls).toHaveLength(0);
    t.go("2026-12-26T07:30");
    await t.run("summary");
    t.restart();
    await t.run("summary");
    expect(t.said()).toEqual(["Two things today, first at eleven. Rain from four."]);
    expect(t.calls[0]!.body).toMatchObject({ title: "Nefarith", priority: 2 });
    t.go("2026-12-27T07:30");
    t.answers["googlecalendar.agenda"] = t.answers["applecalendar.agenda"] = agenda(event("Gym", "2026-12-27T19:00", "2026-12-27T20:00"));
    t.answers["weather.forecast"] = dry;
    await t.run("summary");
    expect(t.said().at(-1)).toBe("One thing today, at seven in the evening. Dry, up to 31 degrees.");
  });

  it("isn't sent when there's nothing to say", async () => {
    const t = personal("2026-12-26T07:30");
    t.answers["googlecalendar.agenda"] = agenda();
    t.answers["weather.forecast"] = dry;
    await t.run("summary");
    expect(t.calls).toHaveLength(0);
  });

  it("comes on waking before noon, not after", async () => {
    const early = personal("2026-12-26T11:50");
    early.answers["googlecalendar.agenda"] = agenda(event("Standup", "2026-12-26T09:00", "2026-12-26T09:30"), event("Lunch", "2026-12-26T13:00", "2026-12-26T14:00"));
    await early.run("summary");
    expect(early.said()).toEqual(["One thing today, at one."]);
    const late = personal("2026-12-26T12:00");
    late.answers["googlecalendar.agenda"] = early.answers["googlecalendar.agenda"]!;
    await late.run("summary");
    expect(late.calls).toHaveLength(0);
  });

  it("waits a little for a calendar that doesn't answer yet, then goes without it", async () => {
    const t = personal("2026-12-26T07:30");
    t.answers["applecalendar.agenda"] = silent;
    t.answers["weather.forecast"] = rainy;
    await t.run("summary");
    expect(t.calls).toHaveLength(0);
    t.later(6 * 60);
    await t.run("summary");
    expect(t.said()).toEqual(["Rain from four."]);
  });

  it("brings trouble at home and what waited for it", async () => {
    const t = personal("2026-12-26T03:00");
    t.db.notify.patch({ quiet: { on: true } });
    await t.center.post({ kind: "service", key: "service:plex", agent: "amethyst", text: "Plex has stopped answering." });
    await t.center.settle("service:plex");
    t.db.notify.patch({ kinds: { episode: "summary" } });
    await t.center.post({ kind: "episode", key: "e1", agent: "sonora", text: "Episode 5 of Frieren just aired." });
    t.go("2026-12-26T07:30");
    await t.run("summary");
    expect(t.said()).toEqual(["Something at home went wrong overnight, but it's all fine again. Episode 5 of Frieren just aired."]);
    t.go("2026-12-27T06:00");
    await t.center.post({ kind: "service", key: "service:nas", agent: "amethyst", text: "NAS has stopped answering." });
    t.go("2026-12-27T07:30");
    await t.run("summary");
    expect(t.calls.at(-1)!.body!.message).toBe("Still not right at home: NAS has stopped answering.");
  });
});

describe("rain on the way out", () => {
  const hours = (lines: Record<string, string>) => ok({ hours: lines });
  const dinner = event("Dinner with Priya", "2026-12-26T16:00", "2026-12-26T18:00", { location: "Toit, Indiranagar" });

  it("tells an hour or two before, without the title, twice a day at most", async () => {
    const t = personal("2026-12-26T13:30");
    t.answers["googlecalendar.agenda"] = agenda(dinner, event("Film", "2026-12-26T19:00", "2026-12-26T21:00"), event("Walk", "2026-12-26T22:00", "2026-12-26T23:00"));
    t.answers["weather.forecast"] = hours({ "13:00": "rain 0%, clear" });
    await t.run("weather");
    expect(t.calls).toHaveLength(0);
    t.go("2026-12-26T14:20");
    t.answers["weather.forecast"] = hours({ "14:00": "rain 10%, cloudy", "15:00": "rain 80% 6 mm, heavy rain", "16:00": "rain 60% 1 mm, rain" });
    await t.run("weather");
    t.restart();
    await t.run("weather");
    expect(t.said()).toEqual(["It'll be pouring when you head out at four. Take an umbrella."]);
    expect(t.calls[0]!.body!.title).toBe("Sonora");
    t.go("2026-12-26T17:30");
    t.answers["weather.forecast"] = hours({ "17:00": "rain 0%, clear", "18:00": "rain 0%, clear", "19:00": "rain 5%, clear", "20:00": "rain 70% 2 mm, thunderstorms" });
    await t.run("weather");
    expect(t.said().at(-1)).toBe("There's a storm due around eight, while you're out. Take an umbrella and give yourself extra time.");
    t.go("2026-12-26T20:30");
    t.answers["weather.forecast"] = hours({ "20:00": "rain 90% 5 mm, heavy rain", "21:00": "rain 90% 5 mm, heavy rain", "22:00": "rain 90% 5 mm, heavy rain" });
    await t.run("weather");
    expect(t.calls).toHaveLength(2);
  });

  it("says nothing for a call, a dry day, or an all-day event", async () => {
    const t = personal("2026-12-26T14:30");
    const wet = hours({ "14:00": "rain 90% 5 mm, heavy rain", "15:00": "rain 90% 5 mm, heavy rain", "16:00": "rain 90% 5 mm, heavy rain" });
    t.answers["weather.forecast"] = wet;
    t.answers["googlecalendar.agenda"] = agenda(event("Weekly sync", "2026-12-26T16:00", "2026-12-26T17:00"), event("Review", "2026-12-26T16:00", "2026-12-26T17:00", { location: "https://meet.google.com/abc" }), event("Trip", "2026-12-26T00:00", "2026-12-27T00:00", { allDay: true, location: "Goa" }));
    await t.run("weather");
    t.answers["googlecalendar.agenda"] = agenda(dinner);
    t.answers["weather.forecast"] = hours({ "14:00": "rain 20%, cloudy", "15:00": "rain 30% 0.1 mm, light drizzle", "16:00": "dry, cloudy" });
    await t.run("weather");
    expect(t.calls).toHaveLength(0);
  });

  it("knows a place from a call, and a forecast on another clock", () => {
    const at = { startMs: 0, endMs: 1, allDay: false };
    expect(goesOut({ ...at, title: "Call Amma", place: "" })).toBe(false);
    expect(goesOut({ ...at, title: "Call with the plumber", place: "12 MG Road" })).toBe(true);
    expect(goesOut({ ...at, title: "Badminton", place: "" })).toBe(true);
    const now = ist("2026-12-26T16:03").getTime();
    expect(hoursAhead({ hours: { "15:00": "a", "16:00": "b" } }, now, "16:03")[1]).toEqual({ startMs: ist("2026-12-26T16:00").getTime(), line: "b" });
    expect(hoursAhead({ hours: { "10:00": "a" } }, now, "16:03")).toEqual([]);
  });
});

describe("episodes", () => {
  const airing = (...rows: [title: string, episode: number, at: string][]) => ok({ days: 3, episodes: rows.map(([title, episode, at]) => ({ title, episode, airsAt: `${at}+05:30` })) });

  it("waits at ntfy for the airing time and follows a delay", async () => {
    const t = personal("2026-12-26T10:00");
    t.answers["anilist.airing"] = airing(["Frieren", 5, "2026-12-26T21:30"], ["Orb", 9, "2026-12-27T01:00"]);
    await t.run("episodes");
    await t.run("episodes");
    expect(t.said()).toEqual(["Episode 5 of Frieren just aired.", "Episode 9 of Orb just aired."]);
    expect(t.calls[0]!.body).toMatchObject({ title: "Sonora", priority: 2, delay: secondsOf("2026-12-26T21:30") });
    expect(String(t.calls[0]!.body!.sequence_id)).toMatch(/^episode-[0-9a-f]{16}$/);
    t.later(31 * 60);
    t.answers["anilist.airing"] = airing(["Frieren", 5, "2026-12-26T22:00"]);
    await t.run("episodes");
    expect(t.cancels()).toHaveLength(1);
    expect(t.calls.at(-1)!.body!.delay).toBe(secondsOf("2026-12-26T22:00"));
    t.go("2026-12-26T22:01");
    t.answers["anilist.airing"] = airing();
    await t.run("episodes");
    expect(t.calls).toHaveLength(4);
  });

  it("tells it when it airs if ntfy never got it, even after a restart", async () => {
    const t = personal("2026-12-26T10:00");
    t.answers["anilist.airing"] = airing(["Frieren", 5, "2026-12-26T10:30"]);
    t.offline(true);
    await t.run("episodes");
    t.restart();
    t.offline(false);
    t.answers["anilist.airing"] = silent;
    t.go("2026-12-26T10:31");
    await t.run("episodes");
    await t.run("episodes");
    expect(t.said()).toEqual(["Episode 5 of Frieren just aired."]);
    expect(t.calls[0]!.body).not.toHaveProperty("delay");
  });

  it("asks nobody while it's off, and says nothing without AniList", async () => {
    const t = personal("2026-12-26T10:00");
    t.answers.myanimelist = ok({ watching: [{ title: "Frieren", airs: "Fridays 23:00 JST" }] });
    await t.run("episodes");
    t.db.notify.patch({ kinds: { episode: "off" } });
    t.answers["anilist.airing"] = airing(["Frieren", 5, "2026-12-26T21:30"]);
    await t.run("episodes");
    expect(t.calls).toHaveLength(0);
  });
});

describe("LifeOS", () => {
  /** The real adapter over a made-up snapshot, so the exact times come the way the hub gets them. */
  async function life(at: () => Date, snapshot: Record<string, unknown>) {
    const folder = realpathSync(mkdtempSync(join(tmpdir(), "nef-lifeos-")));
    mkdirSync(join(folder, "intents", "pending"), { recursive: true });
    writeFileSync(join(folder, "snapshot.json"), JSON.stringify({ schemaVersion: 1, exportedAt: at().toISOString(), events: [], ongoing: [], pity: [], notifications: [], ...snapshot }));
    const adapter = createLifeosConnector({ now: () => at().getTime(), timeZone: () => "Asia/Kolkata" });
    const ctx = { config: { folder }, signal: new AbortController().signal, account: undefined, accounts: [], secret: () => undefined, secretFor: () => undefined } as never;
    const read = async (action: string, params: unknown = {}) => {
      const input = adapter.manifest.actions.find((one) => one.id === action)!.input;
      return ok(await adapter.invoke(action, input.parse(params), ctx));
    };
    return { read, clean: () => rmSync(folder, { recursive: true, force: true }) };
  }

  it("tells a window in its last day once, by game and kind, and puts it in the summary", async () => {
    const t = personal("2026-12-26T07:29");
    const window = (id: string, title: string, end: string, more = {}) => ({ id, title, game: "Genshin Impact", eventType: "bannerWindow", start: "2026-12-01T00:00:00Z", end: ist(end).toISOString(), daysLeft: 1, ...more });
    const l = await life(t.now, { ongoing: [window("A1B2C3D4", "Chasca banner", "2026-12-27T03:30"), window("B1B2C3D4", "Weapon banner", "2026-12-27T03:30"), window("C1B2C3D4", "Priya visits", "2026-12-27T00:00", { game: null, eventType: null }), window("D1B2C3D4", "Later", "2026-12-28T12:00")] });
    t.answers["lifeos.ongoing"] = await l.read("ongoing");
    expect(JSON.stringify(t.answers["lifeos.ongoing"])).not.toContain("endMs");
    t.answers["lifeos.events"] = await l.read("events", { date: "2026-12-26", query: "irl" });
    t.go("2026-12-26T07:30");
    await t.run("summary");
    expect(t.said()).toEqual(["Nothing in the calendar today. A LifeOS window ends on Saturday at midnight. Two Genshin Impact banners end on Sunday at half past three in the morning."]);
    await t.run("lifeos");
    expect(t.center.takeSummary()).toHaveLength(0);
    l.clean();
  });

  it("counts its own plans in the day, repeating ones only on their day", async () => {
    const t = personal("2026-12-26T07:30");
    const plan = (id: string, title: string, start: string, more = {}) => ({ id, title, category: "irl", start: ist(start).toISOString(), durationSeconds: 3600, isAllDay: false, isEventWindow: false, ...more });
    // 26 December 2026 is a Saturday (7 in LifeOS's days).
    const weekly = (day: number) => ({ recurrence: { frequency: "weekly", interval: 1, daysOfWeek: [day] } });
    const l = await life(t.now, { events: [plan("A1B2C3D4", "Badminton", "2026-12-05T18:30", weekly(7)), plan("B1B2C3D4", "Class", "2026-12-04T09:00", weekly(6)), plan("C1B2C3D4", "Haircut", "2026-12-26T10:15"), plan("D1B2C3D4", "Banner", "2026-12-26T09:00", { category: "game", subCategory: "Genshin Impact" })] });
    t.answers["lifeos.events"] = await l.read("events", { date: "2026-12-26", query: "irl" });
    await t.run("summary");
    expect(t.said()).toEqual(["Two things today, first at quarter past ten."]);
    l.clean();
  });
});
