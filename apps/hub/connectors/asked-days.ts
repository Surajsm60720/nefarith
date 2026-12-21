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

/**
 * A day of the month on its own ("the 23rd", 「23日」). About what's on, the next one from today (21 Dec: "the 10th" is
 * 10 Jan, review); in a clause about the past ("what did I have on the 10th"), the last one up to today.
 */
function dayOfMonth(day: number, today: string, past = false): string | null {
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  const shift = (by: number) => {
    const index = year * 12 + (month - 1) + by;
    return dayFrom(Math.floor(index / 12), (index % 12) + 1, day);
  };
  const own = shift(0);
  if (past) return own && own <= today ? own : shift(-1);
  return own && own >= today ? own : shift(1);
}

/** The next such weekday from today (today counts), `next` skipping today; `last` the one before today. */
function weekdayFrom(target: number, today: string, when: "this" | "next" | "last"): string {
  const ahead = (target - weekday(today) + 7) % 7;
  if (when === "last") return addDays(today, ahead === 0 ? -7 : ahead - 7);
  return addDays(today, when === "next" && ahead === 0 ? 7 : ahead);
}

/** Every day from `first` to `last` (at most two weeks). */
function daysFrom(first: string | null, last: string | null): string[] {
  if (!first || !last || last < first || gap(last, first) >= MAX_FILL_DAYS) return first ? [first] : [];
  const out: string[] = [];
  for (let day = first; day <= last; day = addDays(day, 1)) out.push(day);
  return out;
}

/** Monday to Sunday of the week after this one. */
function nextWeek(today: string): string[] {
  const monday = weekdayFrom(1, today, "next");
  return daysFrom(monday, addDays(monday, 6));
}

