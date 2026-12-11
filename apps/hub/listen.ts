import { clientKind, windowControlFrom, type ClientKind } from "./app-actions.ts";
import type { LookTrigger } from "./capture.ts";
import { reportsResultsFrom } from "./mac-results.ts";
import { isLocalRequest } from "./devices.ts";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { addressedAgents, SPOKEN_NAMES, spokenNames, wakePhrasesFrom } from "./address.ts";
import type { Config } from "./config.ts";
import type { Db, Thread } from "./db.ts";
import type { RunTurn } from "./run-turn.ts";
import { lazySse } from "./sse.ts";
import { THREAD_BUSY, type TurnLock } from "./turn-lock.ts";
import type { LogUsage } from "./usage.ts";
import { interruptFromHeader, type Interrupt } from "./interrupt.ts";
import type { Release } from "./turn-lock.ts";
import { unlockCookie, type Lock, type Session } from "./lock.ts";
import type { VoiceTurns } from "./voice-lock-routes.ts";
import { embeddingWithin, type Embedding } from "./voice-id.ts";

/** 16 kHz mono 16-bit PCM: 32 000 bytes a second. */
const BYTES_PER_SECOND = 16_000 * 2;
export const MIN_SPEECH_SECONDS = 0.1;
export const MAX_SPEECH_SECONDS = 60;
/** The longest clip the voice server takes, plus room for the WAV header. */
export const LISTEN_BODY_LIMIT = BYTES_PER_SECOND * MAX_SPEECH_SECONDS + 1024;
/** Transcribing a minute of speech takes a few seconds on the Mac; never wait forever. */
const TRANSCRIBE_TIMEOUT_MS = 45_000;

/** Why the owner's words couldn't be heard, for the UI to explain. */
/** off: the owner turned listening off ("I'll mostly type"); the voice server runs without it. */
export type UnheardReason = "loading" | "down" | "off" | "bad-audio" | "failed";

export type Transcript = { text: string; lang: "en" | "ja" | null; ms: number };

/** What the transcriber is told about the conversation it is hearing. */
export type HearingHints = {
  /** The thread's language: breaks the tie when the model hears neither English nor Japanese. */
  prefer?: "en" | "ja";
  /** Names to listen for (hotwords), so "Ellie" isn't written "Ali". */
  names?: readonly string[];
};

/**
 * Text in a script that is neither English nor Japanese: Chinese characters
 * with no kana, Hangul, Cyrillic, Arabic, Thai, Devanagari… The app speaks
 * only English and Japanese, so this is a mishearing ("有 Amy，有 Rick。").
 */
export function foreignScript(text: string): boolean {
  if (/[\u3040-\u30ff]/.test(text)) return false;
  return /[\u4e00-\u9fff\uac00-\ud7af\u1100-\u11ff\u0400-\u04ff\u0600-\u06ff\u0e00-\u0e7f\u0900-\u097f]/.test(text);
}

/** How well a transcript fits the app: a cast name heard, and a script that matches its language. */
function fit(heard: Transcript): number {
  let score = 0;
  if (addressedAgents(heard.text).length) score += 2;
  if (!foreignScript(heard.text)) score += 1;
  if (heard.lang === "en" && /^[\p{Script=Latin}\p{N}\p{P}\p{Zs}\p{S}]+$/u.test(heard.text)) score += 1;
  if (heard.lang === "ja" && /[\u3040-\u30ff]/.test(heard.text)) score += 1;
  return score;
}

/**
 * Pick between the free transcript and one kept to the thread's language,
 * when the free one came back in neither English nor Japanese.
 */
export function betterTranscript(free: Transcript, kept: Transcript): Transcript {
  if (!kept.text) return free;
  return fit(kept) >= fit(free) ? kept : free;
}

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

