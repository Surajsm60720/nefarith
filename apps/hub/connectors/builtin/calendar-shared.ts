import { z } from "zod";
import { localToUtc, ownerTimeZone } from "../../reminders.ts";

/**
 * What Google Calendar and Apple Calendar share: the action inputs, reading the times she writes
 * (the owner's wall clock unless an offset is given), the plain read-backs ("Add “Dentist” to
 * Work, Tue 9 Dec 10:00–11:00."), one event shape for answers, and free time from busy blocks.
 * Both adapters answer in the same words, so she doesn't need to know which calendar it is.
 */

const DAY_MS = 86_400_000;
export const MAX_SEARCH_DAYS = 366;
export const MAX_FREE_DAYS = 31;
/** The longest stretch one agenda reads. */
export const MAX_AGENDA_DAYS = 31;

/** "2026-12-09" (a day), "2026-12-09T10:00" (the owner's clock), or with an offset / Z. */
const TIME_PATTERN = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?$/;
export const timeText = z
  .string()
  .trim()
  .regex(TIME_PATTERN, 'use "2026-12-09T10:00" (their clock), "2026-12-09" for a day, or add an offset like +05:30');

const text = (max: number) => z.string().trim().min(1).max(max);
const oneLineText = (max: number) => text(max).regex(/^[^\r\n]*$/, "must be one line");

/**
 * The names she guesses for the agenda's fields (6 Dec: {"start", "end"} after {"date"}), read as
 * the real ones. Only names that can't mean anything else; one given twice is refused.
 */
const AGENDA_ALIASES: Record<string, "date" | "from" | "to"> = { day: "date", on: "date", start: "from", startDate: "from", start_date: "from", end: "to", endDate: "to", end_date: "to", until: "to" };

function agendaAliases(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    const real = AGENDA_ALIASES[key];
    if (real && !(real in value) && !(real in out)) out[real] = item;
    else out[key] = item;
  }
  // "days": "3" is three days.
  if (typeof out.days === "string" && /^\s*\d{1,3}\s*$/.test(out.days)) out.days = Number(out.days);
  return out;
}

/**
 * What's on: today by default; `date` for one day (or `days` from it); `from`/`to` for a stretch
 * (a bare `to` day counts whole). 31 days at most.
 */
export const agendaInput = z.preprocess(
  agendaAliases,
  z
    .object({
      date: timeText.optional(),
      from: timeText.optional(),
      to: timeText.optional(),
      days: z.number().int().min(1).max(MAX_AGENDA_DAYS).optional(),
    })
    .strict()
    .refine((value) => !(value.date && (value.from || value.to)), { message: 'give "date" or "from"/"to", not both' })
    .refine((value) => !(value.to && value.days), { message: 'give "to" or "days", not both' }),
);
export const searchInput = z.object({ query: oneLineText(100), from: timeText.optional(), to: timeText.optional() }).strict();
export const freeInput = z.object({ from: timeText, to: timeText }).strict();
/**
 * A day and clock times sent apart, read as one: {"date": "2026-12-07", "start": "11:00", "end": "12:00"}
 * (6 Dec, her first try at the Rohan meetup, refused on both calendars). Only a bare HH:MM joins the day;
 * anything else is left for the schema to judge, and `date` beside a full start is refused there.
 */
