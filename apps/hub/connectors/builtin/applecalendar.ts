import type { ConnectorAdapter } from "../types.ts";
import { ownerTimeZone } from "../../reminders.ts";
import { macRequests, MacUnavailable, type MacReply, type MacRequestOp } from "../../mac-requests.ts";
import { clip } from "./http.ts";
import { MaybeChanged } from "../errors.ts";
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
  dayRange,
  DELETE_HELP,
  deleteInput,
  deleteReadBack,
  deleteSummary,
  EDIT_HELP,
  editInput,
  editReadBack,
  editSummary,
  eventQuery,
  foundParams,
  freeInput,
  freeTime,
  localStamp,
  rangeWords,
  LOOK_UP_FIRST,
  MAX_FREE_DAYS,
  pickEvent,
  readRange,
  resolveSpan,
  searchInput,
  searchRange,
  spanWords,
  type CalendarEvent,
  type DeleteInput,
  type EditInput,
  type RepeatScope,
  type Span,
} from "./calendar-shared.ts";

/**
 * Apple Calendar (id `applecalendar`): every calendar in the Mac's Calendar app (iCloud,
 * Exchange, Google and others added in System Settings › Internet Accounts), through EventKit in
 * the Mac app. The hub can't reach EventKit, so each call is a request on the hub → Mac channel
 * (mac-requests.ts, family `calendar`); the Mac answers with plain data. Times go to the Mac as
 * instants (ISO, UTC) and all-day days as "YYYY-MM-DD"; answers come back the same way and are
 * put on the owner's clock here, in the same shape as Google Calendar's.
 *
 * An edit or delete asks the Mac for the event first (`get`), so the read-back names it as it is.
 * Repeats, as the Mac does them: `series` with a new time changes this occurrence and every one
 * after it; `series` without one (a title, place or notes), and a series delete, change the whole
 * series. A change the Mac doesn't answer in time may still have happened: she says so and never
 * sends it again by herself.
 */

export type MacChannel = {
  ask(family: "calendar", op: MacRequestOp<"calendar">, params: unknown, signal?: AbortSignal): Promise<MacReply>;
};

/** One event as the Mac sends it. */
export type MacEvent = {
  id: string;
  title?: string;
  /** ISO instants. */
  start: string;
  end: string;
  allDay?: boolean;
  /** For all-day events: the first day and the day after the last ("YYYY-MM-DD"). */
  startDate?: string;
  endDate?: string;
  calendar?: string;
  /** The account it's in: "iCloud", "Exchange", a Google address. */
  source?: string;
  location?: string;
  /** Sent by `get` only (whole, up to 2,000 characters): kept to put a deleted event back. */
  notes?: string;
  recurring?: boolean;
  /** Marked free, or declined: not busy. */
  free?: boolean;
};

/** The most of a title the Mac sends (CalendarEvent.json): a longer one arrives cut. */
export const MAC_TITLE_CAP = 200;

/**
 * The Mac checks `name` against the event's whole title, but sends at most 200 characters of it: for a
 * title that may have been cut, the change goes by its id alone (the id the read-back found), so the
 * check can't refuse a change the owner agreed to.
 */
function withinMacCap<T extends { name?: string }>(params: T, title: string): T {
  if (title.length < MAC_TITLE_CAP) return params;
  const { name: _name, ...rest } = params;
  return rest as T;
}

export const NEEDS_ACCESS = "Calendar access isn't allowed on this Mac yet. The owner can allow it in the Mac app under Settings › Connections › Apple Calendar.";
const AGENDA_SHOWN = 40;
const SEARCH_SHOWN = 20;
/** The most events the Mac sends for one read (CalendarReply.cap): a full answer may have been cut. */
export const MAC_EVENT_CAP = 200;
/** A change the Mac didn't answer in time. */
export const MAYBE_DONE = "The Mac didn't answer in time, so this may or may not have gone through. Check the calendar (agenda or search) before trying again; don't send it again by yourself.";

type Deps = { channel: MacChannel; now: () => number; timeZone: () => string };

