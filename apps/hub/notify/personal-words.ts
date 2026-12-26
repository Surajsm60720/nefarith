import { createHash } from "node:crypto";
import type { NotifyDeps, Notice } from "./types.ts";
import { clockAt, dayAt } from "./quiet.ts";

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

const NUMBERS = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
export const numberWord = (n: number) => NUMBERS[n] ?? String(n);
export const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** "16:00" as she'd say it: "four", "half past four", "noon", "4:20". */
export function sayClock(clock: string): string {
  const hour = Number(clock.slice(0, 2));
  const minute = Number(clock.slice(3, 5));
  const name = (h: number) => numberWord(h % 12 || 12);
  if (minute === 0) return hour === 0 ? "midnight" : hour === 12 ? "noon" : name(hour);
  if (minute === 15) return `quarter past ${name(hour)}`;
  if (minute === 30) return `half past ${name(hour)}`;
  if (minute === 45) return `quarter to ${name(hour + 1)}`;
  return `${hour % 12 || 12}:${String(minute).padStart(2, "0")}`;
}

/** With its part of the day, where the hour alone could be either: "seven in the evening". */
export function sayClockFully(clock: string): string {
  const hour = Number(clock.slice(0, 2));
  const said = sayClock(clock);
  if (said === "noon" || said === "midnight") return said;
  return `${said} ${hour < 12 ? "in the morning" : hour < 17 ? "in the afternoon" : hour < 21 ? "in the evening" : "at night"}`;
}

/** Text from outside on one plain line: no control, invisible or direction characters, capped. */
export function plainText(text: string, max: number): string {
  const line = text.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, " ").replace(/\s+/g, " ").trim();
  const letters = [...line];
  return letters.length > max ? `${letters.slice(0, max - 1).join("").trimEnd()}…` : line;
}

/** A short id for something named by its words: safe as an ntfy sequence id. */
export const idFor = (...parts: (string | number)[]) => createHash("sha256").update(parts.join("\u0000")).digest("hex").slice(0, 16);

export const clockNow = (deps: Pick<NotifyDeps, "now" | "timeZone">) => clockAt(deps.now(), deps.timeZone());
export const today = (deps: Pick<NotifyDeps, "now" | "timeZone">) => dayAt(deps.now(), deps.timeZone());

const EXPIRIES = "expiries";

/** Posts something that's only worth hearing until `until`: past it, one still held or failed goes unsaid. */
export async function postUntil(deps: NotifyDeps, notice: Notice, until: number): Promise<void> {
  if (!deps.center.wants(notice.kind)) return;
  deps.db.notify.set(EXPIRIES, { ...deps.db.notify.get<Record<string, number>>(EXPIRIES), [notice.key]: until });
  await deps.center.post(notice);
}

/** Settles what `postUntil` posted and is over by now. */
export async function expire(deps: NotifyDeps): Promise<void> {
  const now = deps.now().getTime();
  const over = Object.entries(deps.db.notify.get<Record<string, number>>(EXPIRIES) ?? {}).filter(([, until]) => until <= now);
  for (const [key] of over) await deps.center.settle(key);
  if (!over.length) return;
  // Read again: something may have been posted while those settled.
  const left = { ...deps.db.notify.get<Record<string, number>>(EXPIRIES) };
  for (const [key, until] of over) if (left[key] === until) delete left[key];
  deps.db.notify.set(EXPIRIES, left);
}
