import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { fromNativeClient } from "./connectors/routes.ts";
import type { Db } from "./db.ts";
import { clearedUnlockCookie, PASSCODE, PHRASE_MAX_SECONDS, UNLOCK_COOKIE, unlockCookie, type Lock, type Session } from "./lock.ts";
import { LISTEN_BODY_LIMIT, readWav, TranscribeError, type Transcriber } from "./listen.ts";
import { whoFor, type TurnWho } from "./turn-who.ts";
import type { LogUsage } from "./usage.ts";
import {
  DEVICE_KINDS,
  EmbedError,
  embeddingWithin,
  identify,
  isDeviceKind,
  PROFILE_ROLES,
  VOICE_THRESHOLDS,
  type DeviceKind,
  type Embedder,
  type Embedding,
  type IdentityTracker,
  type VoiceIdStore,
  type VoiceVerdict,
} from "./voice-id.ts";

/**
 * Voices, the lock and its passcode over HTTP (docs/apps/ARCHITECTURE.md, "Knowing your voice, the
 * lock, and interrupting"): the 423 guard on private routes, the /api/voice-id and /api/lock routes,
 * and what a turn needs to know who it's from (`createVoiceTurns`).
 */

declare module "fastify" {
  interface FastifyRequest {
    /** Who is asking, for the lock (lock.ts `session`). Set on every request. */
    lockSession: Session | null;
  }
}

export const LOCKED = { error: "locked", reason: "locked" } as const;
const UNLOCK_NEEDED = { error: "locked", reason: "unlock-needed", message: "Unlock first." } as const;
export const PASSCODE_NEEDED = { error: "locked", reason: "passcode-needed", message: "Enter your passcode first." } as const;

/** Routes whose answers are the owner's private things: 423 while the lock is on and the session isn't unlocked. */
const PRIVATE_PREFIXES = ["/api/memories", "/api/reminders", "/api/notes", "/api/usage/", "/api/search", "/api/connectors/calls"];

export function isPrivateRoute(route: string | undefined): boolean {
  if (!route) return false;
  return PRIVATE_PREFIXES.some((prefix) => route === prefix || route.startsWith(prefix.endsWith("/") ? prefix : `${prefix}/`));
}

/**
 * The owner's settings, changed: 423 while the lock is on and the session isn't unlocked, like the private
 * routes. Connectors (turning on, config, tokens, sign-outs, removing, folders), the Capella friendship
 * reset, and linking phones. `PATCH /api/settings` decides in app.ts (a few look-only settings stay open).
 * Everything about the chat turn going on (messages, listen, speech, the Mac's answers to a turn) stays open.
 */
export function isOwnerWrite(method: string, route: string | undefined): boolean {
  if (!route || method === "GET" || method === "HEAD" || method === "OPTIONS") return false;
  // Tokens decide for themselves (connectors/routes.ts): the Mac app's restore after a hub start goes through.
  if (method === "PUT" && (route === "/api/connectors/:id/secrets" || route === "/api/connectors/:id/accounts/:account/secrets")) return false;
  if (route === "/api/connectors" || route.startsWith("/api/connectors/")) return true;
  return ["/api/mac/files/folders", "/api/friendship/reset", "/api/devices/pairing", "/api/devices/access", "/api/devices/:id"].includes(route);
}

/**
 * Changes that widen what she can reach (another chat backend, more connector access) need the passcode
 * typed in this session in the last five minutes while the lock is on, the same as turning it off:
 * an unlocked device left on the table isn't enough. A 423 `passcode-needed` asks the client to unlock
 * with the passcode (`POST /api/lock/unlock {passcode}`) and send it again.
 */
export function freshPasscodeOk(lock: Lock, request: FastifyRequest): boolean {
  return !lock.on() || lock.freshPasscode(sessionOf(lock, request).key);
}

/** The session asking (set by the guard; worked out again for a request that skipped it). */
export function sessionOf(lock: Lock, request: FastifyRequest): Session {
  return request.lockSession ?? lock.session(request);
}

/**
 * The Mac's own background traffic: what's playing, the sound output, a turn's results, the event stream,
 * health. None of it is the owner using the app, so it never keeps an unlocked session from timing out.
 */
const BACKGROUND_ROUTES = new Set([
  "POST /api/mac/now-playing",
  "POST /api/mac/audio-output",
  "POST /api/mac/results",
  "POST /api/mac/replies",
  "GET /api/events",
  "GET /api/health",
  "PUT /api/connectors/:id/secrets",
  "PUT /api/connectors/:id/accounts/:account/secrets",
]);

