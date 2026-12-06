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

/** "2026-12-09" (a day), "2026-12-09T10:00" (the owner's clock), or with an offset / Z. */
const TIME_PATTERN = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?$/;
export const timeText = z
  .string()
  .trim()
  .regex(TIME_PATTERN, 'use "2026-12-09T10:00" (their clock), "2026-12-09" for a day, or add an offset like +05:30');

const text = (max: number) => z.string().trim().min(1).max(max);
const oneLineText = (max: number) => text(max).regex(/^[^\r\n]*$/, "must be one line");

export const agendaInput = z.object({ days: z.number().int().min(1).max(14).optional() }).strict();
export const searchInput = z.object({ query: oneLineText(100), from: timeText.optional(), to: timeText.optional() }).strict();
export const freeInput = z.object({ from: timeText, to: timeText }).strict();
export const addInput = z
  .object({
    title: oneLineText(200),
    start: timeText,
    end: timeText.optional(),
    allDay: z.boolean().optional(),
    calendar: oneLineText(100).optional(),
    location: oneLineText(300).optional(),
    notes: text(2000).optional(),
  })
  .strict();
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

/** Busy blocks merged, then the gaps between `from` and `to`. */
export function freeTime(busy: { startMs: number; endMs: number }[], fromMs: number, toMs: number, timeZone = ownerTimeZone()) {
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

/** Today's midnight to `days` later, on the owner's clock. */
export function agendaRange(days: number, nowMs: number, timeZone = ownerTimeZone()): { fromMs: number; toMs: number } {
  const today = dayOf(nowMs, timeZone);
  return { fromMs: startOfDay(today, timeZone), toMs: startOfDay(addDays(today, days), timeZone) };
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
