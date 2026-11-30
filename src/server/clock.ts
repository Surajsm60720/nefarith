import type { Emotion } from "./sentences.ts";

export type DaySlot = "morning" | "afternoon" | "evening" | "night";

export type PresenceCue = {
  slot: DaySlot;
  emotion: Emotion;
  line: string;
  modelNote: string;
};

const CUES: Record<DaySlot, { emotion: Emotion; line: string; mood: string }> = {
  morning: {
    emotion: "quiet",
    line: "Morning. I'll keep this short.",
    mood: "",
  },
  afternoon: {
    emotion: "default",
    line: "Afternoon. I'm here.",
    mood: "",
  },
  evening: {
    emotion: "quiet",
    line: "Evening. I'll keep it light.",
    mood: "",
  },
  night: {
    emotion: "quiet",
    line: "Night. I'll stay quiet unless you ask.",
    mood: "It's late; the owner may be tired.",
  },
};

/** e.g. "29 Nov 2026, 9:40 pm". No weekday: companions over-mentioned it. */
function localTime(now: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone,
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(now);
}

export function hourInTimeZone(now: Date, timeZone: string): number {
  const hour = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour: "numeric",
    hourCycle: "h23",
  })
    .formatToParts(now)
    .find((part) => part.type === "hour")?.value;
  const value = Number(hour);
  if (!Number.isFinite(value)) return 0;
  return value === 24 ? 0 : value;
}

export function daySlot(hour: number): DaySlot {
  if (hour >= 5 && hour < 12) return "morning";
  if (hour >= 12 && hour < 17) return "afternoon";
  if (hour >= 17 && hour < 22) return "evening";
  return "night";
}

export function presenceFor(now: Date, timeZone: string): PresenceCue {
  const slot = daySlot(hourInTimeZone(now, timeZone));
  const cue = CUES[slot];
  return {
    slot,
    emotion: cue.emotion,
    line: cue.line,
    modelNote: `Local time ${localTime(now, timeZone)} (${slot}).${cue.mood ? ` ${cue.mood}` : ""} Bring the time up only if it matters to what the owner said.`,
  };
}

/** "what time is it", "what's the date", "what day is it", "今何時", "何曜日" … */
const ASKS_TIME =
  /\b(?:what(?:'s| is)?\s+(?:the\s+)?(?:time|date|day)|what\s+day\s+is|time\s+is\s+it|today'?s\s+date|which\s+day)\b|何時|何曜|何日|日付/i;

/**
 * Tag every user message with when it was sent: the part of day (the hour only
 * late at night), plus the weekday and date only
 * when a new day starts. Older messages keep the same note on every turn, so
 * the prompt prefix stays stable for caching, and the speaker can tell late
 * nights and long gaps. (A full date on every line made companions mention the
 * weekday in nearly every reply.)
 */
export function withTimeNotes<
  T extends { role: "user" | "assistant"; content: string; created_at?: string | null },
>(messages: T[], now: Date, timeZone: string): T[] {
  let lastDay = "";
  return messages.map((message) => {
    if (message.role !== "user") return { ...message };
    const sent = message.created_at ? new Date(message.created_at) : now;
    const when = Number.isNaN(sent.getTime()) ? now : sent;
    const day = new Intl.DateTimeFormat("en-GB", { timeZone, day: "numeric", month: "short", year: "numeric" }).format(when);
    // The weekday rides along with the date so nobody has to guess it ("a Saturday night" on a Monday).
    const weekday = new Intl.DateTimeFormat("en-GB", { timeZone, weekday: "short" }).format(when);
    const slot = presenceFor(when, timeZone).slot;
    // Part of day, not the clock: an exact "8:56 pm" got read out loud. Only
    // late at night does the hour itself matter (2 a.m. means sleep).
    const hour = new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", hour12: true })
      .format(when)
      .toLowerCase()
      .replace(/\s+/g, " ");
    const at = slot === "night" ? `late at night, around ${hour}` : `in the ${slot}`;
    const late = slot === "night" ? " The owner may be tired." : "";
    // A message asking the time or day carries the exact clock. It depends only
    // on that message, so its note never changes and the prompt cache holds.
    const exact = ASKS_TIME.test(message.content)
      ? ` They asked: it was ${new Intl.DateTimeFormat("en-GB", { timeZone, hour: "numeric", minute: "2-digit", hour12: true }).format(when)}, ${weekday} ${day}.`
      : "";
    const note = `sent ${at}${day !== lastDay ? `, ${weekday} ${day}` : ""}.${late}${exact}`;
    lastDay = day;
    return { ...message, content: `${message.content}\n\n[context] ${note}` };
  });
}

export function withClockNote<T extends { role: "user" | "assistant"; content: string }>(
  messages: T[],
  note: string,
): T[] {
  const copy = messages.map((message) => ({ ...message }));
  if (!note) return copy;
  for (let i = copy.length - 1; i >= 0; i -= 1) {
    const message = copy[i];
    if (message?.role === "user") {
      copy[i] = {
        ...message,
        content: `${message.content}\n\n[context] ${note}`,
      };
      break;
    }
  }
  return copy;
}
