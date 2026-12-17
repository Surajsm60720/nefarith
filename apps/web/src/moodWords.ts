import { useSyncExternalStore } from "react";
import { onStageMood, stageMoodFor } from "./stageMood.ts";

/**
 * Her mood in words, as the iPhone's chat header and name chip say it (apps/ios/src/companions.ts
 * `moodInfo`; docs/apps/DESIGN-SYSTEM.md › Moods). `caption` is the word's colour on the night sky.
 */
export type MoodWord = { en: string; caption: string };

const WORDS: Record<string, MoodWord> = {
  neutral: { en: "Calm", caption: "#C9C4D6" },
  happy: { en: "Happy", caption: "#FFE08A" },
  laughing: { en: "Laughing", caption: "#FFE08A" },
  tsundere: { en: "Sulking a little", caption: "#F0B0BC" },
  flustered: { en: "Flustered", caption: "#FFC4D3" },
  jealous: { en: "A bit jealous", caption: "#C8CEDB" },
  angry: { en: "Cross", caption: "#C8CEDB" },
  heartbroken: { en: "Hurt", caption: "#C8CEDB" },
  scared: { en: "Worried", caption: "#C8CEDB" },
  whisper: { en: "Whispering", caption: "#CFC2F2" },
};

export function moodWord(mood: string | null | undefined): MoodWord | null {
  return mood ? (WORDS[mood] ?? null) : null;
}

/** Her mood now (the stage's: the newest reply's, or the one a turn just sent), as words. Re-renders when it changes. */
export function useMoodWord(agentId: string | null | undefined): MoodWord | null {
  const mood = useSyncExternalStore(onStageMood, () => (agentId ? (stageMoodFor(agentId)?.mood ?? null) : null));
  return moodWord(mood);
}

/**
 * Her chat's colours, as the iPhone's (apps/ios/src/companions.ts `CHAT_THEMES`): the sky behind
 * This chat in dark mode, her bubble, the words on it and the English under Japanese, and her colour
 * for the saved cards.
 */
export type ChatTheme = { sky: [string, string, string]; bubble: string; ink: string; glossInk: string; accent: string };

const THEMES: Record<string, ChatTheme> = {
  nef: { sky: ["#12302F", "#0F1D22", "#13121A"], bubble: "#DCF2EF", ink: "#0E2423", glossInk: "#3F5E5B", accent: "#6FC7C1" },
  yuri: { sky: ["#2C2342", "#1C1729", "#141120"], bubble: "#EEE8FB", ink: "#221A3A", glossInk: "#5B4F73", accent: "#B9A6E3" },
  capella: { sky: ["#4A1622", "#2E1018", "#24101C"], bubble: "#FCE3E8", ink: "#3A1020", glossInk: "#6B4A52", accent: "#F0899B" },
  amethyst: { sky: ["#272050", "#1A1636", "#13111F"], bubble: "#E7E3FC", ink: "#1E1840", glossInk: "#554C7E", accent: "#9C8CF0" },
  sonora: { sky: ["#5A2C12", "#3B1C10", "#3A1626"], bubble: "#FFF0C4", ink: "#2A1A10", glossInk: "#6E5322", accent: "#FFC163" },
};

export function chatTheme(agentId: string | null | undefined): ChatTheme {
  return THEMES[agentId ?? ""] ?? THEMES.nef!;
}

const FAMILY: Record<string, "happy" | "flustered" | "hurt" | "whisper" | "calm"> = {
  happy: "happy",
  laughing: "happy",
  tsundere: "flustered",
  flustered: "flustered",
  jealous: "hurt",
  angry: "hurt",
  heartbroken: "hurt",
  scared: "hurt",
  whisper: "whisper",
};

/** Her bubble shifts a little with her mood (the iPhone's `moodBubble`). */
export function moodBubble(theme: ChatTheme, mood: string | null | undefined): string {
  switch (FAMILY[mood ?? ""]) {
    case "flustered":
      return "#FFE1EA";
    case "hurt":
      return "#E3E6EE";
    case "whisper":
      return "#EEE8FB";
    default:
      return theme.bubble;
  }
}

/**
 * Where a mood word goes above her lines, as on the iPhone: when her mood word changes from her last
 * reply's (per companion, so a table reads right), and before her first reply unless she's calm.
 * Returns the message ids to put a word above, with the word.
 */
export function moodTurns(lines: { id: string; role: string; agent_id?: string | null; mood?: string | null }[]): Map<string, MoodWord> {
  const turns = new Map<string, MoodWord>();
  const last = new Map<string, string>();
  for (const line of lines) {
    if (line.role !== "assistant" || !line.mood) continue;
    const word = moodWord(line.mood);
    if (!word) continue;
    const who = line.agent_id ?? "";
    const before = last.get(who);
    if (before === undefined ? word.en !== "Calm" : before !== word.en) turns.set(line.id, word);
    last.set(who, word.en);
  }
  return turns;
}
