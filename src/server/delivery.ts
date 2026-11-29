import type { AgentRecord, VoiceLocale, VoiceProfile } from "./agents.ts";
import { isEmotion, type Emotion } from "./sentences.ts";

/** One stretch of speech with its own delivery. The local speech server joins them. */
export type SpeechSegment = {
  text: string;
  /** Kokoro rate for this stretch. */
  speed: number;
  /** Qwen3-TTS VoiceDesign instruction for this stretch. */
  instruct: string;
};

/** Kokoro can only change pace, so moods nudge the agent's base speed. */
const KOKORO_MOOD_SPEED: Record<Emotion, number> = {
  default: 1,
  quiet: 0.92,
  bright: 1.07,
  concerned: 0.95,
};

/** Identifies a character's voice for the speech server's reference clip. */
export type VoiceDesignRef = { key: string; description: string; pitchHz: number };

export function designFor(agent: AgentRecord): VoiceDesignRef {
  return { key: agent.id, description: agent.design.base, pitchHz: agent.design.pitchHz };
}

export function instructFor(agent: AgentRecord, locale: VoiceLocale, emotion: Emotion): string {
  const mood = emotion === "default" ? "" : ` ${agent.design.moods[emotion]}`;
  const language = locale === "jp" ? " Speaking natural Japanese." : "";
  return `${agent.design.base}${mood}${language}`;
}

function storedSentences(json: string | null | undefined): { text: string; emotion: Emotion }[] {
  if (!json) return [];
  try {
    const parsed: unknown = JSON.parse(json);
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((item) => {
      if (!item || typeof item !== "object") return [];
      const text = "text" in item && typeof item.text === "string" ? item.text.trim() : "";
      const raw = "emotion" in item && typeof item.emotion === "string" ? item.emotion : "default";
      return text ? [{ text, emotion: isEmotion(raw) ? raw : "default" }] : [];
    });
  } catch {
    return [];
  }
}

/**
 * Split a reply into mood runs. Consecutive sentences with the same mood stay
 * together so the voice keeps its flow; a mood change starts a new segment.
 */
export function segmentsFor(
  agent: AgentRecord,
  locale: VoiceLocale,
  profile: VoiceProfile,
  content: string,
  sentencesJson?: string | null,
): SpeechSegment[] {
  const sentences = storedSentences(sentencesJson);
  const runs = sentences.length ? sentences : [{ text: content.trim(), emotion: "default" as Emotion }];
  const merged: { text: string; emotion: Emotion }[] = [];
  for (const run of runs) {
    const last = merged.at(-1);
    if (last && last.emotion === run.emotion) last.text = `${last.text} ${run.text}`;
    else merged.push({ ...run });
  }
  return merged
    .filter((run) => run.text)
    .map((run) => ({
      text: run.text,
      speed: Math.round(profile.speed * KOKORO_MOOD_SPEED[run.emotion] * 100) / 100,
      instruct: instructFor(agent, locale, run.emotion),
    }));
}
