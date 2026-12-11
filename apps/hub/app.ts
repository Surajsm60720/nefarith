import { extraHostsFromEnv, registerRequestGuard } from "./request-guard.ts";
import { newThreadLocale, settingsPatch, type Settings } from "./settings.ts";
import { lookBlocked, lookDestination, lookLead } from "./capture.ts";
import { CAMERA_MODE_ENDS, createCameraMode } from "./camera-mode.ts";
import { useWakePhrases, wakePhrasesFrom } from "./address.ts";
import { shortNameOf, shortNamesFrom, useShortNames } from "./cast-names.ts";
import { clientKind, windowControlFrom } from "./app-actions.ts";
import { macResultBody, macResults, reportsResultsFrom } from "./mac-results.ts";
import { AUDIO_OUTPUT_KINDS, audioOutputs, musicState } from "./system-controls.ts";
import { macReplyBody, macRequests } from "./mac-requests.ts";
import { fromNativeClient } from "./connectors/routes.ts";
import { registerDeviceAuth, registerDeviceRoutes } from "./device-routes.ts";
import { isLocalRequest, type PhoneAccess } from "./devices.ts";
import { accessFromEnv, createPhoneAccess } from "./phone-access.ts";
import type { NetworkInterfaceInfo } from "node:os";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { z } from "zod";
import {
  AGENT_IDS,
  isAgentId,
  isVoiceLocale,
  listAgents,
  normalizeVoiceLocale,
  requireAgent,
  type AgentId,
  type AgentRecord,
  type VoiceLocale,
} from "./agents.ts";
import type { Config } from "./config.ts";
import { presenceFor } from "./clock.ts";
import type { Db, Message } from "./db.ts";
import { clipReady, createLiveSpeech, followClip } from "./live-speech.ts";
import { createTranscriber, registerListenRoute, type Transcriber } from "./listen.ts";
import { MEMORY_KINDS, MEMORY_STATUSES, MemoryRejected, normalizeMemoryKey, type MemoryUpdateResult, type SaveResult } from "./memory-store.ts";
import { createTurnLock, DELETE_BUSY, THREAD_BUSY } from "./turn-lock.ts";
import { activeAgentFor, createTurnRunner, forClient } from "./run-turn.ts";
import { createSpeechJobs } from "./speech-job.ts";
import { registerReminderRoutes } from "./reminder-routes.ts";
import { registerSpeakerRoutes, stopCancelsReadBack } from "./speaker-routes.ts";
import { registerNoteRoutes } from "./note-routes.ts";
import { registerLiveChanges } from "./live-changes.ts";
import { registerSearchRoutes } from "./search-routes.ts";
import { registerConnectorRoutes } from "./connectors/routes.ts";
import { createReminderComposer } from "./reminder-voice.ts";
import { ownerTimeZone, startReminderScheduler } from "./reminders.ts";
import { createEventStream, lazySse } from "./sse.ts";
import { FRIENDSHIP_DAILY_CAP, friendshipLevel, useHouseLanguage } from "./turn-context.ts";
import type { createSpeechCache } from "./speech-cache.ts";
import { getSpeechError } from "./voice.ts";
import { createTranslator, type Translate } from "./anthropic.ts";
import type { ChatClient, ChatDescription } from "./chat-backend.ts";
import type { ChatChoice } from "./settings.ts";
import { createGlosser } from "./gloss.ts";
import type { createVoice } from "./voice.ts";
import { createUsageLog, eventCost, eventRequests, summarizeDaily } from "./usage.ts";
import { dayKey, eventDetail, safeTimeZone, usageCsv, usageReport } from "./usage-report.ts";
import { designFor } from "./delivery.ts";
import { createVoiceModels, registerVoiceModelRoutes, type VoiceModels } from "./voice-models.ts";
import { createLock, lockedReminder, lockedReminderLine } from "./lock.ts";
import { createEmbedder, createIdentityTracker, type Embedder } from "./voice-id.ts";
import { createVoiceTurns, freshPasscodeOk, LOCKED, PASSCODE_NEEDED, registerLockGuard, registerVoiceLockRoutes, sessionOf } from "./voice-lock-routes.ts";
import { applyInterrupt, interruptedNote, interruptSchema, type Interrupt } from "./interrupt.ts";
import type { TakeThread } from "./listen.ts";

/** `roundtable`: "Invite everyone", a chat where all five are present (roundtable.ts). */
const threadBody = z.object({ title: z.string().optional(), roundtable: z.boolean().optional() });
const TITLE_MAX = 80;
const sessionBody = z
  .object({
    voiceLocale: z.enum(["en", "jp"]).optional(),
    title: z
      .string()
      .transform((value) => value.replace(/\s+/g, " ").trim())
      .pipe(z.string().min(1, "title can't be empty").max(TITLE_MAX, `title can be at most ${TITLE_MAX} characters`))
      .optional(),
  })
  .refine((value) => value.voiceLocale !== undefined || value.title !== undefined, {
    message: "title or voiceLocale required",
  });
const threadId = z.string().trim().min(1).max(64);
const deleteThreadsBody = z.union([
  z.object({ ids: z.array(threadId).min(1, "pick at least one chat").max(500) }).strict(),
  z.object({ olderThanDays: z.number().int().min(1).max(3650) }).strict(),
]);
const restoreThreadsBody = z.object({ ids: z.array(threadId).min(1).max(500) }).strict();
const DAY_MS = 86_400_000;
/** Bumped when the API changes in a way an older phone app can't follow; in GET /api/health. */
export const API_VERSION = 1;
/** How long a deleted chat can be brought back before it is purged. */
export const UNDO_MS = 30_000;
const handoffBody = z.object({
  agentId: z.string().trim().min(1),
  reason: z.string().trim().max(200).optional(),
});
const messageBody = z.object({
  content: z.string().trim().min(1).max(20_000),
  /** Speak the reply while it streams. */
  speak: z.boolean().optional(),
  /** They talked over her reply (interrupt.ts): what was playing and what they heard of it. */
  interrupted: interruptSchema.optional(),
});

const blankToUndefined = (value: unknown) => (value === "" ? undefined : value);
const memoryKind = z.enum(MEMORY_KINDS);
const memoryContent = z.string().trim().min(1).max(500);
const memoryKey = z.string().trim().max(64).nullable();
const memoryQuery = z.object({
  kind: z.preprocess(blankToUndefined, memoryKind.optional()),
  status: z.preprocess(blankToUndefined, z.enum(MEMORY_STATUSES).optional()),
});
const memoryBody = z.object({ content: memoryContent, kind: memoryKind.optional(), key: memoryKey.optional() });
const memoryPatch = z
  .object({
    content: memoryContent.optional(),
    kind: memoryKind.optional(),
    key: memoryKey.optional(),
    status: z.enum(["active", "completed", "archived"]).optional(),
  })
  .refine((value) => Object.values(value).some((field) => field !== undefined), { message: "nothing to change" });

/**
 * `reason`: "reply" when the owner is answering (sent a message, started talking), "replay" when they
 * asked to hear it again, "moved" when her voice moved to another device (the owner is still there,
 * and may answer from that one). Anything else, or none, is a cut-off (Escape, voice off, another chat).
 */