/** A clause about what was ("yesterday was rough", 「金曜日に会議があったけど」): its days aren't the question. */
const PAST = /\b(?:was|were|had|did|went|got|happened|ago)\b|だった|あった|でした|ました|かった/i;
/** A message that asks about what's on, or names plans: only then does the hub fill a day into her reads. */
const ASKS = /[?？]|\b(?:what|what's|whats|any|anything|do\s+i|have\s+i|is\s+there|are\s+there|check|show|list|tell\s+me|plans?|planned|events?|schedule|calendar|agenda|lifeos|busy|free|happening|going\s+on)\b|予定|何か|ある|カレンダー|イベント|スケジュール|教えて/i;

export function asksAboutDays(text: string): boolean {
  return ASKS.test(text);
}

/** The days one clause names. `past`: the clause is about what was, so a bare "the 10th" is the last one. */
function clauseDays(text: string, today: string, past: boolean): string[] {
  const found = new Set<string>();
  const add = (day: string | null) => {
    if (day) found.add(day);
  };
  const addAll = (days: string[]) => days.forEach(add);
  let rest = ` ${text} `;
  /** Each match is taken out once read, so a later, looser pattern doesn't read it again. */
  const take = (pattern: RegExp, read: (match: RegExpExecArray) => string | string[] | null) => {
    rest = rest.replace(pattern, (...args) => {
      const match = args.slice(0, -2) as unknown as RegExpExecArray;
      const got = read(match);
      if (Array.isArray(got)) addAll(got);
      else add(got);
      return " ".repeat(String(args[0]).length);
    });
  };
  const num = (value: string | undefined) => (value === undefined ? null : Number(value));
  const monthOf = (name: string) => MONTH_NAMES.indexOf(name.slice(0, 3).toLowerCase()) + 1;
  const RANGE = String.raw`\s*(?:-|–|~|〜|to|through|thru|till|until)\s*`;
  const BOTH = String.raw`\s*(?:,|&|and|or)\s*(?:the\s+)?`;
  /** Two days of one month, as a stretch ("23-25") or both ("23rd and 24th"). */
  const pair = (a: string | null, b: string | null, range: boolean) => (range ? daysFrom(a, b) : [a, b].filter((day): day is string => Boolean(day)));
  const isRange = (joiner: string) => !/,|&|and|or/i.test(joiner);

  take(/\b(\d{4})-(\d{2})-(\d{2})\b/g, (m) => dayFrom(Number(m[1]), Number(m[2]), Number(m[3])));
  // Japanese: 2026年12月23日, 12月23日〜25日, 23日 (never 3日間), 3日後, 今日, 明日, 明後日, 水曜日, 来週の水曜, 来週, 今週, 週末.
  take(/(\d{4})年\s*(\d{1,2})月\s*(\d{1,2})日/g, (m) => dayFrom(Number(m[1]), Number(m[2]), Number(m[3])));
  take(/(\d{1,2})月\s*(\d{1,2})日?\s*(?:-|–|~|〜|から)\s*(\d{1,2})日/g, (m) => daysFrom(monthDay(Number(m[1]), Number(m[2]), null, today), monthDay(Number(m[1]), Number(m[3]), null, today)));
  take(/(\d{1,2})月\s*(\d{1,2})日/g, (m) => monthDay(Number(m[1]), Number(m[2]), null, today));
  take(/(\d{1,2})日後/g, (m) => addDays(today, Number(m[1])));
  take(/(?<![\d月])(\d{1,2})日\s*(?:と|か|、)\s*(\d{1,2})日(?![間後前目分])/g, (m) => pair(dayOfMonth(Number(m[1]), today, past), dayOfMonth(Number(m[2]), today, past), false));
  take(/(?<![\d月])(\d{1,2})日(?![間後前目分])/g, (m) => dayOfMonth(Number(m[1]), today, past));
  take(/明後日|あさって/g, () => addDays(today, 2));
  take(/明日|あした|あす(?![か-こ])/g, () => addDays(today, 1));
  take(/今日|きょう|本日|今夜|今晩/g, () => today);
  take(/昨日|きのう/g, () => addDays(today, -1));
  take(/(来週|今週|先週)?の?([日月火水木金土])曜(?:日)?/g, (m) => {
    const target = JA_WEEKDAYS.indexOf(m[2]!);
    if (m[1] === "先週") return weekdayFrom(target, today, "last");
    return weekdayFrom(target, today, m[1] === "来週" ? "next" : "this");
  });
  take(/来週/g, () => nextWeek(today));
  take(/今週/g, () => daysFrom(today, addDays(today, 6)));
  take(/週末/g, () => {
    const saturday = weekdayFrom(6, today, "this");
    return weekday(today) === 0 ? [today] : [saturday, addDays(saturday, 1)];
  });
  // English: Dec 23-25, 23-25 Dec, 23rd and 24th Dec, Dec 23rd or 24th.
  take(new RegExp(String.raw`\b${MONTH}\s+(?:the\s+)?${ORDINAL}(${RANGE}|${BOTH})${ORDINAL}\b`, "gi"), (m) => {
    const month = monthOf(m[1]!);
    return pair(monthDay(month, Number(m[2]), null, today), monthDay(month, Number(m[4]), null, today), isRange(m[3]!));
  });
  take(new RegExp(String.raw`\b${ORDINAL}(${RANGE}|${BOTH})${ORDINAL}\s*(?:of\s+)?${MONTH}\b`, "gi"), (m) => {
    const month = monthOf(m[4]!);
    return pair(monthDay(month, Number(m[1]), null, today), monthDay(month, Number(m[3]), null, today), isRange(m[2]!));
  });
  // 23rd Dec, 23 December 2026, the 23rd of Dec, Dec 23rd, December the 23rd.
  take(new RegExp(String.raw`\b${ORDINAL}\s*(?:of\s+)?${MONTH}(?:,?\s+(\d{4}))?\b`, "gi"), (m) => monthDay(monthOf(m[2]!), Number(m[1]), num(m[3]), today));
  take(new RegExp(String.raw`\b${MONTH}\s+(?:the\s+)?${ORDINAL}\b(?:,?\s+(\d{4}))?`, "gi"), (m) => monthDay(monthOf(m[1]!), Number(m[2]), num(m[3]), today));
  // "the 23rd and 24th", "on 23rd or 24th", "the 23rd-25th".
  take(new RegExp(String.raw`\b(?:on|for|by|from|the)\s+(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)(${RANGE}|${BOTH})(\d{1,2})(?:st|nd|rd|th)\b`, "gi"), (m) =>
    pair(dayOfMonth(Number(m[1]), today, past), dayOfMonth(Number(m[3]), today, past), isRange(m[2]!)),
  );
  // "on the 23rd", "for 23rd?", "the 24th is clear": an ordinal after a word for a day, not before a noun ("the 2nd banner").
  take(
    /\b(?:on|for|by|until|till|from|to|the)\s+(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)\b(?=\s*$|\s*[?.!,;:)]|'s\b|\s+(?:and|or|too|as|in|on|at|for|please|then|there|either|yet|this|next|is|isn't|was|wasn't|looks?|seems?|has|had|have|will|won't|are|were|got|still|also|alone|itself|itself)\b)/gi,
    (m) => dayOfMonth(Number(m[1]), today, past),
  );
  take(/\bday\s+after\s+tomorrow\b/gi, () => addDays(today, 2));
  take(/\bin\s+(\d{1,2}|a|one|two|three|four|five|six|seven)\s+days?\b|\b(\d{1,2}|two|three)\s+days\s+from\s+now\b/gi, (m) => {
    const words: Record<string, number> = { a: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7 };
    const said = (m[1] ?? m[2]!).toLowerCase();
    return addDays(today, words[said] ?? Number(said));
  });
  take(/\b(?:tomorrow|tomorow|tmrw|tmr)\b/gi, () => addDays(today, 1));
  take(/\b(?:today|tonight|this\s+(?:morning|afternoon|evening))\b/gi, () => today);
  take(/\byesterday\b/gi, () => addDays(today, -1));
  // "Sundays" or "every Sunday" is a habit, not a day.
  take(/\bevery\s+(?:sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/gi, () => null);
  take(/\b(?:(next|this|coming|last)\s+)?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)(s)?\b/gi, (m) => {
    if (m[3]) return null;
    const when = m[1]?.toLowerCase();
    return weekdayFrom(WEEKDAYS.indexOf(m[2]!.toLowerCase()), today, when === "last" ? "last" : when === "next" ? "next" : "this");
  });
  take(/\bnext\s+week\b/gi, () => nextWeek(today));
  take(/\bthis\s+week\b/gi, () => daysFrom(today, addDays(today, 6)));
  take(/\b(?:this\s+|the\s+)?weekend\b/gi, () => {
    const saturday = weekdayFrom(6, today, "this");
    return weekday(today) === 0 ? [today] : [saturday, addDays(saturday, 1)];
  });
  return [...found];
}