/**
 * Who is asking, on every request, and 423 {error: "locked"} for private routes while locked.
 * A request from an unlocked session keeps it unlocked for another idle period.
 * Register after device auth (device-routes.ts), so a device's token is known.
 */
export function registerLockGuard(app: FastifyInstance, deps: { lock: Lock }) {
  const { lock } = deps;
  app.decorateRequest("lockSession", null);
  app.addHook("onRequest", async (request, reply) => {
    const session = lock.session(request);
    request.lockSession = session;
    if (lock.isUnlocked(session.key) && !BACKGROUND_ROUTES.has(`${request.method} ${request.routeOptions.url}`)) lock.touch(session.key);
    if (!lock.on() || lock.privateOk(session.key)) return;
    if (isPrivateRoute(request.routeOptions.url) || isOwnerWrite(request.method, request.routeOptions.url)) return reply.code(423).send(LOCKED);
  });
}

/** Sends the unlock cookie when unlocking gave a browser a new session. */
function sendCookie(reply: FastifyReply, before: Session, after: Session) {
  if (after.cookie && after.cookie !== before.cookie) reply.header("set-cookie", unlockCookie(after.cookie));
}

/** What turns need from voices and the lock. */
/** A clip learned from must clear the owner's own bar by this much, at least (`adapt`). */
export const ADAPT_SCORE = Math.max(VOICE_THRESHOLDS.adaptAbove, VOICE_THRESHOLDS.ownerAccept + VOICE_THRESHOLDS.margin);
/** At most one learned clip per session in this long: a long session of a near-match can't drift the profile. */
export const ADAPT_EVERY_MS = 10 * 60_000;

export function createVoiceTurns(deps: { lock: Lock; store: VoiceIdStore; tracker: IdentityTracker; embedder: Embedder; db: Db; logUsage?: LogUsage; now?: () => Date }) {
  const { lock, store, tracker, embedder } = deps;
  const now = deps.now ?? (() => new Date());
  const adaptedAt = new Map<string, number>();
  const owner = () => store.owner();
  /** An owner with at least one sample: voices are set up. */
  const enrolled = () => {
    const found = owner();
    return Boolean(found && Object.values(store.counts(found.id)).some((n) => n > 0));
  };
  return {
    enrolled,
    /** Worth embedding this clip: someone is enrolled, or a phrase waits to be said. */
    wants(session: Session): boolean {
      return store.profiles().length > 0 || lock.phrasePending(session.key);
    },
    embed(wav: Buffer, signal?: AbortSignal): Promise<Embedding> {
      return embedder.embed(wav, signal);
    },
    /** Who the voice is, with this device's last verified voice carried over unsure turns. */
    verdict(session: Session, embedding: Embedding | null): VoiceVerdict {
      const raw = identify(embedding, store.profiles(), (id) => store.samples(id), session.deviceKind);
      return tracker.settle(session.key, raw);
    },
    who(session: Session, verdict: VoiceVerdict | null): TurnWho {
      return whoFor({ verdict, lockOn: lock.on(), sessionUnlocked: lock.isUnlocked(session.key), ownerName: owner()?.name, voices: enrolled() });
    },
    /**
     * The phrase this device was given, said in this turn, by a voice verified as the owner (not carried over):
     * unlocks it. Null when no phrase is waiting or it wasn't said (the turn goes on as usual).
     */
    phraseUnlock(session: Session, transcript: string, embedding: Embedding | null, audioSeconds = 0): { unlocked: boolean; session: Session } | null {
      // Peek first: a turn that doesn't say it leaves the phrase for the unlock route.
      if (!lock.phraseMatches(session.key, transcript)) return null;
      lock.takePhrase(session.key, transcript);
      // Waiting out wrong tries, or a long clip: not an unlock (and not a turn either).
      if (lock.waitMs() > 0 || audioSeconds > PHRASE_MAX_SECONDS) return { unlocked: false, session };
      const raw = identify(embedding, store.profiles(), (id) => store.samples(id), session.deviceKind);
      if (raw.kind !== "owner") {
        lock.recordVoiceFailure();
        return { unlocked: false, session };
      }
      return { unlocked: true, session: lock.unlock(session, "voice") };
    },
    /**
     * After a turn verified as the owner with a high score on a passcode-unlocked device: the clip may
     * join the owner's samples for this kind of device (the best ADAPT_CAP adapted ones are kept).
     */
    adapt(session: Session, verdict: VoiceVerdict, embedding: Embedding | null): boolean {
      if (!embedding || verdict.kind !== "owner" || verdict.carried) return false;
      if (verdict.score < ADAPT_SCORE || embedding.speechSeconds < VOICE_THRESHOLDS.enrollSpeechSeconds) return false;
      if (!lock.unlockedWithPasscode(session.key)) return false;
      const at = now().getTime();
      if (at - (adaptedAt.get(session.key) ?? -Infinity) < ADAPT_EVERY_MS) return false;
      adaptedAt.set(session.key, at);
      store.addSample({ profileId: verdict.profileId, deviceKind: session.deviceKind, embedding: embedding.embedding, model: embedding.model, seconds: embedding.seconds, source: "adapted", score: verdict.score }, now().toISOString());
      return true;
    },
  };
}

