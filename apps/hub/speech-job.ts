import { createHash } from "node:crypto";
import { speechCacheKey, speechLang, type AgentRecord, type VoiceLocale } from "./agents.ts";
import type { Config } from "./config.ts";
import type { Message } from "./db.ts";
import { deliveryFor, deliveryTableName, designFor, replyMoodOf, segmentsFor } from "./delivery.ts";
import type { createSpeechCache } from "./speech-cache.ts";
import { isMostlyJapanese } from "./turn-context.ts";
import type { createVoice, StreamStart } from "./voice.ts";

/**
 * Part of every speech cache key: a new value retires every kept clip (the touch lines on disk) once, so
 * they are rendered again. "steady-1" (14 Dec 2026): every piece is seeded and pitch-checked by the voice
 * server (services/voice/steady.py), and a clip kept from before could hold a piece in the wrong pitch.
 */
export const SPEECH_RENDER_REVISION = "steady-1";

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
  /** Live renders in flight (replies, a touch the owner just made), and when the last one started. */
  let live = 0;
  let lastLiveAt = 0;
  const liveListeners = new Set<() => void>();
  async function asLive<T>(work: () => Promise<T>): Promise<T> {
    live += 1;
    lastLiveAt = Date.now();
    for (const listener of liveListeners) listener();
    try {
      return await work();
    } finally {
      live -= 1;
      lastLiveAt = Date.now();
    }
  }

  /**
   * Speech for one reply: the speaker's voice, delivered in the reply's mood
   * (pace and volume; replies from before moods use each sentence's emotion).
   * The spoken language follows the reply text, not the toggle, so an English
   * reply never goes to a Japanese voice.
   */
  function speechJob(
    message: SpeechMessage,
    agent: AgentRecord,
    _locale: VoiceLocale,
    /**
     * `background`: a render ahead of need (touch lines while idle). It doesn't count as live speech,
     * and `signal` stops it when a reply needs the voice.
     */
    options: { background?: boolean; signal?: AbortSignal } = {},
  ) {
    const locale: VoiceLocale = isMostlyJapanese(message.content) ? "jp" : "en";
    const lang = speechLang(locale);
    const mood = replyMoodOf(message);
    const segments = segmentsFor(agent, locale, message.content, message.sentences);
    const delivery = mood ? deliveryFor(mood, agent.id) : undefined;
    // Switching mood tables (NEF_MOOD_DELIVERY) must not replay audio cached for the other one.
    const shaped = delivery ? `:${deliveryTableName()}:${delivery.tempo}/${delivery.gain}/${delivery.pitch}` : "";
    // A changed voice description must not replay audio cached for the old one.
    const voiceHash = createHash("sha1")
      .update(locale === "jp" ? JSON.stringify(agent.design.ja) : `${agent.design.base}|${agent.design.pitchHz}`)
      .digest("hex")
      .slice(0, 8);
    // Kept clips (touch lines, on disk) are keyed by their words too: an edited or reordered line never replays
    // the old audio. NEF_VOICE_REVISION (any tag) retires every kept clip, e.g. after a voice reference is remade;
    // SPEECH_RENDER_REVISION does the same when the voice server's rendering changes.
    const textHash = createHash("sha1")
      .update(
        `${message.content}\u0000${message.sentences ?? ""}\u0000${process.env.NEF_VOICE_REVISION?.trim() ?? ""}\u0000${SPEECH_RENDER_REVISION}`,
      )
      .digest("hex")
      .slice(0, 10);
    return {
      locale,
      key: `${speechCacheKey(message.id, locale, cfg.speech)}:${voiceHash}:${textHash}${shaped}`,
      speak: async (input: string) => {
        const render = () => voice.speak(input, lang, segments, designFor(agent), delivery, options.signal);
        const result = await (options.background ? render() : asLive(render));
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
        asLive(() =>
          voice.speakStream(
            input,
            lang,
            segments,
            designFor(agent),
            onStart,
            onChunk,
            delivery,
            signal,
          ),
        ),
    };
  }

  /** Start rendering a reply's audio in the background so a later play is instant. */
  function prepareSpeech(message: SpeechMessage, agent: AgentRecord, locale: VoiceLocale): void {
    const job = speechJob(message, agent, locale);
    speechCache.prepare(job.key, message.content, job.speak);
  }

  return {
    speechJob,
    prepareSpeech,
    /** Other voice-server work the owner is waiting on (hearing them): counted as live, so background renders give way. */
    live: asLive,
    /** True when no live render is running and none has for `quietMs`. */
    liveIdle(quietMs: number, now = Date.now()): boolean {
      return live === 0 && now - lastLiveAt >= quietMs;
    },
    /** Called whenever a live render starts (a background render then gives way). Returns an unsubscribe. */
    onLive(listener: () => void): () => void {
      liveListeners.add(listener);
      return () => liveListeners.delete(listener);
    },
  };
}

export type SpeechJobs = ReturnType<typeof createSpeechJobs>;
