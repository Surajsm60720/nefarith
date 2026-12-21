import { addDays, agendaInput, agendaRange, dayOf, dayWords, rangeWords, readTime, startOfDay } from "./builtin/calendar-shared.ts";

/**
 * The days the owner's message asks about, and whether her calendar and LifeOS reads cover them (21 Dec: "do i
 * have anything in LifeOS and the calender apps on 23rd Dec??" got three reads of today and "Nothing on the 23rd").
 *
 * `askedDays` reads the days a message names, in English or Japanese ("the 23rd", "23rd Dec", "tomorrow",
 * "Wednesday", 「23日」, 「明日」, 「水曜日」), on the owner's clock. `coverAskedDays` fills those days into a read
 * that doesn't cover them, before it runs. `readCoverage` says what a read covered and how many it found, and
 * `unbackedNothing` finds her "nothing on the 23rd" that no read backs (a read of that day that found none, and
 * wasn't cut short).
 */

const MONTH_NAMES = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MONTH = String.raw`(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?`;
const ORDINAL = String.raw`(\d{1,2})(?:st|nd|rd|th)?`;
const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const JA_WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];
/** The longest stretch the hub fills in: two weeks (LifeOS's most). */
const MAX_FILL_DAYS = 14;

const pad = (value: number) => String(value).padStart(2, "0");
/** "2026-12-23", or null when there's no such day (31 Feb). */
function dayFrom(year: number, month: number, day: number): string | null {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const at = new Date(Date.UTC(year, month - 1, day));
  return at.getUTCMonth() === month - 1 ? `${year}-${pad(month)}-${pad(day)}` : null;
}
const gap = (a: string, b: string) => Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000);
const weekday = (day: string) => new Date(`${day}T12:00:00Z`).getUTCDay();

/** Of the same day in last, this and next year (or month), the one nearest today; later wins a tie. */
function nearest(candidates: (string | null)[], today: string): string | null {
  let best: string | null = null;
  for (const day of candidates) {
    if (!day) continue;
    if (best === null || Math.abs(gap(day, today)) < Math.abs(gap(best, today)) || (Math.abs(gap(day, today)) === Math.abs(gap(best, today)) && day > best)) best = day;
  }
  return best;
}

function monthDay(month: number, day: number, year: number | null, today: string): string | null {
  if (year !== null) return dayFrom(year, month, day);
  const now = Number(today.slice(0, 4));
  return nearest([dayFrom(now - 1, month, day), dayFrom(now, month, day), dayFrom(now + 1, month, day)], today);
}

/** A day of the month on its own ("the 23rd", 「23日」): this month's, unless last or next month's is nearer. */
function dayOfMonth(day: number, today: string): string | null {
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  const shift = (by: number) => {
    const index = year * 12 + (month - 1) + by;
    return dayFrom(Math.floor(index / 12), (index % 12) + 1, day);
  };
  // This month's when it's still to come or under a week gone; else the nearest.
  const own = shift(0);
  if (own && gap(own, today) >= -7) return own;
  return nearest([shift(-1), own, shift(1)], today);
}

/** The next such weekday from today (today counts), `next` skipping today; `last` the one before today. */
function weekdayFrom(target: number, today: string, when: "this" | "next" | "last"): string {
  const ahead = (target - weekday(today) + 7) % 7;
  if (when === "last") return addDays(today, ahead === 0 ? -7 : ahead - 7);
  return addDays(today, when === "next" && ahead === 0 ? 7 : ahead);
}

/**
 * The days a message names, sorted, on the owner's clock (`nowMs` in `timeZone`). Only plain mentions of a day:
 * "the 2nd banner" and "4.8 release" name none. Empty when it names none.
 */
