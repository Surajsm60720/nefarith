import type { Config } from "./config.ts";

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
};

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

export function createVoice(cfg: Config) {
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

    async speak(text: string, voiceId = cfg.elevenLabsVoiceId): Promise<SpeechResult> {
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
        });
      } catch (error) {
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
      };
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
