import { extraHostsFromEnv, registerRequestGuard } from "./request-guard.ts";
import { registerErrorHandler } from "./error-handler.ts";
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
import { isLocalRequest, isLoopbackSocket, type PhoneAccess } from "./devices.ts";
import { accessBlockFromEnv, accessFromEnv, createPhoneAccess, DEFAULT_PORT, unknownAccessWords } from "./phone-access.ts";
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
import { createTurnLock, DELETE_BUSY, THREAD_BUSY } from "./turn-lock.ts";
import { registerTurnLimits, type TurnLimits } from "./turn-limit.ts";
import { activeAgentFor, createTurnRunner, forClient } from "./run-turn.ts";
import { createSpeechJobs } from "./speech-job.ts";
import { registerReminderRoutes } from "./reminder-routes.ts";
import { registerSpeakerRoutes, stopCancelsReadBack } from "./speaker-routes.ts";
import { registerNoteRoutes } from "./note-routes.ts";
import { registerLiveChanges } from "./live-changes.ts";
import { registerSearchRoutes } from "./search-routes.ts";
import { registerSpeechCacheRoutes } from "./speech-cache-routes.ts";
import { registerStageTouchRoutes } from "./stage-touch.ts";
import { fetchLoadedModel } from "./touch-prerender.ts";
import { registerConnectorRoutes } from "./connectors/routes.ts";
import { createReminderComposer } from "./reminder-voice.ts";
import { registerNotifications } from "./notify/index.ts";
import type { Ntfy } from "./notify/ntfy.ts";
import { ownerTimeZone, startReminderScheduler } from "./reminders.ts";
import { createEventStream, lazySse } from "./sse.ts";
import { useHouseLanguage } from "./turn-context.ts";
import { registerMemoryRoutes } from "./memory-routes.ts";
import type { createSpeechCache } from "./speech-cache.ts";
import { getSpeechError } from "./voice.ts";
import { createTranslator, type Translate } from "./anthropic.ts";
import type { ChatClient, ChatDescription } from "./chat-backend.ts";
import { HELD_SWITCHES, type ChatChoice, type HeldSwitch, type PendingChat, type PendingSpeech } from "./settings.ts";
/** Settings rows that say a held change was added, used or dropped (for the `settings` event). */
type PendingKey = "chatPending" | "speechPending" | `${HeldSwitch}Pending`;
/** What the note on a held change calls each. */
const HELD_WHAT: Record<PendingKey, string> = {
  chatPending: "the new chat model",
  speechPending: "the new speech service",
  bridgesPending: "turning app and window control on",
  connectorsPending: "turning connectors on",
};
import { createGlosser } from "./gloss.ts";
import type { createVoice } from "./voice.ts";
import { createUsageLog, eventCost, eventRequests, summarizeDaily } from "./usage.ts";
import { dayKey, eventDetail, safeTimeZone, usageCsv, usageReport } from "./usage-report.ts";
import { designFor } from "./delivery.ts";
import { createVoiceModels, registerVoiceModelRoutes, type VoiceModels } from "./voice-models.ts";
import { createVoiceStatus, registerVoiceWatchRoutes } from "./voice-watch.ts";
import { applyInterrupt, interruptedNote, interruptSchema, type Interrupt } from "./interrupt.ts";
import type { TakeThread } from "./listen.ts";
import { localTimeZone } from "./intl-cache.ts";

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
const API_VERSION = 1;
/** How long a deleted chat can be brought back before it is purged. */
const UNDO_MS = 30_000;
const handoffBody = z.object({
  agentId: z.string().trim().min(1),
  reason: z.string().trim().max(200).optional(),
});
/** Longest message, in characters. */
const MESSAGE_MAX = 20_000;
/**
 * Spaces, control characters, and the zero-width and direction characters that show nothing (zero-width space,
 * joiners, BOM, direction marks, soft hyphen) at either end of a message. Not every format character: emoji tag
 * characters end a flag like 🏴󠁧󠁢󠁳󠁣󠁴󠁿, and cutting them breaks it.
 */