const speechStopBody = z.object({
  ids: z.array(z.string().min(1).max(100)).min(1).max(50),
  reason: z.enum(["reply", "replay", "moved", "cutoff"]).optional(),
});
const speakBody = z.object({
  messageId: z.string().optional(),
  voiceLocale: z.enum(["en", "jp"]).optional(),
});
const USAGE_KINDS = ["llm", "tts", "handoff", "stt", "error", "info"] as const;
const isoTime = z.string().max(40).refine((value) => !Number.isNaN(Date.parse(value)), "must be a date and time");
/** A Logs range: `from`/`to` (any ISO time; default the last 24 hours) and the viewer's time zone. */
const usageRange = z.object({
  from: isoTime.optional(),
  to: isoTime.optional(),
  tz: z.string().max(64).optional(),
});
const usageQuery = usageRange.extend({
  limit: z.coerce.number().int().min(1).max(500).optional(),
  /** One kind, or several comma-separated ("llm,error"). */
  kind: z
    .string()
    .max(80)
    .optional()
    .transform((value) => (value ? value.split(",").map((kind) => kind.trim()).filter(Boolean) : []))
    .refine((kinds) => kinds.every((kind) => (USAGE_KINDS as readonly string[]).includes(kind)), "unknown kind"),
  /** Continue after this event: "<created_at>|<id>" from the last row of the previous page. */
  before: z.string().max(120).optional(),
});
/** The longest range the Logs ask for in one go: a little over a year. */
const MAX_RANGE_MS = 400 * 86_400_000;

function resolveRange(query: { from?: string; to?: string; tz?: string }, now = Date.now()) {
  const to = query.to ? Date.parse(query.to) : now;
  let from = query.from ? Date.parse(query.from) : to - 86_400_000;
  if (from > to) from = to;
  if (to - from > MAX_RANGE_MS) from = to - MAX_RANGE_MS;
  return { from: new Date(from).toISOString(), to: new Date(to).toISOString(), timeZone: safeTimeZone(query.tz) };
}

type Deps = {
  cfg: Config;
  db: Db;
  /** The chat backend: Anthropic, or a switchable one (chat-backend.ts) that follows the `chat` setting. */
  anthropic: ChatClient & { use?(choice: ChatChoice): void; describe?(): ChatDescription };
  voice: ReturnType<typeof createVoice>;
  speechCache: ReturnType<typeof createSpeechCache>;
  agents: Map<AgentId, AgentRecord>;
  /** Speech-to-text; defaults to the local voice server. */
  transcriber?: Transcriber;
  /** Speaker embeddings for knowing voices (voice-id.ts); defaults to the local voice server. */
  embedder?: Embedder;
  /** English glosses of Japanese lines; defaults to Haiku through the hub's key. */
  translate?: Translate;
  /** Undo window for deleted chats; defaults to UNDO_MS. */
  undoMs?: number;
  /** The clock reminders run on; defaults to the real one. */
  now?: () => Date;
  /** The owner's time zone for reminders; defaults to the Mac's. */
  timeZone?: string;
  /** How often due reminders are checked; defaults to 5 s (REMINDER_TICK_MS). */
  reminderIntervalMs?: number;
  /** How long a cancelled reminder can be restored; defaults to 10 minutes. */
  reminderUndoMs?: number;
  /**
   * The short call that puts a fired reminder in her own words (the fast
   * model, 4 s at most). Without it, reminders go off with the templated line.
   */
  reminderWords?: Translate;
  /** Which speech models are installed (voice-models.ts); defaults to asking the voice CLI. */
  voiceModels?: VoiceModels;
  /** Where phones can reach this hub (hub-network.ts); defaults to this machine's interfaces and the Tailscale CLI. */
  network?: {
    tailscaleName?: () => Promise<string | null>;
    interfaces?: () => NodeJS.Dict<NetworkInterfaceInfo[]>;
    /** The phone listener's port; defaults to cfg.port (tests use 0). */
    phonePort?: number;
    /** Which connections the phone listener takes; defaults to phone-access.ts `allowedSource`. */
    allowSource?: (address: string | undefined, access: PhoneAccess) => boolean;
  };
};

const zodError = (error: z.ZodError) =>
  error.issues.map((issue) => (issue.path.length ? `${issue.path.join(".")}: ${issue.message}` : issue.message)).join("; ");

function hubPresence(agents: Map<AgentId, AgentRecord>) {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const cue = presenceFor(new Date(), zone);
  // Each companion's own idle line for this time of day.
  const lines = Object.fromEntries([...agents.values()].map((agent) => [agent.id, agent.idleLines[cue.slot]]));
  return { slot: cue.slot, emotion: cue.emotion, line: cue.line, lines };
}

