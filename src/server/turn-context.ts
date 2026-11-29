import type { Memory, NoteChunk } from "./memory-store.ts";

export const FRIENDSHIP_DAILY_CAP = 5;

export type FriendshipLevel = { name: string; min: number; line: string };

const LEVELS: FriendshipLevel[] = [
  {
    name: "guarded",
    min: 0,
    line: "You've only just started working with the owner. Your guard is up; warmth slips out rarely.",
  },
  {
    name: "warming",
    min: 10,
    line: "You've worked with the owner a fair bit. Still prickly, but small kindnesses slip out more often and you're slower to cover them.",
  },
  {
    name: "friends",
    min: 25,
    line: "You and the owner are friends now, though you'd never say it first. You tease more than you snap, and you admit — briefly — that you're glad to help.",
  },
  {
    name: "close",
    min: 50,
    line: "The owner is one of your people. The tsundere act is mostly habit now; you drop it when it matters and you're openly glad they came to you.",
  },
];

export function friendshipLevel(points: number): FriendshipLevel & { next: number | null } {
  let level = LEVELS[0]!;
  for (const candidate of LEVELS) if (points >= candidate.min) level = candidate;
  const next = LEVELS.find((candidate) => candidate.min > points)?.min ?? null;
  return { ...level, next };
}

/** Local calendar day, used for the friendship daily cap. */
export function localDay(now: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/**
 * Hub lines sent after the conversation for one turn: an arrival note, what the
 * house remembers, matching note snippets, and Capella's friendship tone.
 * Sent last so the cached prefix before it stays stable.
 */
export function turnContext(args: {
  speakerId: string;
  arrival?: string;
  memories: Memory[];
  notes: NoteChunk[];
  friendshipPoints?: number;
}): string | undefined {
  const lines: string[] = [];
  if (args.arrival) lines.push(`[context] ${args.arrival}`);
  for (const memory of args.memories) lines.push(`[memory] ${memory.content}`);
  for (const note of args.notes) lines.push(`[note ${note.path}] ${note.body.replace(/\s+/g, " ").slice(0, 700)}`);
  if (args.speakerId === "capella" && args.friendshipPoints != null) {
    const level = friendshipLevel(args.friendshipPoints);
    lines.push(`[context] Your friendship with the owner: ${level.name}. ${level.line}`);
  }
  return lines.length ? lines.join("\n") : undefined;
}
