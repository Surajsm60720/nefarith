import type { Config } from "./config.ts";
import { voiceAuthHeaders } from "./voice-auth.ts";
import type { SpeechDelivery, SpeechSegment, VoiceDesignRef } from "./delivery.ts";

const TEXT_LIMIT = 4096;

export type VoiceHealth = {
  ok: boolean;
  detail: string;
};

export type SpeechResult = {
  audio: Buffer;
  contentType: string;
  wallMs: number;
  voiceId: string;
  chars: number;
  /** Length of the audio in ms, when the format says (WAV); null for MP3. */
  audioMs?: number | null;
  /** The speech model that rendered it ("qwen3-tts", "irodori", an ElevenLabs model id). */
  engine?: string;
};

/** Format details of a streamed clip, known once its first audio arrives. */
export type StreamStart = { contentType: string; sampleRate: number | null };

export type StreamResult = { wallMs: number; voiceId: string; chars: number; audioMs?: number | null; engine?: string };

/** The speech model behind the voice server's `x-speech-engine` header. */
export function engineName(used: string | null, asked: string): string {
  const engine = used || asked;
  return engine === "qwen" ? "qwen3-tts" : engine;
}

/** A WAV's length in ms from its header (`fmt ` byte rate, `data` size). Null when it isn't one. */
function wavDurationMs(audio: Buffer): number | null {
  if (audio.length < 44 || audio.toString("ascii", 0, 4) !== "RIFF" || audio.toString("ascii", 8, 12) !== "WAVE") return null;
  let byteRate = 0;
  let offset = 12;
  while (offset + 8 <= audio.length) {
    const id = audio.toString("ascii", offset, offset + 4);
    const size = audio.readUInt32LE(offset + 4);
    if (id === "fmt " && offset + 16 <= audio.length) byteRate = audio.readUInt32LE(offset + 16);
    if (id === "data") {
      // A streamed WAV can say 0 or 0xFFFFFFFF here: take what's actually there.
      const bytes = size && size !== 0xffffffff ? Math.min(size, audio.length - offset - 8) : audio.length - offset - 8;
      return byteRate ? Math.round((bytes / byteRate) * 1000) : null;
    }
    offset += 8 + size + (size % 2);
  }
  return null;
}

/** 16-bit mono PCM: bytes to ms at the stream's sample rate. */
function pcmDurationMs(bytes: number, sampleRate: number): number {
  return Math.round((bytes / 2 / sampleRate) * 1000);
}

type SpeechError = {
  status: number;
  message: string;
};

function mapNetworkError(error: unknown): SpeechError {
  const code =
    error && typeof error === "object" && "cause" in error
      ? (error.cause as { code?: string } | undefined)?.code
      : error && typeof error === "object" && "code" in error
        ? (error as { code?: string }).code
        : undefined;
  const message = error instanceof Error ? error.message : String(error);
  if (
    code === "ECONNREFUSED" ||
    code === "ENOTFOUND" ||
    /ECONNREFUSED|fetch failed/i.test(message)
  ) {
    return {
      status: 503,
      message: "ElevenLabs unreachable",
    };
  }
  return { status: 502, message: `ElevenLabs unreachable: ${message}` };
}

/** Raised when the caller aborted: the owner interrupted, so this isn't a voice failure. */
export const SPEECH_STOPPED: SpeechError = { status: 499, message: "Speech was stopped" };

function stopped(): Error {
  return Object.assign(new Error(SPEECH_STOPPED.message), { speech: SPEECH_STOPPED });
}

/** The request's own timeout, plus the caller's stop signal when there is one. */
function requestSignal(timeoutMs: number, signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([timeout, signal]) : timeout;
}

function voiceServerUnreachable(error: unknown): SpeechError {
  const message = error instanceof Error ? error.message : String(error);
  if (/ECONNREFUSED|fetch failed|timed out|TimeoutError/i.test(message)) {
    // Also what a hub set up without voices sees: it still chats, in text.
    return { status: 503, message: "Voice server isn't running (services/voice/serve.py), so replies are text only" };
  }
  return { status: 502, message: `Voice server unreachable: ${message}` };
}

