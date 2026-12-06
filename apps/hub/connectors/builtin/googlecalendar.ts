import type { AdapterContext, ConnectorAdapter } from "../types.ts";
import { ownerTimeZone } from "../../reminders.ts";
import { clip } from "./http.ts";
import {
  accountsFor,
  eachAccount,
  GOOGLE_SCOPE,
  googleAuth,
  googleCall,
  googleClientConfig,
  googleClientSecrets,
  googleIdentify,
  type GoogleAccount,
  type GoogleDeps,
} from "./google.ts";
import {
  addInput,
  addSummary,
  addTarget,
  foundTarget,
  spanInput,
  undoAdd,
  undoDelete,
  undoEdit,
  type EventBefore,
  AGENDA_HELP,
  agendaInput,
  agendaRange,
  checkName,
  clockWords,
  dayOf,
  deleteInput,
  deleteReadBack,
  dayRange,
  deleteSummary,
  editInput,
  eventQuery,
  foundParams,
  editReadBack,
  editSummary,
  freeInput,
  freeTime,
  localStamp,
  rangeWords,
  MAX_FREE_DAYS,
  pickEvent,
  readRange,
  readTime,
  resolveSpan,
  sameName,
  searchInput,
  DELETE_HELP,
  EDIT_HELP,
  LOOK_UP_FIRST,
  searchRange,
  spanWords,
  type CalendarEvent,
  type DeleteInput,
  type EditInput,
  type RepeatScope,
  type Span,
} from "./calendar-shared.ts";

/**
 * Google Calendar (id `googlecalendar`): the agenda across every calendar of every signed-in
 * account, search, free time, and adding, changing or deleting events, straight from the Calendar
 * API v3 (https://developers.google.com/workspace/calendar/api/v3/reference). Scopes:
 * `calendar.events` (events on all calendars) and `calendar.calendarlist.readonly` (which
 * calendars there are). Changes are write-tier: the gateway reads them back and waits for the
 * owner's yes; an edit or delete looks the event up first, so the read-back names it as it is.
 * Repeating events are listed one occurrence at a time (`singleEvents`), so a change touches only
 * that occurrence unless the owner asks for every repeat (`series`): that changes the whole series
 * (its first event), and a new time keeps each repeat on its own day (moving every repeat to
 * another day, or to or from all day, is refused).
 */

export const CALENDAR_API = "https://www.googleapis.com/calendar/v3";
/** Enough calendars for anyone's agenda, few enough to answer in time. */
export const MAX_CALENDARS = 12;
const AGENDA_SHOWN = 40;
const SEARCH_SHOWN = 20;

type CalendarEntry = {
  id: string;
  summary?: string;
  summaryOverride?: string;
  primary?: boolean;
  accessRole?: string;
  hidden?: boolean;
  selected?: boolean;
  deleted?: boolean;
  timeZone?: string;
};
type EventTime = { date?: string; dateTime?: string; timeZone?: string };
type GoogleEvent = {
  id: string;
  status?: string;
  summary?: string;
  location?: string;
  description?: string;
  start?: EventTime;
  end?: EventTime;
  recurringEventId?: string;
  /** Set on a repeating series' own event (its master): changing or deleting it touches every repeat. */
  recurrence?: string[];
  transparency?: string;
  attendees?: { self?: boolean; responseStatus?: string }[];
};

/** "<event id>~<calendar id>": what she passes back to change an event. */
export const eventKey = (eventId: string, calendarId: string) => `${eventId}~${calendarId}`;
export function readEventKey(key: string): { eventId: string; calendarId?: string } {
  const at = key.indexOf("~");
  return at > 0 ? { eventId: key.slice(0, at), calendarId: key.slice(at + 1) } : { eventId: key };
}

const canWrite = (calendar: CalendarEntry) => calendar.accessRole === "owner" || calendar.accessRole === "writer";
const calendarName = (calendar: CalendarEntry) => calendar.summaryOverride?.trim() || calendar.summary?.trim() || calendar.id;