/**
 * The days a message asks about, sorted, on the owner's clock (`nowMs` in `timeZone`). Only plain mentions of a day:
 * "the 2nd banner" and "4.8 release" name none. A clause about the past gives its days only when no other clause
 * names one ("yesterday was rough, what's on today?" asks about today). Empty when it names none.
 */
export function askedDays(text: string, nowMs: number, timeZone: string): string[] {
  const today = dayOf(nowMs, timeZone);
  // Full-width digits read as plain ones (「２３日」); a comma before a year stays inside its date.
  const flat = text.normalize("NFKC").replace(/[’‘]/g, "'");
  const clauses = flat.split(/[.!?;。！？\n]+|,(?!\s*\d{4})|、|\bbut\b|けど|でも/i);
  const now: string[] = [];
  const before: string[] = [];
  for (const clause of clauses) {
    if (!clause.trim()) continue;
    const past = PAST.test(clause);
    (past ? before : now).push(...clauseDays(clause, today, past));
  }
  return [...new Set(now.length ? now : before)].sort();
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
  // An explicit `days` is her choice of stretch; only {} (or just a game) is LifeOS's default week.
  return { first: today, last: addDays(today, (days ?? 7) - 1), named: days !== null };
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
      span = { first: dayOf(range.fromMs, timeZone), last: dayOf(range.toMs - 1, timeZone), named: Boolean(parsed.data.date || parsed.data.from || parsed.data.to || parsed.data.days) };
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
  // Her own stretch is only ever widened to take theirs in, never cut to it (review, 21 Dec: {"days": 7} became two days).
  if (span.named) {
    if (span.last === null) {
      if (connector !== "lifeos" || action !== "events") return null;
      const from = span.first < first ? span.first : first;
      const keep = paramsFor(connector, action, given, from, from);
      delete keep.to;
      return { params: keep, note: `(The hub read from ${dayWords(from)} on here, to take in the day${asked.first === asked.last ? "" : "s"} their message asks about.)` };
    }
    first = span.first < first ? span.first : first;
    last = span.last > last ? span.last : last;
    if (gap(last, first) >= MAX_FILL_DAYS) return null;
  }
  const fixed = paramsFor(connector, action, given, first, last);
  const words = rangeWords({ fromMs: startOfDay(first, timeZone), toMs: startOfDay(addDays(last, 1), timeZone) }, timeZone);
  return { params: fixed, note: `(The hub read ${words} here: the day${asked.first === asked.last ? "" : "s"} their message asks about.)` };
}

/** Where LifeOS's day view keeps its count of everything on each day: on the result, never in what she reads. */
export const DAY_COUNTS = Symbol("dayCounts");

