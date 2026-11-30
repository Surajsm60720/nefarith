import type { FastifyInstance, FastifyReply } from "fastify";
import type { Config } from "./config.ts";
import type { Db, Thread } from "./db.ts";
import type { RunTurn } from "./run-turn.ts";
import { lazySse } from "./sse.ts";
import { THREAD_BUSY, type TurnLock } from "./turn-lock.ts";
import type { LogUsage } from "./usage.ts";

/** 16 kHz mono 16-bit PCM: 32 000 bytes a second. */
const BYTES_PER_SECOND = 16_000 * 2;
export const MIN_SPEECH_SECONDS = 0.1;
export const MAX_SPEECH_SECONDS = 60;
/** The longest clip the voice server takes, plus room for the WAV header. */
export const LISTEN_BODY_LIMIT = BYTES_PER_SECOND * MAX_SPEECH_SECONDS + 1024;
/** Transcribing a minute of speech takes a few seconds on the Mac; never wait forever. */
const TRANSCRIBE_TIMEOUT_MS = 45_000;

/** Why the owner's words couldn't be heard, for the UI to explain. */
export type UnheardReason = "loading" | "down" | "bad-audio" | "failed";

export type Transcript = { text: string; lang: "en" | "ja" | null; ms: number };

export class TranscribeError extends Error {
  constructor(
    readonly status: number,
    readonly reason: UnheardReason,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Checks the clip is the 16 kHz mono 16-bit PCM WAV the voice server takes,
 * so a bad upload gets a clear 400 here instead of a round trip. Returns the
 * reason it isn't, or how long the audio in its data chunk runs.
 */
export function readWav(body: Buffer): { error: string } | { seconds: number } {
  if (body.length < 44 || body.toString("ascii", 0, 4) !== "RIFF" || body.toString("ascii", 8, 12) !== "WAVE") {
    return { error: "Not a WAV file" };
  }
  // Walk the chunks for fmt and data; browsers and encoders may add others.
  let offset = 12;
  let format: { audioFormat: number; channels: number; rate: number; bits: number } | null = null;
  let dataBytes = -1;
  while (offset + 8 <= body.length) {
    const id = body.toString("ascii", offset, offset + 4);
    const size = body.readUInt32LE(offset + 4);
    const start = offset + 8;
    if (id === "fmt " && start + 16 <= body.length) {
      format = {
        audioFormat: body.readUInt16LE(start),
        channels: body.readUInt16LE(start + 2),
        rate: body.readUInt32LE(start + 4),
        bits: body.readUInt16LE(start + 14),
      };
    } else if (id === "data") {
      dataBytes = Math.min(size, body.length - start);
      break;
    }
    offset = start + size + (size % 2);
  }
  if (!format) return { error: "WAV has no format chunk" };
  if (format.audioFormat !== 1 || format.channels !== 1 || format.rate !== 16_000 || format.bits !== 16) {
    return {
      error: `Expected 16 kHz mono 16-bit PCM, got ${format.rate} Hz, ${format.channels} channel(s), ${format.bits}-bit`,
    };
  }
  if (dataBytes < 0) return { error: "WAV has no audio" };
  if (dataBytes < BYTES_PER_SECOND * MIN_SPEECH_SECONDS) return { error: "Audio is shorter than 0.1 s" };
  return { seconds: dataBytes / BYTES_PER_SECOND };
}

/** Speech-to-text on the local voice server (scripts/kokoro/serve.py). */
export function createTranscriber(cfg: Pick<Config, "kokoroUrl">, timeoutMs = TRANSCRIBE_TIMEOUT_MS) {
  const base = cfg.kokoroUrl.replace(/\/$/, "");
  return {
    /**
     * No language hint: the model detects English and Japanese on its own, and
     * a hint that doesn't match the speech makes it translate instead.
     */
    async transcribe(wav: Buffer): Promise<Transcript> {
      let res: Response;
      try {
        res = await fetch(`${base}/v1/audio/transcribe`, {
          method: "POST",
          headers: { "content-type": "audio/wav" },
          body: new Uint8Array(wav),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        const name = error && typeof error === "object" && "name" in error ? String(error.name) : "";
        if (name === "TimeoutError") {
          throw new TranscribeError(504, "failed", "Transcription took too long");
        }
        throw new TranscribeError(503, "down", "The voice server isn't running");
      }
      const body = (await res.json().catch(() => ({}))) as {
        text?: unknown;
        lang?: unknown;
        ms?: unknown;
        error?: unknown;
        status?: unknown;
      };
      if (res.status === 503) {
        const status = typeof body.status === "string" ? body.status : "";
        if (status === "off") throw new TranscribeError(503, "down", "Transcription is turned off on the voice server");
        if (status.startsWith("failed")) {
          throw new TranscribeError(503, "down", `Transcription failed to load: ${status.slice(7).trim()}`);
        }
        throw new TranscribeError(503, "loading", "Transcription is still loading");
      }
      if (res.status === 400 || res.status === 413) {
        throw new TranscribeError(400, "bad-audio", typeof body.error === "string" ? body.error : "Bad audio");
      }
      if (!res.ok) {
        const detail = typeof body.error === "string" ? body.error : `status ${res.status}`;
        throw new TranscribeError(502, "failed", `Transcription failed: ${detail}`);
      }
      return {
        text: typeof body.text === "string" ? body.text.trim() : "",
        lang: body.lang === "en" || body.lang === "ja" ? body.lang : null,
        // Model time, for display and logs only.
        ms: typeof body.ms === "number" ? body.ms : 0,
      };
    },
  };
}

export type Transcriber = ReturnType<typeof createTranscriber>;

type ListenDeps = {
  db: Db;
  runTurn: RunTurn;
  transcriber: Transcriber;
  turnLock: TurnLock;
  logUsage: LogUsage;
};

/**
 * POST /api/threads/:id/listen — the owner spoke. Body: a 16 kHz mono 16-bit
 * PCM WAV (audio/wav). Transcribes it (language detected, no hint), then runs
 * the same turn as a typed message, spoken back.
 *
 * Before the stream opens, failures are JSON `{error, reason}`:
 * 400 bad-audio, 404 no thread, 409 busy (the chat is mid-turn), 413 too long,
 * 503 loading|down, 502/504 failed. If the page hangs up while the clip is
 * being transcribed, no turn runs.
 * Then an event stream: `heard` {text, lang, ms} once transcribed, followed by
 * either `unheard` {reason: "silence"} (nothing was said; no turn runs) or
 * the turn's own events (`user` with source "voice", `agent`, `delta`, …).
 * The audio is never stored.
 */
export function registerListenRoute(app: FastifyInstance, deps: ListenDeps) {
  const { db, runTurn, transcriber, turnLock, logUsage } = deps;

  app.register(async (scope) => {
    scope.addContentTypeParser(
      ["audio/wav", "audio/x-wav", "audio/wave"],
      { parseAs: "buffer", bodyLimit: LISTEN_BODY_LIMIT },
      (_request, body, done) => done(null, body),
    );

    scope.post("/api/threads/:id/listen", { bodyLimit: LISTEN_BODY_LIMIT }, async (request, reply) => {
      const { id } = request.params as { id: string };
      const thread = db.getThread(id);
      if (!thread) return reply.code(404).send({ error: "Thread not found" });
      const wav = request.body;
      if (!Buffer.isBuffer(wav)) {
        return reply.code(415).send({ error: "Send the recording as audio/wav", reason: "bad-audio" });
      }
      const wavInfo = readWav(wav);
      if ("error" in wavInfo) return reply.code(400).send({ error: wavInfo.error, reason: "bad-audio" });
      const release = turnLock.acquire(thread.id);
      if (!release) return reply.code(409).send(THREAD_BUSY);
      try {
        await listenAndAnswer(thread, wav, wavInfo.seconds, reply);
      } finally {
        release();
      }
    });
  });

  async function listenAndAnswer(thread: Thread, wav: Buffer, audioSeconds: number, reply: FastifyReply) {
    // The page can give up mid-transcription (Escape, or the owner tapped the mic again).
    let hungUp = false;
    reply.raw.on("close", () => {
      if (!reply.raw.writableFinished) hungUp = true;
    });
    const seconds = Math.round(audioSeconds * 10) / 10;
    const started = Date.now();
    const log = (fields: { ok: boolean; chars: number | null; detail: string; meta: Record<string, unknown> }) =>
      logUsage({
        kind: "stt",
        thread_id: thread.id,
        message_id: null,
        agent_id: null,
        provider: "local",
        model: null,
        ok: fields.ok,
        latency_ms: Date.now() - started,
        ttft_ms: null,
        input_tokens: null,
        output_tokens: null,
        chars: fields.chars,
        detail: fields.detail,
        meta: JSON.stringify({ seconds, ...fields.meta }),
      });
    let heard: Transcript;
    try {
      heard = await transcriber.transcribe(wav);
    } catch (error) {
      const failure =
        error instanceof TranscribeError
          ? error
          : new TranscribeError(502, "failed", error instanceof Error ? error.message : String(error));
      log({ ok: false, chars: null, detail: failure.message, meta: { reason: failure.reason } });
      if (hungUp) reply.hijack();
      else reply.code(failure.status).send({ error: failure.message, reason: failure.reason });
      return;
    }
    log({
      ok: true,
      chars: heard.text.length,
      detail: `${seconds}s ${heard.lang ?? "?"}${heard.text ? "" : " (nothing heard)"}${hungUp ? " (page hung up)" : ""}`,
      meta: { modelMs: heard.ms, heard: heard.lang, hungUp },
    });
    if (hungUp) {
      reply.hijack();
      return;
    }

    const sse = lazySse(reply);
    try {
      sse.emit("heard", heard);
      if (!heard.text) {
        sse.emit("unheard", { reason: "silence" });
        return;
      }
      await runTurn({
        thread,
        content: heard.text.slice(0, 20_000),
        source: "voice",
        speak: true,
        emit: sse.emit,
      });
    } finally {
      sse.end();
    }
  }
}