export function createGoogleCalendarConnector(deps: GoogleDeps = { fetch: (url, init) => fetch(url, init), now: () => Date.now(), timeZone: ownerTimeZone }): ConnectorAdapter {
  const calendarsCache = new Map<string, { at: number; list: CalendarEntry[] }>();

  /** The account's calendars: shown ones first, primary at the top. Kept for a minute. */
  async function calendars(ctx: AdapterContext, who: GoogleAccount): Promise<CalendarEntry[]> {
    const hit = calendarsCache.get(who.account);
    if (hit && deps.now() - hit.at < 60_000) return hit.list;
    const answer = await googleCall<{ items?: CalendarEntry[] }>(deps, ctx, who, `${CALENDAR_API}/users/me/calendarList`, { query: { maxResults: 250 } });
    const list = (answer?.items ?? [])
      .filter((calendar) => calendar.id && !calendar.deleted)
      .sort((a, b) => Number(Boolean(b.primary)) - Number(Boolean(a.primary)));
    calendarsCache.set(who.account, { at: deps.now(), list });
    return list;
  }

  /** The calendars an agenda reads: the ones shown in Google Calendar (not hidden). */
  const shown = (list: CalendarEntry[]) => list.filter((calendar) => !calendar.hidden && calendar.selected !== false).slice(0, MAX_CALENDARS);

  /** One calendar's events in a range (at most `maxResults`); `cut` when Google had more. */
  async function eventsIn(ctx: AdapterContext, who: GoogleAccount, calendar: CalendarEntry, range: { fromMs: number; toMs: number }, extra: Record<string, string | number> = {}): Promise<{ items: GoogleEvent[]; cut: boolean }> {
    const answer = await googleCall<{ items?: GoogleEvent[]; nextPageToken?: string }>(deps, ctx, who, `${CALENDAR_API}/calendars/${encodeURIComponent(calendar.id)}/events`, {
      query: {
        timeMin: new Date(range.fromMs).toISOString(),
        timeMax: new Date(range.toMs).toISOString(),
        singleEvents: true,
        orderBy: "startTime",
        timeZone: deps.timeZone(),
        maxResults: 100,
        ...extra,
      },
    });
    return { items: (answer?.items ?? []).filter((event) => event.status !== "cancelled"), cut: Boolean(answer?.nextPageToken) };
  }

  /**
   * Events across the accounts and calendars asked about, merged and in time order. `cutAt`: a
   * calendar had more than one answer holds, so nothing after this moment is known for sure.
   */
  async function gatherAll(ctx: AdapterContext, range: { fromMs: number; toMs: number }, extra: Record<string, string | number> = {}) {
    const accounts = accountsFor(ctx);
    let cutAt: number | undefined;
    const per = await eachAccount(accounts, async (who) => {
      const list = shown(await calendars(ctx, who));
      const lists = await Promise.all(
        list.map(async (calendar) => {
          const { items, cut } = await eventsIn(ctx, who, calendar, range, extra);
          if (cut) {
            const last = items.map((event) => spanOf(event, deps.timeZone()).startMs).filter(Number.isFinite).at(-1) ?? range.fromMs;
            cutAt = Math.min(cutAt ?? Infinity, last);
          }
          return items.map((event) => ({ event, calendar, who }));
        }),
      );
      return lists.flat();
    });
    const several = accounts.length > 1;
    const events = per
      .flatMap(({ value }) => value)
      .map(({ event, calendar, who }) => ({ ...toEvent(event, calendar, several ? who.label : undefined, deps.timeZone()), raw: event, writable: canWrite(calendar) }))
      .sort((a, b) => a.startMs - b.startMs || a.title.localeCompare(b.title));
    return { events, cutAt };
  }
  const gather = async (ctx: AdapterContext, range: { fromMs: number; toMs: number }, extra: Record<string, string | number> = {}) => (await gatherAll(ctx, range, extra)).events;

  /** Which account and calendar a new event goes to: the one named, else the account's primary. */
  async function targetCalendar(ctx: AdapterContext, wanted: string | undefined): Promise<{ who: GoogleAccount; calendar: CalendarEntry }> {
    const accounts = accountsFor(ctx);
    if (!wanted) {
      if (accounts.length > 1) throw new Error(`Say which account to add it to: ${accounts.map((who) => who.label).join(", ")}.`);
      const who = accounts[0]!;
      const list = await calendars(ctx, who);
      const primary = list.find((calendar) => calendar.primary && canWrite(calendar)) ?? list.find(canWrite);
      if (!primary) throw new Error("There's no calendar there they can add to.");
      return { who, calendar: primary };
    }
    const found: { who: GoogleAccount; calendar: CalendarEntry }[] = [];
    const names: string[] = [];
    for (const who of accounts) {
      for (const calendar of (await calendars(ctx, who)).filter(canWrite)) {
        names.push(calendarName(calendar));
        if (sameName(calendarName(calendar), wanted) || calendar.id === wanted || (calendar.primary && sameName(wanted, who.label))) found.push({ who, calendar });
      }
    }
    if (found.length === 1) return found[0]!;
    if (!found.length) throw new Error(`There's no calendar called “${wanted}” they can add to. Their calendars: ${[...new Set(names)].join(", ") || "none"}.`);
    throw new Error(`More than one calendar is called “${wanted}” (${found.map(({ who }) => who.label).join(", ")}). Ask which account.`);
  }

  /** Finds an event by the id she was given: in the named calendar, or by looking in each one. */
  async function locate(ctx: AdapterContext, key: string): Promise<{ who: GoogleAccount; calendar: CalendarEntry; event: GoogleEvent }> {
    const { eventId, calendarId } = readEventKey(key);
    const hits: { who: GoogleAccount; calendar: CalendarEntry; event: GoogleEvent }[] = [];
    for (const who of accountsFor(ctx)) {
      const list = await calendars(ctx, who);
      const where = calendarId ? list.filter((calendar) => calendar.id === calendarId) : list.filter(canWrite);
      for (const calendar of where) {
        const event = await googleCall<GoogleEvent>(deps, ctx, who, `${CALENDAR_API}/calendars/${encodeURIComponent(calendar.id)}/events/${encodeURIComponent(eventId)}`, { query: { timeZone: deps.timeZone() } }, true);
        if (event && event.status !== "cancelled") hits.push({ who, calendar, event });
      }
    }
    if (!hits.length) throw new Error("That event wasn't found. Look it up again with agenda or search.");
    if (hits.length > 1) throw new Error(`That event is in more than one place (${hits.map(({ who, calendar }) => `${calendarName(calendar)}, ${who.label}`).join("; ")}). Ask which one.`);
    const hit = hits[0]!;
    // The series itself, not one day of it: a delete or change here would touch every repeat while the
    // read-back named one date.
    if (hit.event.recurrence?.length && !hit.event.recurringEventId) {
      throw new Error("That id is the whole repeating series, not one day of it. Use the id of one occurrence from agenda or search (with series: true for every repeat).");
    }
    if (!canWrite(hit.calendar)) throw new Error(`“${calendarName(hit.calendar)}” is read-only for them, so it can't be changed from here.`);
    return hit;
  }

  const eventUrl = (calendar: CalendarEntry, id: string) => `${CALENDAR_API}/calendars/${encodeURIComponent(calendar.id)}/events/${encodeURIComponent(id)}`;

  type Located = Awaited<ReturnType<typeof locate>>;
  /** What an edit will send, and to which event: worked out the same way for the read-back and the change. */
  type EditPlan = { found: Located; key: string; lookedUp: boolean; target: string; body: Record<string, unknown>; scope: RepeatScope; move: string | null };

  /**
   * The event an edit or delete means: by its id (its name checked), or, with no id, by its title on the
   * day she gave, looked up across every shown calendar of every account (6 Dec: "remove the event from
   * tomorrow on both calendars" was refused for want of an id). `byStart`: an edit with no day looks on
   * the day of its new start.
   */
  async function findEvent(ctx: AdapterContext, input: { eventId?: string; name?: string; date?: string; time?: string; start?: string; calendar?: string }, byStart = false): Promise<{ found: Located; key: string; lookedUp: boolean }> {
    if (input.eventId) {
      const found = await locate(ctx, input.eventId);
      checkName(input.name, found.event.summary ?? "");
      return { found, key: input.eventId, lookedUp: false };
    }
    const timeZone = deps.timeZone();
    const query = eventQuery(input, timeZone, byStart);
    const { events } = await gatherAll(ctx, dayRange(query.day, timeZone));
    const picked = pickEvent(events, query, (event) => event.writable);
    return { found: await locate(ctx, picked.id), key: picked.id, lookedUp: true };
  }

  async function planEdit(ctx: AdapterContext, input: EditInput, timeZone: string): Promise<EditPlan> {
    const { found, key, lookedUp } = await findEvent(ctx, input, true);
    const series = Boolean(input.series && found.event.recurringEventId);
    const target = series ? found.event.recurringEventId! : found.event.id;
    const body: Record<string, unknown> = {};
    if (input.title !== undefined) body.summary = input.title;
    if (input.location !== undefined) body.location = input.location;
    if (input.notes !== undefined) body.description = input.notes;
    let move: string | null = null;
    if (input.start !== undefined || input.end !== undefined || input.allDay !== undefined) {
      const span = newSpan(found.event, input, timeZone);
      if (series) {
        const master = await googleCall<GoogleEvent>(deps, ctx, found.who, eventUrl(found.calendar, target), { query: { timeZone } }, true);
        if (!master) throw new Error("The series that event belongs to wasn't found. Look it up again.");
        const moved = seriesSpan(master, found.event, span, input, timeZone);
        Object.assign(body, times(moved, timeZone));
        move = `${clockWords(moved.startMs, timeZone)}–${clockWords(moved.endMs, timeZone)}, each on its own day`;
      } else {
        Object.assign(body, times(span, timeZone));
        move = input.start !== undefined ? spanWords(span, timeZone) : null;
      }
    }
    return { found, key, lookedUp, target, body, scope: series ? "all" : "one", move };
  }

  /** The event as it is now, kept to put it back ("undo"). */
  function beforeOf(found: Located, scope: RepeatScope, timeZone: string): EventBefore {
    const listed = toEvent(found.event, found.calendar, undefined, timeZone);
    return {
      id: eventKey(found.event.id, found.calendar.id),
      title: found.event.summary ?? "",
      when: listed.when,
      ...spanInput(spanOf(found.event, timeZone), timeZone),
      ...(found.event.location ? { location: found.event.location } : {}),
      ...(found.event.description ? { notes: found.event.description } : {}),
      notesKnown: true,
      calendar: found.calendar.id.length <= 100 ? found.calendar.id : calendarName(found.calendar),
      recurring: Boolean(found.event.recurringEventId),
      scope,
    };
  }
  return {
    manifest: {
      id: "googlecalendar",
      name: "Google Calendar",
      blurb: "Your Google calendars: what's on, free time, and adding or changing events after you say yes.",
      kind: "builtin",
      version: 1,
      category: "calendar",
      icon: "calendar",
      docs: "google-calendar.md",
      auth: googleAuth([GOOGLE_SCOPE("calendar.events"), GOOGLE_SCOPE("calendar.calendarlist.readonly")]),
      actions: [
        {
          id: "agenda",
          tier: "read",
          description: AGENDA_HELP("across every calendar and account"),
          input: agendaInput,
        },
        {
          id: "search",
          tier: "read",
          description: 'Finds events by words: params {"query": "dentist", "from"?, "to"?} (default a month back to six months ahead). Times like "2026-12-09T10:00" are their clock.',
          input: searchInput,
        },
        {
          id: "free",
          tier: "read",
          description: 'Free and busy time between two moments: params {"from": "2026-12-09T09:00", "to": "2026-12-09T18:00"} (31 days at most). Events marked free or declined don\'t count.',
          input: freeInput,
        },
        {
          id: "add",
          tier: "write",
          description:
            'Adds an event (read back, then only after their yes): params {"title", "start": "2026-12-09T10:00" or "2026-12-09" for all day, "end"? (default an hour), "allDay"?, "calendar"? (name; default their main one), "location"?, "notes"?}.',
          input: addInput,
          change: "add",
          summary: (params) => addSummary(params, deps.timeZone()),
          target: (params) => addTarget(params, deps.timeZone(), deps.now()),
          // Undone by the id it comes back with.
          undoable: () => null,
          undo: ({ result }) => undoAdd(result),
        },
        {
          id: "edit",
          tier: "write",
          description: EDIT_HELP("the whole series; a new time keeps each repeat on its own day"),
          input: editInput,
          change: "edit",
          summary: (params) => editSummary(params, deps.timeZone()),
          async prepare(params, ctx) {
            const input = editInput.parse(params);
            const timeZone = deps.timeZone();
            const plan = await planEdit(ctx, input, timeZone);
            const now = toEvent(plan.found.event, plan.found.calendar, undefined, timeZone);
            const title = plan.found.event.summary ?? "";
            return {
              summary: editReadBack({ title, when: now.when }, input, plan.scope, plan.move, timeZone),
              params: foundParams(input, plan.key, title, plan.lookedUp),
              target: foundTarget({ title, startMs: now.startMs, allDay: now.allDay }, timeZone, deps.now(), input),
              before: beforeOf(plan.found, plan.scope, timeZone),
              scope: plan.scope,
            };
          },
          undo: ({ params, result, before }) => undoEdit(before, params, result),
        },
        {
          id: "delete",
          tier: "write",
          description: DELETE_HELP,
          input: deleteInput,
          change: "delete",
          summary: deleteSummary,
          async prepare(params, ctx) {
            const input: DeleteInput = deleteInput.parse(params);
            const { found, key, lookedUp } = await findEvent(ctx, input);
            const timeZone = deps.timeZone();
            const now = toEvent(found.event, found.calendar, undefined, timeZone);
            const scope: RepeatScope = input.series && found.event.recurringEventId ? "all" : "one";
            const title = found.event.summary ?? "";
            return {
              summary: deleteReadBack({ title, when: now.when }, scope),
              params: foundParams(input, key, title, lookedUp),
              target: foundTarget({ title, startMs: now.startMs, allDay: now.allDay }, timeZone, deps.now()),
              before: beforeOf(found, scope, timeZone),
              scope,
            };
          },
          undo: ({ before }) => undoDelete(before),
        },
      ],
      secrets: googleClientSecrets,
      config: googleClientConfig,
    },

    identify: (ctx) => googleIdentify(deps, ctx),

    async check(ctx) {
      const found = await eachAccount(accountsFor(ctx), async (who) => shown(await calendars(ctx, who)).length);
      return { ok: true, detail: found.map(({ who, value }) => `${who.label}: ${value} calendar${value === 1 ? "" : "s"}`).join(" · ") };
    },

    async invoke(action, params, ctx) {
      const timeZone = deps.timeZone();
      switch (action) {
        case "agenda": {
          const range = agendaRange(agendaInput.parse(params ?? {}), deps.now(), timeZone);
          const { events, cutAt } = await gatherAll(ctx, range);
          return {
            days: rangeWords(range, timeZone),
            from: localStamp(range.fromMs, timeZone),
            to: localStamp(range.toMs, timeZone),
            count: events.length,
            events: events.slice(0, AGENDA_SHOWN).map(strip),
            more: events.length > AGENDA_SHOWN ? events.length - AGENDA_SHOWN : undefined,
            note: cutAt !== undefined ? "The list was cut: a calendar had more events than one answer holds, so there may be more than this." : undefined,
          };
        }
        case "search": {
          const input = searchInput.parse(params ?? {});
          const range = searchRange(input, deps.now(), timeZone);
          const events = await gather(ctx, range, { q: input.query, maxResults: 25 });
          return { query: input.query, count: events.length, events: events.slice(0, SEARCH_SHOWN).map(strip) };
        }
        case "free": {
          const input = freeInput.parse(params ?? {});
          const range = readRange(input.from, input.to, MAX_FREE_DAYS, timeZone);
          const { events, cutAt } = await gatherAll(ctx, range);
          return freeTime(events.filter((event) => !event.free).map(({ startMs, endMs }) => ({ startMs, endMs })), range.fromMs, range.toMs, timeZone, cutAt);
        }
        case "add": {
          const input = addInput.parse(params ?? {});
          const span = resolveSpan(input, timeZone);
          const { who, calendar } = await targetCalendar(ctx, input.calendar);
          const made = await googleCall<GoogleEvent>(deps, ctx, who, `${CALENDAR_API}/calendars/${encodeURIComponent(calendar.id)}/events`, {
            method: "POST",
            body: {
              summary: input.title,
              ...(input.location ? { location: input.location } : {}),
              ...(input.notes ? { description: input.notes } : {}),
              ...times(span, timeZone),
            },
          });
          return { added: strip({ ...toEvent(made ?? ({ id: "" } as GoogleEvent), calendar, accountsFor(ctx).length > 1 ? who.label : undefined, timeZone), raw: made }) };
        }
        case "edit": {
          const input = editInput.parse(params ?? {});
          // A change runs only on the event its read-back named: by id, never looked up again here.
          if (!input.eventId) throw new Error(LOOK_UP_FIRST);
          const { found, target, body } = await planEdit(ctx, input, timeZone);
          const changed = await googleCall<GoogleEvent>(deps, ctx, found.who, eventUrl(found.calendar, target), { method: "PATCH", body });
          return {
            changed: strip({ ...toEvent(changed ?? found.event, found.calendar, accountsFor(ctx).length > 1 ? found.who.label : undefined, timeZone), raw: changed }),
            every: target !== found.event.id || undefined,
          };
        }
        case "delete": {
          const input = deleteInput.parse(params ?? {});
          if (!input.eventId) throw new Error(LOOK_UP_FIRST);
          const { found } = await findEvent(ctx, input);
          const target = input.series && found.event.recurringEventId ? found.event.recurringEventId : found.event.id;
          await googleCall(deps, ctx, found.who, eventUrl(found.calendar, target), { method: "DELETE" });
          const event = toEvent(found.event, found.calendar, undefined, timeZone);
          return { deleted: { title: event.title, when: event.when, calendar: event.calendar }, every: target !== found.event.id || undefined };
        }
        default:
          throw new Error(`no action "${action}"`);
      }
    },
  };
}