export function createAppleCalendarConnector(deps: Deps = { channel: macRequests, now: () => Date.now(), timeZone: ownerTimeZone }): ConnectorAdapter {
  /** One request to the Mac; a refusal becomes her words. */
  async function ask<T>(op: MacRequestOp<"calendar">, params: unknown, signal: AbortSignal): Promise<T> {
    let reply: MacReply;
    try {
      reply = await deps.channel.ask("calendar", op, params, signal);
    } catch (error) {
      // Sent, and no answer: a change may have gone through all the same.
      if (error instanceof MacUnavailable && error.timedOut && (op === "add" || op === "edit" || op === "delete")) throw new MaybeChanged(MAYBE_DONE);
      if (error instanceof MacUnavailable) throw new Error(`${error.message} Apple Calendar is read through the Mac app.`);
      throw error;
    }
    if (reply.ok) return (reply.data ?? {}) as T;
    if (reply.status === "needs_access") throw new Error(NEEDS_ACCESS);
    const said = clip(reply.error, 300);
    if (reply.status === "not_found") throw new Error(said || "That wasn't found. Look it up again with agenda or search.");
    if (reply.status === "ambiguous") throw new Error(said || "More than one matches. Ask which one.");
    throw new Error(said || "The Mac couldn't do that.");
  }

  const iso = (ms: number) => new Date(ms).toISOString();
  const spanParams = (span: Span) =>
    span.allDay ? { allDay: true, startDate: span.startDate, endDate: span.endDate, start: iso(span.startMs), end: iso(span.endMs) } : { allDay: false, start: iso(span.startMs), end: iso(span.endMs) };

  /** A read's events in time order; `cutAt` when the Mac sent as many as it ever does (nothing after that start is known). */
  async function eventsWithCut(op: "agenda" | "search" | "free", range: { fromMs: number; toMs: number }, signal: AbortSignal, query?: string): Promise<{ list: Listed[]; cutAt?: number }> {
    const data = await ask<{ events?: MacEvent[] }>(op, { from: iso(range.fromMs), to: iso(range.toMs), ...(query ? { query } : {}) }, signal);
    const sent = data.events ?? [];
    const list = sent.map((event) => toEvent(event, deps.timeZone())).sort((a, b) => a.startMs - b.startMs || a.title.localeCompare(b.title));
    const cutAt = sent.length >= MAC_EVENT_CAP ? Math.max(...list.map((event) => event.startMs).filter(Number.isFinite)) : undefined;
    return { list, cutAt: cutAt !== undefined && Number.isFinite(cutAt) ? cutAt : undefined };
  }
  const CUT_NOTE = `The list was cut: the Mac sends at most ${MAC_EVENT_CAP} events, so there may be more than this.`;

  /** The event an id names, as the Mac has it now (`get`); not found refuses in plain words. */
  async function lookUp(id: string, name: string | undefined, signal: AbortSignal): Promise<Listed & { recurring: boolean; raw: MacEvent }> {
    const data = await ask<{ event?: MacEvent }>("get", { id }, signal);
    if (!data.event) throw new Error("That event wasn't found. Look it up again with agenda or search.");
    const found = toEvent(data.event, deps.timeZone());
    checkName(name, data.event.title ?? "");
    return { ...found, title: data.event.title ?? "", recurring: Boolean(data.event.recurring), raw: data.event };
  }

  /** The event as the Mac has it now, kept to put it back ("undo"). Notes only when the Mac sent them. */
  function beforeOf(found: Listed & { recurring: boolean; raw: MacEvent }, scope: RepeatScope, timeZone: string): EventBefore {
    const { raw } = found;
    return {
      id: found.id,
      title: found.title,
      when: found.when,
      ...spanInput({ startMs: found.startMs, endMs: found.endMs, allDay: Boolean(raw.allDay), startDate: raw.startDate, endDate: raw.endDate }, timeZone),
      ...(raw.location ? { location: raw.location } : {}),
      ...(typeof raw.notes === "string" && raw.notes ? { notes: raw.notes } : {}),
      notesKnown: typeof raw.notes === "string",
      ...(raw.calendar ? { calendar: raw.calendar } : {}),
      recurring: found.recurring,
      scope,
    };
  }

  /**
   * The event an edit or delete means: by its id (the Mac's `get`, its name checked), or, with no id, by its
   * title on the day she gave, from the Mac's agenda for that day (6 Dec: "remove the event from tomorrow").
   * `byStart`: an edit with no day looks on the day of its new start.
   */
  async function findEvent(input: { eventId?: string; name?: string; date?: string; time?: string; start?: string; calendar?: string }, signal: AbortSignal, byStart = false) {
    if (input.eventId) return { found: await lookUp(input.eventId, input.name, signal), key: input.eventId, lookedUp: false };
    const timeZone = deps.timeZone();
    const query = eventQuery(input, timeZone, byStart);
    const { list } = await eventsWithCut("agenda", dayRange(query.day, timeZone), signal);
    const picked = pickEvent(list, query);
    return { found: await lookUp(picked.id, undefined, signal), key: picked.id, lookedUp: true };
  }

  const changesTime = (input: EditInput) => input.start !== undefined || input.end !== undefined || input.allDay !== undefined;

  return {
    manifest: {
      id: "applecalendar",
      name: "Apple Calendar",
      blurb: "Every calendar in the Calendar app on this Mac: what's on, free time, and changes after you say yes.",
      kind: "builtin",
      version: 1,
      category: "calendar",
      icon: "calendar.badge.clock",
      docs: "calendar.md",
      auth: { kind: "none" },
      actions: [
        {
          id: "agenda",
          tier: "read",
          description: AGENDA_HELP("across every calendar in the Mac's Calendar app"),
          input: agendaInput,
        },
        {
          id: "search",
          tier: "read",
          description: 'Finds events by words in the title, place or notes: params {"query": "dentist", "from"?, "to"?} (default a month back to six months ahead).',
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
            'Adds an event (read back, then only after their yes): params {"title", "start": "2026-12-09T10:00" or "2026-12-09" for all day, "end"? (default an hour), "allDay"?, "calendar"? (name; default the Mac\'s default calendar), "location"?, "notes"?}.',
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
          description: EDIT_HELP("a new time changes that day and every repeat after it; anything else changes the whole series"),
          input: editInput,
          change: "edit",
          summary: (params) => editSummary(params, deps.timeZone()),
          async prepare(params, ctx) {
            const input = editInput.parse(params);
            const timeZone = deps.timeZone();
            const { found, key, lookedUp } = await findEvent(input, ctx.signal, true);
            const scope: RepeatScope = input.series && found.recurring ? (changesTime(input) ? "following" : "all") : "one";
            const move = input.start !== undefined ? spanWords(resolveSpan({ start: input.start, end: input.end, allDay: input.allDay }, timeZone), timeZone) : null;
            return {
              summary: editReadBack({ title: found.title, when: found.when }, input, scope, move, timeZone),
              params: withinMacCap(foundParams(input, key, found.title, lookedUp), found.title),
              target: foundTarget({ ...found, startDate: found.raw.startDate }, timeZone, deps.now(), input),
              before: beforeOf(found, scope, timeZone),
              scope,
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
            const { found, key, lookedUp } = await findEvent(input, ctx.signal);
            const scope: RepeatScope = input.series && found.recurring ? "all" : "one";
            const timeZone = deps.timeZone();
            return {
              summary: deleteReadBack({ title: found.title, when: found.when }, scope),
              params: withinMacCap(foundParams(input, key, found.title, lookedUp), found.title),
              target: foundTarget({ ...found, startDate: found.raw.startDate }, timeZone, deps.now()),
              before: beforeOf(found, scope, timeZone),
              scope,
            };
          },
          undo: ({ before }) => undoDelete(before),
        },
      ],
      secrets: [],
      config: [],
    },

    async check(ctx) {
      const status = await ask<{ access?: string; calendars?: number }>("status", {}, ctx.signal);
      if (status.access !== "full") return { ok: false, error: NEEDS_ACCESS };
      const count = status.calendars ?? 0;
      return { ok: true, detail: `${count} calendar${count === 1 ? "" : "s"} on this Mac.` };
    },

    async invoke(action, params, ctx) {
      const timeZone = deps.timeZone();
      switch (action) {
        case "agenda": {
          const range = agendaRange(agendaInput.parse(params ?? {}), deps.now(), timeZone);
          const { list, cutAt } = await eventsWithCut("agenda", range, ctx.signal);
          return {
            days: rangeWords(range, timeZone),
            from: localStamp(range.fromMs, timeZone),
            to: localStamp(range.toMs, timeZone),
            count: list.length,
            events: list.slice(0, AGENDA_SHOWN).map(strip),
            more: list.length > AGENDA_SHOWN ? list.length - AGENDA_SHOWN : undefined,
            note: cutAt !== undefined ? CUT_NOTE : undefined,
          };
        }
        case "search": {
          const input = searchInput.parse(params ?? {});
          const { list, cutAt } = await eventsWithCut("search", searchRange(input, deps.now(), timeZone), ctx.signal, input.query);
          return { query: input.query, count: list.length, events: list.slice(0, SEARCH_SHOWN).map(strip), note: cutAt !== undefined ? CUT_NOTE : undefined };
        }
        case "free": {
          const input = freeInput.parse(params ?? {});
          const range = readRange(input.from, input.to, MAX_FREE_DAYS, timeZone);
          const { list, cutAt } = await eventsWithCut("free", range, ctx.signal);
          return freeTime(list.filter((event) => !event.free), range.fromMs, range.toMs, timeZone, cutAt);
        }
        case "add": {
          const input = addInput.parse(params ?? {});
          const span = resolveSpan(input, timeZone);
          const data = await ask<{ event?: MacEvent }>(
            "add",
            { title: input.title, ...spanParams(span), calendar: input.calendar, location: input.location, notes: input.notes },
            ctx.signal,
          );
          return { added: data.event ? strip(toEvent(data.event, timeZone)) : { title: input.title, when: spanWords(span, timeZone) } };
        }
        case "edit": {
          const input = editInput.parse(params ?? {});
          // A change runs only on the event its read-back named: by id, never looked up again here.
          if (!input.eventId) throw new Error(LOOK_UP_FIRST);
          const change: Record<string, unknown> = { id: input.eventId, name: input.name, series: input.series ?? false };
          if (input.title !== undefined) change.title = input.title;
          if (input.location !== undefined) change.location = input.location;
          if (input.notes !== undefined) change.notes = input.notes;
          if (input.start !== undefined) {
            Object.assign(change, spanParams(resolveSpan({ start: input.start, end: input.end, allDay: input.allDay }, timeZone)));
          } else {
            // No new start: the Mac keeps the start and applies the end or all-day change.
            if (input.end !== undefined) change.end = iso(resolveSpan({ start: input.end }, timeZone).startMs);
            if (input.end !== undefined && /^\d{4}-\d{2}-\d{2}$/.test(input.end.trim())) change.endDate = resolveSpan({ start: input.end, allDay: true }, timeZone).endDate;
            if (input.allDay !== undefined) change.allDay = input.allDay;
          }
          const data = await ask<{ event?: MacEvent; every?: boolean }>("edit", change, ctx.signal);
          return { changed: data.event ? strip(toEvent(data.event, timeZone)) : true, every: data.every || undefined };
        }
        case "delete": {
          const input = deleteInput.parse(params ?? {});
          if (!input.eventId) throw new Error(LOOK_UP_FIRST);
          const data = await ask<{ event?: MacEvent; every?: boolean }>("delete", { id: input.eventId, name: input.name, series: input.series ?? false }, ctx.signal);
          const gone = data.event ? toEvent(data.event, timeZone) : undefined;
          return { deleted: gone ? { title: gone.title, when: gone.when, calendar: gone.calendar } : true, every: data.every || undefined };
        }
        default:
          throw new Error(`no action "${action}"`);
      }
    },
  };
}

type Listed = CalendarEvent & { startMs: number; endMs: number };

/** A Mac event in the shared shape, on the owner's clock. */
export function toEvent(event: MacEvent, timeZone: string): Listed {
  const startMs = Date.parse(event.start);
  const endMs = Date.parse(event.end) || startMs;
  const allDay = Boolean(event.allDay);
  const span = { startMs, endMs, allDay, startDate: event.startDate, endDate: event.endDate };
  const out: Listed = {
    id: clip(event.id, 400),
    title: clip(event.title, 200) || "(no title)",
    when: Number.isFinite(startMs) ? spanWords(span, timeZone) : "",
    start: allDay && event.startDate ? event.startDate : Number.isFinite(startMs) ? localStamp(startMs, timeZone) : "",
    end: allDay && event.endDate ? event.endDate : Number.isFinite(endMs) ? localStamp(endMs, timeZone) : "",
    startMs,
    endMs,
  };
  if (allDay) out.allDay = true;
  if (event.calendar) out.calendar = clip(event.calendar, 100);
  if (event.source) out.account = clip(event.source, 100);
  if (event.location) out.location = clip(event.location, 150);
  if (event.recurring) out.repeats = true;
  if (event.free) out.free = true;
  return out;
}

function strip(event: Listed): CalendarEvent {
  const { startMs: _start, endMs: _end, ...rest } = event;
  return rest;
}

export const appleCalendarConnector = createAppleCalendarConnector();
