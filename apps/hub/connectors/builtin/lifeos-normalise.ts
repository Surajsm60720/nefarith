/**
 * LifeOS params as she sends them, put into the one shape the intent checks take (lifeos-intents.ts), before
 * any check runs, so a send never fails on format alone (13 Dec plan, item 3). Pure: no clock, no time zone.
 * The time zone, start of day and the ISO times LifeOS reads are settled afterwards, in lifeos-intents.ts.
 *
 * - Times: "2026-12-09 18:00", "2026-12-09T6pm", "2026-12-09 6:30 pm" → "2026-12-09T18:00".
 * - Durations: "1h", "90 min", "1:30", "2 hours 15 minutes", or minutes under `duration`/`durationMinutes`.
 * - Repeats: "weekly", "every 2 weeks", "biweekly", "every weekday", "quarterly", "yearly", day names,
 *   `daysOfWeek` with no frequency (weekly), "everyNMonths" every 1 month (monthly).
 * - Reminders: "30 minutes before", "at 9pm", {minutesBefore: 30}, {at: "21:00"}, {ifNotDoneBy: "21:00"},
 *   {daysBeforeEnd: 1, at: "20:00"}, {at: "2026-12-09T09:00"} → LifeOS's own trigger kinds.
 */

const DAY_NAMES: Record<string, number> = {
  sun: 1, sunday: 1, mon: 2, monday: 2, tue: 3, tues: 3, tuesday: 3, wed: 4, weds: 4, wednesday: 4,
  thu: 5, thur: 5, thurs: 5, thursday: 5, fri: 6, friday: 6, sat: 7, saturday: 7,
};
const WEEKDAYS = [2, 3, 4, 5, 6];
const WEEKEND = [1, 7];

/** "6pm", "6:30 pm", "18:00", "18" → "18:00"; null when it isn't a clock time. */
export function clockText(raw: string): string | null {
  const text = raw.trim().toLowerCase().replace(/\./g, "");
  const match = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm|a|p)?$/.exec(text);
  if (!match) {
    if (text === "noon" || text === "midday") return "12:00";
    if (text === "midnight") return "00:00";
    return null;
  }
  let hour = Number(match[1]);
  const minute = match[2] ? Number(match[2]) : 0;
  const half = match[3]?.[0];
  if (!match[2] && !half) {
    // A bare number is only a clock time as an hour of the day.
    if (hour > 23) return null;
  }
  if (half) {
    if (hour < 1 || hour > 12) return null;
    if (half === "p" && hour < 12) hour += 12;
    if (half === "a" && hour === 12) hour = 0;
  }
  if (hour > 23 || minute > 59) return null;
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

/** A start or end she wrote, in the form the checks read; anything it can't fix is left for them to refuse. */
export function timeTextOf(raw: unknown): unknown {
  if (typeof raw !== "string") return raw;
  const text = raw.trim();
  const match = /^(\d{4}-\d{2}-\d{2})(?:[T\s]+(.+))?$/.exec(text);
  if (!match) return text;
  const [, day, rest] = match;
  if (!rest) return day;
  // An offset or Z stays as it was ("…T18:00:00+05:30"), with the hour in two digits.
  const zoned = /^(\d{1,2}):(\d{2})(:\d{2}(?:\.\d+)?)?(z|[+-]\d{2}:\d{2})$/i.exec(rest);
  if (zoned) return `${day}T${zoned[1]!.padStart(2, "0")}:${zoned[2]}${zoned[3] ?? ""}${zoned[4]!.toUpperCase()}`;
  const seconds = /^(\d{1,2}):(\d{2}):(\d{2})$/.exec(rest);
  if (seconds) return `${day}T${seconds[1]!.padStart(2, "0")}:${seconds[2]}:${seconds[3]}`;
  const clock = clockText(rest);
  return clock ? `${day}T${clock}` : text;
}