/**
 * The whole series' new times, from the new times of one of its repeats: the series keeps its own
 * first day and takes the new time of day and length, so every repeat stays on its own day. Moving
 * every repeat to another day, or to or from all day, is refused in plain words.
 */
export function seriesSpan(master: GoogleEvent, occurrence: GoogleEvent, moved: Span, input: { allDay?: boolean }, timeZone: string): Span {
  const first = spanOf(master, timeZone);
  const was = spanOf(occurrence, timeZone);
  if (first.allDay || was.allDay || moved.allDay || input.allDay !== undefined) {
    throw new Error("Every repeat of an all-day event, or switching a series to or from all day, can't be changed from here. Change one day at a time, or do it in Google Calendar.");
  }
  if (dayOf(moved.startMs, timeZone) !== dayOf(was.startMs, timeZone)) {
    throw new Error("Moving every repeat to another day can't be done from here. The time of the whole series can change on the same days, or just this one can move.");
  }
  const startMs = readTime(`${dayOf(first.startMs, timeZone)}T${clockWords(moved.startMs, timeZone)}`, timeZone).ms;
  return { startMs, endMs: startMs + (moved.endMs - moved.startMs), allDay: false };
}

/** The new times for an edit: what's given, the rest kept (a new start alone lasts an hour). */
export function newSpan(event: GoogleEvent, input: { start?: string; end?: string; allDay?: boolean }, timeZone: string): Span {
  const old = spanOf(event, timeZone);
  const allDay = input.allDay ?? (input.start ? undefined : old.allDay);
  if (input.start) return resolveSpan({ start: input.start, end: input.end, allDay }, timeZone);
  if (old.allDay && allDay !== false) {
    return resolveSpan({ start: old.startDate!, end: input.end ?? lastDay(old), allDay: true }, timeZone);
  }
  if (input.end) return resolveSpan({ start: localStamp(old.startMs, timeZone), end: input.end, allDay: false }, timeZone);
  // allDay false on an all-day event: 09:00 for an hour on its first day.
  return resolveSpan({ start: `${old.startDate ?? localStamp(old.startMs, timeZone).slice(0, 10)}T09:00`, allDay: false }, timeZone);
}

