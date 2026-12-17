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
