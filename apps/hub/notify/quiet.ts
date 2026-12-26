/** Quiet hours: "23:00" to "07:00" on the owner's clock, usually across midnight. */
export type Quiet = { on: boolean; from: string; to: string; reminders: boolean };

const minutes = (clock: string) => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));

export function clockAt(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at);
}
export function dayAt(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}

export function isQuiet(quiet: Quiet, at: Date, timeZone: string): boolean {
  if (!quiet.on || quiet.from === quiet.to) return false;
  const now = minutes(clockAt(at, timeZone));
  const from = minutes(quiet.from);
  const to = minutes(quiet.to);
  return from < to ? now >= from && now < to : now >= from || now < to;
}

/** The first minute at or after `at` that isn't quiet (stepped, so a clock change can't skip it). */
export function quietEnds(quiet: Quiet, at: Date, timeZone: string): Date {
  let ms = Math.ceil(at.getTime() / 60_000) * 60_000;
  for (let step = 0; step < 26 * 60 && isQuiet(quiet, new Date(ms), timeZone); step += 1) ms += 60_000;
  return new Date(ms);
}
