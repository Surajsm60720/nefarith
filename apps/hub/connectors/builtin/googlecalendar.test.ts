import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "vitest";
import { createSettingsStore } from "../../settings.ts";
import { createConnectors } from "../gateway.ts";
import { createConnectorSecrets } from "../secrets.ts";
import { createConnectorStore } from "../store.ts";
import { createConnectorToolbox } from "../tools.ts";
import { NeedsRefresh, type AdapterContext, type ConnectorAccount } from "../types.ts";
import { addSummary, agendaInput, agendaRange, deleteReadBack, deleteSummary, editSummary, freeTime, rangeWords, readTime, resolveSpan, spanWords, type EditInput } from "./calendar-shared.ts";
import { CALENDAR_API, createGoogleCalendarConnector, eventKey, googleCalendarConnector, readEventKey } from "./googlecalendar.ts";

/** Made-up tokens: never real ones. */
const TOKEN_ME = "fake-gcal-me-0001";
const TOKEN_WORK = "fake-gcal-work-0002";
const ZONE = "Asia/Kolkata";
/** Sat 6 Dec 2026, 15:30 in Kolkata. */
const NOW = Date.parse("2026-12-06T10:00:00Z");

type Sent = { method: string; path: string; query: URLSearchParams; token: string; body: unknown };
type Ev = Record<string, unknown> & { id: string };

