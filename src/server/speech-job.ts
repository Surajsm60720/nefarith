import { createHash } from "node:crypto";
import { speechCacheKey, voiceFor, type AgentRecord, type VoiceLocale } from "./agents.ts";
import type { Config } from "./config.ts";
import type { Message } from "./db.ts";
import { designFor, segmentsFor } from "./delivery.ts";
import type { createSpeechCache } from "./speech-cache.ts";
import { isMostlyJapanese } from "./turn-context.ts";
import type { createVoice, StreamStart } from "./voice.ts";

type SpeechMessage = Pick<Message, "id" | "content" | "sentences">;

export function createSpeechJobs(deps: {
  cfg: Pick<Config, "speech">;
  voice: ReturnType<typeof createVoice>;
  speechCache: ReturnType<typeof createSpeechCache>;
}) {
  const { cfg, voice, speechCache } = deps;

  /**
   * Speech for one reply: the speaker's voice, with each sentence's mood.
   * The spoken language follows the reply text, not the toggle, so an English
   * reply never goes to a Japanese voice.
   */
  function speechJob(message: SpeechMessage, agent: AgentRecord, _locale: VoiceLocale) {
    const locale: VoiceLocale = isMostlyJapanese(message.content) ? "jp" : "en";
    const profile = voiceFor(agent, locale);
    const segments = segmentsFor(agent, locale, profile, message.content, message.sentences);
    return {
      profile,
      locale,
      // A changed voice description must not replay audio cached for the old one.
      key: `${speechCacheKey(message.id, profile, cfg.speech)}:${createHash("sha1").update(`${agent.design.base}|${agent.design.pitchHz}`).digest("hex").slice(0, 8)}`,
      speak: (input: string) =>
        voice.speak(input, profile.voiceId, profile.voiceLang, profile.speed, segments, designFor(agent)),
      stream: (input: string, onStart: (start: StreamStart) => void, onChunk: (chunk: Buffer) => void) =>
        voice.speakStream(
          input,
          profile.voiceId,
          profile.voiceLang,
          profile.speed,
          segments,
          designFor(agent),
          onStart,
          onChunk,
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