export async function createApp(deps: Deps): Promise<FastifyInstance> {
  const { cfg, db, anthropic, voice, speechCache, agents } = deps;
  const undoMs = deps.undoMs ?? UNDO_MS;
  const liveSpeech = createLiveSpeech();
  // Turns read the owner's own wake phrases ("Sis" for Yuri) and the house reply
  // language from this hub's database, fresh each time, so a change counts from the next message.
  useWakePhrases(() => wakePhrasesFrom(db.memory.wakePhrases()));
  // …and their own short names ("Elle" for Capella), for addressing and the companions' prompts.
  useShortNames(() => shortNamesFrom(db.memory.shortNames()));
  useHouseLanguage(() => db.settings.resolve().replyLanguage.value);
  const app = Fastify({ logger: false });
  registerRequestGuard(app, extraHostsFromEnv(process.env.NEF_ALLOWED_HOSTS));
  // Then who: this machine as before, other machines only with a linked device's token (device-routes.ts).
  registerDeviceAuth(app, { devices: db.devices, now: deps.now });
  // Then the lock (lock.ts): who is asking for it, and 423 on private routes while locked.
  const lock = createLock({ store: db.lock, now: deps.now ? () => deps.now!().getTime() : undefined });
  registerLockGuard(app, { lock });
  const logUsage = createUsageLog(db);
  const speech = createSpeechJobs({
    cfg,
    voice,
    speechCache,
    // The render is what a paid voice charges for; a later Play from the cache logs as not billable.
    onRender: (render) =>
      logUsage({
        kind: "tts",
        thread_id: render.threadId,
        message_id: render.messageId,
        agent_id: render.agentId,
        provider: cfg.speech,
        model: render.engine ?? render.voiceId,
        latency_ms: render.wallMs,
        ttft_ms: null,
        input_tokens: null,
        output_tokens: null,
        chars: render.chars,
        audio_ms: render.audioMs,
        detail: `render voice=${render.voiceId} locale=${render.locale}`,
        meta: JSON.stringify({ render: true, billable: true, locale: render.locale, voice: render.voiceId }),
      }),
  });
  const { speechJob, prepareSpeech } = speech;
  // Camera mode (camera-mode.ts): one per hub, in memory. Turns read and change it; so do the routes below.
  const cameraMode = createCameraMode();
  const runTurn = createTurnRunner({
    cameraMode,
    cfg,
    db,
    anthropic,
    agents,
    liveSpeech,
    speech,
    logUsage,
    log: app.log,
    now: deps.now,
  });
  const turnLock = createTurnLock();
  // Knowing voices (voice-id.ts): who a spoken turn is from, carried a few minutes per device.
  const embedder = deps.embedder ?? createEmbedder(cfg);
  const identity = createIdentityTracker(deps.now ? () => deps.now!().getTime() : undefined);
  const voiceTurns = createVoiceTurns({ lock, store: db.voiceId, tracker: identity, embedder, db, logUsage, now: deps.now });
  const transcriber = deps.transcriber ?? createTranscriber(cfg);
  /**
   * May this request's `interrupted` change the chat: only from a session that may see its private things.
   * A locked session gets 423 for a chat with private things in it; in a chat only guests have used, its
   * `interrupted` is ignored (the message goes on as a plain one).
   */
  const interruptFor = (request: FastifyRequest, threadId: string, interrupt: Interrupt | null): Interrupt | null | "locked" => {
    if (!interrupt || lock.privateOk(sessionOf(lock, request).key)) return interrupt;
    return db.threadHasPrivate(threadId) ? "locked" : null;
  };
  /**
   * Takes the chat for a new turn. With an interruption, the turn still running in it is called off
   * first, and her reply is cut back to what they heard (interrupt.ts).
   */
  const takeThread: TakeThread = async (threadId: string, interrupt: Interrupt | null) => {
    if (!interrupt) {
      const release = turnLock.acquire(threadId);
      return release ? { release } : null;
    }
    // Stop the voice first: the server is free for what comes next even while the turn winds down.
    liveSpeech.stop(interrupt.speechIds);
    try {
      db.connectors.speechStopped(interrupt.speechIds);
    } catch {
      // Stopping the voice comes first either way.
    }
    const release = await turnLock.takeOver(threadId);
    if (!release) return null;
    try {
      const applied = applyInterrupt({ db, liveSpeech, forgetAudio: (ids) => speechCache.forget(ids) }, threadId, interrupt);
      return { release, interrupted: applied ? interruptedNote(applied.heard) : undefined };
    } catch (error) {
      release();
      throw error;
    }
  };
  const glosser = createGlosser({
    store: db.glosses,
    getMessage: (id) => db.getMessage(id),
    translate: deps.translate ?? anthropic.translate ?? createTranslator(cfg),
    logUsage,
  });
  registerListenRoute(app, {
    db,
    runTurn,
    turnLock,
    transcriber,
    logUsage,
    takeThread,
    interruptFor,
    voice: voiceTurns,
    lock,
  });
  registerVoiceLockRoutes(app, { db, lock, store: db.voiceId, tracker: identity, embedder, transcriber, voiceTurns, now: deps.now });
  /** May this request see the owner's private things: the lock is off, or its session is unlocked. */
  const privateOk = (request: FastifyRequest) => lock.privateOk(sessionOf(lock, request).key);
  /** A locked request asking for a message with private things in it: 423. */
  const lockedMessage = (request: FastifyRequest, message: Message | undefined) => Boolean(message && message.is_private !== 0 && !privateOk(request));

  function agentForMessage(message: Message): AgentRecord {
    if (message.agent_id && isAgentId(message.agent_id)) {
      return activeAgentFor(agents, message.agent_id);
    }
    return requireAgent(agents, "nef");
  }

  function localeForThread(thread: { voice_locale?: string | null }): VoiceLocale {
    return normalizeVoiceLocale(thread.voice_locale);
  }

  // Settings every surface shares (settings.ts). Keys are never here. `lookTo`: where a screen or camera
  // picture would go with the chat backend set now (capture.ts), for the Settings note beside the switches.
  const withLookTo = (settings: Settings) => ({ ...settings, lookTo: lookDestination(settings.chat.value, cfg.anthropicBaseUrl) });
  app.get("/api/settings", async () => withLookTo(db.settings.resolve()));

  app.patch("/api/settings", async (request, reply) => {
    const parsed = settingsPatch.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send(zodError(parsed.error));
    // Looking at the screen or through the camera (capture.ts) is turned on only in the Mac app; anyone may turn it off.
    const native = fromNativeClient(request);
    if ((parsed.data.lookScreen === "on" || parsed.data.lookCamera === "on") && !native) {
      return reply.code(403).send({ error: "Only the Mac app can turn this on, in its Settings under Permissions." });
    }
    // Sound, screen and music (system-controls.ts) acts only on the Mac: only its own Settings turn it on (or clear it back to
    // the default, which is on); anyone may turn it off.
    if (parsed.data.systemControls !== undefined && parsed.data.systemControls !== "off" && !native) {
      return reply.code(403).send({ error: "Only the Mac app can turn this on, in its Settings under Permissions." });
    }
    // Locked: only how this surface looks and whether replies are spoken; the rest is the owner's (423).
    const session = sessionOf(lock, request);
    if (!lock.privateOk(session.key) && Object.keys(parsed.data).some((key) => key !== "speakReplies" && key !== "appearance")) {
      return reply.code(423).send(LOCKED);
    }
    // Another chat backend, or connectors switched on: the passcode typed in the last five minutes, like turning the lock off.
    const current = db.settings.resolve();
    const newChat = parsed.data.chat !== undefined && (parsed.data.chat === null ? current.chat.source === "owner" : JSON.stringify(parsed.data.chat) !== JSON.stringify(current.chat.value));
    const moreConnectors = parsed.data.connectors !== undefined && parsed.data.connectors !== "off" && current.connectors.value === "off";
    if ((newChat || moreConnectors) && !freshPasscodeOk(lock, request)) return reply.code(423).send(PASSCODE_NEEDED);
    const changed = db.settings.apply(parsed.data);
    // A chat backend changed anywhere but the Mac app turns both look switches off in the same request
    // (no await between): a stolen phone token can't point pictures at a server of its choosing. The Mac
    // app's own pick, or its switch turned on beside the "pictures go to <host>" line, lets them go there.
    if (changed.includes("chat") && !native) {
      for (const key of db.settings.apply({ lookScreen: "off", lookCamera: "off" })) if (!changed.includes(key)) changed.push(key);
    }
    if (changed.includes("chat") || (native && (parsed.data.lookScreen === "on" || parsed.data.lookCamera === "on"))) db.settings.markChat(native ? "macos" : "other");
    const settings = db.settings.resolve();
    // The camera switch went off (here, on a phone, or with a chat backend changed elsewhere): camera mode ends with it.
    if (changed.includes("lookCamera") && settings.lookCamera.value !== "on") cameraMode.stop("switch_off");
    // A new chat backend, even the Mac app's own pick: camera mode goes on only if a picture may go to it.
    if (changed.includes("chat") && lookBlocked("camera", { client: "macos", settings, chatConfirmed: db.settings.chatConfirmed() })) cameraMode.stop("chat_changed");
    // Open pages (the Mac's stage too) follow a change made on another surface: speaking replies, the language,
    // and the camera switch (the stage's camera button shows only while it's on).
    if (changed.length) events.broadcast("settings", { changed, speakReplies: settings.speakReplies, replyLanguage: settings.replyLanguage, lookCamera: settings.lookCamera });
    // A new voice set takes effect on the next line she says, without a restart.
    if (changed.includes("speech")) (voice as { use?: (slot: Config["speech"]) => void }).use?.(settings.speech.value);
    // A new chat backend answers the next turn, also without a restart. Keys stay in the environment.
    if (changed.includes("chat")) anthropic.use?.(settings.chat.value);
    // The connectors master switch: pages refetch the list.
    if (changed.includes("connectors")) db.connectors.notify("master");
    return { settings: withLookTo(settings), changed };
  });

  // Which speech models are on this machine, for the web Settings tab (read-only).
  const voiceDesigns = () => [...agents.values()].map(designFor);
  registerVoiceModelRoutes(app, {
    models: deps.voiceModels ?? createVoiceModels({ root: cfg.root, designs: voiceDesigns }),
    designs: voiceDesigns,
  });

  // Only the Mac app (local, `x-nef-client: macos`, no Origin) posts under /api/mac/: a page gets 403.
  const onlyTheMac = async (request: FastifyRequest, reply: FastifyReply) => {
    if (!fromNativeClient(request)) return reply.code(403).send({ error: "Only the Mac app answers these." });
  };
  // The Mac app says what came of an app or window action it was sent (mac-results.ts); the turn is waiting.
  app.post("/api/mac/results", { onRequest: onlyTheMac }, async (request, reply) => {
    const parsed = macResultBody.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "id and status required" });
    return { waiting: macResults.report(parsed.data) };
  });

  // The Mac app's answer to a request the hub sent it on its event stream (mac-requests.ts:
  // Apple Calendar). Only the Mac app sends these; a page gets 403.
  // A screen or camera picture (capture.ts) comes back this way, so it takes a bigger body than the 1 MB default.
  // Refused before the body is read: a page can't make the hub parse 4 MB to hear no.
  // The Mac's sound went to headphones or back to the speakers (system-controls.ts): her next reply may mention it once.
  // Only the Mac app sends it, and only with "Notice headphones" on there.
  const audioOutputBody = z.object({ name: z.string().trim().min(1).max(80), kind: z.enum(AUDIO_OUTPUT_KINDS), headphones: z.boolean() }).strict();
  app.post("/api/mac/audio-output", { onRequest: onlyTheMac }, async (request, reply) => {
    const parsed = audioOutputBody.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "name, kind and headphones required" });
    audioOutputs.set(parsed.data);
    return { ok: true };
  });

  // Whether music is playing on the Mac (MediaWatch.swift): bare "next one", "it's too loud" are read only while it is.
  app.post("/api/mac/now-playing", { onRequest: onlyTheMac }, async (request, reply) => {
    const parsed = z.object({ playing: z.boolean() }).strict().safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "playing required" });
    musicState.set(parsed.data.playing);
    return { ok: true };
  });

  app.post("/api/mac/replies", { bodyLimit: 4 * 1024 * 1024, onRequest: onlyTheMac }, async (request, reply) => {
    const parsed = macReplyBody.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "id and ok required" });
    return { waiting: macRequests.report(parsed.data) };
  });

  // Camera mode (camera-mode.ts): on only from the Mac app (its stage button goes through the app, or the owner's own
  // words from the Mac, run-turn.ts), and only with the camera switch on and a chat model a picture may go to.
  // Off from anywhere, a phone or a browser too. Every change goes out as `camera_mode` on /api/events.
  const cameraModeBody = z.object({ on: z.boolean(), reason: z.enum(CAMERA_MODE_ENDS).optional() }).strict();
  app.get("/api/camera-mode", async () => cameraMode.view());
  app.post("/api/camera-mode", async (request, reply) => {
    const parsed = cameraModeBody.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "on (true or false) required" });
    if (!parsed.data.on) {
      cameraMode.stop(parsed.data.reason ?? "owner");
      return { cameraMode: cameraMode.view() };
    }
    if (!fromNativeClient(request)) return reply.code(403).send({ error: "Only the Mac app can turn the camera on." });
    const blocked = lookBlocked("camera", { client: "macos", settings: db.settings.resolve(), chatConfirmed: db.settings.chatConfirmed() });
    if (blocked) return reply.code(409).send({ error: lookLead("camera", blocked, "en"), reason: blocked });
    cameraMode.start();
    return { cameraMode: cameraMode.view() };
  });

  app.get("/api/health", async (request) => {
    // Open to anyone who can reach the hub, so a phone can tell it found the right one; the rest is for linked devices.
    if (!isLocalRequest(request) && !request.device) return { ok: true, apiVersion: API_VERSION, hub: db.devices.hub() };
    const [model, voiceHealth] = await Promise.all([anthropic.health(), voice.health()]);
    return {
      ok: true,
      apiVersion: API_VERSION,
      hub: db.devices.hub(),
      model,
      // Which backend answers: provider, models and address (never a key).
      chat: anthropic.describe?.() ?? { provider: "anthropic", model: cfg.modelFast, baseUrl: null },
      voice: voiceHealth,
      presence: hubPresence(agents),
      agents: listAgents(agents).map((agent) => agent.id),
    };
  });

  // Cheap, no network: who started this hub, so the Mac app can tell its own orphan
  // from a hub running in a terminal.
  app.get("/api/health/identity", async () => ({
    pid: process.pid,
    launcher: process.env.NEF_LAUNCHER?.trim() || "terminal",
    // Which hub this is, kept across restarts: the id phones are paired with (devices.ts).
    hub: db.devices.hub(),
  }));

  app.get("/api/agents", async () => {
    return { agents: listAgents(agents) };
  });

  /** Names the Logs show: a companion's display name, a chat's title (null once it's gone). */
  const usageNames = {
    agent: (id: string) => agents.get(id as AgentId)?.displayName ?? id,
    chat: (id: string) => db.getThread(id)?.title ?? null,
  };
  /** An event as the Logs list it: its columns, its cost part by part, and what its meta says, read once here. */
  const listedEvent = (event: ReturnType<typeof db.listUsageEvents>[number]) => {
    const detail = eventDetail(event);
    // Tokens part by part, summed over its requests, so no client re-reads meta to find them.
    const tokens = eventRequests(event).reduce(
      (sum, r) => ({ input: sum.input + r.input, output: sum.output + r.output, cacheRead: sum.cacheRead + r.cacheRead, cacheWrite5m: sum.cacheWrite5m + r.cacheWrite5m, cacheWrite1h: sum.cacheWrite1h + r.cacheWrite1h }),
      { input: 0, output: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 },
    );
    return { ...event, estimatedUsd: detail.cost?.total ?? null, tokens, ...detail };
  };

  /**
   * One page of events in a range, newest first. Without `from`/`to` it lists the newest events of any
   * time, as before (older apps ask that way). `kind` takes several ("llm,error").
   */
  app.get("/api/usage/events", async (request, reply) => {
    const parsed = usageQuery.safeParse(request.query ?? {});
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "bad query" });
    const { limit = 100, kind: kinds, before } = parsed.data;
    const ranged = parsed.data.from || parsed.data.to;
    const range = ranged ? resolveRange(parsed.data) : { from: "0000", to: "9999", timeZone: safeTimeZone(parsed.data.tz) };
    const [beforeAt, beforeId] = before?.split("|") ?? [];
    const events = db.usagePage({
      from: range.from,
      to: range.to,
      kinds,
      limit: limit + 1,
      before: beforeAt && beforeId ? { created_at: beforeAt, id: beforeId } : null,
    });
    const page = events.slice(0, limit);
    const last = page.at(-1);
    return {
      events: page.map(listedEvent),
      next: events.length > limit && last ? `${last.created_at}|${last.id}` : null,
    };
  });

  /** Totals, breakdowns and a chart series for a range: what the Logs show above the list. */
  app.get("/api/usage/report", async (request, reply) => {
    const parsed = usageRange.safeParse(request.query ?? {});
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "bad query" });
    const range = resolveRange(parsed.data);
    return usageReport(db.usageBetween(range.from, range.to), range, usageNames);
  });

  /** Every event in a range as CSV, for the cost study. */
  app.get("/api/usage/export.csv", async (request, reply) => {
    const parsed = usageRange.safeParse(request.query ?? {});
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "bad query" });
    const range = resolveRange(parsed.data);
    // Named for the owner's own days: the first day, and the day holding the range's last moment.
    const lastMoment = new Date(Math.max(Date.parse(range.from), Date.parse(range.to) - 1)).toISOString();
    const name = `nefarith-usage-${dayKey(range.from, range.timeZone)}-to-${dayKey(lastMoment, range.timeZone)}.csv`;
    return reply
      .header("content-type", "text/csv; charset=utf-8")
      .header("content-disposition", `attachment; filename="${name}"`)
      .header("cache-control", "no-store")
      .send(usageCsv(db.usageBetween(range.from, range.to), range.timeZone, usageNames));
  });

  /** Today's totals, as older apps ask for them. The Logs use /api/usage/report now. */
  app.get("/api/usage/daily", async () => {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    const events = db.listUsageEvents({ limit: 500, since: start.toISOString() });
    return {
      day: start.toISOString().slice(0, 10),
      summary: summarizeDaily(events),
      events: events.slice(0, 80).map((event) => ({ ...event, estimatedUsd: eventCost(event)?.total ?? null })),
    };
  });

  app.get("/api/threads", async (request) => {
    const threads = db.listThreads();
    if (privateOk(request)) return { threads };
    // Locked: a chat with private things in it shows, but not its title (`locked`), and opening it is 423.
    const closed = db.privateThreadIds();
    return { threads: threads.map((thread) => (closed.has(thread.id) ? { ...thread, title: "Locked chat", locked: true } : thread)) };
  });

  /** While locked, a chat with private things in it can't be renamed, deleted or brought back either. */
  const lockedOut = (request: FastifyRequest, ids: string[]) => !privateOk(request) && ids.some((id) => db.threadHasPrivate(id));

  app.post("/api/threads", async (request, reply) => {
    const parsed = threadBody.safeParse(request.body ?? {});
    const rawTitle = parsed.success ? parsed.data.title?.trim() : "";
    const roundtable = parsed.success && parsed.data.roundtable === true;
    const title = rawTitle ? rawTitle.slice(0, 80) : roundtable ? "Roundtable" : "New chat";
    const now = new Date().toISOString();
    const thread = db.createThread(randomUUID(), title, now, "nef", newThreadLocale(db.settings.resolve().replyLanguage.value), roundtable);
    return reply.code(201).send({ thread });
  });

  app.get("/api/threads/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    const thread = db.getThread(id);
    if (!thread) return reply.code(404).send({ error: "Thread not found" });
    if (!privateOk(request) && db.threadHasPrivate(thread.id)) return reply.code(423).send(LOCKED);
    // Glosses ride alongside, for display; they are never part of a message or a model turn.
    return { thread, messages: db.listMessages(thread.id).map(forClient), glosses: db.glosses.forThread(thread.id) };
  });

  app.patch("/api/threads/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    const thread = db.getThread(id);
    if (!thread) return reply.code(404).send({ error: "Thread not found", reason: "not-found" });
    if (lockedOut(request, [thread.id])) return reply.code(423).send(LOCKED);
    const parsed = sessionBody.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: zodError(parsed.error), reason: "invalid" });
    }
    const now = new Date().toISOString();
    let updated = thread;
    if (parsed.data.title !== undefined) {
      updated = db.renameThread(thread.id, parsed.data.title) ?? updated;
    }
    if (parsed.data.voiceLocale !== undefined) {
      updated = db.setVoiceLocale(thread.id, parsed.data.voiceLocale, now) ?? updated;
    }
    return { thread: updated };
  });

  // ---- Deleting chats: soft delete, a short undo window, then a purge. ----

  const purgeTimers = new Set<NodeJS.Timeout>();
  /** Purge what is past its undo window, and let go of its cached audio. */
  const purgeExpired = () => {
    const purged = db.purgeDeletedThreads(new Date(Date.now() - undoMs).toISOString());
    speechCache.forget(purged.messageIds);
    liveSpeech.forget(purged.messageIds);
    return purged;
  };
  const schedulePurge = (delayMs = undoMs) => {
    const timer = setTimeout(() => {
      purgeTimers.delete(timer);
      try {
        purgeExpired();
      } catch (error) {
        app.log.error(error, "purge of deleted chats failed");
      }
    }, Math.max(0, delayMs) + 50);
    timer.unref();
    purgeTimers.add(timer);
  };
  const purgeAtFor = (deletedAt: string) => new Date(Date.parse(deletedAt) + undoMs).toISOString();

  // On start: what ran out while the hub was down goes now; the rest keeps the
  // time it had left, so a restart never cuts an Undo short.
  purgeExpired();
  for (const pending of db.listDeletedThreads()) schedulePurge(Date.parse(pending.deleted_at) + undoMs - Date.now());

  /** What can still be undone, so a reloaded page can offer Undo again for the time left. */
  app.get("/api/threads/deleted", async (request) => {
    // Locked: a deleted chat with private things in it shows without its title, like the chat list.
    const closed = privateOk(request) ? null : db.privateThreadIds();
    return {
      now: new Date().toISOString(),
      undoMs,
      deleted: db.listDeletedThreads().map((thread) => ({ ...thread, ...(closed?.has(thread.id) ? { title: "Locked chat", locked: true } : {}), purgeAt: purgeAtFor(thread.deleted_at) })),
    };
  });
  // ---- Reminders: the scheduler fires them into their chat and onto the push channel. ----

  // The Mac app's last event stream closed (it quit, or lost the hub): camera mode can't be on without it.
  const events = createEventStream({ onNativeGone: () => cameraMode.stop("mac_gone") });
  cameraMode.onChange((view) => events.broadcast("camera_mode", view));
  // Hub → Mac requests (Apple Calendar) go out on the Mac app's own event stream.
  macRequests.attach((event, data) => events.sendNative(event, data));
  const now = deps.now ?? (() => new Date());
  const timeZone = () => deps.timeZone ?? ownerTimeZone();
  // One speaker at a time: the device used last plays her voice and says reminders (speaker.ts).
  const speakerRoutes = registerSpeakerRoutes(app, { devices: db.devices, events, now });
  const stopReminders = startReminderScheduler({
    db,
    now,
    timeZone: deps.timeZone,
    intervalMs: deps.reminderIntervalMs,
    emit: (event, data) => {
      // Every app shows it; only the speaker's says it (`speakHere`).
      // A locked stream hears that there's a reminder, not what it says (lock.ts `lockedReminder`).
      const lang = db.settings.resolve().replyLanguage.value === "jp" ? "jp" : "en";
      events.broadcastEach(event, (deviceId, privateOk) => {
        const shown = { ...data, speakHere: speakerRoutes.saysReminder(data, deviceId) };
        return privateOk ? shown : lockedReminder(shown, lang);
      });
      logUsage({
        kind: "info",
        thread_id: data.threadId,
        message_id: data.messageId,
        agent_id: data.agentId,
        provider: "hub",
        model: null,
        latency_ms: null,
        ttft_ms: null,
        input_tokens: null,
        output_tokens: null,
        chars: data.text.length,
        detail: `reminder fired${data.late ? " late" : ""}: ${data.text}`,
        meta: JSON.stringify({ reminderId: data.id, dueAt: data.dueAt, late: data.late, listeners: events.size() }),
      });
    },
    onError: (error) => app.log.error(error, "reminder tick failed"),
    compose: deps.reminderWords
      ? createReminderComposer({ call: deps.reminderWords, agents, model: () => anthropic.modelFor?.() ?? cfg.modelFast, logUsage })
      : undefined,
  });
  // How many memories wait for the owner's OK, pushed as a `memories` event when it changes (the
  // Mac's menu bar badge). Proposals arrive with turns and leave by accept, reject, edit or delete,
  // all of them requests that change something: the count is read again after each one ends.
  const countWaiting = () => db.memory.countProposed();
  let memoriesWaiting = countWaiting();
  // What the owner calls the cast (`name.<id>` memories), pushed as a `names` event when it
  // changes, so the page's cast strip and the Mac's wake words follow a name set anywhere.
  const castNames = () => Object.fromEntries(AGENT_IDS.map((id) => [id, shortNameOf(id)]));
  let namesSeen = JSON.stringify(castNames());
  app.addHook("onRequest", async (request, reply) => {
    if (request.method === "GET" || request.method === "HEAD" || request.method === "OPTIONS") return;
    let checked = false;
    const check = () => {
      if (checked) return;
      checked = true;
      try {
        const waiting = countWaiting();
        if (waiting !== memoriesWaiting) {
          memoriesWaiting = waiting;
          events.broadcast("memories", { waiting });
        }
        const names = castNames();
        if (JSON.stringify(names) !== namesSeen) {
          namesSeen = JSON.stringify(names);
          events.broadcast("names", { names });
        }
      } catch {
        // The hub is closing.
      }
    };
    reply.raw.once("finish", check);
    reply.raw.once("close", check);
  });
  registerReminderRoutes(app, {
    db,
    events,
    now,
    timeZone,
    undoMs: deps.reminderUndoMs,
    onConnect: ({ native, deviceId }) => {
      // The Mac app (re)connected: connectors forget what it couldn't do before (Weather's location).
      if (native) macRequests.connected();
      memoriesWaiting = countWaiting();
      return [
        ["memories", { waiting: memoriesWaiting }],
        ["speaker", speakerRoutes.view(deviceId)],
        // Camera mode as it is now: the stage's "Camera on" pill, and the Mac's session (off ends it there too).
        ["camera_mode", cameraMode.view()],
      ];
    },
    speakHere: (reminder, deviceId) => speakerRoutes.saysReminder(reminder, deviceId),
    privacy: {
      canSeePrivate: (request) => {
        const key = sessionOf(lock, request).key;
        return () => lock.privateOk(key);
      },
      lockedReminder: (event) => lockedReminder(event, db.settings.resolve().replyLanguage.value === "jp" ? "jp" : "en"),
    },
  });
  registerNoteRoutes(app, { db, events, now });
  // Chats, memories and reminders changed anywhere: open apps refresh (live-changes.ts).
  registerLiveChanges(app, { db, events, now });
  registerSearchRoutes(app, { db });
  registerConnectorRoutes(app, {
    connectors: db.connectors,
    events,
    hubId: () => db.devices.hub().id,
    // Locked: the list without accounts, config values or folder paths; more access needs a fresh passcode.
    privateOk,
    freshPasscodeOk: (request) => freshPasscodeOk(lock, request),
  });
  // Phones connect through a second, filtered listener (phone-access.ts), opened only while the owner has
  // phone access on; the main listener stays on 127.0.0.1. It opens with the hub and closes with it.
  const phoneAccess = createPhoneAccess({
    server: app.server,
    port: deps.network?.phonePort ?? cfg.port,
    load: () => db.devices.phoneAccess(),
    save: (access) => db.devices.setPhoneAccess(access),
    forced: accessFromEnv(process.env.NEF_PHONE_ACCESS),
    allowSource: deps.network?.allowSource,
  });
  app.addHook("onListen", async () => {
    const status = await phoneAccess.apply();
    if (status.error) app.log.error(`Phone access: ${status.error}`);
  });
  app.addHook("preClose", async () => phoneAccess.close());
  // Pairing and linked devices; unlinking one ends its event streams.
  registerDeviceRoutes(app, {
    devices: db.devices,
    events,
    access: phoneAccess,
    now,
    tailscaleName: deps.network?.tailscaleName,
    interfaces: deps.network?.interfaces,
    onRemoved: (id) => speakerRoutes.removed(id),
  });
  // Open event streams would keep the server from closing.
  app.addHook("preClose", async () => events.close());

  app.addHook("onClose", async () => {
    cameraMode.close();
    for (const timer of purgeTimers) clearTimeout(timer);
    purgeTimers.clear();
    stopReminders();
  });

  /** Delete these live chats, unless one is mid-turn. */
  const deleteThreads = (reply: FastifyReply, ids: string[]) => {
    const busy = ids.filter((id) => turnLock.isBusy(id));
    if (busy.length) return reply.code(409).send({ ...DELETE_BUSY, busy });
    const now = new Date();
    const deleted = db.softDeleteThreads(ids, now.toISOString());
    if (deleted.length) {
      // Stop speaking them now, not at the purge: unfinished clips stop rendering
      // and live clip URLs 404. Restored replies render again on demand.
      const messageIds = db.messageIdsIn(deleted);
      liveSpeech.forget(messageIds);
      speechCache.forget(messageIds);
      schedulePurge();
    }
    return {
      deleted,
      undoMs,
      purgeAt: new Date(now.getTime() + undoMs).toISOString(),
    };
  };

  app.delete("/api/threads/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    if (!db.getThread(id)) return reply.code(404).send({ error: "That chat isn't there anymore.", reason: "not-found" });
    if (lockedOut(request, [id])) return reply.code(423).send(LOCKED);
    return deleteThreads(reply, [id]);
  });

  app.post("/api/threads/delete", async (request, reply) => {
    const parsed = deleteThreadsBody.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply
        .code(400)
        .send({ error: "Send ids (a list of chats) or olderThanDays (1 to 3650).", reason: "invalid" });
    }
    if ("olderThanDays" in parsed.data) {
      const cutoff = new Date(Date.now() - parsed.data.olderThanDays * DAY_MS).toISOString();
      const old = db.threadIdsInactiveSince(cutoff);
      if (lockedOut(request, old)) return reply.code(423).send(LOCKED);
      return deleteThreads(reply, old);
    }
    const ids = [...new Set(parsed.data.ids)];
    const missing = ids.filter((id) => !db.getThread(id));
    if (missing.length) {
      return reply.code(404).send({ error: "Some of those chats aren't there anymore.", reason: "not-found", missing });
    }
    if (lockedOut(request, ids)) return reply.code(423).send(LOCKED);
    return deleteThreads(reply, ids);
  });

  const restoreThreads = (reply: FastifyReply, ids: string[]) => {
    const restored = db.restoreThreads(ids);
    if (!restored.length) {
      return reply.code(404).send({ error: "Already back, or gone for good.", reason: "gone" });
    }
    return { restored, threads: restored.map((id) => db.getThread(id)) };
  };

  app.post("/api/threads/:id/restore", async (request, reply) => {
    const { id } = request.params as { id: string };
    const found = db.findThread(id);
    if (lockedOut(request, [id])) return reply.code(423).send(LOCKED);
    if (found && !found.deleted_at) return reply.code(409).send({ error: "That chat wasn't deleted.", reason: "not-deleted" });
    return restoreThreads(reply, [id]);
  });

  app.post("/api/threads/restore", async (request, reply) => {
    const parsed = restoreThreadsBody.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "Send ids: the chats to bring back.", reason: "invalid" });
    if (lockedOut(request, parsed.data.ids)) return reply.code(423).send(LOCKED);
    return restoreThreads(reply, parsed.data.ids);
  });

  app.post("/api/threads/:id/handoff", async (request, reply) => {
    const { id } = request.params as { id: string };
    const thread = db.getThread(id);
    if (!thread) return reply.code(404).send({ error: "Thread not found" });
    // Its answer carries the chat's title: closed while locked, like opening it.
    if (lockedOut(request, [thread.id])) return reply.code(423).send(LOCKED);
    const parsed = handoffBody.safeParse(request.body ?? {});
    if (!parsed.success || !isAgentId(parsed.data.agentId)) {
      return reply.code(400).send({ error: "agentId must be a known companion" });
    }
    const agent = requireAgent(agents, parsed.data.agentId);
    const fromAgent = thread.active_agent_id;
    const updated = db.setActiveAgent(thread.id, agent.id, new Date().toISOString());
    const reason = parsed.data.reason ?? "owner cast strip";
    logUsage({
      kind: "handoff",
      thread_id: thread.id,
      message_id: null,
      agent_id: agent.id,
      provider: "hub",
      model: null,
      latency_ms: null,
      ttft_ms: null,
      input_tokens: null,
      output_tokens: null,
      chars: null,
      detail: `${fromAgent} → ${agent.id}: ${reason}`,
      meta: JSON.stringify({ from: fromAgent, to: agent.id, source: "owner" }),
    });
    return {
      thread: updated,
      agent: {
        id: agent.id,
        displayName: agent.displayName,
        shortName: agent.shortName,
        accent: agent.accent,
      },
      reason: parsed.data.reason ?? null,
    };
  });

  app.post("/api/threads/:id/messages", async (request, reply) => {
    const { id } = request.params as { id: string };
    const thread = db.getThread(id);
    if (!thread) return reply.code(404).send({ error: "Thread not found" });

    const parsed = messageBody.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "content required" });
    const interrupt = interruptFor(request, thread.id, parsed.data.interrupted ?? null);
    if (interrupt === "locked") return reply.code(423).send(LOCKED);
    const taken = await takeThread(thread.id, interrupt);
    if (!taken) return reply.code(409).send(THREAD_BUSY);
    const release = taken.release;
    // Typed: the owner's tone; their private things only from an unlocked device while the lock is on.
    const session = sessionOf(lock, request);
    const who = voiceTurns.who(session, null);
    const sse = lazySse(reply);
    // The page hung up (Escape, a new message): a screen or camera picture not yet sent goes nowhere.
    const hangUp = new AbortController();
    reply.raw.on("close", () => {
      if (!reply.raw.writableFinished) hangUp.abort();
    });
    try {
      await runTurn({
        thread,
        content: parsed.data.content,
        source: "typed",
        trigger: "typed",
        who,
        cancel: release.signal,
        interrupted: taken.interrupted,
        signal: hangUp.signal,
        speak: parsed.data.speak === true,
        // Only this machine can be the Mac app (it carries out Mac actions); a phone saying so is a page.
        client: clientKind(isLocalRequest(request) ? request.headers["x-nef-client"] : undefined),
        windowControl: windowControlFrom(request.headers["x-nef-ax"]),
        reportsResults: reportsResultsFrom(request.headers["x-nef-results"]),
        emit: sse.emit,
      });
    } finally {
      release();
      sse.end();
    }
  });

  /**
   * The owner interrupted (talk, another chat, a new message, voice off): stop these
   * replies' live speech if it is still rendering, so the voice server is free
   * for what comes next. Ids are the live speech ids the page was playing.
   */
  app.post("/api/speech/stop", async (request, reply) => {
    const parsed = speechStopBody.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "ids required" });
    // A change read back in a reply they cut off may not have been heard: it doesn't wait for a yes.
    // Answering stops her voice too (6 Dec: two yeses cancelled the change they answered): the read-back
    // is on screen, and the yes is judged as usual. Only a cut-off cancels.
    // Her voice moving to another device isn't a cut-off either: the owner answers from there.
    try {
      if (stopCancelsReadBack(parsed.data.reason)) db.connectors.speechStopped(parsed.data.ids);
    } catch {
      // Stopping the voice comes first either way.
    }
    return { stopped: liveSpeech.stop(parsed.data.ids) };
  });

  /**
   * One live clip of a reply, streamed as it renders: raw 16-bit PCM
   * (audio/pcm, rate in x-nef-sample-rate) or a whole file for cloud voices.
   * 204 once the reply has no more clips.
   */
  app.get("/api/speech/:id/:index", async (request, reply) => {
    const { id, index } = request.params as { id: string; index: string };
    const n = Number(index);
    if (!Number.isInteger(n) || n < 0) return reply.code(400).send({ error: "Bad clip index" });
    const clip = await liveSpeech.get(id, n);
    if (clip === undefined) return reply.code(404).send({ error: "No live speech for this reply" });
    if (clip === null) return reply.code(204).send();
    await clipReady(clip);
    if (!clip.format) {
      return reply.code(502).header("x-nef-clip-failed", "1").send({ error: clip.error ?? "Voice failed" });
    }
    reply.hijack();
    reply.raw.writeHead(200, {
      "content-type": clip.format.contentType,
      "cache-control": "no-store",
      "x-nef-sample-rate": String(clip.format.sampleRate ?? ""),
      "x-nef-emotion": clip.emotion,
      // Shown as the dialogue line while this clip plays; encoded for Japanese.
      "x-nef-clip-text": encodeURIComponent(clip.text),
    });
    try {
      for await (const chunk of followClip(clip)) {
        if (reply.raw.destroyed) break;
        reply.raw.write(chunk);
      }
    } catch {
      // The clip failed part-way; end what was sent.
    } finally {
      if (!reply.raw.writableEnded) reply.raw.end();
    }
  });

  const memoryId = (request: { params: unknown }) => {
    const raw = (request.params as { id: string }).id;
    return /^\d+$/.test(raw) ? Number(raw) : null;
  };
  const MEMORY_ERRORS = {
    "not-found": [404, "Memory not found"],
    "key-taken": [409, "Another memory already uses that key"],
    "not-proposed": [409, "Memory is not waiting for approval"],
    "not-task": [400, "Only a task can be completed"],
    "not-open": [409, "Only an open task can be completed"],
    "bad-name": [400, "That isn't a name she can go by"],
  } as const;
  const sendMemoryResult = (reply: FastifyReply, result: MemoryUpdateResult) => {
    if (result.ok) return { memory: result.memory };
    if (result.error === "bad-name") return reply.code(400).send({ error: result.why, reason: result.error });
    const [code, error] = MEMORY_ERRORS[result.error];
    return reply.code(code).send({ error, reason: result.error });
  };
  /** A key is only for preferences; a key without a kind makes it one. */
  const keyFor = (kind: string | undefined, key: string | null | undefined) => {
    if (key == null || key === "") return { ok: true as const, key: key === undefined ? undefined : null };
    if (kind && kind !== "preference") return { ok: false as const, error: "key is only for preferences" };
    const normalized = normalizeMemoryKey(key);
    return normalized ? { ok: true as const, key: normalized } : { ok: false as const, error: "key has no usable characters" };
  };

  app.get("/api/memories", async (request, reply) => {
    const parsed = memoryQuery.safeParse(request.query ?? {});
    if (!parsed.success) return reply.code(400).send({ error: zodError(parsed.error) });
    return { memories: db.memory.list(parsed.data) };
  });

  app.post("/api/memories", async (request, reply) => {
    const parsed = memoryBody.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: zodError(parsed.error) });
    const key = keyFor(parsed.data.kind, parsed.data.key);
    if (!key.ok) return reply.code(400).send({ error: key.error });
    let saved: SaveResult;
    try {
      saved = db.memory.save({
        content: parsed.data.content,
        kind: key.key ? "preference" : (parsed.data.kind ?? "fact"),
        key: key.key,
        status: "active",
        agentId: null,
        origin: "owner",
        now: new Date().toISOString(),
      });
    } catch (error) {
      // A short name that can't be one ("Amy" for Capella): say why.
      if (error instanceof MemoryRejected) return reply.code(400).send({ error: error.message, reason: "bad-name" });
      throw error;
    }
    return reply.code(saved.existing ? 200 : 201).send(saved);
  });

  app.patch("/api/memories/:id", async (request, reply) => {
    const id = memoryId(request);
    if (id == null || !db.memory.get(id)) return sendMemoryResult(reply, { ok: false, error: "not-found" });
    const parsed = memoryPatch.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: zodError(parsed.error) });
    const key = keyFor(parsed.data.kind, parsed.data.key);
    if (!key.ok) return reply.code(400).send({ error: key.error });
    // Like POST: a key with no kind makes it a preference.
    const kind = parsed.data.kind ?? (key.key ? "preference" : undefined);
    return sendMemoryResult(reply, db.memory.update(id, { ...parsed.data, kind, key: key.key }, new Date().toISOString()));
  });

  app.post("/api/memories/:id/accept", async (request, reply) => {
    const id = memoryId(request);
    if (id == null) return sendMemoryResult(reply, { ok: false, error: "not-found" });
    return sendMemoryResult(reply, db.memory.accept(id, new Date().toISOString()));
  });

  app.post("/api/memories/:id/reject", async (request, reply) => {
    const id = memoryId(request);
    if (id == null) return sendMemoryResult(reply, { ok: false, error: "not-found" });
    return sendMemoryResult(reply, db.memory.reject(id, new Date().toISOString()));
  });

  // Put back what a companion's correction replaced ("Updated: … → …" in chat, "Changed from …" in Memory).
  app.post("/api/memories/:id/undo-correction", async (request, reply) => {
    const id = memoryId(request);
    const current = id == null ? null : db.memory.get(id);
    if (id == null || !current) return reply.code(404).send({ error: "No such memory", reason: "not-found" });
    const memory = db.memory.undoCorrection(id, new Date().toISOString());
    if (!memory) return reply.code(409).send({ error: "Nothing to undo", reason: "nothing-to-undo" });
    return { memory };
  });

  app.delete("/api/memories/:id", async (request, reply) => {
    const id = memoryId(request);
    if (id == null || !db.memory.remove(id)) {
      return sendMemoryResult(reply, { ok: false, error: "not-found" });
    }
    return reply.code(204).send();
  });

  const friendshipView = () => {
    const state = db.memory.friendship.get();
    const level = friendshipLevel(state.points);
    return { points: state.points, level: level.name, next: level.next, dailyCap: FRIENDSHIP_DAILY_CAP };
  };

  app.get("/api/friendship", async () => ({ capella: friendshipView() }));

  app.post("/api/friendship/reset", async () => {
    db.memory.friendship.reset();
    return { capella: friendshipView() };
  });

  // English under a Japanese line. Idempotent: the first call translates and stores, later ones read.
  app.post("/api/messages/:id/gloss", async (request, reply) => {
    const { id } = request.params as { id: string };
    if (lockedMessage(request, db.getMessage(id))) return reply.code(423).send(LOCKED);
    const result = await glosser.glossFor(id);
    if (result.status === "not-found") return reply.code(404).send({ error: "Message not found" });
    if (result.status === "not-japanese") return { messageId: id, gloss: null, reason: "not-japanese" };
    if (result.status === "failed") {
      const retryAfter = Math.ceil(result.retryAfterMs / 1000);
      return reply.code(502).header("retry-after", String(retryAfter)).send({ error: "Couldn't translate that line", reason: "failed", retryAfter });
    }
    return { messageId: id, gloss: result.gloss, cached: result.cached };
  });

  app.get("/api/messages/:id/speech", async (request, reply) => {
    const { id } = request.params as { id: string };
    const message = db.getMessage(id);
    if (!message || message.role !== "assistant") {
      return reply.code(404).send({ error: "Assistant message not found" });
    }
    const thread = db.getThread(message.thread_id);
    const locale = localeForThread(thread ?? { voice_locale: "en" });
    const job = speechJob(message, agentForMessage(message), locale);
    return {
      messageId: message.id,
      locale,
      ...speechCache.status(job.key),
    };
  });

  app.post("/api/messages/:id/prepare-speech", async (request, reply) => {
    const { id } = request.params as { id: string };
    const message = db.getMessage(id);
    if (lockedMessage(request, message)) return reply.code(423).send(LOCKED);
    if (!message || message.role !== "assistant") {
      return reply.code(404).send({ error: "Assistant message not found" });
    }
    const thread = db.getThread(message.thread_id);
    const locale = localeForThread(thread ?? { voice_locale: "en" });
    const agent = agentForMessage(message);
    // Live clips already exist for replies spoken as they streamed.
    if (!liveSpeech.has(message.id)) prepareSpeech(message, agent, locale);
    return {
      messageId: message.id,
      locale,
      ...speechCache.status(speechJob(message, agent, locale).key),
    };
  });

  app.post("/api/threads/:id/speak", async (request, reply) => {
    const { id } = request.params as { id: string };
    const thread = db.getThread(id);
    if (!thread) return reply.code(404).send({ error: "Thread not found" });

    const parsed = speakBody.safeParse(request.body ?? {});
    const messageId = parsed.success ? parsed.data.messageId ?? "" : "";
    const message = messageId ? db.getMessage(messageId) : db.lastAssistantMessage(thread.id);
    if (!message || message.thread_id !== thread.id || message.role !== "assistant") {
      return reply.code(404).send({ error: "No assistant reply to say yet" });
    }
    const locale =
      parsed.success && parsed.data.voiceLocale && isVoiceLocale(parsed.data.voiceLocale)
        ? parsed.data.voiceLocale
        : localeForThread(thread);
    const speaker = agentForMessage(message);
    let said: typeof message = message;
    if (lockedMessage(request, message)) {
      // A reminder going off while locked is still said out loud, in her voice, but only as the
      // generic line the locked event carries ("You have a reminder."): never the reminder's words.
      if (!db.reminders.forMessage(message.id)) return reply.code(423).send(LOCKED);
      const line = lockedReminderLine(locale === "jp" ? "jp" : "en");
      said = { ...message, id: `locked-reminder:${locale}`, content: line, sentences: null, mood: null, mood_intensity: null };
    }
    const job = speechJob(said, speaker, locale);
    try {
      const spoken = await speechCache.getOrSpeak(job.key, said.content, job.speak);
      logUsage({
        kind: "tts",
        thread_id: thread.id,
        message_id: message.id,
        agent_id: speaker.id,
        provider: cfg.speech,
        model: spoken.engine ?? spoken.voiceId,
        latency_ms: spoken.wallMs,
        ttft_ms: null,
        input_tokens: null,
        output_tokens: null,
        chars: spoken.chars,
        detail: `cache=${spoken.cache} voice=${spoken.voiceId} locale=${job.locale}`,
        // A playback record: the render itself was logged (billable) when it happened.
        meta: JSON.stringify({
          cache: spoken.cache,
          billable: false,
          contentType: spoken.contentType,
          locale: job.locale,
        }),
      });
      return reply
        .header("content-type", spoken.contentType)
        .header("x-nef-speech-ms", String(spoken.wallMs))
        .header("x-nef-message-id", message.id)
        .header("x-nef-voice-id", spoken.voiceId)
        .header("x-nef-agent-id", speaker.id)
        .header("x-nef-voice-locale", job.locale)
        .header("x-nef-speech-cache", spoken.cache)
        .header("cache-control", "no-store")
        .send(spoken.audio);
    } catch (error) {
      const mapped = getSpeechError(error);
      logUsage({
        kind: "error",
        thread_id: thread.id,
        message_id: message.id,
        agent_id: speaker.id,
        provider: cfg.speech,
        model: cfg.speech === "qwen" ? "qwen3-tts" : cfg.elevenLabsModelId,
        ok: false,
        latency_ms: null,
        ttft_ms: null,
        input_tokens: null,
        output_tokens: null,
        chars: message.content.length,
        detail: mapped.message,
        meta: JSON.stringify({ status: mapped.status, locale: job.locale }),
      });
      const status = [400, 502, 503, 500].includes(mapped.status) ? mapped.status : 502;
      return reply.code(status).send({ error: mapped.message });
    }
  });

  if (existsSync(cfg.live2dDir)) {
    await app.register(fastifyStatic, {
      root: cfg.live2dDir,
      prefix: "/live2d/",
      decorateReply: false,
      setHeaders(reply) {
        reply.header("cache-control", "no-store");
      },
    });
  }

  if (existsSync(resolve(cfg.webDir, "index.html"))) {
    await app.register(fastifyStatic, { root: cfg.webDir });
  }

  return app;
}
