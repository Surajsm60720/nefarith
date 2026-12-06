import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { createMacRequests, macReplyBody, MacUnavailable, type MacReply } from "../../mac-requests.ts";
import type { AdapterContext } from "../types.ts";
import { appleCalendarConnector, createAppleCalendarConnector, NEEDS_ACCESS, type MacChannel, type MacEvent } from "./applecalendar.ts";

const ZONE = "Asia/Kolkata";
const NOW = Date.parse("2026-12-06T10:00:00Z");

type Asked = { op: string; params: Record<string, unknown> };

/** A stand-in for the Mac app: answers each op from a script. */
function fakeMac(answer: (asked: Asked) => Omit<MacReply, "id">) {
  const asked: Asked[] = [];
  const channel: MacChannel = {
    async ask(_family, op, params) {
      const entry = { op, params: params as Record<string, unknown> };
      asked.push(entry);
      return { id: "00000000-0000-4000-8000-000000000000", ...answer(entry) };
    },
  };
  const adapter = createAppleCalendarConnector({ channel, now: () => NOW, timeZone: () => ZONE });
  return { adapter, asked };
}

const ctx: AdapterContext = { config: {}, secret: () => undefined, secretFor: () => undefined, account: "default", accounts: [], signal: new AbortController().signal };

const EVENTS: MacEvent[] = [
  { id: "E1|1765004400", title: "Dentist", start: "2026-12-06T11:30:00Z", end: "2026-12-06T12:30:00Z", calendar: "Home", source: "iCloud", location: "Clinic" },
  { id: "E2|1764979200", title: "Standup", start: "2026-12-06T04:30:00Z", end: "2026-12-06T04:45:00Z", calendar: "Work", source: "Exchange", recurring: true },
  { id: "E3|1764959400", title: "Holiday", start: "2026-12-05T18:30:00Z", end: "2026-12-06T18:30:00Z", allDay: true, startDate: "2026-12-06", endDate: "2026-12-07", calendar: "Holidays", source: "Other", free: true },
];