/** Speech-to-text on the local voice server (services/voice/serve.py). */
export function createTranscriber(cfg: Pick<Config, "kokoroUrl">, timeoutMs = TRANSCRIBE_TIMEOUT_MS) {
  const base = cfg.kokoroUrl.replace(/\/$/, "");
  return {
    /**
     * No language hint by default: the model detects English or Japanese on
     * its own (the voice server keeps it to those two), and a hint that
     * doesn't match the speech makes it translate instead. If what comes back
     * is still in another script (an older voice server, or another model),
     * it is heard once more kept to the thread's language, and the better fit
     * wins.
     */
    async transcribe(wav: Buffer, hints: HearingHints = {}, signal?: AbortSignal): Promise<Transcript> {
      const prefer = hints.prefer ?? "en";
      const names = [...(hints.names ?? SPOKEN_NAMES)];
      const free = await request(wav, { prefer, names }, signal);
      if (!free.text || free.lang !== null || !foreignScript(free.text)) return free;
      if (signal?.aborted) return free;
      const kept = await request(wav, { prefer, names, lang: prefer }, signal).catch(() => null);
      if (!kept) return free;
      const best = betterTranscript(free, kept);
      return { ...best, ms: free.ms + kept.ms };
    },
  };

  async function request(
    wav: Buffer,
    query: { prefer: "en" | "ja"; names: string[]; lang?: "en" | "ja" },
    signal?: AbortSignal,
  ) {
    const params = new URLSearchParams({ prefer: query.prefer });
    if (query.names.length) params.set("names", query.names.join(","));
    if (query.lang) params.set("lang", query.lang);
    let res: Response;
    try {
      res = await fetch(`${base}/v1/audio/transcribe?${params}`, {
        method: "POST",
        headers: { "content-type": "audio/wav" },
        body: new Uint8Array(wav),
        signal: signal ? AbortSignal.any([AbortSignal.timeout(timeoutMs), signal]) : AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const name = error && typeof error === "object" && "name" in error ? String(error.name) : "";
      if (signal?.aborted) throw new TranscribeError(499, "failed", "The page hung up");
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
      if (status === "off") throw new TranscribeError(503, "off", "Transcription is turned off on the voice server");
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
    } satisfies Transcript;
  }
}

export type Transcriber = ReturnType<typeof createTranscriber>;

/** Takes the chat for a new turn, after applying an interruption if one came with it (app.ts, interrupt.ts). */
export type TakeThread = (threadId: string, interrupt: Interrupt | null) => Promise<{ release: Release; interrupted?: string } | null>;

type ListenDeps = {
  db: Db;
  runTurn: RunTurn;
  transcriber: Transcriber;
  turnLock: TurnLock;
  logUsage: LogUsage;
  /** Interruptions; without it a busy chat is 409 as before. */
  takeThread?: TakeThread;
  /** May this request's interruption change the chat (app.ts): the interruption, null to ignore it, or "locked" for 423. */
  interruptFor?: (request: FastifyRequest, threadId: string, interrupt: Interrupt | null) => Interrupt | null | "locked";
  /** Knowing the voice and the lock (voice-lock-routes.ts); without them every voice turn is the owner's, as before. */
  voice?: VoiceTurns;
  lock?: Lock;
};

/**
 * POST /api/threads/:id/listen — the owner spoke. Body: a 16 kHz mono 16-bit
 * PCM WAV (audio/wav). Transcribes it (English or Japanese detected, no hint;
 * the thread's language breaks a tie, the cast's names are hotwords), then runs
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
/**
 * How a spoken message started (`x-nef-trigger`): "push" when the owner held or pressed the talk key for
 * it, "wake" for a wake phrase; anything else counts as a hands-free follow-up. Only "push" lets the
 * camera be used (capture.ts).
 */
export function voiceTrigger(header: unknown): LookTrigger {
  const value = typeof header === "string" ? header.trim().toLowerCase() : "";
  return value === "push" || value === "wake" ? value : "handsfree";
}

export function registerListenRoute(app: FastifyInstance, deps: ListenDeps) {
  const { db, runTurn, transcriber, turnLock, logUsage } = deps;
  const takeThread: TakeThread =
    deps.takeThread ??
    (async (threadId) => {
      const release = turnLock.acquire(threadId);
      return release ? { release } : null;
    });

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
      const asked = interruptFromHeader(request.headers["x-nef-interrupted"]);
      if (asked === "bad") return reply.code(400).send({ error: "x-nef-interrupted: URL-encoded JSON {speechIds, heardText}", reason: "invalid" });
      const interrupt = deps.interruptFor ? deps.interruptFor(request, thread.id, asked) : asked;
      if (interrupt === "locked") return reply.code(423).send({ error: "locked", reason: "locked" });
      const taken = await takeThread(thread.id, interrupt);
      if (!taken) return reply.code(409).send(THREAD_BUSY);
      try {
        await listenAndAnswer(thread, wav, wavInfo.seconds, reply, clientKind(isLocalRequest(request) ? request.headers["x-nef-client"] : undefined), windowControlFrom(request.headers["x-nef-ax"]), reportsResultsFrom(request.headers["x-nef-results"]), voiceTrigger(request.headers["x-nef-trigger"]), {
          session: deps.lock ? (request.lockSession ?? deps.lock.session(request)) : null,
          cancel: taken.release.signal,
          interrupted: taken.interrupted,
        });
      } finally {
        taken.release();
      }
    });
  });

  async function listenAndAnswer(
    thread: Thread,
    wav: Buffer,
    audioSeconds: number,
    reply: FastifyReply,
    client: ClientKind = "web",
    windowControl?: boolean,
    reportsResults = false,
    trigger: LookTrigger = "handsfree",
    extra: { session: Session | null; cancel?: AbortSignal; interrupted?: string } = { session: null },
  ) {
    // The page can give up mid-transcription (Escape, or the owner tapped the mic again).
    let hungUp = false;
    // Hanging up also calls off the transcription (and any second hearing) on the voice server.
    const hangUp = new AbortController();
    reply.raw.on("close", () => {
      if (!reply.raw.writableFinished) {
        hungUp = true;
        hangUp.abort();
      }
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
        model: "qwen3-asr",
        ok: fields.ok,
        latency_ms: Date.now() - started,
        ttft_ms: null,
        input_tokens: null,
        output_tokens: null,
        chars: fields.chars,
        audio_ms: Math.round(audioSeconds * 1000),
        detail: fields.detail,
        meta: JSON.stringify({ seconds, ...fields.meta }),
      });
    // Who's speaking, heard alongside the words: never more than EMBED_GRACE_MS past the transcript.
    const voice = deps.voice;
    const session = extra.session;
    const embedding: Promise<Embedding> | null = voice && session && voice.wants(session) ? voice.embed(wav, hangUp.signal) : null;
    // A failure here is the turn going on as unsure; never an unhandled rejection.
    embedding?.catch(() => undefined);
    let heard: Transcript;
    try {
      // The owner's own wake phrases ("Sis") are hotwords too, so a call by one comes out spelt the way address.ts looks for it.
      const own = wakePhrasesFrom(db.memory.wakePhrases()).map((wake) => wake.phrase.replace(/,/g, " "));
      // …and so are their own short names for the cast ("Elle").
      const names = spokenNames();
      const hints = {
        prefer: thread.voice_locale === "jp" ? ("ja" as const) : ("en" as const),
        ...(own.length || names.length > SPOKEN_NAMES.length ? { names: [...names, ...own] } : {}),
      };
      heard = await transcriber.transcribe(wav, hints, hangUp.signal);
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
    const embedded = embedding ? await embeddingWithin(embedding, Promise.resolve()) : null;

    // The unlock phrase this device was given, said by the owner's voice: unlocks it, and isn't a message.
    const phrase = voice && session && heard.text ? voice.phraseUnlock(session, heard.text, embedded, audioSeconds) : null;
    // A browser's new unlocked session: its cookie goes out with the stream's headers.
    if (phrase?.session.cookie && phrase.session.cookie !== session?.cookie) reply.raw.setHeader("set-cookie", unlockCookie(phrase.session.cookie));

    const sse = lazySse(reply);
    try {
      sse.emit("heard", heard);
      if (!heard.text) {
        sse.emit("unheard", { reason: "silence" });
        return;
      }
      if (phrase && deps.lock) {
        sse.emit("lock", { ...deps.lock.view(phrase.session), voiceUnlock: phrase.unlocked ? "unlocked" : "not-owner" });
        return;
      }
      const verdict = voice && session ? voice.verdict(session, embedded) : null;
      const who = voice && session ? voice.who(session, verdict ?? { kind: "unsure", score: null, why: "no-embedding" }) : undefined;
      // Only once voices are set up: who it was, for the page to show (never the embedding or a score).
      if (verdict && who && embedding) {
        sse.emit("voice", { identity: verdict.kind, ...("name" in verdict ? { name: verdict.name } : {}), ...(verdict.kind === "owner" || verdict.kind === "guest" ? { carried: Boolean(verdict.carried) } : {}), private: who.private });
      }
      await runTurn({
        who,
        cancel: extra.cancel,
        interrupted: extra.interrupted,
        thread,
        content: heard.text.slice(0, 20_000),
        source: "voice",
        speak: true,
        client,
        trigger,
        // Hanging up mid-turn also calls off a screen or camera picture not yet sent (capture.ts).
        signal: hangUp.signal,
        windowControl,
        reportsResults,
        emit: sse.emit,
      });
      // A sure owner turn on a device unlocked with the passcode: the clip may help recognise them next time.
      if (voice && session && verdict && who?.private) voice.adapt(session, verdict, embedded);
    } finally {
      sse.end();
    }
  }
}