/** What the voice server reports at /health (services/voice/serve.py). */
type ServerHealth = { ok?: boolean; qwen?: string; irodori?: string };

/** The speech server's answer, read for its error message. */
async function serverError(res: Response): Promise<SpeechError> {
  const detail = await res.text().catch(() => "");
  let message = `Voice server error (${res.status})`;
  try {
    const json = JSON.parse(detail) as { error?: string | { message?: string }; detail?: string };
    if (typeof json.error === "string") message = json.error;
    else if (json.error && typeof json.error === "object" && json.error.message) message = json.error.message;
    else if (json.detail) message = json.detail;
  } catch {
    if (detail.trim()) message = detail.trim().slice(0, 300);
  }
  return { status: res.status >= 400 ? res.status : 502, message };
}

/** The voice id a local render reports: the engine's own voices. */
function localVoiceId(used: string | null): string {
  return !used || used === "qwen" ? "qwen-design" : used;
}

/**
 * The local speech server (services/voice/serve.py): English from the Qwen3-TTS clone, Japanese
 * from Irodori-TTS, one model in memory at a time. Every request carries the companion's design.
 */
function createLocalVoice(cfg: Config) {
  const base = cfg.kokoroUrl.replace(/\/$/, "");

  return {
    async health(): Promise<VoiceHealth> {
      try {
        const res = await fetch(`${base}/health`, { signal: AbortSignal.timeout(2000) });
        if (!res.ok) return { ok: false, detail: `Voice server health ${res.status}` };
        const body = (await res.json().catch(() => ({}))) as ServerHealth;
        // The server runs without models and says so (serve.py only uses downloaded models).
        if (body.ok === false) {
          return { ok: false, detail: body.qwen === "missing" ? "voices not downloaded" : `voices failed (${body.qwen ?? "unknown"})` };
        }
        const japanese = body.irodori === "ready" ? "" : `; Japanese voice ${body.irodori ?? "unknown"}`;
        return { ok: true, detail: `ok (qwen3-tts ${body.qwen ?? "unknown"}${japanese})` };
      } catch (error) {
        return { ok: false, detail: voiceServerUnreachable(error).message };
      }
    },

    async speak(
      text: string,
      langCode = "en",
      segments?: SpeechSegment[],
      design?: VoiceDesignRef,
      delivery?: SpeechDelivery,
      signal?: AbortSignal,
    ): Promise<SpeechResult> {
      const input = text.trim().slice(0, TEXT_LIMIT);
      if (!input) {
        throw Object.assign(new Error("Nothing to say"), {
          speech: { status: 400, message: "Nothing to say" } satisfies SpeechError,
        });
      }
      const started = performance.now();
      let res: Response;
      try {
        res = await fetch(`${base}/v1/audio/speech`, {
          method: "POST",
          headers: { "content-type": "application/json", accept: "audio/wav", ...voiceAuthHeaders() },
          body: JSON.stringify({
            input,
            lang_code: langCode || "en",
            response_format: "wav",
            ...(segments?.length ? { segments } : {}),
            ...(design ? { design } : {}),
            ...(delivery ? { delivery } : {}),
          }),
          // Long replies need the headroom. Aborting closes the connection, and the voice server stops rendering.
          signal: requestSignal(180_000, signal),
        });
      } catch (error) {
        if (signal?.aborted) throw stopped();
        const mapped = voiceServerUnreachable(error);
        throw Object.assign(new Error(mapped.message), { speech: mapped });
      }
      const wallMs = Math.round(performance.now() - started);
      if (!res.ok) {
        const mapped = await serverError(res);
        throw Object.assign(new Error(mapped.message), { speech: mapped });
      }
      let audio: Buffer;
      try {
        audio = Buffer.from(await res.arrayBuffer());
      } catch (error) {
        if (signal?.aborted) throw stopped();
        throw error;
      }
      const used = res.headers.get("x-speech-engine");
      return {
        audio,
        contentType: res.headers.get("content-type") || "audio/wav",
        wallMs,
        voiceId: localVoiceId(used),
        chars: input.length,
        audioMs: wavDurationMs(audio),
        engine: engineName(used, "qwen"),
      };
    },

    /**
     * Stream raw PCM as the model renders it. `onStart` fires once with the
     * format, then `onChunk` for each piece of audio, in order.
     */
    async speakStream(
      text: string,
      langCode: string,
      segments: SpeechSegment[] | undefined,
      design: VoiceDesignRef | undefined,
      onStart: (start: StreamStart) => void,
      onChunk: (chunk: Buffer) => void,
      delivery?: SpeechDelivery,
      signal?: AbortSignal,
    ): Promise<StreamResult> {
      const input = text.trim().slice(0, TEXT_LIMIT);
      if (!input) {
        throw Object.assign(new Error("Nothing to say"), {
          speech: { status: 400, message: "Nothing to say" } satisfies SpeechError,
        });
      }
      const started = performance.now();
      let res: Response;
      try {
        res = await fetch(`${base}/v1/audio/stream`, {
          method: "POST",
          headers: { "content-type": "application/json", ...voiceAuthHeaders() },
          body: JSON.stringify({
            input,
            lang_code: langCode || "en",
            ...(segments?.length ? { segments } : {}),
            ...(design ? { design } : {}),
            ...(delivery ? { delivery } : {}),
          }),
          signal: requestSignal(180_000, signal),
        });
      } catch (error) {
        if (signal?.aborted) throw stopped();
        const mapped = voiceServerUnreachable(error);
        throw Object.assign(new Error(mapped.message), { speech: mapped });
      }
      if (!res.ok || !res.body) {
        const mapped = await serverError(res);
        throw Object.assign(new Error(mapped.message), { speech: mapped });
      }
      const used = res.headers.get("x-speech-engine");
      const sampleRate = Number(res.headers.get("x-sample-rate")) || 24000;
      onStart({
        contentType: res.headers.get("content-type") || "audio/pcm",
        sampleRate,
      });
      const reader = res.body.getReader();
      let bytes = 0;
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          if (value?.length) {
            bytes += value.length;
            onChunk(Buffer.from(value));
          }
        }
      } catch (error) {
        if (signal?.aborted) throw stopped();
        throw error;
      }
      return {
        wallMs: Math.round(performance.now() - started),
        voiceId: localVoiceId(used),
        chars: input.length,
        audioMs: pcmDurationMs(bytes, sampleRate),
        engine: engineName(used, "qwen"),
      };
    },
  };
}

