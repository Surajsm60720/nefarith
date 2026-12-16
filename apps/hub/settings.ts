import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";

/**
 * Settings every surface shares (Mac app, self-hosted web, iOS later), kept in
 * the hub's SQLite. Each value resolves as: what the owner set > the
 * environment (.env, or what the Mac app passes) > the default.
 *
 * Keys and secrets are never settings: they stay in the Mac's Keychain or the
 * hub machine's .env, and reach the hub only as environment variables.
 */

const SPEECH_ENGINES = ["qwen", "elevenlabs"] as const;
/** "kokoro" was a speech engine until 10 Dec 2026: a saved or sent "kokoro" means the local voices ("qwen") now. */
function currentSpeech(value: unknown): unknown {
  return typeof value === "string" && value.trim().toLowerCase() === "kokoro" ? "qwen" : value;
}
/** Bounds and default of the voice clip cache on disk, in MB (`voiceCacheMB`). */
const VOICE_CACHE_MB = { min: 32, max: 8192, default: 512 } as const;
const APPEARANCES = ["system", "light", "dark"] as const;
/** "Let her control apps and windows" (open_app, control_window, arrange_windows and the hub's own command reading). */
const BRIDGE_STATES = ["on", "off"] as const;
/** Master switch for connectors (outside data she can read). Each connector is still off on its own. */
const CONNECTOR_STATES = ["on", "off"] as const;
/**
 * Screen and camera questions (capture.ts): she may look when the owner asks. Off by default; only the
 * Mac app may turn either on (app.ts), any surface may turn it off.
 */
const LOOK_STATES = ["on", "off"] as const;
/**
 * What language the companions reply in. `auto` follows each message (English,
 * or Japanese when the owner writes in Japanese); `en` stays in English; `jp`
 * starts new chats in Japanese. A chat's own EN/JP switch (`voice_locale`)
 * still wins for that chat.
 */
export const REPLY_LANGUAGES = ["auto", "en", "jp"] as const;
export type ReplyLanguage = (typeof REPLY_LANGUAGES)[number];

/** The `voice_locale` a new chat starts with under the house language. */
export function newThreadLocale(language: ReplyLanguage): "en" | "jp" {
  return language === "jp" ? "jp" : "en";
}
/** Who the companions chat through. Everything but Anthropic speaks the OpenAI chat API (openai-compat.ts). */
const CHAT_PROVIDERS = ["anthropic", "openai", "openrouter", "gemini", "ollama", "lmstudio", "custom"] as const;
export type ChatProvider = (typeof CHAT_PROVIDERS)[number];
/**
 * Providers whose server address may be set. The named clouds always go to
 * their own address, so a changed setting can never send their key elsewhere.
 */
const CHAT_ADDRESSABLE: readonly ChatProvider[] = ["ollama", "lmstudio", "custom"];

const modelId = z.string().trim().min(1).max(200).regex(/^[^\s]+$/, "a model id has no spaces");
const httpUrl = z
  .string()
  .trim()
  .max(500)
  .url()
  .refine((value) => /^https?:$/.test(new URL(value).protocol), "must be an http or https address")
  .refine((value) => !new URL(value).username && !new URL(value).password, "must not carry credentials");

/**
 * The chat backend: provider, the one model every reply runs on, and a server address for local or custom servers. Never a key:
 * keys come only from the environment (ANTHROPIC_API_KEY, OPENAI_API_KEY, …).
 */
const chatChoiceShape = z
  .object({
    provider: z.enum(CHAT_PROVIDERS),
    model: modelId.optional(),
    baseUrl: httpUrl.optional(),
  })
  .strict()
  .superRefine((choice, ctx) => {
    if (choice.provider !== "anthropic" && !choice.model) {
      ctx.addIssue({ code: "custom", path: ["model"], message: `${choice.provider} needs a model` });
    }
    if (choice.baseUrl && !CHAT_ADDRESSABLE.includes(choice.provider)) {
      ctx.addIssue({ code: "custom", path: ["baseUrl"], message: `${choice.provider} always uses its own address` });
    }
    if (choice.provider === "custom" && !choice.baseUrl) {
      ctx.addIssue({ code: "custom", path: ["baseUrl"], message: "custom needs a server address" });
    }
  });
