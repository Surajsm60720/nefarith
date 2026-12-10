import type { Config } from "./config.ts";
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
  /** The speech model that rendered it ("qwen3-tts", "kokoro", an ElevenLabs model id). */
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
export function wavDurationMs(audio: Buffer): number | null {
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
export function pcmDurationMs(bytes: number, sampleRate: number): number {
  return Math.round((bytes / 2 / sampleRate) * 1000);
}

export type SpeechError = {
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

function kokoroUnreachable(error: unknown): SpeechError {
  const message = error instanceof Error ? error.message : String(error);
  if (/ECONNREFUSED|fetch failed|timed out|TimeoutError/i.test(message)) {
    return { status: 503, message: "Voice server isn't running (services/voice/serve.py)" };
  }
  return { status: 502, message: `Kokoro unreachable: ${message}` };
}

/** The local speech server (services/voice/serve.py): Kokoro or Qwen3-TTS, one in memory at a time. */
function createLocalVoice(cfg: Config, engine: "kokoro" | "qwen") {
  const base = cfg.kokoroUrl.replace(/\/$/, "");
  const defaultVoice = "af_heart";
  const defaultLang = "a";

  return {
    async health(): Promise<VoiceHealth> {
      try {
        const res = await fetch(`${base}/health`, { signal: AbortSignal.timeout(2000) });
        if (!res.ok) return { ok: false, detail: `Kokoro health ${res.status}` };
        const body = (await res.json().catch(() => ({}))) as { qwen?: string; ok?: boolean; kokoro?: string };
        // The server runs without models and says so (serve.py only uses downloaded models).
        if (body.ok === false) {
          return { ok: false, detail: body.kokoro === "missing" ? "voices not downloaded" : `voices failed (${body.kokoro ?? "unknown"})` };
        }
        if (engine === "qwen") {
          return body.qwen === "ready"
            ? { ok: true, detail: "ok (qwen3-tts voice design)" }
            : { ok: true, detail: `ok (kokoro; qwen ${body.qwen ?? "not loaded"})` };
        }
        return { ok: true, detail: `ok (kokoro, ${cfg.kokoroModel})` };
      } catch (error) {
        try {
          const res = await fetch(`${base}/v1/models`, { signal: AbortSignal.timeout(2000) });
          if (res.ok) return { ok: true, detail: `ok (kokoro, ${cfg.kokoroModel})` };
          return { ok: false, detail: `Kokoro health ${res.status}` };
        } catch (inner) {
          return { ok: false, detail: kokoroUnreachable(inner).message };
        }
      }
    },

    async speak(
      text: string,
      voiceId = defaultVoice,
      langCode = defaultLang,
      speed = 1,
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
      const rate = Number.isFinite(speed) ? Math.min(2, Math.max(0.5, speed)) : 1;
      const started = performance.now();
      let res: Response;
      try {
        res = await fetch(`${base}/v1/audio/speech`, {
          method: "POST",
          headers: { "content-type": "application/json", accept: "audio/wav" },
          body: JSON.stringify({
            model: cfg.kokoroModel,
            input,
            voice: voiceId || defaultVoice,
            lang_code: langCode || defaultLang,
            speed: rate,
            response_format: "wav",
            engine,
            ...(segments?.length ? { segments } : {}),
            ...(engine === "qwen" && design ? { design } : {}),
            ...(delivery ? { delivery } : {}),
          }),
          // Qwen renders slower than Kokoro; long replies need the headroom.
          // Aborting closes the connection, and the voice server stops rendering.
          signal: requestSignal(engine === "qwen" ? 180_000 : 60_000, signal),
        });
      } catch (error) {
        if (signal?.aborted) throw stopped();
        const mapped = kokoroUnreachable(error);
        throw Object.assign(new Error(mapped.message), { speech: mapped });
      }
      const wallMs = Math.round(performance.now() - started);
      if (!res.ok) {
        const detail = await res.text().catch(() => "");
        let message = `Kokoro error (${res.status})`;
        try {
          const json = JSON.parse(detail) as { error?: string | { message?: string }; detail?: string };
          if (typeof json.error === "string") message = json.error;
          else if (json.error && typeof json.error === "object" && json.error.message) {
            message = json.error.message;
          } else if (json.detail) message = json.detail;
        } catch {
          if (detail.trim()) message = detail.trim().slice(0, 300);
        }
        const mapped: SpeechError = { status: res.status >= 400 ? res.status : 502, message };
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
        voiceId: used === "qwen" ? "qwen-design" : voiceId || defaultVoice,
        chars: input.length,
        audioMs: wavDurationMs(audio),
        engine: engineName(used, engine),
      };
    },

    /**
     * Stream raw PCM as the model renders it. `onStart` fires once with the
     * format, then `onChunk` for each piece of audio, in order.
     */
    async speakStream(
      text: string,
      voiceId: string,
      langCode: string,
      speed: number,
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
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            model: cfg.kokoroModel,
            input,
            voice: voiceId || defaultVoice,
            lang_code: langCode || defaultLang,
            speed: Number.isFinite(speed) ? Math.min(2, Math.max(0.5, speed)) : 1,
            engine,
            ...(segments?.length ? { segments } : {}),
            ...(engine === "qwen" && design ? { design } : {}),
            ...(delivery ? { delivery } : {}),
          }),
          signal: requestSignal(180_000, signal),
        });
      } catch (error) {
        if (signal?.aborted) throw stopped();
        const mapped = kokoroUnreachable(error);
        throw Object.assign(new Error(mapped.message), { speech: mapped });
      }
      if (!res.ok || !res.body) {
        const detail = await res.text().catch(() => "");
        const mapped: SpeechError = { status: res.status >= 400 ? res.status : 502, message: detail.slice(0, 300) || `Voice error (${res.status})` };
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
        voiceId: used === "qwen" ? "qwen-design" : voiceId || defaultVoice,
        chars: input.length,
        audioMs: pcmDurationMs(bytes, sampleRate),
        engine: engineName(used, engine),
      };
    },
  };
}

export function createVoice(cfg: Config) {
  if (cfg.speech === "kokoro" || cfg.speech === "qwen") return createLocalVoice(cfg, cfg.speech);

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
      voiceId = cfg.elevenLabsVoiceId,
      _langCode?: string,
      _speed?: number,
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
      voiceId: string,
      langCode: string,
      speed: number,
      segments: SpeechSegment[] | undefined,
      design: VoiceDesignRef | undefined,
      onStart: (start: StreamStart) => void,
      onChunk: (chunk: Buffer) => void,
      _delivery?: SpeechDelivery,
      signal?: AbortSignal,
    ): Promise<StreamResult> {
      const result = await this.speak(text, voiceId, langCode, speed, segments, design, undefined, signal);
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

export type HubVoice = ReturnType<typeof createVoice>;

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