describe("apple calendar connector", () => {
  it("has the manifest the contract asks for", () => {
    const { manifest } = appleCalendarConnector;
    assert.equal(manifest.id, "applecalendar");
    assert.equal(manifest.category, "calendar");
    assert.equal(manifest.docs, "calendar.md");
    assert.deepEqual(manifest.auth, { kind: "none" });
    assert.deepEqual(manifest.secrets, []);
    assert.deepEqual(manifest.actions.map((action) => [action.id, action.tier]), [["agenda", "read"], ["search", "read"], ["free", "read"], ["add", "write"], ["edit", "write"], ["delete", "write"]]);
  });

  it("asks the Mac for today's agenda and answers on the owner's clock", async () => {
    const { adapter, asked } = fakeMac(() => ({ ok: true, data: { events: EVENTS } }));
    const result = (await adapter.invoke("agenda", { days: 1 }, ctx)) as { events: Record<string, unknown>[] };
    assert.deepEqual(asked, [{ op: "agenda", params: { from: "2026-12-05T18:30:00.000Z", to: "2026-12-06T18:30:00.000Z" } }]);
    assert.deepEqual(result.events.map((event) => [event.title, event.when, event.calendar, event.account]), [
      ["Holiday", "Sun 6 Dec (all day)", "Holidays", "Other"],
      ["Standup", "Sun 6 Dec 10:00–10:15", "Work", "Exchange"],
      ["Dentist", "Sun 6 Dec 17:00–18:00", "Home", "iCloud"],
    ]);
    assert.equal(result.events[1]!.repeats, true);
    assert.equal(result.events[0]!.start, "2026-12-06");
    assert.equal(result.events[2]!.start, "2026-12-06T17:00+05:30");
  });

  it("searches with the query, and works out free time here", async () => {
    const { adapter, asked } = fakeMac((entry) => ({ ok: true, data: { events: entry.op === "search" ? [EVENTS[0]] : EVENTS } }));
    const found = (await adapter.invoke("search", { query: "dent", from: "2026-12-01", to: "2026-12-31" }, ctx)) as { events: { title: string }[] };
    assert.deepEqual(found.events.map((event) => event.title), ["Dentist"]);
    assert.equal(asked[0]!.params.query, "dent");
    assert.equal(asked[0]!.params.to, "2026-12-31T18:30:00.000Z", "a bare end day runs through that day");
    const free = (await adapter.invoke("free", { from: "2026-12-06T09:00", to: "2026-12-06T18:00" }, ctx)) as { busy: string[]; free: { when: string }[] };
    assert.deepEqual(free.busy, ["Sun 6 Dec 10:00–10:15", "Sun 6 Dec 17:00–18:00"]);
    assert.deepEqual(free.free.map((slot) => slot.when), ["Sun 6 Dec 09:00–10:00", "Sun 6 Dec 10:15–17:00"]);
  });

  it("sends adds, edits and deletes as instants and days", async () => {
    const { adapter, asked } = fakeMac((entry) => ({ ok: true, data: entry.op === "add" ? { event: { id: "N1|1", title: "Dinner", start: "2026-12-09T14:30:00Z", end: "2026-12-09T15:30:00Z", calendar: "Home", source: "iCloud" } } : { every: entry.params.series === true } }));
    const added = (await adapter.invoke("add", { title: "Dinner", start: "2026-12-09T20:00", calendar: "Home" }, ctx)) as { added: { when: string } };
    assert.equal(added.added.when, "Wed 9 Dec 20:00–21:00");
    assert.deepEqual(asked[0], { op: "add", params: { title: "Dinner", allDay: false, start: "2026-12-09T14:30:00.000Z", end: "2026-12-09T15:30:00.000Z", calendar: "Home", location: undefined, notes: undefined } });
    await adapter.invoke("add", { title: "Leave", start: "2026-12-24", end: "2026-12-26" }, ctx);
    assert.equal(asked[1]!.params.startDate, "2026-12-24");
    assert.equal(asked[1]!.params.endDate, "2026-12-27");
    assert.equal(asked[1]!.params.allDay, true);
    const edited = (await adapter.invoke("edit", { eventId: "E2|1764979200", name: "Standup", start: "2026-12-06T10:30", end: "2026-12-06T10:45" }, ctx)) as { every?: boolean };
    assert.equal(edited.every, undefined);
    assert.deepEqual(asked[2], { op: "edit", params: { id: "E2|1764979200", name: "Standup", series: false, allDay: false, start: "2026-12-06T05:00:00.000Z", end: "2026-12-06T05:15:00.000Z" } });
    await adapter.invoke("edit", { eventId: "E2|1764979200", end: "2026-12-06T10:30" }, ctx);
    assert.deepEqual(asked[3]!.params, { id: "E2|1764979200", name: undefined, series: false, end: "2026-12-06T05:00:00.000Z" });
    const gone = (await adapter.invoke("delete", { eventId: "E2|1764979200", name: "Standup", series: true }, ctx)) as { every?: boolean };
    assert.equal(gone.every, true);
    assert.deepEqual(asked[4], { op: "delete", params: { id: "E2|1764979200", name: "Standup", series: true } });
  });

  it("passes on the Mac's refusals in her words", async () => {
    const replies: Omit<MacReply, "id">[] = [
      { ok: false, status: "needs_access" },
      { ok: false, status: "ambiguous", error: "Two calendars are called “Work” (iCloud, Exchange). Ask which one." },
      { ok: false, status: "not_found" },
    ];
    const { adapter } = fakeMac(() => replies.shift()!);
    await assert.rejects(adapter.invoke("agenda", {}, ctx), new RegExp(NEEDS_ACCESS.slice(0, 30)));
    await assert.rejects(adapter.invoke("add", { title: "X", start: "2026-12-09T20:00", calendar: "Work" }, ctx), /Two calendars are called “Work”/);
    await assert.rejects(adapter.invoke("delete", { eventId: "E9|1" }, ctx), /wasn't found/);
  });

  it("checks access and counts calendars", async () => {
    const granted = fakeMac(() => ({ ok: true, data: { access: "full", calendars: 7 } }));
    assert.deepEqual(await granted.adapter.check!(ctx), { ok: true, detail: "7 calendars on this Mac." });
    const notYet = fakeMac(() => ({ ok: true, data: { access: "none", calendars: 0 } }));
    assert.deepEqual(await notYet.adapter.check!(ctx), { ok: false, error: NEEDS_ACCESS });
  });

  it("says so when the Mac app isn't there", async () => {
    const channel = createMacRequests(50);
    channel.attach(() => false);
    const adapter = createAppleCalendarConnector({ channel, now: () => NOW, timeZone: () => ZONE });
    await assert.rejects(adapter.invoke("agenda", {}, ctx), /needs the Nefarith Mac app running.*Apple Calendar is read through the Mac app/);
  });
});

describe("mac requests", () => {
  it("sends each request to the Mac app's stream and resolves on its reply", async () => {
    const requests = createMacRequests(1000);
    const out: { event: string; data: { id: string; family: string; op: string; params: unknown } }[] = [];
    requests.attach((event, data) => {
      out.push({ event, data: data as (typeof out)[number]["data"] });
      return true;
    });
    const waiting = requests.ask("calendar", "agenda", { from: "a", to: "b" });
    assert.equal(out[0]!.event, "mac_request");
    assert.deepEqual({ ...out[0]!.data, id: "x" }, { id: "x", family: "calendar", op: "agenda", params: { from: "a", to: "b" } });
    assert.equal(requests.report({ id: "00000000-0000-4000-8000-000000000000", ok: true }), false, "an unknown id isn't waited on");
    assert.equal(requests.report({ id: out[0]!.data.id, ok: true, data: { events: [] } }), true);
    assert.deepEqual(await waiting, { id: out[0]!.data.id, ok: true, data: { events: [] } });
    assert.equal(requests.pending(), 0);
  });

  it("gives up at the deadline, and on abort", async () => {
    const requests = createMacRequests(20);
    requests.attach(() => true);
    await assert.rejects(requests.ask("calendar", "status", {}), (error: unknown) => error instanceof MacUnavailable && /didn't answer in time/.test(error.message));
    const stop = new AbortController();
    const slow = createMacRequests(5000);
    slow.attach(() => true);
    const waiting = slow.ask("calendar", "status", {}, stop.signal);
    stop.abort();
    await assert.rejects(waiting, /stopped/);
    assert.equal(slow.pending(), 0);
  });

  it("checks the reply body", () => {
    assert.equal(macReplyBody.safeParse({ id: "00000000-0000-4000-8000-000000000000", ok: false, status: "needs_access" }).success, true);
    assert.equal(macReplyBody.safeParse({ id: "nope", ok: true }).success, false);
    assert.equal(macReplyBody.safeParse({ id: "00000000-0000-4000-8000-000000000000", ok: false, status: "weird" }).success, false);
  });
});