export type VoiceTurns = ReturnType<typeof createVoiceTurns>;

const profileHeader = z.union([
  z.literal("new-owner"),
  z.string().regex(/^new-guest:.{1,64}$/s),
  z.string().regex(/^\d+$/),
]);
const profilePatch = z
  .object({
    name: z.string().transform((value) => value.replace(/[\u0000-\u001f\u007f]/g, "").replace(/\s+/g, " ").trim()).pipe(z.string().min(1).max(64)).optional(),
    role: z.enum(PROFILE_ROLES).optional(),
  })
  .strict()
  .refine((value) => value.name !== undefined || value.role !== undefined, { message: "name or role required" });
const passcodeBody = z.object({ passcode: z.string().regex(PASSCODE, "4 to 8 digits"), current: z.string().max(16).optional() }).strict();
const unlockBody = z.union([z.object({ passcode: z.string().max(16) }).strict(), z.object({ biometric: z.literal(true) }).strict()]);
const lockSettingsBody = z
  .object({ on: z.boolean().optional(), idleMinutes: z.number().int().min(1).max(240).optional(), passcode: z.string().max(16).optional() })
  .strict()
  .refine((value) => value.on !== undefined || value.idleMinutes !== undefined, { message: "on or idleMinutes required" });

const decodeHeader = (value: unknown): string | undefined => {
  if (typeof value !== "string" || !value.trim()) return undefined;
  try {
    return decodeURIComponent(value).trim();
  } catch {
    return value.trim();
  }
};

