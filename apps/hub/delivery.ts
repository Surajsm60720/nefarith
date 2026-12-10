import type { AgentId, AgentRecord, JapaneseVoice, VoiceLocale, VoiceProfile } from "./agents.ts";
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
 * How a whole reply is delivered: `tempo` (pace, pitch kept), `gain` (volume)
 * and `pitch` (semitones, pace kept). Kokoro gets the tempo through each
 * segment's speed; the Qwen clone can't take a speed, so the speech server
 * time-stretches its audio instead. Pitch and gain are applied by the speech
 * server for both (services/voice/dsp.py). One mood per reply: the voice never
 * changes mid-reply.
 */
export type SpeechDelivery = { tempo: number; gain: number; pitch: number };

/** Which mood table the voice uses: `NEF_MOOD_DELIVERY=classic` brings back the first one. */
export type DeliveryTableName = "classic" | "tuned";

/**
 * Per-companion limits on a mood's pitch change, by direction. The cast sits on
 * a pitch ladder (Nef lowest, then Yuri, Amethyst, Capella, Sonora highest), and
 * shifting a voice toward her neighbour makes her sound like the neighbour
 * (voice lab: Nef at +1.5 st reads as Yuri; Amethyst at -1 st as Nef).
 */
export type DeliveryTweak = { pitchUpScale?: number; pitchDownScale?: number };

export type DeliveryTable = {
  moods: Record<Mood, SpeechDelivery>;
  agents?: Partial<Record<AgentId, DeliveryTweak>>;
};

/**
 * Each mood at full intensity. `classic` is the first table (pace and volume
 * only, never louder); `tuned` is from the voice lab (docs/voice/mood-delivery.md).
 */
export const DELIVERY_TABLES: Record<DeliveryTableName, DeliveryTable> = {
  classic: {
    moods: {
      neutral: { tempo: 1, gain: 1, pitch: 0 },
      happy: { tempo: 1.05, gain: 1, pitch: 0 },
      laughing: { tempo: 1.08, gain: 1, pitch: 0 },
      tsundere: { tempo: 1.08, gain: 1, pitch: 0 },
      flustered: { tempo: 1.07, gain: 0.9, pitch: 0 },
      jealous: { tempo: 0.96, gain: 0.92, pitch: 0 },
      angry: { tempo: 1.06, gain: 1, pitch: 0 },
      heartbroken: { tempo: 0.88, gain: 0.78, pitch: 0 },
      scared: { tempo: 1.1, gain: 0.88, pitch: 0 },
      whisper: { tempo: 0.84, gain: 0.5, pitch: 0 },
    },
  },
  tuned: {
    // Speed-ups stay clean to 1.2; slow-downs past ~0.86 start to buzz (WSOLA
    // repeats pitch periods), so slow moods lean on volume and a little pitch.
    // Qwen peaks near 0.5, so loud moods get up to +2 dB (limited, never clipped).
    // Only clearly angry or laughing is louder than normal (owner, 3 Dec, heard "shouting").
    moods: {
      neutral: { tempo: 1, gain: 1, pitch: 0 },
      happy: { tempo: 1.1, gain: 1, pitch: 0.8 },
      laughing: { tempo: 1.14, gain: 1.08, pitch: 1 },
      tsundere: { tempo: 1.12, gain: 1, pitch: 0.7 },
      flustered: { tempo: 1.14, gain: 0.86, pitch: 1 },
      jealous: { tempo: 0.9, gain: 0.85, pitch: -0.6 },
      angry: { tempo: 1.1, gain: 1.25, pitch: 0 },
      heartbroken: { tempo: 0.86, gain: 0.66, pitch: -0.8 },
      scared: { tempo: 1.16, gain: 0.8, pitch: 1.2 },
      whisper: { tempo: 0.84, gain: 0.42, pitch: -0.5 },
    },
    agents: {
      nef: { pitchUpScale: 0.3 },
      yuri: { pitchUpScale: 0.55 },
      capella: { pitchUpScale: 0.35 },
      amethyst: { pitchDownScale: 0.5 },
      sonora: { pitchUpScale: 0.5 },
    },
  },
};

/** The table named by NEF_MOOD_DELIVERY (`classic` or `tuned`, the default). */
export function deliveryTableName(env: Record<string, string | undefined> = process.env): DeliveryTableName {
  return env.NEF_MOOD_DELIVERY?.trim().toLowerCase() === "classic" ? "classic" : "tuned";
}

/** Louder than her normal voice only when clearly angry or laughing, never at a flicker of either. */
export const LOUD_FROM = 0.6;
function louderAllowed(mood: ReplyMood): boolean {
  return (mood.mood === "angry" || mood.mood === "laughing") && clampIntensity(mood.intensity) >= LOUD_FROM;
}

/**
 * Delivery for a reply's mood. Intensity scales the change, from 40% of it at
 * a flicker to all of it when strong. A whisper is always clearly a whisper.
 */
export function deliveryFor(
  mood: ReplyMood,
  agentId?: string,
  table: DeliveryTableName = deliveryTableName(),
): SpeechDelivery {
  const { moods, agents } = DELIVERY_TABLES[table];
  const full = moods[mood.mood];
  const tweak: DeliveryTweak = (agentId && agents?.[agentId as AgentId]) || {};
  const floor = mood.mood === "whisper" ? 0.75 : 0.4;
  const k = floor + (1 - floor) * clampIntensity(mood.intensity);
  const round = (n: number) => Math.round(n * 100) / 100;
  const pitchScale = full.pitch > 0 ? (tweak.pitchUpScale ?? 1) : (tweak.pitchDownScale ?? 1);
  const gain = 1 + (full.gain - 1) * k;
  return {
    tempo: round(1 + (full.tempo - 1) * k),
    gain: round(louderAllowed(mood) ? gain : Math.min(1, gain)),
    pitch: round(full.pitch * k * pitchScale),
  };
}

/** The mood stored on a reply, if it has one (replies from before moods don't). */
export function replyMoodOf(message: { mood?: string | null; mood_intensity?: number | null }): ReplyMood | null {
  return isMood(message.mood) ? { mood: message.mood, intensity: clampIntensity(message.mood_intensity ?? 0.5) } : null;
}

/** Identifies a character's voice for the speech server's reference clip, and her Japanese voice. */
export type VoiceDesignRef = { key: string; description: string; pitchHz: number; ja?: JapaneseVoice };

export function designFor(agent: AgentRecord): VoiceDesignRef {
  const ref: VoiceDesignRef = { key: agent.id, description: agent.design.base, pitchHz: agent.design.pitchHz };
  return agent.design.ja ? { ...ref, ja: agent.design.ja } : ref;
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
  const tempo = mood ? deliveryFor(mood, agent.id).tempo : null;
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