function joinDayAndTimes(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const { date, ...rest } = value as Record<string, unknown>;
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date.trim())) return value;
  const clock = (item: unknown) => typeof item === "string" && /^\s*\d{1,2}:\d{2}\s*$/.test(item);
  if (!clock(rest.start) || (rest.end !== undefined && !clock(rest.end))) return value;
  const at = (item: unknown) => `${date.trim()}T${String(item).trim().padStart(5, "0")}`;
  return { ...rest, start: at(rest.start), ...(rest.end !== undefined ? { end: at(rest.end) } : {}) };
}
export const addInput = z.preprocess(
  joinDayAndTimes,
  z
    .object({
      title: oneLineText(200),
      start: timeText,
      end: timeText.optional(),
      allDay: z.boolean().optional(),
      calendar: oneLineText(100).optional(),
      location: oneLineText(300).optional(),
      notes: text(2000).optional(),
    })
    .strict(),
);
export const editInput = z
  .object({
    eventId: text(400),
    /** What the event is called now, as she found it: read back, and checked before anything changes. */
    name: oneLineText(200).optional(),
    title: oneLineText(200).optional(),
    start: timeText.optional(),
    end: timeText.optional(),
    allDay: z.boolean().optional(),
    location: z.string().trim().max(300).regex(/^[^\r\n]*$/).optional(),
    notes: z.string().trim().max(2000).optional(),
    /** Change every repeat, not just this one. Only when the owner says so. */
    series: z.boolean().optional(),
  })
  .strict()
  .refine((value) => ["title", "start", "end", "allDay", "location", "notes"].some((key) => value[key as keyof typeof value] !== undefined), {
    message: "say what to change (title, start, end, allDay, location or notes)",
  });
export const deleteInput = z
  .object({
    eventId: text(400),
    name: oneLineText(200).optional(),
    series: z.boolean().optional(),
  })
  .strict();

/** The agenda's description, the same for both calendars. */
export const AGENDA_HELP = (where: string) =>
  `What's on, ${where}: params {} for today; {"days": 3} for today and the next 2 (1–${MAX_AGENDA_DAYS}); {"date": "2027-01-09"} for one day, any date, past or future (add "days" for more from it); or {"from": "2027-01-09", "to": "2027-01-12"} (a bare "to" day counts whole; ${MAX_AGENDA_DAYS} days at most). Dates are YYYY-MM-DD; times "2027-01-09T10:00" are their clock. Answers with the days it covered ("days"), then title, when, calendar, place and id of each event.`;

export type AgendaInput = z.infer<typeof agendaInput>;
export type SearchInput = z.infer<typeof searchInput>;
export type FreeInput = z.infer<typeof freeInput>;
export type AddInput = z.infer<typeof addInput>;
export type EditInput = z.infer<typeof editInput>;
export type DeleteInput = z.infer<typeof deleteInput>;

/** A moment she wrote, read on the owner's clock. `date` is set for a bare day. */
export type When = { ms: number; date?: string };

export const isDay = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value.trim());

/** A time she wrote, as an instant. A bare day is its midnight on the owner's clock. Throws plain words. */
export function readTime(value: string, timeZone = ownerTimeZone()): When {
  const raw = value.trim();
  if (isDay(raw)) {
    const at = localToUtc(`${raw}T00:00`, timeZone);
    if (!at.ok) throw new Error(`"${raw}" isn't a day on the calendar.`);
    return { ms: at.ms, date: raw };
  }
  if (/(?:Z|[+-]\d{2}:\d{2})$/.test(raw)) {
    const ms = Date.parse(raw);
    if (!Number.isFinite(ms)) throw new Error(`"${raw}" isn't a time.`);
    return { ms };
  }
  const at = localToUtc(raw, timeZone);
  if (at.ok) return { ms: at.ms };
  if (at.code === "nonexistent") throw new Error(`${raw} doesn't happen on their clock (the clocks change then).`);
  if (at.code === "ambiguous") throw new Error(`${raw} happens twice on their clock (the clocks change then); add an offset.`);
  throw new Error(`"${raw}" isn't a time.`);
}

/** The day "YYYY-MM-DD" a moment falls on, on the owner's clock. */
export function dayOf(ms: number, timeZone = ownerTimeZone()): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(ms));
  const part = (type: string) => parts.find((entry) => entry.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

/** "2026-12-09" + n days. */
export function addDays(date: string, days: number): string {
  const ms = Date.parse(`${date}T00:00:00Z`) + days * DAY_MS;
  return new Date(ms).toISOString().slice(0, 10);
}

/** The owner's midnight starting a day. */
export function startOfDay(date: string, timeZone = ownerTimeZone()): number {
  return readTime(date, timeZone).ms;
}

/** "Tue 9 Dec". */
export function dayWords(date: string): string {
  const ms = Date.parse(`${date}T12:00:00Z`);
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" }).formatToParts(new Date(ms));
  const part = (type: string) => parts.find((entry) => entry.type === type)?.value ?? "";
  return `${part("weekday")} ${part("day")} ${part("month")}`;
}

/** "10:00" on the owner's clock. */
export function clockWords(ms: number, timeZone = ownerTimeZone()): string {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(ms));
  const part = (type: string) => parts.find((entry) => entry.type === type)?.value ?? "";
  return `${part("hour")}:${part("minute")}`;
}

