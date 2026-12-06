/**
 * Weather's `when`: the words she passes on from the owner ("tonight", "this weekend", "Saturday
 * 6pm", "next 10 days") as a window on the place's own clock. Open-Meteo answers in the place's
 * local time ("2026-12-06T17:45"), so every date here is a "YYYY-MM-DD" on that clock and every
 * hour a "YYYY-MM-DDTHH:00"; no time zone maths is needed.
 */

export type Window =
  | { kind: "now"; label: string }
  /** Hours from `from` (inclusive) to `to` (exclusive). `single`: one hour asked for ("at 6pm"). */
  | { kind: "hours"; from: string; to: string; label: string; single?: boolean }
  | { kind: "days"; dates: string[]; label: string };

export const MAX_HOURS = 48;
export const MAX_DAYS = 16;

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const SHORT_DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const SHORT_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const pad = (value: number) => String(value).padStart(2, "0");
const utc = (date: string) => Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)));
const dateOf = (ms: number) => {
  const at = new Date(ms);
  return `${at.getUTCFullYear()}-${pad(at.getUTCMonth() + 1)}-${pad(at.getUTCDate())}`;
};

export const addDays = (date: string, days: number) => dateOf(utc(date) + days * 86_400_000);
/** 0 Sunday … 6 Saturday. */
export const weekdayOf = (date: string) => new Date(utc(date)).getUTCDay();
export const hourKey = (date: string, hour: number) => `${date}T${pad(hour)}:00`;
/** An hour key `hours` later (or earlier). */
export function addHours(key: string, hours: number): string {
  const ms = utc(key.slice(0, 10)) + Number(key.slice(11, 13)) * 3_600_000 + hours * 3_600_000;
  const at = new Date(ms);
  return `${dateOf(ms)}T${pad(at.getUTCHours())}:00`;
}

/** "2026-12-12" → "Sat 12 Dec". */
export function dayLabel(date: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return date;
  return `${SHORT_DAYS[weekdayOf(date)]} ${Number(date.slice(8, 10))} ${SHORT_MONTHS[Number(date.slice(5, 7)) - 1]}`;
}

/** A date said relative to today: "today", "tomorrow", else "Sat 12 Dec". */
export function relativeDay(date: string, today: string): string {
  if (date === today) return "today";
  if (date === addDays(today, 1)) return "tomorrow";
  return dayLabel(date);
}

const PARTS: Record<string, { from: number; to: number; name: string }> = {
  morning: { from: 6, to: 12, name: "morning" },
  lunchtime: { from: 11, to: 14, name: "lunchtime" },
  afternoon: { from: 12, to: 18, name: "afternoon" },
  evening: { from: 18, to: 22, name: "evening" },
  night: { from: 18, to: 30, name: "night" },
  overnight: { from: 22, to: 30, name: "overnight" },
};

export const WHEN_HELP =
  'now, today, tonight, tomorrow, a weekday ("saturday"), a part of a day ("tomorrow afternoon"), a time ("6pm", "saturday 07:00"), "this weekend", "this week", "next week", "next 6 hours", "next 10 days", or a date ("2026-12-12", "12 dec")';

/**
 * The window `when` names, from the place's local "now" ("2026-12-06T17:45"). `hours` or `days`
 * stand in when `when` is left out. Throws plain words for anything it can't read.
 */