/**
 * A `deepModel` from before every reply ran on one model (9 Dec 2026) is dropped, not refused:
 * a stored choice, or an older app sending one, keeps working on its one model.
 */
const chatChoice = z.preprocess((value) => {
  if (!value || typeof value !== "object" || Array.isArray(value) || !("deepModel" in value)) return value;
  const { deepModel: _dropped, ...rest } = value as Record<string, unknown>;
  return rest;
}, chatChoiceShape);
export type ChatChoice = z.infer<typeof chatChoiceShape>;

export const settingsPatch = z
  .object({
    speech: z.preprocess(currentSpeech, z.enum(SPEECH_ENGINES).nullable()),
    appearance: z.enum(APPEARANCES).nullable(),
    chat: chatChoice.nullable(),
    /** Whether replies are spoken out loud by default. Each surface may still switch it for a while. */
    speakReplies: z.boolean().nullable(),
    replyLanguage: z.enum(REPLY_LANGUAGES).nullable(),
    bridges: z.enum(BRIDGE_STATES).nullable(),
    /** "Sound, screen and music" (system-controls.ts): the volume, brightness, music and Do Not Disturb on the Mac. */
    systemControls: z.enum(BRIDGE_STATES).nullable(),
    connectors: z.enum(CONNECTOR_STATES).nullable(),
    lookScreen: z.enum(LOOK_STATES).nullable(),
    lookCamera: z.enum(LOOK_STATES).nullable(),
    /**
     * How much disk the saved voice clips may use, in MB (speech-disk.ts): touch lines rendered ahead
     * so they play at once. Past it the oldest clips go first.
     */
    voiceCacheMB: z.number().int().min(VOICE_CACHE_MB.min).max(VOICE_CACHE_MB.max).nullable(),
  })
  .partial()
  .strict();
type SettingsPatch = z.infer<typeof settingsPatch>;

type SettingKey = keyof Required<SettingsPatch>;
export type SettingSource = "owner" | "env" | "default";
export type Resolved<T> = { value: T; source: SettingSource };
export type Settings = {
  speech: Resolved<(typeof SPEECH_ENGINES)[number]>;
  appearance: Resolved<(typeof APPEARANCES)[number]>;
  chat: Resolved<ChatChoice>;
  speakReplies: Resolved<boolean>;
  replyLanguage: Resolved<ReplyLanguage>;
  bridges: Resolved<(typeof BRIDGE_STATES)[number]>;
  systemControls: Resolved<(typeof BRIDGE_STATES)[number]>;
  connectors: Resolved<(typeof CONNECTOR_STATES)[number]>;
  lookScreen: Resolved<(typeof LOOK_STATES)[number]>;
  lookCamera: Resolved<(typeof LOOK_STATES)[number]>;
  voiceCacheMB: Resolved<number>;
};

type SettingsEnv = {
  speech?: string;
  /** NEF_CHAT_PROVIDER, NEF_CHAT_MODEL, NEF_CHAT_BASE_URL (a hub run from .env). */
  chatProvider?: string;
  chatModel?: string;
  chatBaseUrl?: string;
  /** NEF_BRIDGES=0 turns app and window control off for this hub, whatever any app set. */
  bridges?: string;
  /** NEF_SYSTEM_CONTROLS=0 turns sound, screen and music control off for this hub, whatever any app set. */
  systemControls?: string;
  /** NEF_CONNECTORS=0 turns every connector off for this hub, whatever any app set. */
  connectors?: string;
  /** The Anthropic model the default chat uses (NEF_MODEL_FAST). */
  modelFast?: string;
};

/** The chat settings a hub process starts with, from its environment. */
export function settingsEnvFrom(env: NodeJS.ProcessEnv): SettingsEnv {
  return {
    speech: env.NEF_SPEECH,
    bridges: env.NEF_BRIDGES,
    systemControls: env.NEF_SYSTEM_CONTROLS,
    connectors: env.NEF_CONNECTORS,
    chatProvider: env.NEF_CHAT_PROVIDER,
    chatModel: env.NEF_CHAT_MODEL,
    chatBaseUrl: env.NEF_CHAT_BASE_URL,
    modelFast: env.NEF_MODEL_FAST,
  };
}