/** Seconds in a length she wrote: "1h", "1 hour 30 minutes", "90 min", "1:30", "2.5 hours", "all day" → null. */
export function durationSecondsOf(raw: unknown, numberUnit: "seconds" | "minutes" | "hours" = "minutes"): number | undefined {
  if (typeof raw === "number" && Number.isFinite(raw) && raw >= 0) {
    return Math.round(raw * (numberUnit === "seconds" ? 1 : numberUnit === "minutes" ? 60 : 3600));
  }
  if (typeof raw !== "string") return undefined;
  const text = raw.trim().toLowerCase();
  if (!text) return undefined;
  if (/^\d+(?:\.\d+)?$/.test(text)) return durationSecondsOf(Number(text), numberUnit);
  const hm = /^(\d{1,3}):(\d{2})$/.exec(text);
  if (hm) return Number(hm[1]) * 3600 + Number(hm[2]) * 60;
  const units: [RegExp, number][] = [
    [/(\d+(?:\.\d+)?)\s*(?:d|days?)\b/, 86_400],
    [/(\d+(?:\.\d+)?)\s*(?:h|hrs?|hours?)\b/, 3600],
    [/(\d+(?:\.\d+)?)\s*(?:m|mins?|minutes?)\b/, 60],
    [/(\d+(?:\.\d+)?)\s*(?:s|secs?|seconds?)\b/, 1],
  ];
  // "1h30" means 1 hour 30 minutes.
  const compact = /^(\d+)\s*h\s*(\d{1,2})$/.exec(text);
  if (compact) return Number(compact[1]) * 3600 + Number(compact[2]) * 60;
  const said = text
    .replace(/\bhalf an hour\b/g, "30 minutes")
    .replace(/(\d+)\s+and\s+a\s+half\b/g, "$1.5")
    .replace(/\ban?\s+(hour|day|minute)s?\s+and\s+a\s+half\b/g, "1.5 $1s")
    .replace(/\ban?\b/g, "1");
  let total = 0;
  let found = false;
  for (const [pattern, size] of units) {
    const match = pattern.exec(said);
    if (match) {
      total += Number(match[1]) * size;
      found = true;
    }
  }
  return found ? Math.round(total) : undefined;
}

/** Day names or numbers → LifeOS weekday numbers (1 = Sunday … 7 = Saturday), sorted, no repeats; null when one isn't a day. */
function daysOf(raw: unknown): number[] | null {
  const items = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(/[\s,/&]+|\band\b/).filter(Boolean) : [raw];
  const out = new Set<number>();
  for (const item of items) {
    if (typeof item === "number" && Number.isInteger(item) && item >= 1 && item <= 7) out.add(item);
    else if (typeof item === "string") {
      const key = item.trim().toLowerCase().replace(/[.]$/, "");
      if (/^[1-7]$/.test(key)) out.add(Number(key));
      else if (key === "weekdays" || key === "weekday") WEEKDAYS.forEach((day) => out.add(day));
      else if (key === "weekends" || key === "weekend") WEEKEND.forEach((day) => out.add(day));
      else if (DAY_NAMES[key.replace(/s$/, "")] || DAY_NAMES[key]) out.add(DAY_NAMES[key] ?? DAY_NAMES[key.replace(/s$/, "")]!);
      else if (key) return null;
    } else return null;
  }
  return [...out].sort((a, b) => a - b);
}

type RepeatShape = { frequency?: unknown; interval?: unknown; daysOfWeek?: unknown; end?: unknown; occurrenceCount?: unknown; [key: string]: unknown };