export function askedDays(text: string, nowMs: number, timeZone: string): string[] {
  const today = dayOf(nowMs, timeZone);
  const found = new Set<string>();
  const add = (day: string | null) => {
    if (day) found.add(day);
  };
  // Full-width digits read as plain ones (「２３日」).
  let rest = ` ${text.normalize("NFKC").replace(/[’‘]/g, "'")} `;
  /** Each match is taken out once read, so a later, looser pattern doesn't read it again. */
  const take = (pattern: RegExp, read: (match: RegExpExecArray) => string | null) => {
    rest = rest.replace(pattern, (...args) => {
      const match = args.slice(0, -2) as unknown as RegExpExecArray;
      add(read(match));
      return " ".repeat(String(args[0]).length);
    });
  };
  const num = (value: string | undefined) => (value === undefined ? null : Number(value));
  const monthOf = (name: string) => MONTH_NAMES.indexOf(name.slice(0, 3).toLowerCase()) + 1;

  take(/\b(\d{4})-(\d{2})-(\d{2})\b/g, (m) => dayFrom(Number(m[1]), Number(m[2]), Number(m[3])));
  // Japanese: 2026年12月23日, 12月23日, 23日 (never 3日間, 2日後), 今日, 明日, 明後日, 水曜日, 来週の水曜, 週末.
  take(/(\d{4})年\s*(\d{1,2})月\s*(\d{1,2})日/g, (m) => dayFrom(Number(m[1]), Number(m[2]), Number(m[3])));
  take(/(\d{1,2})月\s*(\d{1,2})日/g, (m) => monthDay(Number(m[1]), Number(m[2]), null, today));
  take(/(?<![\d月])(\d{1,2})日(?![間後前目分])/g, (m) => dayOfMonth(Number(m[1]), today));
  take(/明後日|あさって/g, () => addDays(today, 2));
  take(/明日|あした|あす(?![か-こ])/g, () => addDays(today, 1));
  take(/今日|きょう|本日|今夜|今晩/g, () => today);
  take(/昨日|きのう/g, () => addDays(today, -1));
  take(/(来週|今週|先週)?の?([日月火水木金土])曜(?:日)?/g, (m) => {
    const target = JA_WEEKDAYS.indexOf(m[2]!);
    if (m[1] === "先週") return weekdayFrom(target, today, "last");
    return weekdayFrom(target, today, m[1] === "来週" ? "next" : "this");
  });
  take(/週末/g, () => {
    const saturday = weekdayFrom(6, today, "this");
    add(addDays(saturday, 1));
    return weekday(today) === 0 ? null : saturday;
  });
  // English: 23rd Dec, 23 December 2026, the 23rd of Dec, Dec 23rd, December the 23rd.
  take(new RegExp(String.raw`\b${ORDINAL}\s*(?:of\s+)?${MONTH}(?:,?\s+(\d{4}))?\b`, "gi"), (m) => monthDay(monthOf(m[2]!), Number(m[1]), num(m[3]), today));
  take(new RegExp(String.raw`\b${MONTH}\s+(?:the\s+)?${ORDINAL}\b(?:,?\s+(\d{4}))?`, "gi"), (m) => monthDay(monthOf(m[1]!), Number(m[2]), num(m[3]), today));
  // "on the 23rd", "for 23rd?": an ordinal after a word for a day, not before a noun ("the 2nd banner").
  take(/\b(?:on|for|by|until|till|from|to|the)\s+(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)\b(?=\s*$|\s*[?.!,;:)]|\s+(?:and|or|too|as|in|on|at|for|please|then|there|either|yet|this|next)\b)/gi, (m) => dayOfMonth(Number(m[1]), today));
  take(/\bday\s+after\s+tomorrow\b/gi, () => addDays(today, 2));
  take(/\b(?:tomorrow|tomorow|tmrw|tmr)\b/gi, () => addDays(today, 1));
  take(/\b(?:today|tonight|this\s+(?:morning|afternoon|evening))\b/gi, () => today);
  take(/\byesterday\b/gi, () => addDays(today, -1));
  take(/\b(?:(next|this|coming|last)\s+)?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)s?\b/gi, (m) => {
    const when = m[1]?.toLowerCase();
    return weekdayFrom(WEEKDAYS.indexOf(m[2]!.toLowerCase()), today, when === "last" ? "last" : when === "next" ? "next" : "this");
  });
  take(/\b(?:this\s+|the\s+)?weekend\b/gi, () => {
    const saturday = weekdayFrom(6, today, "this");
    add(addDays(saturday, 1));
    return weekday(today) === 0 ? null : saturday;
  });
  return [...found].sort();
}

/** The asked days as one stretch, first to last (inclusive), or null when it's too long to fill in. */
function stretch(days: readonly string[]): { first: string; last: string } | null {
  if (!days.length) return null;
  const first = days[0]!;
  const last = days.at(-1)!;
  return gap(last, first) < MAX_FILL_DAYS ? { first, last } : null;
}

