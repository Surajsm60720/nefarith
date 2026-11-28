import type { Emotion } from "./sentences.ts";

export type DaySlot = "morning" | "afternoon" | "evening" | "night";

export type PresenceCue = {
  slot: DaySlot;
  emotion: Emotion;
  line: string;
  modelNote: string;
};

const CUES: Record<DaySlot, Omit<PresenceCue, "slot">> = {
  morning: {
    emotion: "quiet",
    line: "Morning. I'll keep this short.",
    modelNote:
      "Local morning on this Mac. Keep the reply short unless the owner asks for depth. Do not mention this clock.",
  },
  afternoon: {
    emotion: "default",
    line: "Afternoon. I'm here.",
    modelNote:
      "Local afternoon on this Mac. Answer plainly. Do not mention this clock.",
  },
  evening: {
    emotion: "quiet",
    line: "Evening. I'll keep it light.",
    modelNote:
      "Local evening on this Mac. Keep it light unless the owner asks for depth. Do not mention this clock.",
  },
  night: {
    emotion: "quiet",
    line: "Night. I'll stay quiet unless you ask.",
    modelNote:
      "Local night on this Mac. Stay quiet unless the owner asks for more. Do not mention this clock.",
  },
};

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
  return { slot, ...CUES[slot] };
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