/** "weekly", "every 2 weeks", "every monday and thursday", "quarterly", "no" → a recurrence object (or null for none). */
function repeatFromWords(raw: string): RepeatShape | null | string {
  const text = raw.trim().toLowerCase();
  if (/^(?:no(?:ne|pe)?|never|once|one[- ]?off|one[- ]?time|doesn'?t repeat|does not repeat|no repeat)$/.test(text)) return null;
  if (/^(?:daily|every\s*day|each day)$/.test(text)) return { frequency: "daily" };
  if (/^(?:weekly|every\s*week|each week)$/.test(text)) return { frequency: "weekly" };
  if (/^(?:bi-?weekly|fortnightly|every\s+(?:other|2|two)\s+weeks?)$/.test(text)) return { frequency: "weekly", interval: 2 };
  if (/^(?:monthly|every\s*month|each month)$/.test(text)) return { frequency: "monthly" };
  if (/^(?:quarterly)$/.test(text)) return { frequency: "everyNMonths", interval: 3 };
  if (/^(?:yearly|annually|every\s*year|each year)$/.test(text)) return { frequency: "everyNMonths", interval: 12 };
  if (/^(?:every\s+)?weekdays?$/.test(text)) return { frequency: "weekly", daysOfWeek: WEEKDAYS };
  if (/^(?:every\s+)?weekends?$/.test(text)) return { frequency: "weekly", daysOfWeek: WEEKEND };
  const everyN = /^every\s+(\d+|two|three|four|six)\s+(days?|weeks?|months?|years?)$/.exec(text);
  if (everyN) {
    const n = ({ two: 2, three: 3, four: 4, six: 6 } as Record<string, number>)[everyN[1]!] ?? Number(everyN[1]);
    const unit = everyN[2]!.replace(/s$/, "");
    if (unit === "day") return { frequency: "daily", interval: n };
    if (unit === "week") return { frequency: "weekly", interval: n };
    if (unit === "month") return n === 1 ? { frequency: "monthly" } : { frequency: "everyNMonths", interval: n };
    return { frequency: "everyNMonths", interval: n * 12 };
  }
  const onDays = /^(?:every|on)\s+(.+)$/.exec(text);
  if (onDays) {
    const days = daysOf(onDays[1]!);
    if (days?.length) return { frequency: "weekly", daysOfWeek: days };
  }
  return raw;
}

/** A recurrence she sent, as one object LifeOS's checks take (frequency named as LifeOS names it). */
export function recurrenceOfInput(raw: unknown): unknown {
  if (raw === undefined || raw === null) return raw;
  if (raw === false) return null;
  let value: unknown = raw;
  if (typeof value === "string") {
    value = repeatFromWords(value);
    if (typeof value === "string") return { frequency: value };
    if (value === null) return null;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const out: RepeatShape = { ...(value as RepeatShape) };
  for (const [alias, real] of [["weekdays", "daysOfWeek"], ["days", "daysOfWeek"], ["every", "interval"], ["until", "end"], ["endDate", "end"], ["count", "occurrenceCount"], ["times", "occurrenceCount"], ["repeat", "frequency"], ["freq", "frequency"]] as const) {
    if (alias in out && !(real in out)) {
      out[real] = out[alias];
      delete out[alias];
    }
  }
  if (typeof out.interval === "string" && /^\d+$/.test(out.interval.trim())) out.interval = Number(out.interval.trim());
  if (typeof out.occurrenceCount === "string" && /^\d+$/.test(out.occurrenceCount.trim())) out.occurrenceCount = Number(out.occurrenceCount.trim());
  if (typeof out.frequency === "string") {
    const words = repeatFromWords(out.frequency);
    if (words && typeof words === "object") {
      if (out.interval === undefined && words.interval !== undefined) out.interval = words.interval;
      else if (typeof out.interval === "number" && typeof words.interval === "number" && words.frequency === "everyNMonths") out.interval = out.interval * (words.interval as number);
      if (out.daysOfWeek === undefined && words.daysOfWeek !== undefined) out.daysOfWeek = words.daysOfWeek;
      out.frequency = words.frequency;
    }
  }
  if (out.daysOfWeek !== undefined && out.daysOfWeek !== null) {
    const days = daysOf(out.daysOfWeek);
    if (days) out.daysOfWeek = days;
  }
  if (out.frequency === undefined && Array.isArray(out.daysOfWeek) && out.daysOfWeek.length) out.frequency = "weekly";
  // Days of the week say it's weekly even when she called it daily ("daily on weekdays").
  if (out.frequency === "daily" && Array.isArray(out.daysOfWeek) && out.daysOfWeek.length && out.daysOfWeek.length < 7) out.frequency = "weekly";
  if (out.frequency === "everyNMonths" && (out.interval === undefined || out.interval === 1)) {
    out.frequency = "monthly";
    delete out.interval;
  }
  if (typeof out.end === "string") out.end = timeTextOf(out.end);
  return out;
}

type ReminderShape = {
  triggerKind: "fixedTime" | "relativeToStart" | "ifNotCompletedBy" | "fixedDateTime" | "relativeToEnd";
  /** A clock time ("21:00") for fixedTime, ifNotCompletedBy and relativeToEnd; a time on their clock for fixedDateTime. */
  at?: string;
  /** relativeToStart: seconds after the start (negative is before); relativeToEnd: whole days before the end, as negative seconds. */
  triggerInterval?: number;
  messageTemplate?: string;
  isActive?: boolean;
};

const TRIGGERS = ["fixedTime", "relativeToStart", "ifNotCompletedBy", "fixedDateTime", "relativeToEnd"] as const;
const TRIGGER_ALIASES: Record<string, ReminderShape["triggerKind"]> = {
  fixedtime: "fixedTime", attime: "fixedTime", daily: "fixedTime", time: "fixedTime",
  relativetostart: "relativeToStart", beforestart: "relativeToStart", before: "relativeToStart", relative: "relativeToStart", start: "relativeToStart",
  ifnotcompletedby: "ifNotCompletedBy", ifnotdoneby: "ifNotCompletedBy", ifnotdone: "ifNotCompletedBy", notdone: "ifNotCompletedBy", incomplete: "ifNotCompletedBy",
  fixeddatetime: "fixedDateTime", datetime: "fixedDateTime", once: "fixedDateTime", specific: "fixedDateTime",
  relativetoend: "relativeToEnd", beforeend: "relativeToEnd", end: "relativeToEnd",
};

/** A reminder said in words: "30 minutes before", "an hour before", "at start", "at 9pm", "at 9pm if not done", "a day before it ends at 8pm". */
function reminderFromWords(raw: string): ReminderShape | string {
  const text = raw.trim().toLowerCase();
  if (/^(?:at\s+(?:the\s+)?start|when it starts|on start)$/.test(text)) return { triggerKind: "relativeToStart", triggerInterval: 0 };
  const rel = /^(.+?)\s+(before|after)(?:\s+(?:it\s+)?(?:starts?|the start))?$/.exec(text);
  if (rel && !/\bend/.test(text)) {
    const seconds = durationSecondsOf(rel[1]!, "minutes");
    if (seconds !== undefined) return { triggerKind: "relativeToStart", triggerInterval: rel[2] === "before" ? -seconds : seconds };
  }
  const endRel = /^(?:(.+?)\s+before\s+(?:it\s+)?ends?|on\s+the\s+last\s+day|when\s+it\s+ends|at\s+the\s+end)(?:\s+at\s+(.+))?$/.exec(text);
  if (endRel) {
    const days = endRel[1] ? Math.round((durationSecondsOf(endRel[1], "minutes") ?? 0) / 86_400) : 0;
    const at = endRel[2] ? clockText(endRel[2]) : null;
    return { triggerKind: "relativeToEnd", triggerInterval: -days * 86_400, ...(at ? { at } : {}) };
  }
  const notDone = /^(?:at\s+)?(.+?)\s+if\s+(?:it'?s\s+)?not\s+(?:done|completed|finished)(?:\s+(?:yet|by\s+then))?$/.exec(text) ?? /^if\s+not\s+(?:done|completed)\s+by\s+(.+)$/.exec(text);
  if (notDone) {
    const at = clockText(notDone[1]!);
    if (at) return { triggerKind: "ifNotCompletedBy", at };
  }
  const at = /^(?:at\s+)?(.+)$/.exec(text);
  if (at) {
    const clock = clockText(at[1]!);
    if (clock) return { triggerKind: "fixedTime", at: clock };
    const when = timeTextOf(at[1]!);
    if (typeof when === "string" && /^\d{4}-\d{2}-\d{2}T/.test(when)) return { triggerKind: "fixedDateTime", at: when };
  }
  return raw;
}

/** One reminder she sent, in LifeOS's terms; left as it was when it can't be read (the checks then refuse it). */
function reminderOf(raw: unknown): unknown {
  if (typeof raw === "string") return reminderFromWords(raw);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const given = raw as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  const kindRaw = given.triggerKind ?? given.kind ?? given.type ?? given.trigger;
  if (typeof kindRaw === "string") {
    const key = kindRaw.replace(/[\s_-]+/g, "").toLowerCase();
    out.triggerKind = (TRIGGERS as readonly string[]).includes(kindRaw) ? kindRaw : TRIGGER_ALIASES[key] ?? kindRaw;
  }
  const minutesBefore = given.minutesBefore ?? given.before;
  const minutesAfter = given.minutesAfter ?? given.after;
  const offset = given.offsetMinutes ?? given.minutes;
  if (minutesBefore !== undefined) {
    const seconds = durationSecondsOf(minutesBefore, "minutes");
    if (seconds !== undefined) Object.assign(out, { triggerKind: out.triggerKind ?? "relativeToStart", triggerInterval: -seconds });
  } else if (minutesAfter !== undefined) {
    const seconds = durationSecondsOf(minutesAfter, "minutes");
    if (seconds !== undefined) Object.assign(out, { triggerKind: out.triggerKind ?? "relativeToStart", triggerInterval: seconds });
  } else if (typeof offset === "number") Object.assign(out, { triggerKind: out.triggerKind ?? "relativeToStart", triggerInterval: Math.round(offset * 60) });
  // 16 Dec, real-model run: {offsetSeconds: -1800}. Seconds before the start, however signed.
  const offsetSeconds = given.offsetSeconds ?? given.secondsFromStart;
  const secondsBefore = given.secondsBefore;
  const hoursBefore = given.hoursBefore;
  if (minutesBefore === undefined && minutesAfter === undefined && offset === undefined) {
    // A bare offset is read as before the start (16 Dec review: {offsetSeconds: 1800} came back "after the start");
    // after the start only by its own name (minutesAfter). The read-back shows it either way.
    if (typeof offsetSeconds === "number" && Number.isFinite(offsetSeconds)) Object.assign(out, { triggerKind: out.triggerKind ?? "relativeToStart", triggerInterval: -Math.round(Math.abs(offsetSeconds)) });
    else if (typeof secondsBefore === "number" && Number.isFinite(secondsBefore)) Object.assign(out, { triggerKind: out.triggerKind ?? "relativeToStart", triggerInterval: -Math.round(Math.abs(secondsBefore)) });
    else if (hoursBefore !== undefined) {
      const seconds = durationSecondsOf(hoursBefore, "hours");
      if (seconds !== undefined) Object.assign(out, { triggerKind: out.triggerKind ?? "relativeToStart", triggerInterval: -seconds });
    }
  }
  if (given.daysBeforeEnd !== undefined) {
    const days = Number(given.daysBeforeEnd);
    if (Number.isFinite(days)) Object.assign(out, { triggerKind: "relativeToEnd", triggerInterval: -Math.round(Math.abs(days)) * 86_400 });
  }
  if (typeof given.triggerInterval === "number") out.triggerInterval = given.triggerInterval;
  const notDone = given.ifNotDoneBy ?? given.ifNotCompletedBy;
  const atRaw = notDone ?? given.at ?? given.time ?? given.triggerDate ?? given.when;
  if (notDone !== undefined) out.triggerKind = "ifNotCompletedBy";
  if (typeof atRaw === "string") {
    const clock = clockText(atRaw);
    const when = clock ?? timeTextOf(atRaw);
    out.at = when;
    if (out.triggerKind === undefined) out.triggerKind = clock ? "fixedTime" : "fixedDateTime";
  }
  const message = given.messageTemplate ?? given.message ?? given.text;
  if (typeof message === "string") out.messageTemplate = message;
  if (typeof given.isActive === "boolean") out.isActive = given.isActive;
  return out;
}

/** Reminders she sent (one, a list, words, none) as a list in LifeOS's terms; [] for "none". */
export function remindersOfInput(raw: unknown): unknown {
  if (raw === undefined) return undefined;
  if (raw === null || raw === false) return [];
  if (typeof raw === "string" && /^(?:no(?:ne|pe)?|no reminders?|nothing)$/i.test(raw.trim())) return [];
  const items = Array.isArray(raw) ? raw : [raw];
  return items.map(reminderOf);
}