/** "2026-12-09T10:00+05:30": a moment on the owner's clock, with its offset. */
export function localStamp(ms: number, timeZone = ownerTimeZone()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZoneName: "longOffset",
  }).formatToParts(new Date(ms));
  const part = (type: string) => parts.find((entry) => entry.type === type)?.value ?? "";
  const zone = part("timeZoneName").replace(/^GMT/, "");
  const offset = zone === "" ? "+00:00" : zone;
  return `${part("year")}-${part("month")}-${part("day")}T${part("hour")}:${part("minute")}${offset}`;
}

/**
 * The span of an event in words: "Tue 9 Dec 10:00–11:00", "Tue 9 Dec 22:00 – Wed 10 Dec 01:00",
 * "Tue 9 Dec (all day)", "Tue 9 Dec – Thu 11 Dec (all day)". All-day `endDate` is exclusive.
 */
export function spanWords(span: { startMs: number; endMs: number; allDay?: boolean; startDate?: string; endDate?: string }, timeZone = ownerTimeZone()): string {
  if (span.allDay) {
    const first = span.startDate ?? dayOf(span.startMs, timeZone);
    const lastExclusive = span.endDate ?? dayOf(span.endMs, timeZone);
    const last = lastExclusive > first ? addDays(lastExclusive, -1) : first;
    return last === first ? `${dayWords(first)} (all day)` : `${dayWords(first)} – ${dayWords(last)} (all day)`;
  }
  const startDay = dayOf(span.startMs, timeZone);
  const endDay = dayOf(span.endMs, timeZone);
  const start = `${dayWords(startDay)} ${clockWords(span.startMs, timeZone)}`;
  if (span.endMs <= span.startMs) return start;
  if (startDay === endDay) return `${start}–${clockWords(span.endMs, timeZone)}`;
  return `${start} – ${dayWords(endDay)} ${clockWords(span.endMs, timeZone)}`;
}

/** What an add or edit's new times are, resolved: an hour long by default, a day for all-day. */
export type Span = { startMs: number; endMs: number; allDay: boolean; startDate?: string; endDate?: string };

export function resolveSpan(input: { start: string; end?: string; allDay?: boolean }, timeZone = ownerTimeZone()): Span {
  const start = readTime(input.start, timeZone);
  const allDay = input.allDay ?? Boolean(start.date && (!input.end || isDay(input.end)));
  if (allDay) {
    const startDate = start.date ?? dayOf(start.ms, timeZone);
    // A bare end day she gives is the last day it covers; the calendar's end is the day after.
    const lastDay = input.end ? (isDay(input.end) ? input.end.trim() : dayOf(readTime(input.end, timeZone).ms, timeZone)) : startDate;
    if (lastDay < startDate) throw new Error("It ends before it starts.");
    const endDate = addDays(lastDay, 1);
    return { startMs: startOfDay(startDate, timeZone), endMs: startOfDay(endDate, timeZone), allDay: true, startDate, endDate };
  }
  const endMs = input.end ? readTime(input.end, timeZone).ms : start.ms + 60 * 60_000;
  if (endMs <= start.ms) throw new Error("It ends before it starts.");
  return { startMs: start.ms, endMs, allDay: false };
}

const quote = (value: string) => `“${value}”`;

