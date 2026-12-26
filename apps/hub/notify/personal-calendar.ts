import { localToUtc } from "../reminders.ts";
import { occursOn } from "../connectors/builtin/lifeos-days.ts";
import type { LifeEvent } from "../connectors/builtin/lifeos-snapshot.ts";
import { FROM_SNAPSHOT } from "../connectors/builtin/lifeos.ts";
import { clockAt, dayAt } from "./quiet.ts";
import { HOUR, today } from "./personal-words.ts";
import type { NotifyDeps } from "./types.ts";

/** One thing on the owner's day. Its title stays in the hub: it tells doubles apart and calls from places. */
export type DayEvent = { title: string; place: string; startMs: number; endMs: number; allDay: boolean };
export type Day = {
  /** At least one calendar answered. */
  known: boolean;
  /** A calendar that's on didn't answer (no network yet, the Mac app not up): worth asking again. */
  down: boolean;
  events: DayEvent[];
};

type AgendaRow = { title?: unknown; start?: unknown; end?: unknown; allDay?: unknown; location?: unknown; free?: unknown };
const text = (value: unknown) => (typeof value === "string" ? value : "");

/**
 * Today across Google Calendar, Apple Calendar and LifeOS (its own plans, not its games), whichever are on.
 * The same event in two of them counts once; ones marked free or declined don't count.
 */
export async function readDay(deps: NotifyDeps): Promise<Day> {
  const { connectors } = deps.db;
  const date = today(deps);
  const timeZone = deps.timeZone();
  const [google, apple, life] = await Promise.all([
    connectors.watch("googlecalendar", "agenda", { date }),
    connectors.watch("applecalendar", "agenda", { date }),
    connectors.watch("lifeos", "events", { date, query: "irl" }),
  ]);
  const events: DayEvent[] = [];
  for (const answer of [google, apple]) {
    if (!answer.ok) continue;
    for (const row of ((answer.result as { events?: AgendaRow[] }).events ?? [])) {
      if (row.free === true) continue;
      const allDay = row.allDay === true;
      const startMs = Date.parse(text(row.start));
      const endMs = Date.parse(text(row.end));
      // One that began on an earlier day isn't something today brings.
      if (!allDay && (!Number.isFinite(startMs) || startMs < midnight(date, timeZone))) continue;
      events.push({ title: text(row.title), place: text(row.location), startMs, endMs: endMs > startMs ? endMs : startMs + HOUR, allDay });
    }
  }
  if (life.ok) {
    for (const row of (life.result as { events?: { [FROM_SNAPSHOT]?: LifeEvent }[] }).events ?? []) {
      const event = row[FROM_SNAPSHOT];
      if (!event || event.category !== "irl") continue;
      if (event.recurrence ? !occursOn(event, date, timeZone) : dayAt(new Date(event.startMs), timeZone) !== date) continue;
      const startMs = event.recurrence ? atClock(date, clockAt(new Date(event.startMs), timeZone), timeZone) : event.startMs;
      const lasts = event.endMs > event.startMs ? event.endMs - event.startMs : HOUR;
      events.push({ title: event.title, place: event.locations[0]?.name ?? "", startMs, endMs: startMs + lasts, allDay: event.isAllDay });
    }
  }
  const seen = new Set<string>();
  const single = events.filter((event) => {
    const key = `${event.title.trim().toLowerCase()}|${event.allDay ? "day" : event.startMs}`;
    return seen.has(key) ? false : Boolean(seen.add(key));
  });
  return {
    known: google.ok || apple.ok || life.ok,
    down: [google, apple, life].some((answer) => !answer.ok && answer.down),
    events: single.sort((a, b) => Number(b.allDay) - Number(a.allDay) || a.startMs - b.startMs),
  };
}

const atClock = (date: string, clock: string, timeZone: string) => {
  const at = localToUtc(`${date}T${clock}`, timeZone);
  return at.ok ? at.ms : Number.NaN;
};
const midnight = (date: string, timeZone: string) => {
  const at = atClock(date, "00:00", timeZone);
  return Number.isFinite(at) ? at : Date.parse(`${date}T00:00:00Z`);
};

const ONLINE_PLACE = /https?:|www\.|\b(?:zoom|google meet|meet\.google|(?:microsoft|ms) teams|teams meeting|webex|skype|discord|slack|facetime|whatsapp|online|virtual|remote|phone)\b/i;
const ONLINE_TITLE = /https?:|\b(?:zoom|google meet|teams|webex|skype|discord|facetime|online|virtual|remote|webinar|livestream|call|video|phone|stand-?up|sync|wfh)\b/i;

/** Does it mean going out? A real place does; with none, anything that isn't plainly online. */
export function goesOut(event: DayEvent): boolean {
  if (event.place.trim()) return !ONLINE_PLACE.test(event.place);
  return !ONLINE_TITLE.test(event.title);
}