const lastDay = (span: Span) => {
  const end = new Date(Date.parse(`${span.endDate}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  return end < span.startDate! ? span.startDate! : end;
};

/** Google's start/end for a span: dates for all-day (end exclusive), else times with the zone. */
export function times(span: Span, timeZone: string) {
  if (span.allDay) return { start: { date: span.startDate }, end: { date: span.endDate } };
  return {
    start: { dateTime: localStamp(span.startMs, timeZone).replace(/([+-]\d{2}:\d{2})$/, ":00$1"), timeZone },
    end: { dateTime: localStamp(span.endMs, timeZone).replace(/([+-]\d{2}:\d{2})$/, ":00$1"), timeZone },
  };
}

function spanOf(event: GoogleEvent, timeZone: string): Span {
  if (event.start?.date) {
    const startDate = event.start.date;
    const endDate = event.end?.date ?? startDate;
    return { ...resolveSpan({ start: startDate, allDay: true }, timeZone), startDate, endDate, endMs: resolveSpan({ start: endDate, allDay: true }, timeZone).startMs };
  }
  const startMs = Date.parse(event.start?.dateTime ?? "");
  const endMs = Date.parse(event.end?.dateTime ?? "") || startMs;
  return { startMs, endMs, allDay: false };
}

type Listed = CalendarEvent & { startMs: number; endMs: number; raw?: unknown };

/** A Google event in the shared shape. */
function toEvent(event: GoogleEvent, calendar: CalendarEntry, account: string | undefined, timeZone: string): Listed {
  const span = event.start ? spanOf(event, timeZone) : { startMs: 0, endMs: 0, allDay: false };
  const declined = event.attendees?.some((attendee) => attendee.self && attendee.responseStatus === "declined");
  const out: Listed = {
    id: eventKey(event.id, calendar.id),
    title: clip(event.summary, 200) || "(no title)",
    when: span.startMs ? spanWords(span, timeZone) : "",
    start: span.allDay ? span.startDate! : span.startMs ? localStamp(span.startMs, timeZone) : "",
    end: span.allDay ? span.endDate! : span.endMs ? localStamp(span.endMs, timeZone) : "",
    calendar: calendarName(calendar),
    startMs: span.startMs,
    endMs: span.endMs,
  };
  if (span.allDay) out.allDay = true;
  if (account) out.account = account;
  if (event.location) out.location = clip(event.location, 150);
  if (event.recurringEventId) out.repeats = true;
  if (event.transparency === "transparent" || declined) out.free = true;
  return out;
}

/** Drops the working fields before she sees it. */
function strip(event: Listed): CalendarEvent {
  const { startMs: _start, endMs: _end, raw: _raw, ...rest } = event;
  return rest;
}

export const googleCalendarConnector = createGoogleCalendarConnector();