/** Read-backs never throw: a time that can't be read is said as written. */
function spanOrRaw(input: { start: string; end?: string; allDay?: boolean }, timeZone: string): string {
  try {
    return spanWords(resolveSpan(input, timeZone), timeZone);
  } catch {
    return input.end ? `${input.start} to ${input.end}` : input.start;
  }
}

/** "Wed 10 Dec 12:00", or the day alone; as written when it can't be read. */
function pointWords(value: string, timeZone: string): string {
  try {
    const at = readTime(value, timeZone);
    return at.date ? dayWords(at.date) : `${dayWords(dayOf(at.ms, timeZone))} ${clockWords(at.ms, timeZone)}`;
  } catch {
    return value;
  }
}

/** "Add “Dentist” to Work, Tue 9 Dec 10:00–11:00." */
export function addSummary(params: unknown, timeZone = ownerTimeZone()): string {
  const input = params as AddInput;
  const where = input.calendar ? ` to ${input.calendar}` : "";
  const at = input.location ? ` at ${input.location}` : "";
  return `Add ${quote(input.title)}${where}, ${spanOrRaw(input, timeZone)}${at}.`;
}

/** "Change “Dentist”: move it to Wed 10 Dec 11:00–12:00, rename it “Checkup”." */
export function editSummary(params: unknown, timeZone = ownerTimeZone()): string {
  const input = params as EditInput;
  const changes: string[] = [];
  if (input.start) changes.push(`move it to ${spanOrRaw({ start: input.start, end: input.end, allDay: input.allDay }, timeZone)}`);
  else if (input.end) changes.push(`end it at ${pointWords(input.end, timeZone)}`);
  else if (input.allDay !== undefined) changes.push(input.allDay ? "make it all day" : "give it a time");
  if (input.title) changes.push(`rename it ${quote(input.title)}`);
  if (input.location !== undefined) changes.push(input.location ? `set the place to ${input.location}` : "clear the place");
  if (input.notes !== undefined) changes.push(input.notes ? "update the notes" : "clear the notes");
  const which = input.name ? quote(input.name) : "that event";
  const scope = input.series ? " and every repeat of it" : "";
  return `Change ${which}${scope}: ${changes.join(", ")}.`;
}

/** "Delete “Dentist”." / "Delete “Standup” and every repeat of it." */
export function deleteSummary(params: unknown): string {
  const input = params as DeleteInput;
  const which = input.name ? quote(input.name) : "that event";
  return input.series ? `Delete ${which} and every repeat of it.` : `Delete ${which}.`;
}

/** The event a change touches, as the calendar has it now. */
export type FoundEvent = { title: string; when: string };
/**
 * What a change to a repeating event touches: this one, every repeat (the whole series, past and
 * future), or this one and every repeat after it.
 */
export type RepeatScope = "one" | "all" | "following";

/** The longest title a read-back quotes: the scope and time words after it always fit the 300-character line. */
const TITLE_SHOWN = 80;

/** “Team sync” (a title she'd say, cut at about 80 characters), or the event with no title. */
const titleWords = (title: string) => {
  const clean = title.trim().replace(/\s+/g, " ");
  if (!clean) return "the event with no title";
  return quote(clean.length > TITLE_SHOWN ? `${clean.slice(0, TITLE_SHOWN - 1).trimEnd()}…` : clean);
};

/** The changes an edit makes, in words; `move` is the new time as it will be ("Thu 11 Dec 11:00–12:00"). */
function changeWords(input: EditInput, move: string | null, timeZone: string): string[] {
  const changes: string[] = [];
  if (move) changes.push(`move it to ${move}`);
  else if (input.end) changes.push(`end it at ${pointWords(input.end, timeZone)}`);
  else if (input.allDay !== undefined) changes.push(input.allDay ? "make it all day" : "give it a time");
  if (input.title) changes.push(`rename it ${quote(input.title)}`);
  if (input.location !== undefined) changes.push(input.location ? `set the place to ${input.location}` : "clear the place");
  if (input.notes !== undefined) changes.push(input.notes ? "update the notes" : "clear the notes");
  return changes;
}