export function createVoice(cfg: Config) {
  if (cfg.speech === "qwen") return createLocalVoice(cfg);

  const base = cfg.elevenLabsBaseUrl.replace(/\/$/, "");

  return {
    async health(): Promise<VoiceHealth> {
      if (!cfg.elevenLabsApiKey) {
        return { ok: false, detail: "ELEVENLABS_API_KEY is not set" };
      }
      if (!cfg.elevenLabsVoiceId) {
        return { ok: false, detail: "ELEVENLABS_VOICE_ID is not set" };
      }
      try {
        const res = await fetch(`${base}/v1/user`, {
          headers: { "xi-api-key": cfg.elevenLabsApiKey },
          signal: AbortSignal.timeout(5000),
        });
        if (!res.ok) {
          const detail = await res.text().catch(() => "");
          return {
            ok: false,
            detail: detail.trim().slice(0, 180) || `ElevenLabs health ${res.status}`,
          };
        }
        return { ok: true, detail: `ok (${cfg.elevenLabsModelId})` };
      } catch (error) {
        return { ok: false, detail: mapNetworkError(error).message };
      }
    },

    async speak(
      text: string,
      _langCode?: string,
      _segments?: SpeechSegment[],
      _design?: VoiceDesignRef,
      _delivery?: SpeechDelivery,
      signal?: AbortSignal,
    ): Promise<SpeechResult> {
      const input = text.trim().slice(0, TEXT_LIMIT);
      if (!input) {
        throw Object.assign(new Error("Nothing to say"), {
          speech: { status: 400, message: "Nothing to say" } satisfies SpeechError,
        });
      }
      if (!cfg.elevenLabsApiKey) {
        throw Object.assign(new Error("ELEVENLABS_API_KEY is not set"), {
          speech: {
            status: 503,
            message: "ELEVENLABS_API_KEY is not set",
          } satisfies SpeechError,
        });
      }
      const voiceId = cfg.elevenLabsVoiceId;
      if (!voiceId) {
        throw Object.assign(new Error("ELEVENLABS_VOICE_ID is not set"), {
          speech: {
            status: 503,
            message: "ELEVENLABS_VOICE_ID is not set",
          } satisfies SpeechError,
        });
      }

      const started = performance.now();
      let res: Response;
      try {
        res = await fetch(`${base}/v1/text-to-speech/${encodeURIComponent(voiceId)}`, {
          method: "POST",
          headers: {
            "xi-api-key": cfg.elevenLabsApiKey,
            "content-type": "application/json",
            accept: "audio/mpeg",
          },
          body: JSON.stringify({
            text: input,
            model_id: cfg.elevenLabsModelId,
          }),
          signal,
        });
      } catch (error) {
        if (signal?.aborted) throw stopped();
        const mapped = mapNetworkError(error);
        throw Object.assign(new Error(mapped.message), { speech: mapped });
      }

      const wallMs = Math.round(performance.now() - started);
      if (!res.ok) {
        const detail = await res.text().catch(() => "");
        let message = `ElevenLabs error (${res.status})`;
        try {
          const json = JSON.parse(detail) as {
            detail?: { message?: string } | string;
            message?: string;
          };
          if (typeof json.detail === "string") message = json.detail;
          else if (json.detail && typeof json.detail === "object" && json.detail.message) {
            message = json.detail.message;
          } else if (json.message) message = json.message;
        } catch {
          if (detail.trim()) message = detail.trim().slice(0, 300);
        }
        const mapped: SpeechError = {
          status: res.status >= 400 ? res.status : 502,
          message,
        };
        throw Object.assign(new Error(mapped.message), { speech: mapped });
      }

      const audio = Buffer.from(await res.arrayBuffer());
      return {
        audio,
        contentType: res.headers.get("content-type") || "audio/mpeg",
        wallMs,
        voiceId,
        chars: input.length,
        audioMs: null,
        engine: cfg.elevenLabsModelId,
      };
    },

    /** ElevenLabs returns a whole MP3; hand it over as one piece. */
    async speakStream(
      text: string,
      langCode: string,
      segments: SpeechSegment[] | undefined,
      design: VoiceDesignRef | undefined,
      onStart: (start: StreamStart) => void,
      onChunk: (chunk: Buffer) => void,
      _delivery?: SpeechDelivery,
      signal?: AbortSignal,
    ): Promise<StreamResult> {
      const result = await this.speak(text, langCode, segments, design, undefined, signal);
      onStart({ contentType: result.contentType, sampleRate: null });
      onChunk(result.audio);
      return { wallMs: result.wallMs, voiceId: result.voiceId, chars: result.chars, audioMs: result.audioMs, engine: result.engine };
    },
  };
}

export function getSpeechError(error: unknown): SpeechError {
  if (error && typeof error === "object" && "speech" in error) {
    return (error as { speech: SpeechError }).speech;
  }
  return {
    status: 500,
    message: error instanceof Error ? error.message : String(error),
  };
}

type HubVoice = ReturnType<typeof createVoice>;

/**
 * A voice whose engine can change while the hub runs (Settings › Voice, from any
 * surface). Every call goes to the current engine; `use` swaps it and updates
 * cfg.speech, which speech cache keys and usage logs read.
 */
export function createSwitchableVoice(cfg: Config): HubVoice & { use(slot: Config["speech"]): void } {
  let current = createVoice(cfg);
  const use = (slot: Config["speech"]) => {
    if (slot === cfg.speech) return;
    cfg.speech = slot;
    current = createVoice(cfg);
  };
  return new Proxy({ use } as HubVoice & { use(slot: Config["speech"]): void }, {
    get(target, key) {
      if (key === "use") return target.use;
      const value = (current as Record<PropertyKey, unknown>)[key];
      return typeof value === "function" ? value.bind(current) : value;
    },
  });
}