function parseChat(value: unknown): ChatChoice | null {
  const parsed = chatChoice.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function resolveChat(owner: string | undefined, env: SettingsEnv): Resolved<ChatChoice> {
  if (owner) {
    let stored: unknown = null;
    try {
      stored = JSON.parse(owner);
    } catch {
      stored = null;
    }
    const choice = parseChat(stored);
    if (choice) return { value: choice, source: "owner" };
  }
  const provider = env.chatProvider?.trim().toLowerCase();
  if (provider && provider !== "anthropic") {
    const fields = { provider, model: env.chatModel?.trim(), baseUrl: env.chatBaseUrl?.trim() };
    const choice = parseChat(Object.fromEntries(Object.entries(fields).filter(([, value]) => value)));
    if (choice) return { value: choice, source: "env" };
  }
  // Anthropic on the configured model (config.ts).
  return {
    value: {
      provider: "anthropic",
      model: env.modelFast?.trim() || "claude-haiku-5-5",
    },
    source: provider === "anthropic" ? "env" : "default",
  };
}

// The local voices (Qwen3-TTS and Irodori-TTS, config.ts speechSlot) are the default.
const DEFAULTS = { speech: "qwen", appearance: "system" } as const;

function pickBoolean(owner: string | undefined, fallback: boolean): Resolved<boolean> {
  if (owner === "true" || owner === "false") return { value: owner === "true", source: "owner" };
  return { value: fallback, source: "default" };
}

function pickInt(owner: string | undefined, bounds: { min: number; max: number; default: number }): Resolved<number> {
  const n = Number(owner);
  if (owner && Number.isInteger(n) && n >= bounds.min && n <= bounds.max) return { value: n, source: "owner" };
  return { value: bounds.default, source: "default" };
}

function pick<T extends string>(allowed: readonly T[], owner: string | undefined, env: string | undefined, fallback: T): Resolved<T> {
  if (owner && (allowed as readonly string[]).includes(owner)) return { value: owner as T, source: "owner" };
  const fromEnv = env?.trim().toLowerCase();
  if (fromEnv && (allowed as readonly string[]).includes(fromEnv)) return { value: fromEnv as T, source: "env" };
  return { value: fallback, source: "default" };
}

/** The hub's NEF_BRIDGES=0 (or NEF_CONNECTORS=0) wins over any app's switch: whoever runs the hub can keep it off. */
function resolveBridges(owner: string | undefined, env: string | undefined): Resolved<(typeof BRIDGE_STATES)[number]> {
  const fromEnv = env?.trim().toLowerCase();
  if (fromEnv && ["0", "off", "false", "no"].includes(fromEnv)) return { value: "off", source: "env" };
  return pick(BRIDGE_STATES, owner, fromEnv && ["1", "on", "true", "yes"].includes(fromEnv) ? "on" : undefined, "on");
}

/** The settings row that says who set the chat backend last (`markChat`); not a setting itself. */
const CHAT_SET_BY = "chatSetBy";
/** A chat server address sent from a phone or a page, held until the Mac app confirms it (`holdChat`). */
const CHAT_PENDING = "chatPending";

/** A switch to a paid speech service sent from a phone or a page, held the same way (`holdSpeech`). */
const SPEECH_PENDING = "speechPending";

/**
 * The connectors master switch and "Let her control apps and windows" turned on from a phone or a page, held
 * the same way (`holdSwitch`): with either on, she reaches outside data or the Mac's apps. Off goes through.
 */
export const HELD_SWITCHES = ["bridges", "connectors"] as const;
export type HeldSwitch = (typeof HELD_SWITCHES)[number];
const SWITCH_PENDING: Record<HeldSwitch, string> = { bridges: "bridgesPending", connectors: "connectorsPending" };
/** A switch turned on from a phone or a page, waiting for Confirm. `value` is always "on". */
export type PendingSwitch = { value: "on"; device: string | null; at: string };

/** A chat backend at a new address, waiting for the owner's Confirm in the Mac app. `device`: the linked device that sent it. */
export type PendingChat = { value: ChatChoice | null; device: string | null; at: string };
/** A speech engine that sends her replies to a service outside the Mac, waiting for the same Confirm. */
export type PendingSpeech = { value: (typeof SPEECH_ENGINES)[number] | null; device: string | null; at: string };

/**
 * A held change's `at`: its time, and a counter, so two holds in the same millisecond still differ and a
 * Confirm for the first never applies the second.
 */
let stampCount = 0;
function stamp(now: Date): string {
  stampCount = (stampCount + 1) % 1_000_000;
  return `${now.toISOString()}#${stampCount}`;
}

const sameAddress = (a: string | undefined, b: string | undefined) => (a ?? "").trim().replace(/\/+$/, "").toLowerCase() === (b ?? "").trim().replace(/\/+$/, "").toLowerCase();

export function createSettingsStore(db: DatabaseSync, env: SettingsEnv) {
  db.exec(`CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL)`);
  const read = db.prepare(`SELECT key, value FROM settings`);
  const upsert = db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  );
  const remove = db.prepare(`DELETE FROM settings WHERE key = ?`);

  /**
   * A held change's row: { value, device, at }, or null when there's none or it no longer reads. `parse` answers
   * `{ value }`, or null when the stored value no longer reads (a held value may itself be null: back to the default).
   */
  function pendingRow<T>(key: string, parse: (value: unknown) => { value: T } | null): { value: T; device: string | null; at: string } | null {
    const raw = owner()[key];
    if (!raw) return null;
    try {
      const data = JSON.parse(raw) as { value?: unknown; device?: unknown; at?: unknown };
      const parsed = parse(data.value);
      if (parsed === null) return null;
      const { value } = parsed;
      return { value, device: typeof data.device === "string" ? data.device : null, at: typeof data.at === "string" ? data.at : "" };
    } catch {
      return null;
    }
  }

  function owner(): Record<string, string> {
    const rows = read.all() as { key: string; value: string }[];
    return Object.fromEntries(rows.map((row) => [row.key, row.value]));
  }

  function resolve(): Settings {
    const set = owner();
    return {
      speech: pick(SPEECH_ENGINES, currentSpeech(set.speech) as string | undefined, currentSpeech(env.speech) as string | undefined, DEFAULTS.speech),
      appearance: pick(APPEARANCES, set.appearance, undefined, DEFAULTS.appearance),
      chat: resolveChat(set.chat, env),
      speakReplies: pickBoolean(set.speakReplies, true),
      replyLanguage: pick(REPLY_LANGUAGES, set.replyLanguage, undefined, "auto"),
      bridges: resolveBridges(set.bridges, env.bridges),
      systemControls: resolveBridges(set.systemControls, env.systemControls),
      connectors: resolveBridges(set.connectors, env.connectors),
      lookScreen: pick(LOOK_STATES, set.lookScreen, undefined, "off"),
      lookCamera: pick(LOOK_STATES, set.lookCamera, undefined, "off"),
      voiceCacheMB: pickInt(set.voiceCacheMB, VOICE_CACHE_MB),
    };
  }

  return {
    resolve,
    /**
     * Who last set the chat backend: "macos" (the Mac app) or "other" (a page or a phone). Kept beside
     * the settings, never sent to a surface as one: a picture (capture.ts) goes only to a backend the Mac
     * app set, or the one the hub was started with.
     */
    markChat(by: "macos" | "other", now = new Date()): void {
      upsert.run(CHAT_SET_BY, by, now.toISOString());
    },
    /**
     * Whether `choice` would send her context somewhere new: another provider (another cloud, or a server
     * on this network), or a server address (Ollama, LM Studio, a custom server) other than the one in use.
     * From anywhere but the Mac app such a change waits for its Confirm (`holdChat`): a stolen or lost
     * phone's token can't point every later chat at a service or server of its choosing. A model change
     * with the same provider at the same address goes through.
     */
    chatNeedsConfirm(choice: ChatChoice | null): boolean {
      // Back to the hub's own (null): judged by where that goes.
      if (choice === null) choice = resolveChat(undefined, env).value;
      const current = resolve().chat.value;
      if (current.provider !== choice.provider) return true;
      if (!CHAT_ADDRESSABLE.includes(choice.provider)) return false;
      return !sameAddress(current.baseUrl, choice.baseUrl);
    },
    /** Holds a chat change for the Mac app's Confirm; a newer one replaces it. */
    holdChat(value: ChatChoice | null, device: string | null, now = new Date()): void {
      upsert.run(CHAT_PENDING, JSON.stringify({ value, device, at: stamp(now) }), now.toISOString());
    },
    /** The chat change waiting for the Mac app's Confirm, or null. */
    pendingChat(): PendingChat | null {
      return pendingRow(CHAT_PENDING, (value) => {
        if (value === null) return { value: null };
        const choice = parseChat(value);
        return choice ? { value: choice } : null;
      });
    },
    /** Drops the waiting chat change. True when there was one. */
    clearPendingChat(): boolean {
      return remove.run(CHAT_PENDING).changes > 0;
    },
    /**
     * Whether switching speech to `value` would send her replies to a service outside the Mac (ElevenLabs)
     * when they don't go there now. From anywhere but the Mac app it waits for Confirm (`holdSpeech`).
     */
    speechNeedsConfirm(value: string | null): boolean {
      // Back to the hub's own (null): judged by what that is.
      const target = value ?? pick(SPEECH_ENGINES, undefined, currentSpeech(env.speech) as string | undefined, DEFAULTS.speech).value;
      return target === "elevenlabs" && resolve().speech.value !== "elevenlabs";
    },
    holdSpeech(value: PendingSpeech["value"], device: string | null, now = new Date()): void {
      upsert.run(SPEECH_PENDING, JSON.stringify({ value, device, at: stamp(now) }), now.toISOString());
    },
    pendingSpeech(): PendingSpeech | null {
      return pendingRow(SPEECH_PENDING, (value) => (value === null || (SPEECH_ENGINES as readonly unknown[]).includes(value) ? { value: value as PendingSpeech["value"] } : null));
    },
    clearPendingSpeech(): boolean {
      return remove.run(SPEECH_PENDING).changes > 0;
    },
    /** Whether `value` turns `key` on when it is off now (null goes back to the default, which is on). */
    switchNeedsConfirm(key: HeldSwitch, value: string | null): boolean {
      return value !== "off" && resolve()[key].value === "off";
    },
    holdSwitch(key: HeldSwitch, device: string | null, now = new Date()): void {
      upsert.run(SWITCH_PENDING[key], JSON.stringify({ value: "on", device, at: stamp(now) }), now.toISOString());
    },
    pendingSwitch(key: HeldSwitch): PendingSwitch | null {
      return pendingRow(SWITCH_PENDING[key], (value) => (value === "on" ? { value: "on" as const } : null));
    },
    clearPendingSwitch(key: HeldSwitch): boolean {
      return remove.run(SWITCH_PENDING[key]).changes > 0;
    },
    /** The chat backend is the hub's own (env or default), or the Mac app set it last. */
    chatConfirmed(): boolean {
      return resolve().chat.source !== "owner" || owner()[CHAT_SET_BY] === "macos";
    },
    /** Applies a validated patch: a value sets it, null goes back to env/default. Returns what changed. */
    apply(patch: SettingsPatch, now = new Date()): SettingKey[] {
      const before = resolve();
      for (const [key, value] of Object.entries(patch) as [SettingKey, string | boolean | number | ChatChoice | null | undefined][]) {
        if (value === undefined) continue;
        if (value === null) remove.run(key);
        else upsert.run(key, typeof value === "string" ? value : JSON.stringify(value), now.toISOString());
      }
      const after = resolve();
      const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
      return (Object.keys(after) as SettingKey[]).filter((key) => !same(after[key].value, before[key].value));
    },
  };
}