export function registerVoiceLockRoutes(
  app: FastifyInstance,
  deps: { db: Db; lock: Lock; store: VoiceIdStore; tracker: IdentityTracker; embedder: Embedder; transcriber: Transcriber; voiceTurns: VoiceTurns; now?: () => Date },
) {
  const { db, lock, store, tracker, embedder, transcriber, voiceTurns } = deps;
  const now = deps.now ?? (() => new Date());

  /** Changing voices needs an unlocked session once there's a passcode to unlock with. */
  const guardOk = (session: Session) => !lock.hasPasscode() || lock.isUnlocked(session.key);

  const profileView = () =>
    store.profiles().map((profile) => ({ id: profile.id, name: profile.name, role: profile.role, samples: store.counts(profile.id), updated: profile.updated_at }));

  const view = (session: Session) => ({
    enabled: voiceTurns.enrolled(),
    model: { status: embedder.status?.() ?? "unknown", ready: embedder.status?.() === "ready" },
    profiles: profileView(),
    lock: lock.view(session),
    session: { kind: session.kind, deviceKind: session.deviceKind },
  });

  app.get("/api/voice-id", async (request) => view(sessionOf(lock, request)));
  app.get("/api/lock", async (request) => ({ lock: lock.view(sessionOf(lock, request)) }));

  /** The name the owner goes by: the header, their kept name, or "Owner". */
  const ownerName = (header: unknown) => {
    const given = decodeHeader(header);
    if (given) return given.slice(0, 64);
    const kept = db.memory.list({ kind: "preference", status: "active" }).find((memory) => memory.key === "name")?.content;
    return kept?.replace(/^.*?:\s*/, "").slice(0, 64) || "Owner";
  };

  app.patch("/api/voice-id/profiles/:id", async (request, reply) => {
    const session = sessionOf(lock, request);
    if (!guardOk(session)) return reply.code(423).send(UNLOCK_NEEDED);
    const id = Number((request.params as { id: string }).id);
    const parsed = profilePatch.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "bad body", reason: "invalid" });
    const updated = Number.isInteger(id) ? store.updateProfile(id, parsed.data, now().toISOString()) : undefined;
    if (!updated) return reply.code(404).send({ error: "That voice isn't there anymore.", reason: "not-found" });
    tracker.forget();
    return { profile: profileView().find((profile) => profile.id === id) };
  });

  app.delete("/api/voice-id/profiles/:id", async (request, reply) => {
    const session = sessionOf(lock, request);
    if (!guardOk(session)) return reply.code(423).send(UNLOCK_NEEDED);
    const id = Number((request.params as { id: string }).id);
    if (!Number.isInteger(id) || !store.deleteProfile(id)) return reply.code(404).send({ error: "That voice isn't there anymore.", reason: "not-found" });
    tracker.forget();
    return reply.code(204).send();
  });

  // "Delete all voice data": every profile and every recording's embedding.
  app.delete("/api/voice-id", async (request, reply) => {
    const session = sessionOf(lock, request);
    if (!guardOk(session)) return reply.code(423).send(UNLOCK_NEEDED);
    store.deleteAll();
    tracker.forget();
    return reply.code(204).send();
  });

  /** Unlocks the session and answers with the lock as it is now (and a cookie for a new browser session). */
  const unlocked = (request: FastifyRequest, reply: FastifyReply, session: Session, method: "passcode" | "voice" | "biometric") => {
    const after = lock.unlock(session, method);
    sendCookie(reply, session, after);
    // The Mac app's stage is a page in it: the app gets a browser session to hand its web view (cookie `nef_unlock`),
    // tied to the Mac app's own (lock.ts `unlockStage`): it replaces the last one and locks with the app.
    const stage = fromNativeClient(request) && after.kind === "mac" ? lock.unlockStage() : null;
    return { lock: lock.view(after), ...(stage?.cookie ? { stageCookie: { name: UNLOCK_COOKIE, value: stage.cookie } } : {}) };
  };

  const passcodeRefusal = (reply: FastifyReply, result: Awaited<ReturnType<Lock["checkPasscode"]>>) => {
    if (result.ok) return null;
    if (result.reason === "no-passcode") return reply.code(409).send({ error: "There's no passcode yet.", reason: "no-passcode" });
    if (result.reason === "wait") {
      const seconds = Math.ceil((result.retryAfterMs ?? 60_000) / 1000);
      return reply.code(429).header("retry-after", String(seconds)).send({ error: "Too many tries. Wait a little, then try again.", reason: "wait", retryAfter: seconds });
    }
    return reply.code(401).send({ error: "That passcode isn't right.", reason: "wrong", triesLeft: result.triesLeft ?? 0 });
  };

  // Set the passcode, or change it (with the current one, or a passcode unlock in the last five minutes).
  app.post("/api/lock/passcode", async (request, reply) => {
    const session = sessionOf(lock, request);
    const parsed = passcodeBody.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "The passcode is 4 to 8 digits.", reason: "invalid" });
    // The first passcode: only from the Mac app (or a session already unlocked), never a page or a phone someone picked up.
    if (!lock.hasPasscode() && !fromNativeClient(request) && !lock.isUnlocked(session.key)) {
      return reply.code(403).send({ error: "Set the passcode in the Mac app first.", reason: "local-only" });
    }
    if (lock.hasPasscode() && !lock.freshPasscode(session.key)) {
      if (parsed.data.current === undefined) return reply.code(423).send(PASSCODE_NEEDED);
      const refused = passcodeRefusal(reply, await lock.checkPasscode(parsed.data.current));
      if (refused) return refused;
    }
    await lock.setPasscode(parsed.data.passcode);
    return unlocked(request, reply, session, "passcode");
  });

  // Lock on or off, and how long an unlocked device stays unlocked while idle.
  app.patch("/api/lock/settings", async (request, reply) => {
    const session = sessionOf(lock, request);
    const parsed = lockSettingsBody.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "bad body", reason: "invalid" });
    const { on, idleMinutes, passcode } = parsed.data;
    if (on === true && !lock.hasPasscode()) return reply.code(409).send({ error: "Set a passcode first.", reason: "no-passcode" });
    // Turning it on: the Mac app, a session that's unlocked, or with the passcode (so nobody else can turn it on to lock the owner out).
    if (on === true && !lock.on() && !fromNativeClient(request) && !lock.isUnlocked(session.key)) {
      if (passcode === undefined) return reply.code(423).send(PASSCODE_NEEDED);
      const refused = passcodeRefusal(reply, await lock.checkPasscode(passcode));
      if (refused) return refused;
    }
    if (on === false && lock.on() && !lock.freshPasscode(session.key)) {
      if (passcode === undefined) return reply.code(423).send(PASSCODE_NEEDED);
      const refused = passcodeRefusal(reply, await lock.checkPasscode(passcode));
      if (refused) return refused;
    }
    if (idleMinutes !== undefined && !guardOk(session)) return reply.code(423).send(UNLOCK_NEEDED);
    if (idleMinutes !== undefined) lock.setIdleMinutes(idleMinutes);
    if (on !== undefined) lock.setOn(on);
    return { lock: lock.view(session) };
  });

  app.post("/api/lock/lock", async (request, reply) => {
    const session = sessionOf(lock, request);
    lock.lockSession(session);
    if (session.cookie) reply.header("set-cookie", clearedUnlockCookie());
    return { lock: lock.view(lock.session(request)) };
  });

  // A phrase to say for a voice unlock: two words, good for a minute, one try.
  // A page on this Mac with no cookie yet gets one here: the phrase is its own, not shared by every cookieless caller.
  app.get("/api/lock/phrase", async (request, reply) => {
    const asking = sessionOf(lock, request);
    if (!voiceTurns.enrolled()) return reply.code(409).send({ error: "Record your voice in Settings first.", reason: "no-voice" });
    const session = lock.browserFor(asking);
    sendCookie(reply, asking, session);
    const asked = (request.query as { lang?: string } | undefined)?.lang;
    // English unless a Japanese phrase is asked for by name: the easiest to read and say. A Japanese one
    // carries its romaji reading (`reading`).
    const lang = asked === "jp" || asked === "ja" ? "jp" : "en";
    return lock.issuePhrase(session, lang);
  });

  // "Forgot passcode": only from the Mac app, after the owner confirms there. The lock goes off; voices stay.
  app.post("/api/lock/reset-passcode", async (request, reply) => {
    if (!fromNativeClient(request)) return reply.code(403).send({ error: "That's done in the Mac app.", reason: "local-only" });
    lock.resetPasscode();
    return { lock: lock.view(lock.session(request)) };
  });

  app.register(async (scope) => {
    scope.addContentTypeParser(["audio/wav", "audio/x-wav", "audio/wave"], { parseAs: "buffer", bodyLimit: LISTEN_BODY_LIMIT }, (_request, body, done) => done(null, body));

    // Unlock: {passcode}, {biometric: true} from the Mac app, or a WAV of the phrase from GET /api/lock/phrase.
    scope.post("/api/lock/unlock", { bodyLimit: LISTEN_BODY_LIMIT }, async (request, reply) => {
      const session = sessionOf(lock, request);
      if (Buffer.isBuffer(request.body)) {
        const wavInfo = readWav(request.body);
        if ("error" in wavInfo) return reply.code(400).send({ error: wavInfo.error, reason: "bad-audio" });
        if (!lock.phrasePending(session.key)) return reply.code(409).send({ error: "Ask for a new phrase, then say it.", reason: "no-phrase" });
        const waiting = lock.waitMs();
        if (waiting > 0) return passcodeRefusal(reply, { ok: false, reason: "wait", retryAfterMs: waiting });
        if (wavInfo.seconds > PHRASE_MAX_SECONDS) {
          lock.takePhrase(session.key, "");
          return reply.code(400).send({ error: `Say just the two words: ${PHRASE_MAX_SECONDS} seconds at most.`, reason: "too-long" });
        }
        const embedding = voiceTurns.embed(request.body);
        // Handled here too: a failed transcript returns before the embedding is awaited.
        embedding.catch(() => undefined);
        let transcript: string;
        try {
          transcript = (await transcriber.transcribe(request.body, { prefer: lock.phraseLang(session.key) === "jp" ? "ja" : "en" })).text;
        } catch (error) {
          const failure = error instanceof TranscribeError ? error : new TranscribeError(502, "failed", String(error));
          return reply.code(failure.status).send({ error: failure.message, reason: failure.reason });
        }
        const heard = lock.takePhrase(session.key, transcript) === "heard";
        const voice = await embeddingWithin(embedding, Promise.resolve(), 10_000);
        const verdict = identify(voice, store.profiles(), (id) => store.samples(id), session.deviceKind);
        // A failed voice unlock is a wrong try: the same counter and waits as the passcode.
        if (!heard || verdict.kind !== "owner") {
          const failed = lock.recordVoiceFailure();
          if (failed.retryAfterMs) return passcodeRefusal(reply, { ok: false, reason: "wait", retryAfterMs: failed.retryAfterMs });
        }
        if (!heard) return reply.code(401).send({ error: "That didn't match the phrase. Ask for a new one and try again.", reason: "not-heard", heard: transcript });
        if (verdict.kind !== "owner") return reply.code(401).send({ error: "That didn't sound like you. Use your passcode.", reason: verdict.kind === "unsure" ? "unsure" : "not-owner" });
        return unlocked(request, reply, session, "voice");
      }
      const parsed = unlockBody.safeParse(request.body ?? {});
      if (!parsed.success) return reply.code(400).send({ error: "Send passcode, biometric, or the phrase as audio/wav.", reason: "invalid" });
      if ("biometric" in parsed.data) {
        // Touch ID is checked by the Mac app itself; only it can say so.
        if (!fromNativeClient(request)) return reply.code(403).send({ error: "Only the Mac app unlocks with Touch ID.", reason: "local-only" });
        return unlocked(request, reply, session, "biometric");
      }
      const refused = passcodeRefusal(reply, await lock.checkPasscode(parsed.data.passcode));
      if (refused) return refused;
      return unlocked(request, reply, session, "passcode");
    });

    // A recording for a voice: an existing profile's id, "new-owner", or "new-guest:<name>" (URL-encoded).
    scope.post("/api/voice-id/samples", { bodyLimit: LISTEN_BODY_LIMIT }, async (request, reply) => {
      const session = sessionOf(lock, request);
      if (!guardOk(session)) return reply.code(423).send(UNLOCK_NEEDED);
      if (!Buffer.isBuffer(request.body)) return reply.code(415).send({ error: "Send the recording as audio/wav", reason: "bad-audio" });
      const wavInfo = readWav(request.body);
      if ("error" in wavInfo) return reply.code(400).send({ error: wavInfo.error, reason: "bad-audio" });
      const which = profileHeader.safeParse(decodeHeader(request.headers["x-nef-profile"]));
      if (!which.success) return reply.code(400).send({ error: "x-nef-profile: a voice's id, new-owner, or new-guest:<name>", reason: "invalid" });
      const kindHeader = request.headers["x-nef-device-kind"];
      if (kindHeader !== undefined && !isDeviceKind(kindHeader)) return reply.code(400).send({ error: `x-nef-device-kind: one of ${DEVICE_KINDS.join(", ")}`, reason: "invalid" });
      // A phone's token says it's a phone, whatever it claims.
      const deviceKind: DeviceKind = session.kind === "mac" ? "mac" : session.kind === "device" ? session.deviceKind : isDeviceKind(kindHeader) ? kindHeader : session.deviceKind;
      const target = which.data;
      if (target === "new-owner" && store.owner()) return reply.code(409).send({ error: "There's already an owner voice. Add to it instead.", reason: "owner-exists" });
      const existing = /^\d+$/.test(target) ? store.profile(Number(target)) : undefined;
      if (/^\d+$/.test(target) && !existing) return reply.code(404).send({ error: "That voice isn't there anymore.", reason: "not-found" });
      let embedding: Embedding;
      try {
        embedding = await embedder.embed(request.body);
      } catch (error) {
        const failure = error instanceof EmbedError ? error : new EmbedError(502, "failed", String(error));
        return reply.code(failure.status).send({ error: failure.message, reason: failure.reason });
      }
      const speechSeconds = Math.round(embedding.speechSeconds * 10) / 10;
      if (embedding.speechSeconds < VOICE_THRESHOLDS.enrollSpeechSeconds) {
        return reply.code(422).send({
          error: "Too short.",
          reason: "too-short",
          quality: { speechSeconds, ok: false, note: "That was too short. Say a sentence or two, about five seconds." },
        });
      }
      const stamp = now().toISOString();
      const profile =
        existing ??
        (target === "new-owner"
          ? store.createProfile(ownerName(request.headers["x-nef-name"]), "owner", stamp)
          : store.createProfile(target.slice("new-guest:".length).replace(/\s+/g, " ").trim().slice(0, 64) || "Guest", "guest", stamp));
      store.addSample({ profileId: profile.id, deviceKind, embedding: embedding.embedding, model: embedding.model, seconds: embedding.seconds }, stamp);
      tracker.forget();
      const samples = store.counts(profile.id);
      return {
        profileId: profile.id,
        samples,
        quality: { speechSeconds, ok: true, note: samples[deviceKind] < 3 ? "Got it. A couple more from this device help." : null },
      };
    });
  });
}