const CALENDARS = new Set(["googlecalendar", "applecalendar"]);
const objectOf = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? { ...(value as Record<string, unknown>) } : {});

/** A read of what's on: a calendar's agenda, LifeOS's upcoming or events. */
export function readsDays(connector: string, action: string): boolean {
  return (CALENDARS.has(connector) && action === "agenda") || (connector === "lifeos" && (action === "upcoming" || action === "events"));
}

/** A day she wrote ("2026-12-23", "2026-12-23T10:00", "tomorrow", 「23日」) as "YYYY-MM-DD", or null. */
export function dayParam(value: unknown, nowMs: number, timeZone: string): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const raw = value.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return dayFrom(Number(raw.slice(0, 4)), Number(raw.slice(5, 7)), Number(raw.slice(8, 10)));
  if (/^\d{4}-\d{2}-\d{2}T/.test(raw)) {
    try {
      return dayOf(readTime(raw, timeZone).ms, timeZone);
    } catch {
      return null;
    }
  }
  const days = askedDays(raw, nowMs, timeZone);
  return days.length === 1 ? days[0]! : null;
}

/** The days a LifeOS read covers, first to last, and whether she named them; null when it can't be told. */
function lifeosSpan(action: string, params: Record<string, unknown>, nowMs: number, timeZone: string): { first: string; last: string | null; named: boolean } | null {
  const today = dayOf(nowMs, timeZone);
  const date = params.date ?? params.day ?? params.on;
  const from = params.from ?? params.start ?? params.startDate;
  const to = params.to ?? params.end ?? params.endDate ?? params.until;
  const days = typeof params.days === "number" ? params.days : typeof params.days === "string" && /^\d+$/.test(params.days.trim()) ? Number(params.days) : null;
  const read = (value: unknown) => (value === undefined ? undefined : dayParam(value, nowMs, timeZone));
  const [dateDay, fromDay, toDay] = [read(date), read(from), read(to)];
  if (dateDay === null || fromDay === null || toDay === null) return null;
  if (action === "events") {
    // A search by word looks at every day; one with neither end reads from today on.
    if (params.query !== undefined && !dateDay && !fromDay && !toDay) return { first: "0000-01-01", last: null, named: true };
    if (dateDay) return { first: dateDay, last: dateDay, named: true };
    return { first: fromDay ?? (toDay ? "0000-01-01" : today), last: toDay ?? null, named: Boolean(fromDay || toDay) };
  }
  if (dateDay) return { first: dateDay, last: addDays(dateDay, (days ?? 1) - 1), named: true };
  if (fromDay || toDay) {
    const first = fromDay ?? today;
    return { first, last: toDay ?? addDays(first, (days ?? 7) - 1), named: true };
  }
  return { first: today, last: addDays(today, (days ?? 7) - 1), named: false };
}

/** The params a read takes for these days. */
function paramsFor(connector: string, action: string, given: Record<string, unknown>, first: string, last: string): Record<string, unknown> {
  const keep: Record<string, unknown> = {};
  for (const key of ["account", "game", "query"]) if (given[key] !== undefined) keep[key] = given[key];
  if (connector === "lifeos" && action === "events") return { ...keep, from: first, to: last };
  return first === last ? { ...keep, date: first } : { ...keep, from: first, to: last };
}

/**
 * Her read, made to cover the days their message asks about (`days`), when it doesn't: the params to run it with,
 * and a note for its result. Null when it already does, or it isn't a read of what's on. A LifeOS read she gave no
 * day reads just those days (its default week is cut to fit, from the end: 21 Dec, the 23rd was cut); one she gave
 * a stretch that misses them reads both, when that's two weeks or less, else just theirs.
 */
