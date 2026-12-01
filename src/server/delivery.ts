import type { AgentRecord, VoiceLocale, VoiceProfile } from "./agents.ts";
import { clampIntensity, isMood, type Mood, type ReplyMood } from "./mood.ts";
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

/**
 * How a whole reply is delivered: `tempo` (pace, pitch kept) and `gain`
 * (volume). Kokoro gets the tempo through each segment's speed; the Qwen clone
 * can't take a speed, so the speech server time-stretches its audio instead.
 * One mood per reply: the voice never changes mid-reply.
 */
export type SpeechDelivery = { tempo: number; gain: number };

/** Each mood at full intensity. Never louder than normal: a boost would clip. */
const MOOD_DELIVERY: Record<Mood, SpeechDelivery> = {
  neutral: { tempo: 1, gain: 1 },
  happy: { tempo: 1.05, gain: 1 },
  laughing: { tempo: 1.08, gain: 1 },
  tsundere: { tempo: 1.08, gain: 1 },
  flustered: { tempo: 1.07, gain: 0.9 },
  jealous: { tempo: 0.96, gain: 0.92 },
  angry: { tempo: 1.06, gain: 1 },
  heartbroken: { tempo: 0.88, gain: 0.78 },
  scared: { tempo: 1.1, gain: 0.88 },
  whisper: { tempo: 0.84, gain: 0.5 },
};

/**
 * Delivery for a reply's mood. Intensity scales the change, from 40% of it at
 * a flicker to all of it when strong. A whisper is always clearly a whisper.
 */
export function deliveryFor(mood: ReplyMood): SpeechDelivery {
  const full = MOOD_DELIVERY[mood.mood];
  const floor = mood.mood === "whisper" ? 0.75 : 0.4;
  const k = floor + (1 - floor) * clampIntensity(mood.intensity);
  const round = (n: number) => Math.round(n * 100) / 100;
  return { tempo: round(1 + (full.tempo - 1) * k), gain: round(1 + (full.gain - 1) * k) };
}

/** The mood stored on a reply, if it has one (replies from before moods don't). */
export function replyMoodOf(message: { mood?: string | null; mood_intensity?: number | null }): ReplyMood | null {
  return isMood(message.mood) ? { mood: message.mood, intensity: clampIntensity(message.mood_intensity ?? 0.5) } : null;
}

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
 * With a reply mood, every run takes its pace (Kokoro speed) from that mood.
 */
export function segmentsFor(
  agent: AgentRecord,
  locale: VoiceLocale,
  profile: VoiceProfile,
  content: string,
  sentencesJson?: string | null,
  mood?: ReplyMood | null,
): SpeechSegment[] {
  const tempo = mood ? deliveryFor(mood).tempo : null;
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
      speed: Math.round(profile.speed * (tempo ?? KOKORO_MOOD_SPEED[run.emotion]) * 100) / 100,
      instruct: instructFor(agent, locale, run.emotion),
    }));
}