/**
 * The read-back of an edit, from the event as found: "Change “Team sync” on Wed 10 Dec
 * 10:00–10:30: move it to Thu 11 Dec 11:00–11:30." With repeats it says which ones change.
 */
export function editReadBack(found: FoundEvent, input: EditInput, scope: RepeatScope, move: string | null, timeZone = ownerTimeZone()): string {
  const changes = changeWords(input, move, timeZone).join(", ");
  const name = titleWords(found.title);
  if (scope === "all") return `Change every repeat of ${name} (the whole series): ${changes}.`;
  if (scope === "following") return `Change ${name} on ${found.when} and every repeat after it: ${changes}, and the later ones the same way.`;
  return `Change ${name} on ${found.when}: ${changes}.`;
}

/** The read-back of a delete, from the event as found: "Delete “Team sync” on Wed 10 Dec 10:00–10:30." */
export function deleteReadBack(found: FoundEvent, scope: RepeatScope): string {
  const name = titleWords(found.title);
  if (scope === "all") return `Delete ${name} and every repeat of it (the whole series, past and future).`;
  if (scope === "following") return `Delete ${name} on ${found.when} and every repeat after it.`;
  return `Delete ${name} on ${found.when}.`;
}

/** The params to run an edit or delete with: the event's real title as `name`, so it's checked again then. */
export function withName<T extends { name?: string }>(input: T, title: string): T {
  const clean = title.trim();
  if (input.name || !clean || clean.length > 200 || /[\r\n]/.test(clean)) return input;
  return { ...input, name: clean };
}

/** The event shape both calendars answer with. */
export type CalendarEvent = {
  id: string;
  title: string;
  /** "Tue 9 Dec 10:00–11:00". */
  when: string;
  /** Local with offset ("2026-12-09T10:00+05:30"), or the day for all-day events. */
  start: string;
  end: string;
  allDay?: boolean;
  calendar?: string;
  /** Which account it's in (an email, or "iCloud"). */
  account?: string;
  location?: string;
  /** One of a repeating series: edits and deletes touch this one unless the owner says all. */
  repeats?: boolean;
  /** Not counted as busy (marked free, or they declined). */
  free?: boolean;
};

/**
 * Busy blocks merged, then the gaps between `from` and `to`. `cutAt`: the calendar sent only so
 * many events, so nothing after that moment is known: free time is worked out only up to it, and
 * `note` says so.
 */
export function freeTime(busy: { startMs: number; endMs: number }[], fromMs: number, requestedToMs: number, timeZone = ownerTimeZone(), cutAt?: number) {
  const cut = cutAt !== undefined && cutAt < requestedToMs;
  const toMs = cut ? Math.max(fromMs, cutAt) : requestedToMs;
  const blocks = busy
    .map((block) => ({ startMs: Math.max(fromMs, block.startMs), endMs: Math.min(toMs, block.endMs) }))
    .filter((block) => block.endMs > block.startMs)
    .sort((a, b) => a.startMs - b.startMs);
  const merged: { startMs: number; endMs: number }[] = [];
  for (const block of blocks) {
    const last = merged.at(-1);
    if (last && block.startMs <= last.endMs) last.endMs = Math.max(last.endMs, block.endMs);
    else merged.push({ ...block });
  }
  const free: { startMs: number; endMs: number }[] = [];
  let cursor = fromMs;
  for (const block of merged) {
    if (block.startMs > cursor) free.push({ startMs: cursor, endMs: block.startMs });
    cursor = Math.max(cursor, block.endMs);
  }
  if (cursor < toMs) free.push({ startMs: cursor, endMs: toMs });
  const words = (block: { startMs: number; endMs: number }) => spanWords({ ...block, allDay: false }, timeZone);
  const minutes = (block: { startMs: number; endMs: number }) => Math.round((block.endMs - block.startMs) / 60_000);
  return {
    from: localStamp(fromMs, timeZone),
    to: localStamp(toMs, timeZone),
    busy: merged.slice(0, 40).map(words),
    free: free.slice(0, 40).map((block) => ({ when: words(block), minutes: minutes(block) })),
    ...(cut
      ? {
          note: `The list was cut: there were more events than one answer holds, so only time up to ${spanWords({ startMs: toMs, endMs: toMs }, timeZone)} was checked. Ask about a shorter stretch for the rest.`,
        }
      : {}),
  };
}