export function coverAskedDays(connector: string, action: string, params: unknown, days: readonly string[], nowMs: number, timeZone: string): { params: Record<string, unknown>; note: string } | null {
  if (!readsDays(connector, action)) return null;
  const asked = stretch(days);
  if (!asked) return null;
  const given = objectOf(params);
  let span: { first: string; last: string | null; named: boolean } | null = null;
  if (connector === "lifeos") span = lifeosSpan(action, given, nowMs, timeZone);
  else {
    const parsed = agendaInput.safeParse(given);
    if (!parsed.success) return null;
    try {
      const range = agendaRange(parsed.data, nowMs, timeZone);
      span = { first: dayOf(range.fromMs, timeZone), last: dayOf(range.toMs - 1, timeZone), named: Boolean(parsed.data.date || parsed.data.from || parsed.data.to) };
    } catch {
      return null;
    }
  }
  if (!span) return null;
  const covers = span.first <= asked.first && (span.last === null || span.last >= asked.last);
  // Calendars answer a whole stretch; LifeOS's week without a day is narrowed to theirs.
  if (covers && (span.named || connector !== "lifeos")) return null;
  let first = asked.first;
  let last = asked.last;
  if (span.named && span.last !== null && span.first !== "0000-01-01") {
    const wide = { first: span.first < first ? span.first : first, last: span.last > last ? span.last : last };
    if (gap(wide.last, wide.first) < MAX_FILL_DAYS) ({ first, last } = wide);
  }
  const fixed = paramsFor(connector, action, given, first, last);
  const words = rangeWords({ fromMs: startOfDay(first, timeZone), toMs: startOfDay(addDays(last, 1), timeZone) }, timeZone);
  return { params: fixed, note: `(The hub read ${words} here: the day${asked.first === asked.last ? "" : "s"} their message asks about.)` };
}

/** What a read of what's on covered (first and last day, on the owner's clock) and found. */
export type Coverage = {
  connector: string;
  first: string;
  last: string;
  /** How many it found in the whole stretch. */
  count: number;
  /** How many it found on each day, where it says. */
  perDay?: Record<string, number>;
  /** It was cut short: more than it listed, or a calendar said it may hold more. */
  cut: boolean;
};

const stampDay = (value: unknown, timeZone: string): { ms: number } | null => {
  if (typeof value !== "string") return null;
  try {
    return { ms: readTime(value, timeZone).ms };
  } catch {
    return null;
  }
};

/** What a read's result covered, or null when it doesn't say. */
export function readCoverage(connector: string, action: string, result: unknown, timeZone: string): Coverage | null {
  if (!readsDays(connector, action) || !result || typeof result !== "object") return null;
  const value = result as Record<string, unknown>;
  const from = stampDay(value.from, timeZone);
  const to = stampDay(value.to, timeZone);
  const count = typeof value.count === "number" ? value.count : null;
  if (count === null || !from) return null;
  const cut = Boolean(value.more) || Boolean(value.leftOut) || (typeof value.note === "string" && /\bcut\b/i.test(value.note));
  if (connector === "lifeos" && action === "events") {
    // Its `to` is a day, through its end; with none it runs on.
    const last = to && typeof value.to === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value.to) ? value.to : "9999-12-31";
    return { connector, first: dayOf(from.ms, timeZone), last, count, cut };
  }
  if (!to) return null;
  const first = dayOf(from.ms, timeZone);
  const last = dayOf(to.ms - 1, timeZone);
  const perDay: Record<string, number> = {};
  if (connector === "lifeos" && Array.isArray(value.byDay)) {
    // Each day it lists says how many start then; a day it doesn't list has none.
    for (let day = first; day <= last; day = addDays(day, 1)) perDay[day] = 0;
    for (const entry of value.byDay as { day?: unknown; count?: unknown }[]) {
      const day = Object.keys(perDay).find((key) => dayWords(key) === entry.day);
      if (day && typeof entry.count === "number") perDay[day] = entry.count;
    }
  } else if (Array.isArray(value.events)) {
    for (let day = first; day <= last; day = addDays(day, 1)) perDay[day] = 0;
    for (const event of value.events as { start?: unknown; end?: unknown }[]) {
      const start = stampDay(event.start, timeZone);
      const end = stampDay(event.end, timeZone);
      if (!start) continue;
      for (const day of Object.keys(perDay)) {
        const dayStart = startOfDay(day, timeZone);
        const dayEnd = startOfDay(addDays(day, 1), timeZone);
        if (start.ms < dayEnd && (end ? end.ms > dayStart : start.ms >= dayStart)) perDay[day] = (perDay[day] ?? 0) + 1;
      }
    }
  }
  return { connector, first, last, count, cut, ...(Object.keys(perDay).length ? { perDay } : {}) };
}