function world(opts: { cutCalendar?: string } = {}) {
  const calendars: Record<string, { id: string; summary: string; primary?: boolean; accessRole: string; hidden?: boolean; summaryOverride?: string }[]> = {
    [TOKEN_ME]: [
      { id: "me@gmail.com", summary: "me@gmail.com", primary: true, accessRole: "owner" },
      { id: "fam@group.calendar.google.com", summary: "Family", accessRole: "writer" },
      { id: "holidays@group.v.calendar.google.com", summary: "Holidays", accessRole: "reader" },
      { id: "hidden@group.calendar.google.com", summary: "Old", accessRole: "owner", hidden: true },
    ],
    [TOKEN_WORK]: [{ id: "rin@work.example", summary: "Work", primary: true, accessRole: "owner" }],
  };
  const events: Record<string, Ev[]> = {
    "me@gmail.com": [
      { id: "dent1", summary: "Dentist", start: { dateTime: "2026-12-06T17:00:00+05:30" }, end: { dateTime: "2026-12-06T18:00:00+05:30" }, location: "Clinic" },
      { id: "yoga_20261206T013000Z", summary: "Yoga", recurringEventId: "yoga", start: { dateTime: "2026-12-06T07:00:00+05:30" }, end: { dateTime: "2026-12-06T08:00:00+05:30" } },
    ],
    "fam@group.calendar.google.com": [{ id: "bday", summary: "Mum's birthday", start: { date: "2026-12-06" }, end: { date: "2026-12-07" }, transparency: "transparent" }],
    "holidays@group.v.calendar.google.com": [],
    "rin@work.example": [
      { id: "standup", summary: "Standup", start: { dateTime: "2026-12-06T10:00:00+05:30" }, end: { dateTime: "2026-12-06T10:15:00+05:30" } },
      { id: "skip", summary: "Offsite", start: { dateTime: "2026-12-06T12:00:00+05:30" }, end: { dateTime: "2026-12-06T13:00:00+05:30" }, attendees: [{ self: true, responseStatus: "declined" }] },
      { id: "gone", status: "cancelled", summary: "Gone", start: { dateTime: "2026-12-06T14:00:00+05:30" }, end: { dateTime: "2026-12-06T15:00:00+05:30" } },
    ],
  };
  const sent: Sent[] = [];
  const fetchImpl = async (url: string, init?: RequestInit) => {
    const parsed = new URL(url);
    const token = String(new Headers(init?.headers).get("authorization") ?? "").replace(/^Bearer /, "");
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const method = init?.method ?? "GET";
    sent.push({ method, path: decodeURIComponent(parsed.pathname), query: parsed.searchParams, token, body });
    const json = (status: number, value: unknown) => new Response(status === 204 ? null : JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
    const mine = calendars[token];
    if (!mine) return json(401, { error: { code: 401, message: "Invalid Credentials" } });
    const path = decodeURIComponent(parsed.pathname).replace(new URL(CALENDAR_API).pathname, "");
    if (path === "/users/me/calendarList") return json(200, { items: mine });
    const match = /^\/calendars\/([^/]+)\/events(?:\/([^/]+))?$/.exec(path);
    if (!match || !mine.some((calendar) => calendar.id === match[1])) return json(404, { error: { code: 404, message: "Not Found" } });
    const list = events[match[1]!] ?? [];
    if (!match[2]) {
      if (method === "POST") return json(200, { id: "new1", ...body });
      const q = parsed.searchParams.get("q")?.toLowerCase();
      const items = q ? list.filter((event) => String(event.summary).toLowerCase().includes(q)) : list;
      return json(200, { items, ...(opts.cutCalendar === match[1] ? { nextPageToken: "more" } : {}) });
    }
    // The series: it started on 1 Nov, daily at 07:00 for an hour.
    const master = { id: match[2], summary: "Yoga", recurrence: ["RRULE:FREQ=DAILY"], start: { dateTime: "2026-11-01T07:00:00+05:30", timeZone: ZONE }, end: { dateTime: "2026-11-01T08:00:00+05:30", timeZone: ZONE } };
    const event = list.find((entry) => entry.id === match[2]) ?? (list.some((entry) => entry.recurringEventId === match[2]) ? master : undefined);
    if (!event) return json(404, { error: { code: 404, message: "Not Found" } });
    if (method === "PATCH") return json(200, { ...event, ...body });
    if (method === "DELETE") return json(204, null);
    return json(200, event);
  };
  const adapter = createGoogleCalendarConnector({ fetch: fetchImpl as typeof fetch, now: () => NOW, timeZone: () => ZONE });
  return { adapter, sent, calendars, events };
}

const ME: ConnectorAccount = { account: "111", name: "Rin", handle: null, email: "me@gmail.com", avatarUrl: null, status: "ready", connectedAt: "2026-12-06T09:00:00Z" };
const WORK: ConnectorAccount = { account: "222", name: "Rin Work", handle: null, email: "rin@work.example", avatarUrl: null, status: "ready", connectedAt: "2026-12-06T09:00:00Z" };
const TOKENS: Record<string, string> = { "111": TOKEN_ME, "222": TOKEN_WORK };

function ctxOf(account?: string, accounts: ConnectorAccount[] = [ME, WORK]): AdapterContext {
  return {
    config: { client_id: "fake-client" },
    secret: (key) => (key === "token" && account ? TOKENS[account] : undefined),
    secretFor: (who, key) => (key === "token" ? TOKENS[who] : undefined),
    account,
    accounts,
    signal: new AbortController().signal,
  };
}

describe("agenda by date (6 Dec: \"January ninth\" was refused twice)", () => {
  const range = (params: unknown) => agendaRange(agendaInput.parse(params), NOW, ZONE);
  const at = (local: string) => readTime(local, ZONE).ms;

  it("reads a day, a stretch, or days from today, on the owner's clock", () => {
    assert.deepEqual(range({}), { fromMs: at("2026-12-06"), toMs: at("2026-12-07") });
    assert.deepEqual(range({ days: 3 }), { fromMs: at("2026-12-06"), toMs: at("2026-12-09") });
    assert.deepEqual(range({ date: "2027-01-09" }), { fromMs: at("2027-01-09"), toMs: at("2027-01-10") });
    assert.deepEqual(range({ date: "2027-01-09", days: 2 }), { fromMs: at("2027-01-09"), toMs: at("2027-01-11") });
    // A bare "to" day counts whole.
    assert.deepEqual(range({ from: "2027-01-09", to: "2027-01-10" }), { fromMs: at("2027-01-09"), toMs: at("2027-01-11") });
    assert.deepEqual(range({ from: "2027-01-09T09:00", to: "2027-01-09T12:00" }), { fromMs: at("2027-01-09T09:00"), toMs: at("2027-01-09T12:00") });
    assert.deepEqual(range({ from: "2027-01-09" }), { fromMs: at("2027-01-09"), toMs: at("2027-01-10") });
    assert.deepEqual(range({ to: "2026-12-08" }), { fromMs: at("2026-12-06"), toMs: at("2026-12-09") });
    // A time as the date: that day.
    assert.deepEqual(range({ date: "2027-01-09T15:00" }), { fromMs: at("2027-01-09"), toMs: at("2027-01-10") });
    // In the past too.
    assert.deepEqual(range({ date: "2026-11-30" }), { fromMs: at("2026-11-30"), toMs: at("2026-12-01") });
  });

  it("takes the names she guesses, as she tried them", () => {
    assert.deepEqual(range({ start: "2027-01-09", end: "2027-01-10" }), range({ from: "2027-01-09", to: "2027-01-10" }));
    assert.deepEqual(range({ day: "2027-01-09" }), range({ date: "2027-01-09" }));
    assert.deepEqual(range({ startDate: "2027-01-09", endDate: "2027-01-09" }), range({ date: "2027-01-09" }));
    assert.deepEqual(range({ days: "3" }), range({ days: 3 }));
  });

  it("refuses what can't be read, in plain words", () => {
    const why = (params: unknown) => {
      const parsed = agendaInput.safeParse(params);
      return parsed.success ? "ok" : parsed.error.issues.map((issue) => issue.message).join("; ");
    };
    assert.match(why({ date: "2027-01-09", from: "2027-01-09" }), /not both/);
    assert.match(why({ to: "2027-01-12", days: 3 }), /not both/);
    assert.match(why({ days: 32 }), /31|too big|<=/i);
    assert.match(why({ date: "January 9" }), /2026-12-09/);
    assert.match(why({ date: "2027-01-09", day: "2027-01-10" }), /day|unrecognized/i);
    assert.match(why({ query: "x" }), /unrecognized|query/i);
    assert.throws(() => range({ from: "2027-01-09", to: "2027-03-01" }), /31 days or fewer/);
    assert.throws(() => range({ from: "2027-01-09", to: "2027-01-08" }), /ends before it starts/);
  });

  it("says which days it covered, with the year", () => {
    assert.equal(rangeWords(range({ date: "2027-01-09" }), ZONE), "Sat 9 Jan 2027");
    assert.equal(rangeWords(range({ from: "2027-01-09", to: "2027-01-11" }), ZONE), "Sat 9 Jan – Mon 11 Jan 2027");
    assert.equal(rangeWords(range({ from: "2026-12-30", to: "2027-01-02" }), ZONE), "Wed 30 Dec 2026 – Sat 2 Jan 2027");
    assert.equal(rangeWords(range({ from: "2027-01-09T09:00", to: "2027-01-09T12:00" }), ZONE), "Sat 9 Jan 2027");
  });

  it("reads January ninth from Google, across every calendar", async () => {
    const { adapter, sent } = world();
    const result = (await adapter.invoke("agenda", { date: "2027-01-09" }, ctxOf())) as { days: string; from: string; to: string };
    assert.equal(result.days, "Sat 9 Jan 2027");
    assert.equal(result.from, "2027-01-09T00:00+05:30");
    assert.equal(result.to, "2027-01-10T00:00+05:30");
    const list = sent.find((entry) => entry.path.endsWith("/calendars/me@gmail.com/events"))!;
    assert.equal(list.query.get("timeMin"), "2027-01-08T18:30:00.000Z");
    assert.equal(list.query.get("timeMax"), "2027-01-09T18:30:00.000Z");
    // Her second try that day, {"start", "end"}, reads the same day.
    const again = (await adapter.invoke("agenda", { start: "2027-01-09", end: "2027-01-10" }, ctxOf())) as { days: string };
    assert.equal(again.days, "Sat 9 Jan – Sun 10 Jan 2027");
  });
});

describe("calendar times and read-backs", () => {
  it("reads her times on the owner's clock", () => {
    assert.equal(readTime("2026-12-09T10:00", ZONE).ms, Date.parse("2026-12-09T04:30:00Z"));
    assert.equal(readTime("2026-12-09T10:00Z", ZONE).ms, Date.parse("2026-12-09T10:00:00Z"));
    assert.deepEqual(readTime("2026-12-09", ZONE), { ms: Date.parse("2026-12-08T18:30:00Z"), date: "2026-12-09" });
    assert.throws(() => readTime("2026-03-08T02:30", "America/New_York"), /doesn't happen/);
  });

  it("says spans plainly", () => {
    const span = resolveSpan({ start: "2026-12-09T10:00" }, ZONE);
    assert.equal(spanWords(span, ZONE), "Wed 9 Dec 10:00–11:00");
    assert.equal(spanWords(resolveSpan({ start: "2026-12-09T22:00", end: "2026-12-10T01:00" }, ZONE), ZONE), "Wed 9 Dec 22:00 – Thu 10 Dec 01:00");
    assert.equal(spanWords(resolveSpan({ start: "2026-12-09" }, ZONE), ZONE), "Wed 9 Dec (all day)");
    assert.equal(spanWords(resolveSpan({ start: "2026-12-09", end: "2026-12-11" }, ZONE), ZONE), "Wed 9 Dec – Fri 11 Dec (all day)");
    assert.deepEqual(resolveSpan({ start: "2026-12-09", end: "2026-12-11" }, ZONE).endDate, "2026-12-12");
    assert.throws(() => resolveSpan({ start: "2026-12-09T10:00", end: "2026-12-09T09:00" }, ZONE), /ends before it starts/);
  });

  it("reads changes back in one sentence", () => {
    assert.equal(addSummary({ title: "Dentist", start: "2026-12-08T10:00", end: "2026-12-08T11:00", calendar: "Work" }, ZONE), "Add “Dentist” to Work, Tue 8 Dec 10:00–11:00.");
    assert.equal(addSummary({ title: "Trip", start: "2026-12-20", end: "2026-12-22", location: "Goa" }, ZONE), "Add “Trip”, Sun 20 Dec – Tue 22 Dec (all day) at Goa.");
    assert.equal(editSummary({ eventId: "x", name: "Dentist", start: "2026-12-10T11:00", title: "Checkup" }, ZONE), "Change “Dentist”: move it to Thu 10 Dec 11:00–12:00, rename it “Checkup”.");
    assert.equal(editSummary({ eventId: "x", end: "2026-12-10T12:30" }, ZONE), "Change that event: end it at Thu 10 Dec 12:30.");
    assert.equal(deleteSummary({ eventId: "x", name: "Standup", series: true }), "Delete “Standup” and every repeat of it.");
    assert.equal(addSummary({ title: "Odd", start: "2026-03-08T02:30" }, "America/New_York"), "Add “Odd”, 2026-03-08T02:30.");
    // A long title is cut, so the scope and time words always survive the 300-character line.
    const long = deleteReadBack({ title: "Quarterly planning ".repeat(12), when: "Wed 10 Dec 10:00–10:30" }, "following");
    assert.ok(long.length < 200, String(long.length));
    assert.match(long, /…” on Wed 10 Dec 10:00–10:30 and every repeat after it\.$/);
  });

  it("finds free time between busy blocks", () => {
    const from = Date.parse("2026-12-09T03:30:00Z"); // 09:00 Kolkata
    const to = Date.parse("2026-12-09T08:30:00Z"); // 14:00
    const result = freeTime(
      [
        { startMs: Date.parse("2026-12-09T04:30:00Z"), endMs: Date.parse("2026-12-09T05:30:00Z") },
        { startMs: Date.parse("2026-12-09T05:00:00Z"), endMs: Date.parse("2026-12-09T06:00:00Z") },
      ],
      from,
      to,
      ZONE,
    );
    assert.deepEqual(result.busy, ["Wed 9 Dec 10:00–11:30"]);
    assert.deepEqual(result.free, [{ when: "Wed 9 Dec 09:00–10:00", minutes: 60 }, { when: "Wed 9 Dec 11:30–14:00", minutes: 150 }]);
  });
});

describe("google calendar connector", () => {
  it("has the manifest the contract asks for", () => {
    const { manifest } = googleCalendarConnector;
    assert.equal(manifest.id, "googlecalendar");
    assert.equal(manifest.docs, "google-calendar.md");
    assert.deepEqual(manifest.auth, {
      kind: "oauth",
      provider: "google",
      flow: "loopback",
      scopes: ["https://www.googleapis.com/auth/calendar.events", "https://www.googleapis.com/auth/calendar.calendarlist.readonly", "openid", "email", "profile"],
      multiAccount: true,
    });
    assert.deepEqual(manifest.actions.map((action) => [action.id, action.tier]), [["agenda", "read"], ["search", "read"], ["free", "read"], ["add", "write"], ["edit", "write"], ["delete", "write"]]);
    assert.ok(manifest.actions.filter((action) => action.tier === "write").every((action) => action.summary));
  });

  it("merges today's agenda across accounts and shown calendars, on the owner's clock", async () => {
    const { adapter, sent } = world();
    const result = (await adapter.invoke("agenda", {}, ctxOf())) as { from: string; to: string; events: Record<string, unknown>[] };
    assert.equal(result.from, "2026-12-06T00:00+05:30");
    assert.equal(result.to, "2026-12-07T00:00+05:30");
    assert.deepEqual(result.events.map((event) => [event.title, event.when, event.calendar, event.account]), [
      ["Mum's birthday", "Sun 6 Dec (all day)", "Family", "me@gmail.com"],
      ["Yoga", "Sun 6 Dec 07:00–08:00", "me@gmail.com", "me@gmail.com"],
      ["Standup", "Sun 6 Dec 10:00–10:15", "Work", "rin@work.example"],
      ["Offsite", "Sun 6 Dec 12:00–13:00", "Work", "rin@work.example"],
      ["Dentist", "Sun 6 Dec 17:00–18:00", "me@gmail.com", "me@gmail.com"],
    ]);
    const yoga = result.events[1]!;
    assert.equal(yoga.id, eventKey("yoga_20261206T013000Z", "me@gmail.com"));
    assert.equal(yoga.repeats, true);
    assert.equal(result.events[0]!.start, "2026-12-06");
    assert.equal(result.events[4]!.start, "2026-12-06T17:00+05:30");
    const list = sent.find((entry) => entry.path.endsWith("/calendars/me@gmail.com/events"))!;
    assert.equal(list.query.get("singleEvents"), "true");
    assert.equal(list.query.get("orderBy"), "startTime");
    assert.equal(list.query.get("timeZone"), ZONE);
    assert.equal(list.query.get("timeMin"), "2026-12-05T18:30:00.000Z");
    assert.ok(!sent.some((entry) => entry.path.includes("hidden@")), "hidden calendars aren't read");
  });

  it("searches and finds free time (declined and free events don't count)", async () => {
    const { adapter, sent } = world();
    const found = (await adapter.invoke("search", { query: "dent" }, ctxOf("111"))) as { events: { title: string; account?: string }[] };
    assert.deepEqual(found.events.map((event) => event.title), ["Dentist"]);
    assert.equal(found.events[0]!.account, undefined);
    assert.ok(sent.every((entry) => entry.token === TOKEN_ME));
    const free = (await adapter.invoke("free", { from: "2026-12-06T09:00", to: "2026-12-06T18:00" }, ctxOf())) as { busy: string[]; free: { when: string }[] };
    assert.deepEqual(free.busy, ["Sun 6 Dec 10:00–10:15", "Sun 6 Dec 17:00–18:00"]);
    assert.deepEqual(free.free.map((slot) => slot.when), ["Sun 6 Dec 09:00–10:00", "Sun 6 Dec 10:15–17:00"]);
    await assert.rejects(adapter.invoke("free", { from: "2026-12-01", to: "2027-03-01" }, ctxOf()), /31 days or fewer/);
  });

  it("adds to the named calendar, or the primary, with the owner's zone", async () => {
    const { adapter, sent } = world();
    const added = (await adapter.invoke("add", { title: "Dinner", start: "2026-12-09T20:00", calendar: "family" }, ctxOf())) as { added: { calendar: string; when: string } };
    assert.equal(added.added.calendar, "Family");
    assert.equal(added.added.when, "Wed 9 Dec 20:00–21:00");
    const post = sent.find((entry) => entry.method === "POST")!;
    assert.equal(post.path.endsWith("/calendars/fam@group.calendar.google.com/events"), true);
    assert.deepEqual(post.body, { summary: "Dinner", start: { dateTime: "2026-12-09T20:00:00+05:30", timeZone: ZONE }, end: { dateTime: "2026-12-09T21:00:00+05:30", timeZone: ZONE } });
    await adapter.invoke("add", { title: "Leave", start: "2026-12-24", end: "2026-12-26" }, ctxOf("222"));
    const allDay = sent.filter((entry) => entry.method === "POST")[1]!;
    assert.ok(allDay.path.endsWith("/calendars/rin@work.example/events"));
    assert.deepEqual(allDay.body, { summary: "Leave", start: { date: "2026-12-24" }, end: { date: "2026-12-27" } });
  });

  it("asks when the account or calendar isn't clear", async () => {
    const { adapter } = world();
    await assert.rejects(adapter.invoke("add", { title: "X", start: "2026-12-09T20:00" }, ctxOf()), /Say which account to add it to: me@gmail.com, rin@work.example\./);
    await assert.rejects(adapter.invoke("add", { title: "X", start: "2026-12-09T20:00", calendar: "Gym" }, ctxOf()), /no calendar called “Gym”.*Family/);
    await assert.rejects(adapter.invoke("add", { title: "X", start: "2026-12-09T20:00", calendar: "Holidays" }, ctxOf()), /no calendar called “Holidays”/);
  });

  it("edits one occurrence unless told every repeat, keeping the length when moved", async () => {
    const { adapter, sent } = world();
    const one = (await adapter.invoke("edit", { eventId: eventKey("yoga_20261206T013000Z", "me@gmail.com"), name: "yoga", start: "2026-12-06T08:00" }, ctxOf())) as { every?: boolean };
    assert.equal(one.every, undefined);
    const patch = sent.find((entry) => entry.method === "PATCH")!;
    assert.ok(patch.path.endsWith("/events/yoga_20261206T013000Z"));
    assert.deepEqual(patch.body, { start: { dateTime: "2026-12-06T08:00:00+05:30", timeZone: ZONE }, end: { dateTime: "2026-12-06T09:00:00+05:30", timeZone: ZONE } });
    const all = (await adapter.invoke("edit", { eventId: eventKey("yoga_20261206T013000Z", "me@gmail.com"), title: "Morning yoga", series: true }, ctxOf())) as { every?: boolean };
    assert.equal(all.every, true);
    const second = sent.filter((entry) => entry.method === "PATCH")[1]!;
    assert.ok(second.path.endsWith("/events/yoga"));
    assert.deepEqual(second.body, { summary: "Morning yoga" });
  });

  it("refuses a change when the name doesn't match, or the event is read-only or missing", async () => {
    const { adapter, sent } = world();
    await assert.rejects(adapter.invoke("delete", { eventId: eventKey("dent1", "me@gmail.com"), name: "Standup" }, ctxOf()), /That event is called “Dentist”, not “Standup”/);
    assert.ok(!sent.some((entry) => entry.method === "DELETE"));
    await assert.rejects(adapter.invoke("delete", { eventId: eventKey("nope", "me@gmail.com") }, ctxOf()), /wasn't found/);
    // An id without its calendar is looked for in each writable calendar.
    const gone = (await adapter.invoke("delete", { eventId: "dent1", name: "Dentist" }, ctxOf())) as { deleted: { title: string; when: string } };
    assert.deepEqual(gone.deleted, { title: "Dentist", when: "Sun 6 Dec 17:00–18:00", calendar: "me@gmail.com" });
    assert.deepEqual(readEventKey("a~b@c"), { eventId: "a", calendarId: "b@c" });
  });

  it("reads an edit or delete back from the event as it is, and refuses one it can't find", async () => {
    const { adapter } = world();
    const edit = adapter.manifest.actions.find((action) => action.id === "edit")!;
    const del = adapter.manifest.actions.find((action) => action.id === "delete")!;
    const dentist = eventKey("dent1", "me@gmail.com");
    assert.deepEqual(await del.prepare!({ eventId: dentist }, ctxOf()), { summary: "Delete “Dentist” on Sun 6 Dec 17:00–18:00.", params: { eventId: dentist, name: "Dentist" } });
    const moved = await edit.prepare!({ eventId: dentist, start: "2026-12-07T11:00", end: "2026-12-07T11:30", title: "Checkup" }, ctxOf());
    assert.equal(moved.summary, "Change “Dentist” on Sun 6 Dec 17:00–18:00: move it to Mon 7 Dec 11:00–11:30, rename it “Checkup”.");
    assert.equal((moved.params as EditInput).name, "Dentist");
    await assert.rejects(del.prepare!({ eventId: eventKey("nope", "me@gmail.com") }, ctxOf()), /wasn't found/);
    // The series' own id (its master) is refused: deleting it would take every repeat while naming one date.
    await assert.rejects(del.prepare!({ eventId: eventKey("yoga", "me@gmail.com") }, ctxOf()), /whole repeating series/);
    await assert.rejects(edit.prepare!({ eventId: eventKey("yoga", "me@gmail.com"), start: "2026-12-08T06:00" }, ctxOf()), /whole repeating series/);
    await assert.rejects(del.prepare!({ eventId: dentist, name: "Standup" }, ctxOf()), /called “Dentist”, not “Standup”/);
    // Every repeat: said plainly.
    const yoga = eventKey("yoga_20261206T013000Z", "me@gmail.com");
    assert.equal((await del.prepare!({ eventId: yoga, series: true }, ctxOf())).summary, "Delete “Yoga” and every repeat of it (the whole series, past and future).");
    assert.equal((await edit.prepare!({ eventId: yoga, title: "Morning yoga", series: true }, ctxOf())).summary, "Change every repeat of “Yoga” (the whole series): rename it “Morning yoga”.");
  });

  it("moves every repeat by time only, keeping the series' own first day", async () => {
    const { adapter, sent } = world();
    const edit = adapter.manifest.actions.find((action) => action.id === "edit")!;
    const yoga = eventKey("yoga_20261206T013000Z", "me@gmail.com");
    const input = { eventId: yoga, start: "2026-12-06T06:30", end: "2026-12-06T07:15", series: true };
    assert.equal((await edit.prepare!(input, ctxOf())).summary, "Change every repeat of “Yoga” (the whole series): move it to 06:30–07:15, each on its own day.");
    const result = (await adapter.invoke("edit", input, ctxOf())) as { every?: boolean };
    assert.equal(result.every, true);
    const patch = sent.find((entry) => entry.method === "PATCH")!;
    assert.ok(patch.path.endsWith("/events/yoga"));
    // The master keeps 1 Nov; only the time of day and the length change.
    assert.deepEqual(patch.body, { start: { dateTime: "2026-11-01T06:30:00+05:30", timeZone: ZONE }, end: { dateTime: "2026-11-01T07:15:00+05:30", timeZone: ZONE } });
    // Nor does the master's own id get through the change itself.
    await assert.rejects(adapter.invoke("delete", { eventId: eventKey("yoga", "me@gmail.com"), name: "Yoga" }, ctxOf()), /whole repeating series/);
    assert.ok(!sent.some((entry) => entry.method === "DELETE"));
    // Another day, or all day, for every repeat: refused, nothing sent.
    await assert.rejects(adapter.invoke("edit", { eventId: yoga, start: "2026-12-07T07:00", series: true }, ctxOf()), /Moving every repeat to another day/);
    await assert.rejects(edit.prepare!({ eventId: yoga, allDay: true, series: true }, ctxOf()), /all day/);
    assert.equal(sent.filter((entry) => entry.method === "PATCH").length, 1);
  });

  it("says when a calendar had more events than one answer holds", async () => {
    const { adapter } = world({ cutCalendar: "rin@work.example" });
    const free = (await adapter.invoke("free", { from: "2026-12-06T09:00", to: "2026-12-06T18:00" }, ctxOf())) as { to: string; note?: string; free: { when: string }[] };
    assert.match(free.note!, /^The list was cut/);
    // Only up to the last event read (Offsite at 12:00) is known.
    assert.equal(free.to, "2026-12-06T12:00+05:30");
    assert.deepEqual(free.free.map((slot) => slot.when), ["Sun 6 Dec 09:00–10:00", "Sun 6 Dec 10:15–12:00"]);
    const agenda = (await adapter.invoke("agenda", {}, ctxOf())) as { note?: string };
    assert.match(agenda.note!, /cut/);
    const whole = (await world().adapter.invoke("free", { from: "2026-12-06T09:00", to: "2026-12-06T18:00" }, ctxOf())) as { note?: string };
    assert.equal(whole.note, undefined);
  });

  it("asks for a refresh on 401", async () => {
    const { adapter } = world();
    const ctx = ctxOf("111");
    ctx.secretFor = (who, key) => (key === "token" && who === "111" ? "fake-revoked-token" : undefined);
    await assert.rejects(adapter.invoke("agenda", {}, ctx), (error: unknown) => error instanceof NeedsRefresh && error.account === "111");
  });

  it("goes through the gateway: pending first, runs on a clear yes, reads back with the account", async () => {
    const raw = new DatabaseSync(":memory:");
    const settings = createSettingsStore(raw, {});
    const { adapter, sent } = world();
    const connectors = createConnectors({
      store: createConnectorStore(raw),
      secrets: createConnectorSecrets({}),
      adapters: [adapter],
      env: {},
      now: () => NOW,
      master: () => ({ enabled: settings.resolve().connectors.value === "on", source: "default" }),
    });
    connectors.patch("googlecalendar", { enabled: true, config: { client_id: "fake-client" }, allowChanges: true }, { native: true });
    // identify() for these tokens isn't faked here: push them as known accounts.
    const identify = adapter.identify!;
    adapter.identify = async (ctx) => (ctx.secret("token") === TOKEN_ME ? { account: "111", name: "Rin", email: "me@gmail.com" } : { account: "222", name: "Rin Work", email: "rin@work.example" });
    assert.ok((await connectors.setAccountSecrets("googlecalendar", "new", { token: TOKEN_ME })).ok);
    assert.ok((await connectors.setAccountSecrets("googlecalendar", "new", { token: TOKEN_WORK })).ok);
    adapter.identify = identify;
    // Each turn's reply counts as saved: the next owner message comes right after it.
    let last: { id: string; agent: string } | null = null;
    const turn = (message: string, text: string) => {
      const box = createConnectorToolbox({ connectors, threadId: "t", agentId: "nef", ownerText: text, ownerMessage: message, lastReply: last, replyMessage: `r-${message}` });
      last = { id: `r-${message}`, agent: "nef" };
      return box;
    };
    const first = await turn("m1", "add dentist to my work calendar tuesday 10").apply({
      id: "c",
      name: "connector_invoke",
      input: { connector: "googlecalendar", action: "add", account: "rin@work.example", params: { title: "Dentist", start: "2026-12-08T10:00", calendar: "Work" } },
    });
    assert.equal(first.status, "pending");
    assert.match(first.content, /<connector_pending id="[^"]+">Add “Dentist” to Work, Tue 8 Dec 10:00–11:00, in Google Calendar \(rin@work\.example\)\.<\/connector_pending>/);
    assert.ok(!sent.some((entry) => entry.method === "POST"), "nothing written before the yes");
    const id = /id="([^"]+)"/.exec(first.content)![1]!;
    const done = await turn("m2", "yes").apply({ id: "c", name: "connector_confirm", input: { pending: id } });
    assert.equal(done.status, "read");
    assert.equal(sent.filter((entry) => entry.method === "POST").length, 1);
    // A delete waits too, and a no cancels it.
    const del = await turn("m3", "delete the dentist").apply({
      id: "c",
      name: "connector_invoke",
      input: { connector: "googlecalendar", action: "delete", params: { eventId: eventKey("dent1", "me@gmail.com"), name: "Dentist" } },
    });
    assert.equal(del.status, "pending");
    // Read back from the event as it is, with its own title and time.
    assert.match(del.content, />Delete “Dentist” on Sun 6 Dec 17:00–18:00, in Google Calendar\.</);
    const no = await turn("m4", "no wait").apply({ id: "c", name: "connector_confirm", input: { pending: /id="([^"]+)"/.exec(del.content)![1]! } });
    assert.match(no.content, /^Cancelled/);
    assert.ok(!sent.some((entry) => entry.method === "DELETE"));
  });
});

describe("add with the day and times apart (6 Dec)", () => {
  it("joins a day and HH:MM times into the start and end", async () => {
    const { addInput } = await import("./calendar-shared.ts");
    assert.deepEqual(addInput.parse({ title: "Meetup with Rohan", date: "2026-12-07", start: "11:00", end: "12:00" }), { title: "Meetup with Rohan", start: "2026-12-07T11:00", end: "2026-12-07T12:00" });
    assert.deepEqual(addInput.parse({ title: "Run", date: "2026-12-07", start: "7:30" }), { title: "Run", start: "2026-12-07T07:30" });
    assert.equal(addInput.safeParse({ title: "x", date: "2026-12-07", start: "2026-12-07T11:00" }).success, false);
    assert.equal(addInput.safeParse({ title: "x", date: "tomorrow", start: "11:00" }).success, false);
  });
});