/** What a read of what's on covered (first and last day, on the owner's clock) and found. */
export type Coverage = {
  connector: string;
  first: string;
  last: string;
  /** How many it found in the whole stretch. */
  count: number;
  /** How many it found on each day, where it says: anything on then, repeating ones and windows still running included. */
  perDay?: Record<string, number>;
  /** How many start each day (LifeOS), for "nothing new". */
  startsPerDay?: Record<string, number>;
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
  const hidden = (value as { [DAY_COUNTS]?: { perDay: Record<string, number>; startsPerDay: Record<string, number> } })[DAY_COUNTS];
  if (connector === "lifeos" && hidden) {
    // LifeOS's own count of everything on each day, beside the answer (lifeos-days.ts).
    return { connector, first, last, count: Object.values(hidden.perDay).reduce((sum, n) => sum + n, 0), cut, perDay: { ...hidden.perDay }, startsPerDay: { ...hidden.startsPerDay } };
  }
  if (connector === "lifeos" && Array.isArray(value.byDay)) {
    // Without LifeOS's own counts: what starts each day, and anything still running counts against every day.
    const starts: Record<string, number> = {};
    for (let day = first; day <= last; day = addDays(day, 1)) starts[day] = 0;
    for (const entry of value.byDay as { day?: unknown; count?: unknown }[]) {
      const day = Object.keys(starts).find((key) => dayWords(key) === entry.day);
      if (day && typeof entry.count === "number") starts[day] = entry.count;
    }
    const running = Object.values((value.alreadyRunning ?? {}) as Record<string, number>).reduce((sum, n) => sum + (typeof n === "number" ? n : 0), 0) + (value.repeating ? 1 : 0);
    return { connector, first, last, count: count + running, cut, startsPerDay: starts };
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

/** What a "nothing" leaves room for after it: "No meetings on the 23rd, just Genshin stuff." isn't one. */
const EXCEPTION_AFTER = /\b(?:just|except|but|only|besides|apart\s+from|aside\s+from|other\s+than)\b/i;
const EXCEPTION_JA = /以外|だけ|けど|ただ|でも/;
/** "Nothing new starts", "no new events": about what starts, so only what starts can contradict it. */
const NOTHING_NEW = /\bnothing\s+(?:new|starts?|starting)\b|\bno\s+new\b|新しい/i;

export function claimsNothing(sentence: string): boolean {
  const text = sentence.replace(/[’‘]/g, "'");
  const match = NOTHING.exec(text);
  if (!match || NOT_NOTHING.test(text)) return false;
  if (EXCEPTION_AFTER.test(text.slice(match.index + match[0].length)) || EXCEPTION_JA.test(text)) return false;
  return true;
}

/** The sources a sentence names: LifeOS, the calendars, both, or (naming neither) null. */
function sourcesOf(text: string): ((connector: string) => boolean) | null {
  const lifeos = /life\s*os|ライフOS/i.test(text);
  const calendar = /calend[ae]r|カレンダー/i.test(text);
  if (lifeos && !calendar) return (connector) => connector === "lifeos";
  if (calendar && !lifeos) return (connector) => CALENDARS.has(connector);
  if (lifeos && calendar) return () => true;
  return null;
}

/** A sentence's clauses, each judged on its own ("The 23rd is busy, but the 24th is empty."). */
const CLAUSE = /,\s*(?=(?:but|though|while|whereas|and|yet)\b)|;|\s(?=but\b)|、?(?:でも|けど)/i;

/**
 * Her first clause that says a day has nothing, with no read behind it: none of this reply's reads of the source it
 * names covered that day, one cut short did, or one found events then (repeating ones and windows still running
 * count, unless she said nothing *new*). A clause's days are its own, else its sentence's, else `asked` (the days
 * their message names). Null when every such clause is backed (or there's none, or no day to judge).
 */
export function unbackedNothing(said: string, asked: readonly string[], reads: readonly Coverage[], nowMs: number, timeZone: string): { day: string; connectors: string[]; found: number | null } | null {
  const sentences = said.split(/(?<=[.!?。！？])\s*|\n+/);
  for (const sentence of sentences) {
    if (!sentence.trim()) continue;
    for (const clause of sentence.split(CLAUSE)) {
      if (!clause?.trim() || !claimsNothing(clause)) continue;
      const own = askedDays(clause, nowMs, timeZone);
      const whole = own.length ? own : askedDays(sentence, nowMs, timeZone);
      const days = whole.length ? whole : asked;
      if (!days.length) continue;
      const inScope = sourcesOf(clause) ?? sourcesOf(sentence) ?? (() => true);
      const newOnly = NOTHING_NEW.test(clause);
      for (const day of days) {
        const covering = reads.filter((read) => inScope(read.connector) && read.first <= day && read.last >= day);
        const onDay = (read: Coverage) => {
          const counts = newOnly && read.startsPerDay ? read.startsPerDay : read.perDay;
          return counts && day in counts ? counts[day]! : read.count;
        };
        const found = covering.reduce((sum, read) => sum + onDay(read), 0);
        const backed = covering.length > 0 && found === 0 && covering.every((read) => !read.cut);
        if (backed) continue;
        const connectors = [...new Set(reads.filter((read) => inScope(read.connector)).map((read) => read.connector))];
        return { day, connectors, found: covering.length ? found : null };
      }
    }
  }
  return null;
}
