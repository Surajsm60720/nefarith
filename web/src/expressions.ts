import type { Mood } from "./moods.ts";

/** The sentence emotions the hub has always sent (older messages carry only these). */
export type StageEmotion = "default" | "quiet" | "bright" | "concerned";

const EMOTIONS = new Set<StageEmotion>(["default", "quiet", "bright", "concerned"]);

export function isStageEmotion(value: string): value is StageEmotion {
  return EMOTIONS.has(value as StageEmotion);
}

/**
 * Read an old sentence emotion as a mood, for messages stored before moods
 * existed and for hubs that don't send the `mood` event yet.
 */
export function moodForEmotion(emotion: string | null | undefined): { mood: Mood; intensity: number } {
  switch (emotion && isStageEmotion(emotion) ? emotion : "default") {
    case "bright":
      return { mood: "happy", intensity: 0.6 };
    case "quiet":
      return { mood: "whisper", intensity: 0.3 };
    case "concerned":
      return { mood: "heartbroken", intensity: 0.3 };
    default:
      return { mood: "neutral", intensity: 0 };
  }
}
