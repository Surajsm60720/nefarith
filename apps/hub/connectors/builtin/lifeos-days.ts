import { DAY_COUNTS } from "../asked-days.ts";
import { addDays, clockWords, dayOf, dayWords, localStamp, rangeWords, startOfDay } from "./calendar-shared.ts";
import { repeatWords } from "./lifeos-intents.ts";
import type { LifeEvent } from "./lifeos-snapshot.ts";

/**
 * LifeOS's `upcoming` as days (21 Dec: "anything in LifeOS on 23rd Dec?" read a week from now, cut from the end,
 * and the 23rd's nine events never reached her): for each day of the stretch, what starts then, grouped by game,
 * with a time only for what has one; the repeating ones that fall on it; and how many windows that started
 * before it still run through it, counted by game. A busy stretch is cut from its fullest day first, and the
 * answer says exactly how many were left out.
 */

const DAY_MS = 86_400_000;
/** The most days one read covers. */
export const MAX_UPCOMING_DAYS = 14;

/** Where an event goes in a day's list: its game (or show, book…), else its kind. */
const groupOf = (event: LifeEvent) => event.subCategory ?? (event.category === "irl" ? "Plans" : event.category);

/** When it ends: its end, else the end of its day (all day), else just after it starts. */
export function endOf(event: LifeEvent, timeZone: string): number {
  if (Number.isFinite(event.endMs)) return event.endMs;
  return event.isAllDay ? startOfDay(addDays(dayOf(event.startMs, timeZone), 1), timeZone) : event.startMs + 1;
}

/** One line for an event starting that day: its title, its time when it has one, how long a window runs, its place. */
function line(event: LifeEvent, timeZone: string): string {
  const endMs = endOf(event, timeZone);
  const lastDay = dayOf(endMs - 1, timeZone);
  const parts = [event.title];
  if (!event.isAllDay) parts.push(`at ${clockWords(event.startMs, timeZone)}`);
  if (lastDay > dayOf(event.startMs, timeZone)) parts.push(`until ${dayWords(lastDay)}`);
  if (event.locations.length) parts.push(`at ${event.locations.map((place) => place.name).join(", ")}`);
  return parts.join(", ");
}

const weekdayOf = (day: string) => new Date(`${day}T12:00:00Z`).getUTCDay() + 1;
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);

/** A repeating event falls on this day (owner's clock), by its rule; an unknown rule counts while it runs. */
export function occursOn(event: LifeEvent, day: string, timeZone: string): boolean {
  const rule = event.recurrence;
  if (!rule) return false;
  const first = dayOf(event.startMs, timeZone);
  if (day < first) return false;
  if (rule.end) {
    const until = Date.parse(rule.end);
    if (Number.isFinite(until) && startOfDay(day, timeZone) > until) return false;
  }
  const interval = Math.max(1, rule.interval);
  const gap = daysBetween(first, day);
  const [year, month, date] = [Number(day.slice(0, 4)), Number(day.slice(5, 7)), Number(day.slice(8, 10))];
  const [firstYear, firstMonth, firstDate] = [Number(first.slice(0, 4)), Number(first.slice(5, 7)), Number(first.slice(8, 10))];
  let hit: boolean;
  switch (rule.frequency) {
    case "daily":
      hit = gap % interval === 0;
      break;
    case "weekly": {
      const days = rule.daysOfWeek?.length ? rule.daysOfWeek : [weekdayOf(first)];
      // Weeks counted from the Sunday of the first one.
      const week = Math.floor((gap + weekdayOf(first) - 1) / 7);
      hit = days.includes(weekdayOf(day)) && week % interval === 0;
      break;
    }
    case "monthly":
    case "everyNMonths": {
      const months = (year - firstYear) * 12 + (month - firstMonth);
      hit = date === firstDate && months % interval === 0;
      break;
    }
    default:
      hit = true;
  }
  if (!hit) return false;
  if (rule.occurrenceCount && rule.frequency === "daily") return gap / interval < rule.occurrenceCount;
  return true;
}

type Day = { day: string; count: number; starts: Record<string, string[]>; repeating?: Record<string, string[]> };

/**
 * What's on from `first` to `last` (days, inclusive, the owner's clock), from these events (already one game's,
 * when she named one), fitted under `maxChars` as JSON with two-space indents. `head` and `tail` go around it.
 */
