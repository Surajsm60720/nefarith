import { clockAt } from "./quiet.ts";
import { readDay, goesOut, type Day, type DayEvent } from "./personal-calendar.ts";
import { capital, clockNow, HOUR, MINUTE, numberWord, postUntil, sayClock, today } from "./personal-words.ts";
import type { Kind, NotifyDeps, Source } from "./types.ts";

const HOMELAB: readonly Kind[] = ["service", "monitor", "alert", "disk", "mac"];
/** Trouble older than this is known by now: the morning doesn't repeat it. */
const TROUBLE_FRESH_MS = 3 * 24 * HOUR;
const OVERNIGHT_MS = 12 * HOUR;
/** Just woken, the network may not be up: calendars and weather get this long to answer. */
const PATIENCE_MS = 5 * MINUTE;
const WEATHER_A_DAY = 2;

type Forecast = { summary?: { rain?: { umbrella?: string; firstLikely?: string; firstPossible?: string }; snowCm?: number; temperature?: { highC?: number | null } }; hours?: Record<string, string> };

/** The morning summary, and rain on the way out. Neither puts an event's title in the pushed text. */
export function dayNotices(deps: NotifyDeps, beforeSummary: () => Promise<void>) {
  const { db, center, now } = deps;
  const forecast = (params: Record<string, unknown>) => db.connectors.watch("weather", "forecast", params);

  function eventWords(day: Day): { text: string; any: boolean } {
    if (!day.known) return { text: "", any: false };
    const at = now().getTime();
    const left = day.events.filter((event) => event.allDay || event.endMs > at);
    if (!left.length) return { text: day.events.length || day.down ? "" : "Nothing in the calendar today.", any: false };
    const first = left.find((event) => !event.allDay && event.startMs >= at);
    const clock = first ? clockAt(new Date(first.startMs), deps.timeZone()) : "";
    const when = clock ? `${sayClock(clock)}${Number(clock.slice(0, 2)) >= 18 ? " in the evening" : ""}` : "";
    const count = `${capital(numberWord(left.length))} thing${left.length === 1 ? "" : "s"} today`;
    return { text: `${count}${when ? (left.length === 1 ? `, at ${when}` : `, first at ${when}`) : ""}.`, any: true };
  }

  /** `matters`: worth a notice even with nothing else to say. */
  function weatherWords(answer: Forecast): { text: string; matters: boolean } {
    const { rain, snowCm, temperature } = answer.summary ?? {};
    const hourNow = clockNow(deps).slice(0, 2);
    const from = (time: string | undefined) => (time && /^\d{2}:\d{2}$/.test(time) ? (time.slice(0, 2) <= hourNow ? "now" : sayClock(time)) : null);
    if ((snowCm ?? 0) >= 1) return { text: "Snow today.", matters: true };
    if (rain?.umbrella === "yes") {
      const storm = Object.values(answer.hours ?? {}).some((line) => /thunder/.test(line) && chanceOf(line) >= 50);
      const start = from(rain.firstLikely);
      return { text: `${storm ? "Storms" : "Rain"} ${start === "now" ? "from now on" : start ? `from ${start}` : "later"}.`, matters: true };
    }
    if (rain?.umbrella === "maybe") {
      const start = from(rain.firstPossible);
      return { text: start && start !== "now" ? `Maybe some rain around ${start}.` : "Maybe some rain.", matters: false };
    }
    const high = temperature?.highC;
    return { text: rain ? (typeof high === "number" ? `Dry, up to ${high} degrees.` : "Dry all day.") : "", matters: false };
  }

  /** What's wrong at home now, in the words it was told with, or that something was and isn't anymore. */
  function homelabWords(): { text: string; keys: Set<string> } {
    const at = now().getTime();
    const rows = db.notify.since(new Date(at - TROUBLE_FRESH_MS).toISOString()).filter((row) => HOMELAB.includes(row.kind) && center.wants(row.kind) && !row.key.includes(":after:"));
    const wrong = rows.filter((row) => !row.settled);
    const keys = new Set(wrong.map((row) => row.key));
    if (wrong.length) {
      const more = wrong.length - 2;
      return { text: `Still not right at home: ${wrong.slice(0, 2).map((row) => row.text).join(" ")}${more > 0 ? ` And ${numberWord(more)} more.` : ""}`, keys };
    }
    const fixed = rows.filter((row) => Date.parse(row.created_at) >= at - OVERNIGHT_MS).length;
    return { text: fixed ? `${fixed === 1 ? "Something" : "A few things"} at home went wrong overnight, but it's all fine again.` : "", keys };
  }

  let waitingSince: number | null = null;
  async function summary() {
    const day = today(deps);
    const at = clockNow(deps);
    const { summaryAt } = db.notify.config();
    // Asleep at that time: a morning one is still worth hearing before noon, a later one for an hour.
    const last = summaryAt < "12:00" ? "12:00" : `${String(Math.min(23, Number(summaryAt.slice(0, 2)) + 1)).padStart(2, "0")}:${summaryAt < "23:00" ? summaryAt.slice(3) : "59"}`;
    if (db.notify.get<string>("summary-day") === day || at < summaryAt || at >= last) {
      waitingSince = null;
      return;
    }
    waitingSince ??= now().getTime();
    const [events, weather] = await Promise.all([readDay(deps), forecast({ when: "today" })]);
    if ((!center.lookIsFresh() || events.down || (!weather.ok && weather.down)) && now().getTime() - waitingSince < PATIENCE_MS) return;
    waitingSince = null;
    await beforeSummary();
    db.notify.set("summary-day", day);
    const sky = weather.ok ? weatherWords(weather.result as Forecast) : { text: "", matters: false };
    const home = homelabWords();
    const rows = center.takeSummary().filter((row) => row.kind !== "summary" && !home.keys.has(row.key));
    const plans = eventWords(events);
    if (!home.text && !rows.length && !sky.matters && !plans.any) return;
    const more = rows.length - 5;
    const parts = [plans.text, sky.text, home.text, ...rows.slice(0, 5).map((row) => row.text), more > 0 ? `${capital(numberWord(more))} more in the app.` : ""].filter(Boolean);
    // Still undelivered hours later, it's yesterday's news.
    await postUntil(deps, { kind: "summary", key: `summary:${day}`, agent: "nef", text: parts.join(" "), open: "notifications" }, now().getTime() + 6 * HOUR);
  }

  async function weather() {
    const day = today(deps);
    const saved = db.notify.get<{ day: string; count: number; until: number }>("weather-day");
    const told = saved?.day === day ? saved : { day, count: 0, until: 0 };
    if (told.count >= WEATHER_A_DAY) return;
    const at = now().getTime();
    const soon = (await readDay(deps)).events.filter(
      (event) => !event.allDay && event.startMs - at >= 45 * MINUTE && event.startMs - at <= 2 * HOUR && event.startMs >= told.until && goesOut(event),
    );
    if (!soon.length) return;
    const answer = await forecast({ hours: 12, fields: ["rain", "snow"] });
    if (!answer.ok) return;
    const hours = hoursAhead(answer.result as Forecast, at, clockNow(deps));
    for (const event of soon) {
      const text = wetWords(event, hours, (ms) => clockAt(new Date(ms), deps.timeZone()));
      if (!text) continue;
      db.notify.set("weather-day", { day, count: told.count + 1, until: event.endMs });
      await postUntil(deps, { kind: "weather", key: `weather:${event.startMs}`, agent: "sonora", text }, event.startMs);
      return;
    }
  }

  return [
    { id: "summary", everyMs: 30_000, kinds: ["summary"], run: summary },
    { id: "weather", everyMs: 10 * MINUTE, kinds: ["weather"], run: weather },
  ] satisfies Source[];
}