/** A range she asked about, checked: ends after it starts, and no longer than `maxDays`. */
export function readRange(from: string, to: string, maxDays: number, timeZone = ownerTimeZone()): { fromMs: number; toMs: number } {
  const fromMs = readTime(from, timeZone).ms;
  // A bare end day means through the end of that day.
  const toMs = isDay(to) ? startOfDay(addDays(to.trim(), 1), timeZone) : readTime(to, timeZone).ms;
  if (toMs <= fromMs) throw new Error("The range ends before it starts.");
  if (toMs - fromMs > maxDays * DAY_MS) throw new Error(`Ask about ${maxDays} days or fewer at a time.`);
  return { fromMs, toMs };
}

/**
 * The stretch an agenda reads, on the owner's clock: today's midnight to `days` later by default;
 * from a `date`'s midnight; from `from` to `to` (a bare day through its end) or `days` on. Throws plain words.
 */
export function agendaRange(input: AgendaInput, nowMs: number, timeZone = ownerTimeZone()): { fromMs: number; toMs: number } {
  const days = input.days ?? 1;
  const dayFrom = (value: string) => (isDay(value) ? value.trim() : dayOf(readTime(value, timeZone).ms, timeZone));
  if (input.date) {
    const day = dayFrom(input.date);
    return { fromMs: startOfDay(day, timeZone), toMs: startOfDay(addDays(day, days), timeZone) };
  }
  const from = input.from ?? dayOf(nowMs, timeZone);
  if (input.to) return readRange(from, input.to, MAX_AGENDA_DAYS, timeZone);
  const fromMs = readTime(from, timeZone).ms;
  return { fromMs, toMs: startOfDay(addDays(dayFrom(from), days), timeZone) };
}

/** The days a read covers, with the year: "Sat 9 Jan 2027", "Sat 9 Jan – Mon 11 Jan 2027". */
export function rangeWords(range: { fromMs: number; toMs: number }, timeZone = ownerTimeZone()): string {
  const first = dayOf(range.fromMs, timeZone);
  // The end is exclusive: a stretch ending at midnight covers through the day before.
  const endDay = dayOf(range.toMs, timeZone);
  const last = range.toMs > range.fromMs && startOfDay(endDay, timeZone) === range.toMs ? addDays(endDay, -1) : endDay;
  const year = (day: string) => day.slice(0, 4);
  if (last <= first) return `${dayWords(first)} ${year(first)}`;
  return year(first) === year(last) ? `${dayWords(first)} – ${dayWords(last)} ${year(last)}` : `${dayWords(first)} ${year(first)} – ${dayWords(last)} ${year(last)}`;
}

/** The default search window: a month back to six months ahead. */
export function searchRange(input: { from?: string; to?: string }, nowMs: number, timeZone = ownerTimeZone()): { fromMs: number; toMs: number } {
  const from = input.from ?? localStamp(nowMs - 30 * DAY_MS, timeZone);
  const to = input.to ?? localStamp(nowMs + 180 * DAY_MS, timeZone);
  return readRange(from, to, MAX_SEARCH_DAYS, timeZone);
}

/** Calendar names match by the words she'd say: any case, extra spaces ignored. */
export const sameName = (a: string, b: string) => a.trim().replace(/\s+/g, " ").toLowerCase() === b.trim().replace(/\s+/g, " ").toLowerCase();

/** Throws when she named the event and it isn't that one: nothing changes on a mix-up. */
export function checkName(expected: string | undefined, actual: string): void {
  if (expected && !sameName(expected, actual || "")) {
    throw new Error(`That event is called “${actual || "(no title)"}”, not “${expected}”. Nothing changed; look it up again.`);
  }
}
