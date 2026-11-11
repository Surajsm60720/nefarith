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

function originFromBase(baseUrl: string): string {
  const url = new URL(baseUrl);
  return `${url.protocol}//${url.host}`;
}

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
      message: "VoiceStudio app not running",
    };
  }
  return { status: 502, message: `VoiceStudio unreachable: ${message}` };
}

export function createVoice(cfg: Config) {
  const speechUrl = new URL("audio/speech", cfg.voiceStudioBaseUrl.endsWith("/")
    ? cfg.voiceStudioBaseUrl
    : `${cfg.voiceStudioBaseUrl}/`).toString();
  const healthUrl = `${originFromBase(cfg.voiceStudioBaseUrl)}/health`;
  const token = cfg.voiceStudioApiKey || "nefarith";

  return {
    async health(): Promise<VoiceHealth> {
      try {
        const res = await fetch(healthUrl, {
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(3000),
        });
        if (!res.ok) {
          return { ok: false, detail: `VoiceStudio health ${res.status}` };
        }
        const body = (await res.json()) as { status?: string; device?: string };
        if (body.status !== "ok") {
          return { ok: false, detail: `VoiceStudio status: ${body.status ?? "unknown"}` };
        }
        return {
          ok: true,
          detail: body.device ? `ok (${body.device})` : "ok",
        };
      } catch (error) {
        return { ok: false, detail: mapNetworkError(error).message };
      }
    },

    async speak(text: string, voiceId = cfg.voiceStudioVoiceId): Promise<SpeechResult> {
      const input = text.trim().slice(0, TEXT_LIMIT);
      if (!input) {
        throw Object.assign(new Error("Nothing to say"), {
          speech: { status: 400, message: "Nothing to say" } satisfies SpeechError,
        });
      }

      const started = performance.now();
      let res: Response;
      try {
        res = await fetch(speechUrl, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            model: "tts-1",
            voice: voiceId,
            input,
            response_format: "wav",
            num_step: cfg.voiceStudioNumStep,
          }),
        });
      } catch (error) {
        const mapped = mapNetworkError(error);
        throw Object.assign(new Error(mapped.message), { speech: mapped });
      }

      const wallMs = Math.round(performance.now() - started);
      if (!res.ok) {
        const detail = await res.text().catch(() => "");
        let message = `VoiceStudio error (${res.status})`;
        try {
          const json = JSON.parse(detail) as { error?: { message?: string } | string; detail?: string };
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

      const audio = Buffer.from(await res.arrayBuffer());
      return {
        audio,
        contentType: res.headers.get("content-type") || "audio/wav",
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