export function daysView(
  events: readonly LifeEvent[],
  first: string,
  last: string,
  timeZone: string,
  head: Record<string, unknown>,
  tail: Record<string, unknown>,
  maxChars: number,
): Record<string, unknown> {
  const fromMs = startOfDay(first, timeZone);
  const toMs = startOfDay(addDays(last, 1), timeZone);
  const oneDay = first === last;
  const oneOffs = events.filter((event) => !event.recurrence);
  const starting = oneOffs
    .filter((event) => event.startMs >= fromMs && event.startMs < toMs)
    .sort((a, b) => a.startMs - b.startMs || Number(a.isEventWindow) - Number(b.isEventWindow) || a.title.localeCompare(b.title));
  const days: Day[] = [];
  for (let day = first; day <= last; day = addDays(day, 1)) {
    const dayStart = startOfDay(day, timeZone);
    const dayEnd = startOfDay(addDays(day, 1), timeZone);
    const starts: Record<string, string[]> = {};
    for (const event of starting) if (event.startMs >= dayStart && event.startMs < dayEnd) (starts[groupOf(event)] ??= []).push(line(event, timeZone));
    const entry: Day = { day, count: Object.values(starts).reduce((sum, list) => sum + list.length, 0), starts };
    if (oneDay) {
      const repeating: Record<string, string[]> = {};
      for (const event of events) if (occursOn(event, day, timeZone)) (repeating[groupOf(event)] ??= []).push(event.title);
      if (Object.keys(repeating).length) entry.repeating = repeating;
    }
    days.push(entry);
  }
  // Over several days, each repeating one once, with how often.
  const repeating: Record<string, string[]> = {};
  if (!oneDay) {
    for (const event of events) {
      let on = false;
      for (let day = first; day <= last && !on; day = addDays(day, 1)) on = occursOn(event, day, timeZone);
      if (on) (repeating[groupOf(event)] ??= []).push(`${event.title} (${repeatWords(event.recurrence)})`);
    }
  }
  // Windows that started before the stretch and run into it, counted by game.
  const running: Record<string, number> = {};
  for (const event of oneOffs) if (event.startMs < fromMs && endOf(event, timeZone) > fromMs) running[groupOf(event)] = (running[groupOf(event)] ?? 0) + 1;

  let leftOut = 0;
  let repeatsShort = false;
  const build = () => {
    const listed = days.filter((day) => day.count > 0);
    const quiet = days.filter((day) => day.count === 0).map((day) => dayWords(day.day));
    const shown = (day: Day) => Object.values(day.starts).reduce((sum, list) => sum + list.length, 0);
    return {
      ...head,
      days: rangeWords({ fromMs, toMs }, timeZone),
      from: localStamp(fromMs, timeZone),
      to: localStamp(toMs, timeZone),
      count: starting.length,
      byDay: listed.map((day) => ({
        day: dayWords(day.day),
        count: day.count,
        ...(shown(day) < day.count ? { notListed: day.count - shown(day) } : {}),
        starts: day.starts,
        ...(day.repeating ? { repeating: repeatsShort ? counted(day.repeating) : day.repeating } : {}),
      })),
      ...(quiet.length ? { nothingStarts: quiet } : {}),
      ...(Object.keys(repeating).length ? { repeating: repeatsShort ? counted(repeating) : repeating } : {}),
      ...(Object.keys(running).length ? { alreadyRunning: running, alreadyRunningNote: "Windows that started earlier and still run then, by game (ongoing lists them)." } : {}),
      ...(leftOut
        ? {
            leftOut,
            leftOutNote: `${leftOut} of the ${starting.length} starting then didn't fit here (each day's count has them all). Say there are more than you listed, never that there's nothing; ask about one day or one game for the rest.`,
          }
        : {}),
      listNote: starting.length
        ? "Tell them briefly, as you'd say it out loud: day by day, the main ones by game (a release, new events by name, banners as a count), then their own plans with times. Leave out repeating ones and windows already running unless they ask."
        : "Nothing new starts then; say what repeats or is still running only if it helps.",
      ...tail,
    };
  };
  const counted = (groups: Record<string, string[]>) => Object.fromEntries(Object.entries(groups).map(([game, list]) => [game, list.length]));
  const size = () => JSON.stringify(build(), null, 2).length;
  if (size() > maxChars) repeatsShort = true;
  // Cut from the fullest day first, its last game's last line, so every day keeps some.
  while (size() > maxChars) {
    const fullest = days.reduce<Day | null>((best, day) => {
      const shown = Object.values(day.starts).reduce((sum, list) => sum + list.length, 0);
      const bestShown = best ? Object.values(best.starts).reduce((sum, list) => sum + list.length, 0) : 0;
      return shown > bestShown ? day : best;
    }, null);
    if (!fullest) break;
    const games = Object.keys(fullest.starts);
    const lastGame = games.at(-1)!;
    fullest.starts[lastGame]!.pop();
    if (!fullest.starts[lastGame]!.length) delete fullest.starts[lastGame];
    leftOut += 1;
  }
  // Everything on each day (what starts, what repeats then, windows still running), for the hub's check of a "nothing"
  // (asked-days.ts `readCoverage`): on the result, never in the JSON she reads.
  const perDay: Record<string, number> = {};
  const startsPerDay: Record<string, number> = {};
  for (const entry of days) {
    const dayStart = startOfDay(entry.day, timeZone);
    const dayEnd = startOfDay(addDays(entry.day, 1), timeZone);
    startsPerDay[entry.day] = entry.count;
    perDay[entry.day] =
      oneOffs.filter((event) => event.startMs < dayEnd && endOf(event, timeZone) > dayStart).length + events.filter((event) => occursOn(event, entry.day, timeZone)).length;
  }
  const result = build();
  Object.defineProperty(result, DAY_COUNTS, { value: { perDay, startsPerDay }, enumerable: false });
  return result;
}
