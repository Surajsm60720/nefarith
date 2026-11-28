import type { VRMExpressionPresetName } from "@pixiv/three-vrm";

export type StageEmotion = "default" | "quiet" | "bright" | "concerned";

const EMOTIONS = new Set<StageEmotion>(["default", "quiet", "bright", "concerned"]);

export function isStageEmotion(value: string): value is StageEmotion {
  return EMOTIONS.has(value as StageEmotion);
}

/** Map hub sentence emotions onto VRM expression presets. */
export function expressionForEmotion(emotion: string): VRMExpressionPresetName | null {
  switch (isStageEmotion(emotion) ? emotion : "default") {
    case "bright":
      return "happy";
    case "quiet":
      return "relaxed";
    case "concerned":
      return "sad";
    default:
      return null;
  }
}

/** Mouth-open weight from speak amplitude (0–1). */
export function mouthWeight(amp: number): number {
  if (!Number.isFinite(amp) || amp <= 0) return 0;
  return Math.min(1, Math.max(0, amp) * 1.35);
}
