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

function phononUnreachable(error: unknown): SpeechError {
  const message = error instanceof Error ? error.message : String(error);
  if (/ECONNREFUSED|fetch failed|timed out|TimeoutError/i.test(message)) {
    return { status: 503, message: "Phonon is not running" };
  }
  return { status: 502, message: `Phonon unreachable: ${message}` };
}

function createPhononVoice(cfg: Config) {
  const base = cfg.phononUrl.replace(/\/$/, "");

  return {
    async health(): Promise<VoiceHealth> {
      try {
        const res = await fetch(`${base}/health`, { signal: AbortSignal.timeout(1500) });
        if (!res.ok) return { ok: false, detail: `Phonon health ${res.status}` };
        return { ok: true, detail: "ok (phonon-31m, local)" };
      } catch (error) {
        return { ok: false, detail: phononUnreachable(error).message };
      }
    },

    async speak(
      text: string,
      voiceId = "phonon-default",
      _langCode?: string,
      _speed?: number,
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
        res = await fetch(`${base}/speak`, {
          method: "POST",
          headers: { "content-type": "application/json", accept: "audio/wav" },
          body: JSON.stringify({ text: input, voice: voiceId }),
          signal: AbortSignal.timeout(30_000),
        });
      } catch (error) {
        const mapped = phononUnreachable(error);
        throw Object.assign(new Error(mapped.message), { speech: mapped });
      }
      const wallMs = Math.round(performance.now() - started);
      if (!res.ok) {
        const detail = await res.text().catch(() => "");
        let message = `Phonon error (${res.status})`;
        try {
          const json = JSON.parse(detail) as { error?: string };
          if (json.error) message = json.error;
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
        voiceId: res.headers.get("x-phonon-voice") || voiceId,
        chars: input.length,
      };
    },
  };
}

function zonosUnreachable(error: unknown): SpeechError {
  const message = error instanceof Error ? error.message : String(error);
  if (/ECONNREFUSED|fetch failed|timed out|TimeoutError/i.test(message)) {
    return { status: 503, message: "Zonos is not running" };
  }
  return { status: 502, message: `Zonos unreachable: ${message}` };
}

function createZonosVoice(cfg: Config) {
  const base = cfg.zonosUrl.replace(/\/$/, "");
  let resolvedVoiceId: string | null = null;

  async function resolveVoiceId(): Promise<string> {
    if (resolvedVoiceId) return resolvedVoiceId;
    const wanted = cfg.zonosVoice.trim();
    if (wanted.startsWith("default_") || wanted.length > 24) {
      resolvedVoiceId = wanted;
      return wanted;
    }
    const res = await fetch(`${base}/v2/speakers`, { signal: AbortSignal.timeout(3000) });
    if (!res.ok) throw new Error(`Zonos speakers ${res.status}`);
    const body = (await res.json()) as { speakers?: Array<{ id: string; label?: string }> };
    const speakers = body.speakers ?? [];
    const match = speakers.find(
      (speaker) =>
        speaker.id === wanted ||
        (speaker.label || "").toLowerCase() === wanted.toLowerCase() ||
        (speaker.label || "").toLowerCase().includes(wanted.toLowerCase()),
    );
    if (!match) throw new Error(`Zonos voice not found: ${wanted}`);
    resolvedVoiceId = match.id;
    return match.id;
  }

  return {
    async health(): Promise<VoiceHealth> {
      try {
        const res = await fetch(`${base}/v2/capabilities`, { signal: AbortSignal.timeout(2000) });
        if (!res.ok) return { ok: false, detail: `Zonos health ${res.status}` };
        return { ok: true, detail: `ok (zonos3-mini, ${cfg.zonosVoice})` };
      } catch (error) {
        return { ok: false, detail: zonosUnreachable(error).message };
      }
    },

    async speak(
      text: string,
      _voiceId?: string,
      _langCode?: string,
      _speed?: number,
    ): Promise<SpeechResult> {
      const input = text.trim().slice(0, TEXT_LIMIT);
      if (!input) {
        throw Object.assign(new Error("Nothing to say"), {
          speech: { status: 400, message: "Nothing to say" } satisfies SpeechError,
        });
      }
      const started = performance.now();
      let voiceId: string;
      try {
        voiceId = await resolveVoiceId();
      } catch (error) {
        const mapped = zonosUnreachable(error);
        throw Object.assign(new Error(mapped.message), { speech: mapped });
      }
      let res: Response;
      try {
        res = await fetch(`${base}/v2/generate`, {
          method: "POST",
          headers: { "content-type": "application/json", accept: "audio/wav" },
          body: JSON.stringify({
            text: input,
            language: "en_us",
            stream: false,
            format: "wav",
            speaker_embedding_id: voiceId,
          }),
          signal: AbortSignal.timeout(60_000),
        });
      } catch (error) {
        const mapped = zonosUnreachable(error);
        throw Object.assign(new Error(mapped.message), { speech: mapped });
      }
      const wallMs = Math.round(performance.now() - started);
      if (!res.ok) {
        const detail = await res.text().catch(() => "");
        let message = `Zonos error (${res.status})`;
        try {
          const json = JSON.parse(detail) as { error?: string; detail?: string };
          if (json.error) message = json.error;
          else if (json.detail) message = json.detail;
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

function kokoroUnreachable(error: unknown): SpeechError {
  const message = error instanceof Error ? error.message : String(error);
  if (/ECONNREFUSED|fetch failed|timed out|TimeoutError/i.test(message)) {
    return { status: 503, message: "Kokoro is not running" };
  }
  return { status: 502, message: `Kokoro unreachable: ${message}` };
}

function createKokoroVoice(cfg: Config) {
  const base = cfg.kokoroUrl.replace(/\/$/, "");
  const defaultVoice = "af_heart";
  const defaultLang = "a";

  return {
    async health(): Promise<VoiceHealth> {
      try {
        const res = await fetch(`${base}/health`, { signal: AbortSignal.timeout(2000) });
        if (!res.ok) return { ok: false, detail: `Kokoro health ${res.status}` };
        return { ok: true, detail: `ok (kokoro, ${cfg.kokoroModel})` };
      } catch (error) {
        // Official mlx_audio.server may only expose OpenAI routes — probe TTS lightly.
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
          }),
          signal: AbortSignal.timeout(60_000),
        });
      } catch (error) {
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
      const audio = Buffer.from(await res.arrayBuffer());
      return {
        audio,
        contentType: res.headers.get("content-type") || "audio/wav",
        wallMs,
        voiceId: voiceId || defaultVoice,
        chars: input.length,
      };
    },
  };
}

export function createVoice(cfg: Config) {
  if (cfg.speech === "phonon") return createPhononVoice(cfg);
  if (cfg.speech === "zonos") return createZonosVoice(cfg);
  if (cfg.speech === "kokoro") return createKokoroVoice(cfg);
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