const EDGE_INVISIBLE = /^[\s\p{Cc}\u00AD\u061C\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]+|[\s\p{Cc}\u00AD\u061C\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]+$/gu;
/** A message as kept: what shows nothing trimmed from either end. */
export function trimInvisible(value: string): string {
  return value.replace(EDGE_INVISIBLE, "");
}
/** Everything that shows nothing on its own: the above, variation selectors, the combining grapheme joiner, Hangul fillers. */
const INVISIBLE = /[\s\p{Cc}\p{Cf}\uFE00-\uFE0F\u034F\u115F\u1160\u3164\uFFA0]/gu;
const messageBody = z.object({
  // A message of nothing visible (a zero-width space) is refused before it costs a model call.
  content: z
    .string({ error: (issue) => (issue.input === undefined ? "required" : "must be text") })
    .transform(trimInvisible)
    .pipe(
      z
        .string()
        .refine((value) => value.replace(INVISIBLE, "") !== "", "has nothing visible in it")
        .refine((value) => value.length <= MESSAGE_MAX, `can be at most ${MESSAGE_MAX.toLocaleString("en")} characters`),
    ),
  /** Speak the reply while it streams. */
  speak: z.boolean().optional(),
  /** They talked over her reply (interrupt.ts): what was playing and what they heard of it. */
  interrupted: interruptSchema.optional(),
});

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
  /** Notifications to the iPhone (notify/): tests pass their own ntfy and tick by hand (`tickMs` 0). */
  notify?: { ntfy?: Ntfy; tickMs?: number };
  /** Hub-wide turn ceilings (turn-limit.ts); tests that drive many turns raise them. */
  turnLimits?: Partial<TurnLimits>;
  /** Which speech models are installed (voice-models.ts); defaults to asking the voice CLI. */
  voiceModels?: VoiceModels;
  /** How often the voice server's health is read for the stage's `voice_status` (5 s); 0 never (tests). */
  voiceStatusIntervalMs?: number;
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
  const zone = localTimeZone();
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
  // Names are looked up many times a turn (42 short-name reads in one): read again only after a write.
  useWakePhrases(db.untilWrite(() => wakePhrasesFrom(db.memory.wakePhrases())));
  // …and their own short names ("Elle" for Capella), for addressing and the companions' prompts.
  useShortNames(db.untilWrite(() => shortNamesFrom(db.memory.shortNames())));
  useHouseLanguage(() => db.settings.resolve().replyLanguage.value);
  const app = Fastify({ logger: false });
  registerErrorHandler(app);
  registerRequestGuard(app, extraHostsFromEnv(process.env.NEF_ALLOWED_HOSTS));
  // Then who: this machine as before, other machines only with a linked device's token (device-routes.ts).
  registerDeviceAuth(app, { devices: db.devices, now: deps.now });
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
  // How hard anything can drive the model, hub-wide: chats answering at once, turns per minute and hour.
  const turnLimits = registerTurnLimits(app, { isBusy: (threadId) => turnLock.isBusy(threadId), running: () => turnLock.running(), limits: deps.turnLimits });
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
    // Nothing more is queued from the reply they talked over; what it read back waits until it's cut back.
    try {
      db.connectors.speechStopped(interrupt.speechIds, { markOnly: true });
    } catch {
      // Stopping the voice comes first either way.
    }
    const release = await turnLock.takeOver(threadId);
    if (!release) return null;
    try {
      const applied = applyInterrupt({ db, liveSpeech, forgetAudio: (ids) => speechCache.forget(ids) }, threadId, interrupt);
      // Talking over her is how they answer her (11 Dec: four yeses said over her read-back each cancelled it):
      // a change whose read-back is still in what was kept of her reply takes this message as its answer.
      try {
        db.connectors.speechStopped(interrupt.speechIds, { heard: (id) => db.getMessage(id)?.content ?? null });
      } catch {
        // A change that can't be checked just waits for its answer or its expiry.
      }
      return { release, interrupted: applied ? interruptedNote(applied.heard) : undefined };
    } catch (error) {
      release();
      throw error;
    }
  };
  const glosser = createGlosser({
    store: db.glosses,
    getMessage: (id) => db.getMessage(id),
    translate: (() => {
      const translate = deps.translate ?? anthropic.translate ?? createTranslator(cfg);
      // Each call counts against the gloss ceiling (turn-limit.ts); a cached gloss makes none.
      return ((args) => {
        turnLimits.glossCalled();
        return translate(args);
      }) as Translate;
    })(),
    logUsage,
  });
  const transcriber = deps.transcriber ?? createTranscriber(cfg);
  registerListenRoute(app, {
    onTurnStart: () => turnLimits.turnStarted(),
    onTurnEnd: (turn) => notifications.turnEnded(turn),
    db,
    runTurn,
    turnLock,
    // Hearing them uses the voice server too: a touch line pre-rendering in the background gives way to it.
    transcriber: { ...transcriber, transcribe: (wav, hints, signal) => speech.live(() => transcriber.transcribe(wav, hints, signal)) },
    logUsage,
    takeThread,
  });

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
  // `chatPending`, `speechPending`: a chat server address, or a switch to a paid speech service, sent from a phone
  // or a page, waiting for Confirm in the Mac app (settings.ts `holdChat`, `holdSpeech`). `device` is null for a page.
  const pendingView = <T extends { device: string | null }>(pending: T | null) => {
    if (!pending) return null;
    const device = pending.device ? db.devices.get(pending.device) : undefined;
    return { ...pending, deviceName: device?.name ?? null };
  };
  const withLookTo = (settings: Settings) => ({
    ...settings,
    lookTo: lookDestination(settings.chat.value, cfg.anthropicBaseUrl),
    chatPending: pendingView(db.settings.pendingChat()),
    speechPending: pendingView(db.settings.pendingSpeech()),
    bridgesPending: pendingView(db.settings.pendingSwitch("bridges")),
    connectorsPending: pendingView(db.settings.pendingSwitch("connectors")),
  });
  app.get("/api/settings", async () => withLookTo(db.settings.resolve()));

  app.patch("/api/settings", async (request, reply) => {
    const parsed = settingsPatch.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: zodError(parsed.error), reason: "invalid" });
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
    // Another chat provider or server, or speech through a service outside the Mac, from anywhere but the Mac
    // app, waits for its Confirm: every later chat, or every reply's words, would go there. So does turning
    // connectors or app control on. The rest goes through, turning them off too.
    let patch = parsed.data;
    const held: PendingKey[] = [];
    const device = request.device?.id ?? null;
    if (!native && patch.chat !== undefined && db.settings.chatNeedsConfirm(patch.chat)) {
      db.settings.holdChat(patch.chat, device);
      const { chat: _held, ...rest } = patch;
      patch = rest;
      held.push("chatPending");
    }
    if (!native && patch.speech !== undefined && db.settings.speechNeedsConfirm(patch.speech)) {
      db.settings.holdSpeech(patch.speech, device);
      const { speech: _held, ...rest } = patch;
      patch = rest;
      held.push("speechPending");
    }
    for (const key of HELD_SWITCHES) {
      if (native || patch[key] === undefined || !db.settings.switchNeedsConfirm(key, patch[key])) continue;
      db.settings.holdSwitch(key, device);
      const { [key]: _held, ...rest } = patch;
      patch = rest;
      held.push(`${key}Pending`);
    }
    const result = applySettings(patch, native, held);
    if (!held.length) return result;
    const names = held.map((key) => HELD_WHAT[key]);
    const what = names.length === 1 ? names[0]! : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
    const flags = Object.fromEntries(held.map((key) => [key, true]));
    // Worded for a hub with the Mac app and one without (docs/self-hosting.md has the curl).
    return { ...result, ...flags, note: `${what[0]!.toUpperCase()}${what.slice(1)} ${names.length === 1 ? "waits" : "wait"} for a confirm on the hub's own computer (Mac Settings, or the curl in docs/self-hosting.md).` };
  });

  /**
   * The Mac app's Confirm (or Discard) for a chat server or speech service sent from a phone or a page. `at`
   * is the held change's stamp as the Mac app showed it: a newer one, sent meanwhile, is refused (409).
   */
  app.post("/api/settings/pending", async (request, reply) => {
    if (!fromNativeClient(request)) return reply.code(403).send({ error: "This is confirmed in Settings on the Mac.", reason: "native-only" });
    const parsed = z.object({ setting: z.enum(["chat", "speech", ...HELD_SWITCHES]), confirm: z.boolean(), at: z.string().min(1).max(64) }).strict().safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "setting (chat, speech, bridges or connectors), confirm (true or false) and at required", reason: "invalid" });
    const { setting, confirm, at } = parsed.data;
    const pending = setting === "chat" ? db.settings.pendingChat() : setting === "speech" ? db.settings.pendingSpeech() : db.settings.pendingSwitch(setting);
    if (!pending) return reply.code(404).send({ error: "Nothing is waiting to be confirmed.", reason: "not-found" });
    if (pending.at !== at) return reply.code(409).send({ error: "It changed since you looked. Look again before confirming.", reason: "changed" });
    const key: PendingKey = `${setting}Pending`;
    if (!confirm) {
      if (setting === "chat") db.settings.clearPendingChat();
      else if (setting === "speech") db.settings.clearPendingSpeech();
      else db.settings.clearPendingSwitch(setting);
      events.broadcast("settings", { changed: [key] });
      return { settings: withLookTo(db.settings.resolve()), changed: [] };
    }
    const patch = setting === "chat" ? { chat: (pending as PendingChat).value } : setting === "speech" ? { speech: (pending as PendingSpeech).value } : { [setting]: "on" as const };
    return applySettings(patch, true, [key]);
  });

  /** Applies a checked settings change and what follows from it. `pendingChanged`: held changes added or used. */
  function applySettings(patch: z.infer<typeof settingsPatch>, native: boolean, pendingChanged: PendingKey[] = []) {
    const changed = db.settings.apply(patch);
    const pending = new Set(pendingChanged);
    // A chat backend (or speech) the Mac app sets replaces one still waiting for Confirm. From a phone or a page,
    // only a new hold replaces it (the PATCH route): a model change that goes through leaves it waiting.
    if (patch.chat !== undefined && native && db.settings.clearPendingChat()) pending.add("chatPending");
    if (patch.speech !== undefined && native && db.settings.clearPendingSpeech()) pending.add("speechPending");
    // A switch set in the Mac app, or turned off anywhere, drops its waiting "on": it never comes back on unseen.
    for (const key of HELD_SWITCHES) {
      if (patch[key] !== undefined && (native || patch[key] === "off") && db.settings.clearPendingSwitch(key)) pending.add(`${key}Pending`);
    }
    // A chat backend changed anywhere but the Mac app turns both look switches off in the same request
    // (no await between): a stolen phone token can't point pictures at a server of its choosing. The Mac
    // app's own pick, or its switch turned on beside the "pictures go to <host>" line, lets them go there.
    if (changed.includes("chat") && !native) {
      for (const key of db.settings.apply({ lookScreen: "off", lookCamera: "off" })) if (!changed.includes(key)) changed.push(key);
    }
    if (changed.includes("chat") || (native && (patch.lookScreen === "on" || patch.lookCamera === "on"))) db.settings.markChat(native ? "macos" : "other");
    const settings = db.settings.resolve();
    // The camera switch went off (here, on a phone, or with a chat backend changed elsewhere): camera mode ends with it.
    if (changed.includes("lookCamera") && settings.lookCamera.value !== "on") cameraMode.stop("switch_off");
    // A new chat backend, even the Mac app's own pick: camera mode goes on only if a picture may go to it.
    if (changed.includes("chat") && lookBlocked("camera", { client: "macos", settings, chatConfirmed: db.settings.chatConfirmed() })) cameraMode.stop("chat_changed");
    // Open pages (the Mac's stage too) follow a change made on another surface: speaking replies, the language,
    // and the camera switch (the stage's camera button shows only while it's on).
    const announced = [...changed, ...pending];
    if (announced.length) events.broadcast("settings", { changed: announced, speakReplies: settings.speakReplies, replyLanguage: settings.replyLanguage, lookCamera: settings.lookCamera });
    // A new voice set takes effect on the next line she says, without a restart.
    if (changed.includes("speech")) (voice as { use?: (slot: Config["speech"]) => void }).use?.(settings.speech.value);
    // A new chat backend answers the next turn, also without a restart. Keys stay in the environment.
    if (changed.includes("chat")) anthropic.use?.(settings.chat.value);
    if (changed.includes("voiceCacheMB")) speechCache.disk?.evict();
    // The connectors master switch: pages refetch the list.
    if (changed.includes("connectors")) db.connectors.notify("master");
    return { settings: withLookTo(settings), changed };
  }

  // Which speech models are on this machine, for the web Settings tab (read-only).
  const voiceDesigns = () => [...agents.values()].map(designFor);
  registerVoiceModelRoutes(app, {
    models: deps.voiceModels ?? createVoiceModels({ root: cfg.root, designs: voiceDesigns }),
    designs: voiceDesigns,
  });
  // Pitch checks, live drift and recalibration for Settings › Voice (voice-watch.ts).
  registerVoiceWatchRoutes(app, { baseUrl: () => cfg.kokoroUrl, designs: voiceDesigns });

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
    // Unpaired callers get the hub's id only (the phone checks it before sending a pairing secret); its name comes with pairing.
    if (!isLocalRequest(request) && !request.device) return { ok: true, apiVersion: API_VERSION, hub: { id: db.devices.hub().id } };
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
  // Open on a direct loopback connection without the local token (devices.ts): a relaunched Mac app holds a
  // new token and must still recognise the hub its last run left behind. Only the pid and launcher then.
  app.get("/api/health/identity", async (request, reply) => {
    const identity = { pid: process.pid, launcher: process.env.NEF_LAUNCHER?.trim() || "terminal" };
    // Which hub this is, kept across restarts: the id phones are paired with (devices.ts).
    if (isLocalRequest(request) || request.device) return { ...identity, hub: db.devices.hub() };
    if (isLoopbackSocket(request)) return identity;
    return reply.code(401).send({ error: "This device isn't linked to the hub.", reason: "unpaired" });
  });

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

  app.get("/api/threads", async () => {
    // Each row with its last line and mood strip for the Chats list (one query for all chats).
    const previews = db.threadPreviews();
    const empty = { preview: "", preview_role: null, preview_agent_id: null, moods: [] };
    return { threads: db.listThreads().map((thread) => ({ ...thread, ...(previews.get(thread.id) ?? empty) })) };
  });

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
    // Glosses ride alongside, for display; they are never part of a message or a model turn.
    return { thread, messages: db.listMessages(thread.id).map(forClient), glosses: db.glosses.forThread(thread.id) };
  });

  app.patch("/api/threads/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    const thread = db.getThread(id);
    if (!thread) return reply.code(404).send({ error: "Thread not found", reason: "not-found" });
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
  app.get("/api/threads/deleted", async () => ({
    now: new Date().toISOString(),
    undoMs,
    deleted: db.listDeletedThreads().map((thread) => ({ ...thread, purgeAt: purgeAtFor(thread.deleted_at) })),
  }));
  // ---- Reminders: the scheduler fires them into their chat and onto the push channel. ----

  // The Mac app's last event stream closed (it quit, or lost the hub): camera mode can't be on without it.
  const events = createEventStream({ onNativeGone: () => cameraMode.stop("mac_gone"), now: deps.now });
  cameraMode.onChange((view) => events.broadcast("camera_mode", view));
  // The local voice server stopped answering, or came back: the stage says so (voice-watch.ts).
  const voiceStatus = createVoiceStatus({
    baseUrl: () => cfg.kokoroUrl,
    local: () => db.settings.resolve().speech.value === "qwen",
    onChange: (state) => events.broadcast("voice_status", state),
    intervalMs: deps.voiceStatusIntervalMs,
  });
  app.addHook("onClose", async () => voiceStatus.stop());
  // Hub → Mac requests (Apple Calendar) go out on the Mac app's own event stream.
  macRequests.attach((event, data) => events.sendNative(event, data));
  const now = deps.now ?? (() => new Date());
  const timeZone = () => deps.timeZone ?? ownerTimeZone();
  // One speaker at a time: the device used last plays her voice and says reminders (speaker.ts).
  const speakerRoutes = registerSpeakerRoutes(app, { devices: db.devices, events, now });
  // Before the scheduler: its first tick may already fire some.
  const notifications = registerNotifications({
    app,
    db,
    events,
    speaker: speakerRoutes.speaker,
    agents,
    now,
    timeZone,
    words: deps.reminderWords,
    model: () => anthropic.modelFor?.() ?? cfg.modelFast,
    logUsage,
    ...deps.notify,
  });
  const stopReminders = startReminderScheduler({
    db,
    now,
    timeZone: deps.timeZone,
    intervalMs: deps.reminderIntervalMs,
    emit: (event, data) => {
      // Every app shows it; only the speaker's says it (`speakHere`).
      events.broadcastEach(event, (deviceId) => ({ ...data, speakHere: speakerRoutes.saysReminder(data, deviceId) }));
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
      notifications.reminderFired(data);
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
      // Watched from the first page or app that listens: a hub nobody looks at doesn't poll.
      if (deps.voiceStatusIntervalMs !== 0) voiceStatus.start();
      memoriesWaiting = countWaiting();
      return [
        ["memories", { waiting: memoriesWaiting }],
        ["speaker", speakerRoutes.view(deviceId)],
        // Camera mode as it is now: the stage's "Camera on" pill, and the Mac's session (off ends it there too).
        ["camera_mode", cameraMode.view()],
        // Whether her voice is up, once known.
        ...(voiceStatus.view() ? ([["voice_status", voiceStatus.view()]] as [string, unknown][]) : []),
      ];
    },
    speakHere: (reminder, deviceId) => speakerRoutes.saysReminder(reminder, deviceId),
  });
  registerNoteRoutes(app, { db, events, now });
  // Chats, memories and reminders changed anywhere: open apps refresh (live-changes.ts).
  registerLiveChanges(app, { db, events, now });
  registerSearchRoutes(app, { db });
  registerConnectorRoutes(app, { connectors: db.connectors, events, hubId: () => db.devices.hub().id });
  // Phones connect through a second, filtered listener (phone-access.ts), opened only while the owner has
  // phone access on; the main listener stays on 127.0.0.1. It opens with the hub and closes with it.
  const phoneAccess = createPhoneAccess({
    server: app.server,
    port: deps.network?.phonePort ?? cfg.port,
    load: () => db.devices.phoneAccess(),
    save: (access) => db.devices.setPhoneAccess(access),
    forced: accessFromEnv(process.env.NEF_PHONE_ACCESS),
    // NEF_PHONE_ACCESS=off, or a hub on another port with it unset: shut, whatever the data folder saved.
    // A phone port the caller chose (tests) is its own choice.
    blocked: accessBlockFromEnv(process.env.NEF_PHONE_ACCESS, deps.network?.phonePort !== undefined ? DEFAULT_PORT : cfg.port),
    allowSource: deps.network?.allowSource,
  });
  const unknownAccess = unknownAccessWords(process.env.NEF_PHONE_ACCESS);
  if (unknownAccess.length) console.warn(`NEF_PHONE_ACCESS: "${unknownAccess.join(", ")}" isn't lan, tailnet or off, so it's read as unset (Settings decides).`);
  app.addHook("onListen", async () => {
    const status = await phoneAccess.apply();
    if (status.error) console.error(`Phone access: ${status.error}`);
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
    onPaired: (device) => notifications.devicePaired(device),
    onRemoved: (id) => {
      speakerRoutes.removed(id);
      // What that phone added stops with its token: connectors from a file and MCP servers go off, and
      // a chat server it sent stops waiting for Confirm.
      db.connectors.deviceRemoved(id);
      const dropped: PendingKey[] = [];
      if (db.settings.pendingChat()?.device === id && db.settings.clearPendingChat()) dropped.push("chatPending");
      if (db.settings.pendingSpeech()?.device === id && db.settings.clearPendingSpeech()) dropped.push("speechPending");
      for (const key of HELD_SWITCHES) if (db.settings.pendingSwitch(key)?.device === id && db.settings.clearPendingSwitch(key)) dropped.push(`${key}Pending`);
      if (dropped.length) events.broadcast("settings", { changed: dropped });
    },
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
      return deleteThreads(reply, db.threadIdsInactiveSince(cutoff));
    }
    const ids = [...new Set(parsed.data.ids)];
    const missing = ids.filter((id) => !db.getThread(id));
    if (missing.length) {
      return reply.code(404).send({ error: "Some of those chats aren't there anymore.", reason: "not-found", missing });
    }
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
    if (found && !found.deleted_at) return reply.code(409).send({ error: "That chat wasn't deleted.", reason: "not-deleted" });
    return restoreThreads(reply, [id]);
  });

  app.post("/api/threads/restore", async (request, reply) => {
    const parsed = restoreThreadsBody.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "Send ids: the chats to bring back.", reason: "invalid" });
    return restoreThreads(reply, parsed.data.ids);
  });

  app.post("/api/threads/:id/handoff", async (request, reply) => {
    const { id } = request.params as { id: string };
    const thread = db.getThread(id);
    if (!thread) return reply.code(404).send({ error: "Thread not found" });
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
    if (!parsed.success) return reply.code(400).send({ error: zodError(parsed.error), reason: "invalid" });
    const taken = await takeThread(thread.id, parsed.data.interrupted ?? null);
    if (!taken) return reply.code(409).send(THREAD_BUSY);
    turnLimits.turnStarted();
    const release = taken.release;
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
      notifications.turnEnded({ deviceId: request.device?.id ?? null, threadId: thread.id, cancelled: release.signal.aborted });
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
   * The request waits until clip n exists, so a slow render is a wait, never an end.
   *
   * 204 once the reply has no more clips: the end of her speech, with `x-nef-speech-end: 1` and
   * the reply's clip count in `x-nef-clip-count`. A 204 with `x-nef-speech-pending: 1` instead
   * means the hub gave up waiting while the reply was still being written (WAIT_MS, or `?wait=` ms
   * if shorter): newer clients ask for the same clip again; older ones took any 204 as the end.
   * 502 with `x-nef-clip-failed: 1`: that clip couldn't be voiced; skip it, the next may play.
   */
  app.get("/api/speech/:id/:index", async (request, reply) => {
    const { id, index } = request.params as { id: string; index: string };
    const n = Number(index);
    if (!Number.isInteger(n) || n < 0) return reply.code(400).send({ error: "Bad clip index" });
    // `wait` (ms): a client whose fetch gives up sooner (WKWebView, about 60 s) asks for a shorter hold.
    const wait = Number((request.query as { wait?: string } | undefined)?.wait);
    const gaveUp = new AbortController();
    const onClose = () => {
      if (!reply.raw.writableEnded) gaveUp.abort();
    };
    reply.raw.on("close", onClose);
    let clip;
    try {
      clip = await liveSpeech.get(id, n, {
        waitMs: Number.isFinite(wait) && wait > 0 ? Math.max(1000, wait) : undefined,
        signal: gaveUp.signal,
      });
    } finally {
      reply.raw.off("close", onClose);
    }
    if (gaveUp.signal.aborted) return reply;
    if (clip === undefined) return reply.code(404).send({ error: "No live speech for this reply" });
    if (clip === null) {
      // Gone between the wait and now (stopped, forgotten) counts as ended: nothing more will come.
      // A last clip queued just after the wait ended is pending: asked again, it plays.
      if (liveSpeech.afterWait(id, n) === "pending") return reply.code(204).header("x-nef-speech-pending", "1").send();
      const status = liveSpeech.status(id);
      reply.header("x-nef-speech-end", "1");
      if (status) reply.header("x-nef-clip-count", String(status.count));
      return reply.code(204).send();
    }
    await clipReady(clip);
    if (!clip.format) {
      console.warn(`[speech] clip ${n} of ${id} failed: ${clip.error ?? "no audio"}`);
      return reply.code(502).header("x-nef-clip-failed", "1").send({ error: clip.error ?? "Voice failed" });
    }
    reply.hijack();
    reply.raw.writeHead(200, {
      "content-type": clip.format.contentType,
      "cache-control": "no-store",
      "x-nef-sample-rate": String(clip.format.sampleRate ?? ""),
      "x-nef-clip-index": String(n),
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
    // Cut short (given up after a stall, or the voice failed mid-clip): she said only part of it.
    if (clip.error && !reply.raw.destroyed) console.warn(`[speech] clip ${n} of ${id} cut short: ${clip.error}`);
  });

  registerMemoryRoutes(app, db);

  // English under a Japanese line. Idempotent: the first call translates and stores, later ones read.
  app.post("/api/messages/:id/gloss", async (request, reply) => {
    const { id } = request.params as { id: string };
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
    const job = speechJob(message, speaker, locale);
    try {
      const spoken = await speechCache.getOrSpeak(job.key, message.content, job.speak);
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

  // Saved speech in Settings › Voice: counts, and clearing it (speech-cache-routes.ts).
  let speechClearing = false;
  registerSpeechCacheRoutes(app, {
    speechCache,
    pause: (paused) => {
      speechClearing = paused;
    },
    asLive: speech.live,
  });

  // Touching her on stage: a line from her table and her voice for it, never saved to a chat (stage-touch.ts).
  registerStageTouchRoutes(app, {
    agents,
    speech,
    speechCache,
    houseLocale: () => newThreadLocale(db.settings.resolve().replyLanguage.value),
    // With a disk cache, every house-language line is rendered ahead while nothing else needs the voice (touch-prerender.ts).
    prerender: speechCache.disk
      ? {
          engine: () => cfg.speech,
          loadedModel: () => fetchLoadedModel(cfg.kokoroUrl),
          idle: () => !speechClearing && !turnLock.anyBusy() && speech.liveIdle(5_000),
          room: () => ({ used: speechCache.disk!.usedBytes(), max: speechCache.disk!.maxBytes() }),
          log: (line) => console.log(line),
        }
      : undefined,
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