type Hour = { startMs: number; line: string };
const chanceOf = (line: string) => Number(/\brain (\d+)%/.exec(line)?.[1] ?? 0);

/** The forecast's rows as moments. Empty when the place keeps another clock than the owner's. */
export function hoursAhead(forecast: Forecast, nowMs: number, clock: string): Hour[] {
  const rows = Object.entries(forecast.hours ?? {});
  const first = /^(\d{2}):00$/.exec(rows[0]?.[0] ?? "")?.[1];
  if (first === undefined) return [];
  // A forecast kept from just before the hour turned starts one hour back.
  const behind = (Number(clock.slice(0, 2)) - Number(first) + 24) % 24;
  if (behind > 1) return [];
  const hourStart = Math.floor(nowMs / MINUTE) * MINUTE - Number(clock.slice(3, 5)) * MINUTE;
  return rows.map(([, line], index) => ({ startMs: hourStart + (index - behind) * HOUR, line }));
}

type Wet = "storm" | "snow" | "pour" | "rain";
function wet(line: string): Wet | null {
  const chance = chanceOf(line);
  const mm = Number(/([\d.]+) mm\b/.exec(line)?.[1] ?? 0);
  if (/thunder/.test(line) && chance >= 40) return "storm";
  if (chance < 50) return null;
  if (/\bsnow\b/.test(line)) return "snow";
  if (mm >= 4 || /heavy (?:rain|showers)/.test(line)) return "pour";
  return mm >= 0.3 || chance >= 70 ? "rain" : null;
}

/** What to say about the hour before an event and the event itself, or null when it stays dry. */
function wetWords(event: DayEvent, hours: Hour[], clock: (ms: number) => string): string | null {
  const from = event.startMs - HOUR;
  const to = Math.min(event.endMs, event.startMs + 6 * HOUR);
  const hit = hours.map((hour) => ({ ...hour, kind: wet(hour.line) })).find((hour) => hour.kind && hour.startMs + HOUR > from && hour.startMs < to);
  if (!hit) return null;
  const advice = hit.kind === "storm" ? "Take an umbrella and give yourself extra time." : hit.kind === "snow" ? "Wrap up warm." : "Take an umbrella.";
  if (hit.startMs <= event.startMs) {
    const doing = { storm: "There'll be a storm", snow: "It'll be snowing", pour: "It'll be pouring", rain: "It'll be raining" }[hit.kind!];
    return `${doing} when you head out at ${sayClock(clock(event.startMs))}. ${advice}`;
  }
  const doing = { storm: "There's a storm due", snow: "Snow's due", pour: "Heavy rain's due", rain: "Rain's due" }[hit.kind!];
  return `${doing} around ${sayClock(clock(hit.startMs))}, while you're out. ${advice}`;
}