/**
 * "Nothing on the 23rd", "Both calendars are empty", "You've got nothing planned", 「23日は何もないよ」: a sentence that
 * says a day has nothing. Only "nothing" about what's on, never "nothing was added" (a live run, 21 Dec: that sent her
 * back to read today again).
 */
const NOTHING = new RegExp(
  [
    String.raw`\bnothing(?:'s|\s+is)?\s+(?:at\s+all\s+)?(?:on|in|for|planned|scheduled|booked|happening|going\s+on|coming\s+up|at\s+all|there|today|tomorrow|tonight|that\s+day|then|new|starts?|starting|listed|showing|special)\b`,
    String.raw`\b(?:there's|there\s+is|you\s+have|you've\s+got|you\s+got|i\s+see|i\s+found|it\s+has|it\s+shows?|lifeos\s+has|(?:it|they|both)\s+(?:has|have|show|shows))\s+nothing\b`,
    String.raw`\bno\s+(?:events?|plans?|entries|appointments?|meetings?)\b`,
    String.raw`\bnot\s+a\s+thing\b`,
    String.raw`(?:\b(?:is|are|looks?|was|were)|'s|'re)\s+(?:completely\s+|totally\s+|all\s+)?(?:empty|clear|blank)\b`,
    String.raw`\b(?:don't|do\s+not|didn't)\s+have\s+anything\b`,
    String.raw`\b(?:isn't|is\s+not|wasn't|aren't|are\s+not|weren't)\s+(?:anything|any\s+(?:events?|plans?))\b`,
    String.raw`何も(?:ない|無い|ありません|入って(?:い)?ない)|予定(?:は|も)?(?:ない|無い|ありません|なし)|イベント(?:は|も)?(?:ない|無い|ありません)|空(?:い|っぽ)`,
  ].join("|"),
  "i",
);
/** "nothing else", "nothing but…", "isn't anything wrong": not a claim that a day is empty. */
const NOT_NOTHING = /\bnothing\s+(?:else|but|except|besides|other\s+than|beyond|much|major|big|wrong|to\s+(?:worry|it|do\s+with)|new\s+(?:except|besides|but))\b|\bnothing\s+\w+\s+(?:except|but|besides)\b/i;

export function claimsNothing(sentence: string): boolean {
  const text = sentence.replace(/[’‘]/g, "'");
  return NOTHING.test(text) && !NOT_NOTHING.test(text);
}

/** The reads her sentence is about: LifeOS, the calendars, or (naming neither) any. */
function scopeOf(sentence: string): (connector: string) => boolean {
  const lifeos = /life\s*os|ライフOS/i.test(sentence);
  const calendar = /calend[ae]r|カレンダー/i.test(sentence);
  if (lifeos && !calendar) return (connector) => connector === "lifeos";
  if (calendar && !lifeos) return (connector) => CALENDARS.has(connector);
  return () => true;
}

/**
 * Her first sentence that says a day has nothing, with no read behind it: none of this reply's reads covered that
 * day, one cut short did, or one found events then. `asked` are the days their message names: a sentence that
 * names no day is about those. Null when every such sentence is backed (or there's none, or no day to judge).
 */
export function unbackedNothing(said: string, asked: readonly string[], reads: readonly Coverage[], nowMs: number, timeZone: string): { day: string; connectors: string[]; found: number | null } | null {
  const sentences = said.split(/(?<=[.!?。！？])\s*|\n+/);
  for (const sentence of sentences) {
    if (!sentence.trim() || !claimsNothing(sentence)) continue;
    const named = askedDays(sentence, nowMs, timeZone);
    const days = named.length ? named : asked;
    if (!days.length) continue;
    const inScope = scopeOf(sentence);
    for (const day of days) {
      const covering = reads.filter((read) => inScope(read.connector) && read.first <= day && read.last >= day);
      const onDay = (read: Coverage) => (read.perDay && day in read.perDay ? read.perDay[day]! : read.count);
      const found = covering.reduce((sum, read) => sum + onDay(read), 0);
      const backed = covering.length > 0 && found === 0 && covering.every((read) => !read.cut);
      if (backed) continue;
      const connectors = [...new Set(reads.filter((read) => inScope(read.connector)).map((read) => read.connector))];
      return { day, connectors, found: covering.length ? found : null };
    }
  }
  return null;
}