export function parseWhen(raw: string | undefined, nowLocal: string, opts: { hours?: number; days?: number } = {}): Window {
  const today = nowLocal.slice(0, 10);
  const hourNow = Number(nowLocal.slice(11, 13));
  const thisHour = hourKey(today, hourNow);
  const nextHours = (count: number, label?: string): Window => {
    const hours = Math.max(1, Math.min(MAX_HOURS, count));
    return { kind: "hours", from: thisHour, to: addHours(thisHour, hours), label: label ?? `the next ${hours} hour${hours === 1 ? "" : "s"}` };
  };
  // The forecast covers today and the next 15 days: a span is cut there, so "next 16 days" isn't always "only 15".
  const lastDay = addDays(today, MAX_DAYS - 1);
  const daysFrom = (start: string, count: number, label: string): Window => {
    const room = start > lastDay ? 1 : Math.round((utc(lastDay) - utc(start)) / 86_400_000) + 1;
    return { kind: "days", dates: Array.from({ length: Math.max(1, Math.min(MAX_DAYS, count, room)) }, (_, index) => addDays(start, index)), label };
  };
  const nextDays = (count: number) => {
    const shown = Math.max(1, Math.min(MAX_DAYS - 1, count));
    return daysFrom(addDays(today, 1), shown, `the next ${shown} day${shown === 1 ? "" : "s"}`);
  };
  const restOfToday = (): Window => (24 - hourNow < 3 ? nextHours(12) : { kind: "hours", from: thisHour, to: hourKey(addDays(today, 1), 0), label: "today" });

  let text = (raw ?? "")
    .toLowerCase()
    .replace(/[?!.,;]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) {
    if (opts.hours) return nextHours(opts.hours);
    if (opts.days) return nextDays(opts.days);
    return restOfToday();
  }
  text = text.replace(/^(?:for|on|in|over|during|this coming|the)\s+/, "").replace(/^(?:for|on|in|over|during|the)\s+/, "");

  if (/^(?:now|right now|currently|at the moment|current|at present)$/.test(text)) return { kind: "now", label: "now" };

  let match = /^(?:the )?(?:next|coming|in the next|within)?\s*(\d{1,2})\s*(?:hours?|hrs?|h)$/.exec(text);
  if (match) return nextHours(Number(match[1]));
  if (/^(?:the )?(?:next|coming) (?:few|couple of) hours$/.test(text)) return nextHours(6);
  if (/^(?:the )?rest of (?:the|to)day$|^later(?: today)?$/.test(text)) return restOfToday();

  match = /^(?:the )?(?:next|coming)?\s*(\d{1,2})\s*days?$/.exec(text);
  if (match) return nextDays(Number(match[1]));
  match = /^(?:the )?(?:next|coming)?\s*(\d)\s*weeks?$|^(?:the )?(?:next|coming) (two|couple of) weeks$|^fortnight$/.exec(text);
  if (match) {
    const weeks = match[1] ? Number(match[1]) : 2;
    return daysFrom(today, weeks * 7, weeks === 1 ? "the week ahead" : `the next ${Math.min(MAX_DAYS, weeks * 7)} days`);
  }
  if (/^(?:this )?week$|^(?:the )?(?:next|coming) (?:7|seven) days$|^(?:the )?(?:week ahead|coming week|rest of the week)$/.test(text)) return daysFrom(today, 7, "the week ahead");
  if (/^next week$/.test(text)) {
    const monday = addDays(today, ((8 - weekdayOf(today)) % 7) || 7);
    return daysFrom(monday, 7, "next week");
  }
  if (/^(?:this |the )?weekend$|^next weekend$/.test(text)) {
    const day = weekdayOf(today);
    let saturday = day === 6 ? today : day === 0 ? addDays(today, -1) : addDays(today, 6 - day);
    if (text.startsWith("next")) saturday = addDays(saturday, 7);
    const dates = [saturday, addDays(saturday, 1)].filter((date) => date >= today);
    return { kind: "days", dates, label: text.startsWith("next") ? "next weekend" : "this weekend" };
  }

  match = /^(\d{4}-\d{2}-\d{2})\s*(?:to|until|till|through|–|-|\.\.)\s*(\d{4}-\d{2}-\d{2})$/.exec(text);
  if (match) {
    const [from, to] = [match[1]!, match[2]!].sort();
    const count = Math.round((utc(to!) - utc(from!)) / 86_400_000) + 1;
    return daysFrom(from!, count, `${dayLabel(from!)} to ${dayLabel(to!)}`);
  }

  // A day, a part of it and a time, in any order: "saturday evening", "tomorrow at 7am", "12 dec 18:00".
  let rest = ` ${text} `;
  const take = (pattern: RegExp): RegExpExecArray | null => {
    const found = pattern.exec(rest);
    if (found) rest = rest.replace(found[0], " ");
    return found;
  };
  let day: string | null = null;
  let part: (typeof PARTS)[string] | null = null;
  /** The asked time: 24-hour clock, minutes, and whether am/pm was said. */
  let clockTime: { hour: number; minutes: number; meridiem: boolean } | null = null;
  let saidTonight = false;

  const iso = take(/\s(\d{4}-\d{2}-\d{2})\s/);
  if (iso) day = iso[1]!;
  if (!day && take(/\s(?:the )?day after tomorrow\s/)) day = addDays(today, 2);
  if (!day && take(/\s(?:tomorrow|tmrw|tmr)\s/)) day = addDays(today, 1);
  if (!day && take(/\stoday\s/)) day = today;
  if (take(/\s(?:tonight|this evening and night)\s/)) {
    saidTonight = !day;
    day ??= today;
    part = PARTS.night!;
  }
  if (!day) {
    const named = take(/\s(next |this )?(sun|mon|tue|tues|wed|thu|thur|thurs|fri|sat)(?:day|nesday|sday|urday|rsday)?s?\s/);
    if (named) {
      const target = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"].indexOf(named[2]!.slice(0, 3));
      let ahead = (target - weekdayOf(today) + 7) % 7;
      if (named[1]?.trim() === "next" && ahead === 0) ahead = 7;
      day = addDays(today, ahead);
    }
  }
  if (!day) {
    const dayMonth = take(/\s(\d{1,2})(?:st|nd|rd|th)?(?: of)? (jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s/) ?? take(/\s(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]* (\d{1,2})(?:st|nd|rd|th)?\s/);
    if (dayMonth) {
      const [dayText, monthText] = /^\d/.test(dayMonth[1]!) ? [dayMonth[1]!, dayMonth[2]!] : [dayMonth[2]!, dayMonth[1]!];
      const month = MONTHS.indexOf(monthText.slice(0, 3)) + 1;
      let year = Number(today.slice(0, 4));
      let candidate = `${year}-${pad(month)}-${pad(Number(dayText))}`;
      if (candidate < addDays(today, -1)) candidate = `${(year += 1)}-${pad(month)}-${pad(Number(dayText))}`;
      if (dateOf(utc(candidate)) !== candidate) throw new Error(`there's no ${dayText} ${SHORT_MONTHS[month - 1]}`);
      day = candidate;
    }
  }

  const partWord = take(/\s(?:in the |this |at )?(morning|lunchtime|afternoon|evening|night|overnight)\s/);
  if (partWord) part = PARTS[partWord[1]!]!;

  const clock =
    take(/\s(?:at |around |by |about )?(\d{1,2})(?::(\d{2}))? ?(am|pm|a m|p m)\s/) ??
    take(/\s(?:at |around |by |about )?(\d{1,2}):(\d{2})\s/) ??
    take(/\s(?:at |around |by |about )(\d{1,2})\s/) ??
    take(/\s(\d{1,2})h\s/);
  if (clock) {
    let value = Number(clock[1]);
    const minutes = clock[2] ? Number(clock[2]) : 0;
    const meridiem = clock[3]?.replace(" ", "");
    if (value > 23 || minutes > 59 || (meridiem && (value < 1 || value > 12))) throw new Error(`"${clock[0].trim()}" isn't a time`);
    if (meridiem === "pm" && value < 12) value += 12;
    if (meridiem === "am" && value === 12) value = 0;
    clockTime = { hour: value, minutes, meridiem: Boolean(meridiem) };
  } else if (take(/\s(?:at )?(?:noon|midday)\s/)) clockTime = { hour: 12, minutes: 0, meridiem: true };
  else if (take(/\s(?:at )?midnight\s/)) clockTime = { hour: 24, minutes: 0, meridiem: true };

  const leftover = rest.replace(/\b(?:at|on|in|the|this|around|about|by|from|of|for|during|weather|forecast|time)\b/g, " ").trim();
  if ((!day && !part && clockTime === null) || leftover) throw new Error(`couldn't read when "${(raw ?? "").trim().slice(0, 60)}". Send ${WHEN_HELP}`);

  // "tonight" in the small hours is the night already under way, which began yesterday evening.
  const nightUnderWay = part === PARTS.night && saidTonight && hourNow < 5;
  if (clockTime !== null) {
    let date = day ?? today;
    if (nightUnderWay) date = addDays(today, -1);
    // Hours from the date's midnight; a bare "9" in the afternoon, evening or night is 21:00.
    let hours = clockTime.hour;
    const late = part && part !== PARTS.morning;
    if (late && !clockTime.meridiem && hours < 12) {
      if (part === PARTS.night || part === PARTS.overnight) hours = hours < 6 ? hours + 24 : hours + 12;
      else if (part !== PARTS.lunchtime || hours < 6) hours += 12;
    } else if ((part === PARTS.night || part === PARTS.overnight) && hours < 6) hours += 24;
    // To the nearest hour, but never over midnight into another day: "tomorrow 11:45pm" is tomorrow's 23:00.
    const rounded = hours + (clockTime.minutes >= 30 ? 1 : 0);
    const from = addHours(hourKey(date, 0), Math.floor(rounded / 24) === Math.floor(hours / 24) ? rounded : hours);
    const shifted = !day && !part && from < thisHour ? addHours(from, 24) : from;
    const atDate = shifted.slice(0, 10);
    return { kind: "hours", from: shifted, to: addHours(shifted, 1), label: `${relativeDay(atDate, today)} at ${shifted.slice(11, 16)}`, single: true };
  }
  const date = nightUnderWay ? addDays(today, -1) : (day ?? today);
  if (part) {
    let from = addHours(hourKey(date, 0), part.from);
    const to = addHours(hourKey(date, 0), part.to);
    // Today's part that's under way starts now; one that's over is still shown (what it was).
    if (from < thisHour && to > thisHour) from = thisHour;
    const label = part === PARTS.night ? (date === today || nightUnderWay ? "tonight" : `${relativeDay(date, today)} night`) : `${relativeDay(date, today) === "today" ? "this" : relativeDay(date, today)} ${part.name}`;
    return { kind: "hours", from, to, label };
  }
  if (date === today) return restOfToday();
  return { kind: "hours", from: hourKey(date, 0), to: hourKey(addDays(date, 1), 0), label: relativeDay(date, today) };
}

/** Every hour key in a window, in order. */
export function hoursIn(window: { from: string; to: string }): string[] {
  const out: string[] = [];
  for (let key = window.from; key < window.to && out.length < 400; key = addHours(key, 1)) out.push(key);
  return out;
}

export { WEEKDAYS };
