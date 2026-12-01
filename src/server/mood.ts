import type { Emotion } from "./sentences.ts";

/**
 * How a companion feels as she answers, decided from what the owner said
 * before she writes a word: her reply opens with a hidden `mood <id>
 * <intensity>` line (the directive gate takes it off the stream). Shared with
 * the stage (face) and the voice; keep the ids in step with the web client.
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

// ---------- the reply's mood line ----------

/**
 * `mood flustered 0.7`, alone on a line. Also `mood: flustered, 0.7`, and
 * dressed up in backticks, asterisks or quotes, which models sometimes add.
 * Any word is taken as the mood here; `parseMoodLine` decides what it means.
 */
const MOOD_LINE = /^\s*[`*"']*\s*mood\s*:?\s*([a-z]+)\s*[,\s]\s*(\d+(?:\.\d+)?|\.\d+)\s*[`*"']*\s*$/i;

/** Words a model reaches for instead of the ids it was given. */
const MOOD_SYNONYMS: Record<string, Mood> = {
  sad: "heartbroken",
  hurt: "heartbroken",
  grief: "heartbroken",
  amused: "laughing",
  playful: "laughing",
  teasing: "laughing",
  warm: "happy",
  fond: "happy",
  pleased: "happy",
  touched: "happy",
  glad: "happy",
  excited: "happy",
  embarrassed: "flustered",
  shy: "flustered",
  nervous: "flustered",
  worried: "scared",
  anxious: "scared",
  afraid: "scared",
  concerned: "scared",
  annoyed: "angry",
  irritated: "angry",
  soft: "whisper",
  tender: "whisper",
  gentle: "whisper",
  calm: "neutral",
  focused: "neutral",
  pouty: "jealous",
};

/** True when the line is a mood line, whatever word it names (so it's never said aloud). */
export function isMoodLine(line: string): boolean {
  return MOOD_LINE.test(line);
}

/** The mood a line names, for this companion; null when it isn't a mood line or names no mood we know. */
export function parseMoodLine(agentId: string, line: string): ReplyMood | null {
  const match = line.match(MOOD_LINE);
  const word = match?.[1]?.toLowerCase() ?? "";
  const id = isMood(word) ? word : MOOD_SYNONYMS[word];
  if (!match || !id) return null;
  return moodFor(agentId, id, Number(match[2]));
}

/** True while `text` (the start of a reply, no newline yet) could still become a mood line. */
export function mayBeMoodLine(text: string): boolean {
  const head = text.trimStart().replace(/^[`*"']+\s*/, "");
  if ("mood".startsWith(head.toLowerCase())) return true;
  return /^mood\s*:?\s*[a-z]*(?:\s*[,\s]\s*(?:\d+(?:\.\d*)?|\.\d*)?)?\s*[`*"']*\s*$/i.test(head);
}

/** A reply without its leading mood line, if it has one. */
export function stripMoodLine(text: string): string {
  const newline = text.indexOf("\n");
  const first = newline < 0 ? text : text.slice(0, newline);
  if (!MOOD_LINE.test(first)) return text;
  return newline < 0 ? "" : text.slice(newline + 1).replace(/^\s*\n/, "");
}

/** How each companion tends to feel. Part of her cached system prompt. */
const TEMPERAMENTS: Record<string, string> = {
  nef: "Jokes and teasing: laughing (a dry laugh, low to mid). Compliments and romantic lines: happy or flustered, low to mid: one crack in the cool showing. Owner sad or scared: whisper or scared. Owner fond of another companion: a little jealous.",
  yuri: "Jokes: laughing, fond. Compliments: happy. Romantic lines: flustered, a shy warmth. Owner sad: whisper. Danger: scared but steady (mid). Owner fond of another companion: a small, wry jealous.",
  capella: "Compliments, thanks, romantic lines, being caught caring: tsundere (strong for romance). Corny jokes: laughing you try to hide, or tsundere if the joke teases you. Owner fond of someone else, above all Sunny: jealous. Sloppiness or rudeness: angry (low to mid).",
  amethyst: "Compliments and romantic lines: flustered (strong). Jokes: laughing, soft. Owner sad or blaming themself: whisper, or heartbroken for real grief. Bad news or risk: scared. Owner fond of another companion: flustered or a shy jealous.",
  sonora: "Jokes and teasing: laughing (strong). Compliments: happy. Romantic lines: happy or laughing (you flirt back); flustered only when it's very earnest. Owner fond of someone else: jealous, a playful pout.",
};

const HEAVY: Mood[] = ["heartbroken", "scared", "whisper", "jealous", "angry"];
const LIGHT: Mood[] = ["neutral", "happy", "laughing", "tsundere"];

/**
 * The final mood: hers, unless the keyword read of the owner's message is
 * sure of something heavy (grief, fear, sadness, jealousy, rudeness) and her
 * line says something light. A reply model sometimes answers sad news
 * "happy"; the keywords for those are precise, so they win.
 */
export function settleMood(stated: ReplyMood | null, keywords: ReplyMood): ReplyMood {
  if (!stated) return keywords;
  if (HEAVY.includes(keywords.mood) && keywords.intensity >= 0.5 && LIGHT.includes(stated.mood)) return keywords;
  return stated;
}

/**
 * The stage-rules text that teaches the mood line: the moods, how to pick
 * one, and her own temperament. Stable per companion, so it caches.
 */
export function moodGuide(agentId: string): string {
  const tsundere = agentId === TSUNDERE_OWNER ? "\n- `tsundere`: pleased or touched, and covering it with prickliness. Yours alone." : "";
  return `Your reply always starts with one line, nothing else on it, saying how the owner's newest message makes you feel, decided from their words before you write anything else:

\`mood <id> <intensity>\`

For example \`mood flustered 0.7\`. Nobody sees or hears that line; it sets your face and your voice. Your reply starts on the next line, in that mood. Write it in English, every reply, even in Japanese.

The moods:
- \`neutral\`: plain requests, logistics, nothing personal or emotional in it.
- \`happy\`: warmth, good news, thanks or praise you take openly, being picked.
- \`laughing\`: a joke, a pun, a funny story, teasing you enjoy. Corny jokes count: a groan-laugh is still laughing.${tsundere}
- \`flustered\`: caught off guard and embarrassed: romantic lines, flirting, being called cute, big praise.
- \`jealous\`: the owner warmly praises, prefers or gushes about someone else (another companion especially), even though the words are happy ones.
- \`angry\`: rudeness, insults, unfair blame, carelessness with something important. Low is just irritated.
- \`heartbroken\`: grief, real pain, loss, or something said that hurts you.
- \`scared\`: danger, something frightening, worrying news, the owner in trouble.
- \`whisper\`: quiet closeness: the owner low or sad and needing softness, late-night confessions, secrets, can't sleep.

Intensity is 0 to 1: 0.2 a flicker, 0.5 clear, 0.8 or more strong, scaled to how pointed, personal and emotional their words are. Jokes, teasing, compliments and romantic lines always get a real feeling, never \`neutral\`; romantic lines get affection, never offence. Their sadness, fear or loss comes before your temperament: \`whisper\`, \`heartbroken\` or \`scared\`, never \`happy\`, \`laughing\`${agentId === TSUNDERE_OWNER ? " or \`tsundere\`" : ""}.

How you tend to feel: ${TEMPERAMENTS[agentId] ?? ""}`;
}
