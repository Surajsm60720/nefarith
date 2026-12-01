import type { Emotion } from "./sentences.ts";

/**
 * How a companion feels as she answers, decided from what the owner said
 * (src/server/appraisal.ts) before she replies. Shared with the stage (face)
 * and the voice; keep the ids in step with the web client.
 */
export const MOODS = [
  "neutral",
  "happy",
  "laughing",
  "tsundere",
  "flustered",
  "jealous",
  "angry",
  "heartbroken",
  "scared",
  "whisper",
] as const;

export type Mood = (typeof MOODS)[number];

/** One mood for one reply. Intensity runs 0–1. */
export type ReplyMood = { mood: Mood; intensity: number };

export const NEUTRAL: ReplyMood = { mood: "neutral", intensity: 0.2 };

/** Ellie's signature: only she plays it as tsundere. */
const TSUNDERE_OWNER = "capella";

export function isMood(value: unknown): value is Mood {
  return typeof value === "string" && (MOODS as readonly string[]).includes(value);
}

export function clampIntensity(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return 0.5;
  return Math.round(Math.min(1, Math.max(0, n)) * 100) / 100;
}

/**
 * A mood this companion can have. Tsundere is Ellie's; anyone else feeling
 * that "pleased but won't show it" pull is flustered instead.
 */
export function moodFor(agentId: string, mood: Mood, intensity: number): ReplyMood {
  const allowed = mood === "tsundere" && agentId !== TSUNDERE_OWNER ? "flustered" : mood;
  return { mood: allowed, intensity: clampIntensity(intensity) };
}

/** The old four-way `emotion` field, kept for clients and replies from before moods. */
const LEGACY: Record<Mood, Emotion> = {
  neutral: "default",
  happy: "bright",
  laughing: "bright",
  tsundere: "bright",
  flustered: "bright",
  jealous: "concerned",
  angry: "concerned",
  heartbroken: "quiet",
  scared: "concerned",
  whisper: "quiet",
};

export function legacyEmotion(mood: Mood): Emotion {
  return LEGACY[mood];
}

function strength(intensity: number): string {
  if (intensity >= 0.75) return "strongly";
  if (intensity >= 0.45) return "clearly";
  return "a little";
}

const FEELING: Record<Mood, string> = {
  neutral: "You feel even and settled",
  happy: "You feel happy",
  laughing: "You find this funny",
  tsundere: "You're pleased and flustered, and you'd rather die than admit it",
  flustered: "You feel flustered",
  jealous: "You feel a pang of jealousy",
  angry: "You feel annoyed",
  heartbroken: "You feel hurt and sad",
  scared: "You feel scared",
  whisper: "You feel soft and close, like talking in a whisper",
};

/** Hub line for the reply prompt: "You feel flustered, strongly. Let it show in how you answer." */
export function moodLine(mood: ReplyMood): string {
  if (mood.mood === "neutral") return "[context] You feel even right now. Answer as yourself.";
  return `[context] ${FEELING[mood.mood]}, ${strength(mood.intensity)}. Let it show in how you answer, in your own way; don't name the feeling.`;
}
