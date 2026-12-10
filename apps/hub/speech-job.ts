import { createHash } from "node:crypto";
import { speechCacheKey, voiceFor, type AgentRecord, type VoiceLocale } from "./agents.ts";
import type { Config } from "./config.ts";
import type { Message } from "./db.ts";
import { deliveryFor, deliveryTableName, designFor, replyMoodOf, segmentsFor } from "./delivery.ts";
import type { createSpeechCache } from "./speech-cache.ts";
import { isMostlyJapanese } from "./turn-context.ts";
import type { createVoice, StreamStart } from "./voice.ts";

type SpeechMessage = Pick<Message, "id" | "content" | "sentences" | "mood" | "mood_intensity"> & { thread_id?: string };

/** One reply's audio actually rendered (a cache miss): what a paid voice bills for. */
export type SpeechRender = {
  messageId: string;
  threadId: string | null;
  agentId: string;
  voiceId: string;
  chars: number;
  wallMs: number;
  locale: VoiceLocale;
  /** Seconds of audio rendered, in ms (null when the format doesn't say). */
  audioMs: number | null;
  /** The speech model that rendered it. */
  engine: string | null;
};

export function createSpeechJobs(deps: {
  cfg: Pick<Config, "speech">;
  voice: ReturnType<typeof createVoice>;
  speechCache: ReturnType<typeof createSpeechCache>;
  /** Told once per real render, so cost is logged where it is spent (never for a cache hit). */
  onRender?: (render: SpeechRender) => void;
}) {
  const { cfg, voice, speechCache } = deps;

  /**
   * Speech for one reply: the speaker's voice, delivered in the reply's mood
   * (pace and volume; replies from before moods use each sentence's emotion).
   * The spoken language follows the reply text, not the toggle, so an English
   * reply never goes to a Japanese voice.
   */
  function speechJob(message: SpeechMessage, agent: AgentRecord, _locale: VoiceLocale) {
    const locale: VoiceLocale = isMostlyJapanese(message.content) ? "jp" : "en";
    const profile = voiceFor(agent, locale);
    const mood = replyMoodOf(message);
    const segments = segmentsFor(agent, locale, profile, message.content, message.sentences, mood);
    const delivery = mood ? deliveryFor(mood, agent.id) : undefined;
    // Switching mood tables (NEF_MOOD_DELIVERY) must not replay audio cached for the other one.
    const shaped = delivery ? `:${deliveryTableName()}:${delivery.tempo}/${delivery.gain}/${delivery.pitch}` : "";
    return {
      profile,
      locale,
      // A changed voice description must not replay audio cached for the old one.
      key: `${speechCacheKey(message.id, profile, cfg.speech)}:${createHash("sha1").update(`${agent.design.base}|${agent.design.pitchHz}${locale === "jp" && agent.design.ja ? `|${JSON.stringify(agent.design.ja)}` : ""}`).digest("hex").slice(0, 8)}${shaped}`,
      speak: async (input: string) => {
        const result = await voice.speak(input, profile.voiceId, profile.voiceLang, profile.speed, segments, designFor(agent), delivery);
        deps.onRender?.({
          messageId: message.id,
          threadId: message.thread_id ?? null,
          agentId: agent.id,
          voiceId: result.voiceId,
          chars: result.chars,
          wallMs: result.wallMs,
          locale,
          audioMs: result.audioMs ?? null,
          engine: result.engine ?? null,
        });
        return result;
      },
      stream: (
        input: string,
        onStart: (start: StreamStart) => void,
        onChunk: (chunk: Buffer) => void,
        signal?: AbortSignal,
      ) =>
        voice.speakStream(
          input,
          profile.voiceId,
          profile.voiceLang,
          profile.speed,
          segments,
          designFor(agent),
          onStart,
          onChunk,
          delivery,
          signal,
        ),
    };
  }

  /** Start rendering a reply's audio in the background so a later play is instant. */
  function prepareSpeech(message: SpeechMessage, agent: AgentRecord, locale: VoiceLocale): void {
    const job = speechJob(message, agent, locale);
    speechCache.prepare(job.key, message.content, job.speak);
  }

  return { speechJob, prepareSpeech };
}

export type SpeechJobs = ReturnType<typeof createSpeechJobs>;
