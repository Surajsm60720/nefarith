/** Shared settings as the hub returns them (GET /api/settings, apps/hub/settings.ts). */
export type SettingSource = "owner" | "env" | "default";
export type ChatChoice = { provider: string; model?: string; deepModel?: string; baseUrl?: string };
export type HubSettings = {
  speech: { value: string; source: SettingSource };
  appearance: { value: string; source: SettingSource };
  /** Which model the companions chat through. Chosen in the Mac app, where the keys live. */
  chat?: { value: ChatChoice; source: SettingSource };
  /** Whether replies are spoken out loud by default. Missing on an older hub. */
  speakReplies?: { value: boolean; source: SettingSource };
  /** What language replies come in (`auto` follows each message). Missing on an older hub. */
  replyLanguage?: { value: ReplyLanguage; source: SettingSource };
  /** She may look at the screen when asked (apps/hub/capture.ts). Turned on only in the Mac app. Missing on an older hub. */
  lookScreen?: { value: "on" | "off"; source: SettingSource };
  /** She may look through the camera when asked. Turned on only in the Mac app. */
  lookCamera?: { value: "on" | "off"; source: SettingSource };
  /** Where a screen or camera picture would go now: the chat backend's host, and whether Claude calls pass a gateway. */
  lookTo?: { host: string; viaGateway: boolean };
};

/** The two look switches, as the Mac app's Settings › Permissions names them. */
export const LOOK_SWITCHES = [
  { key: "lookScreen", title: "Your screen", body: "When you ask “what's on my screen?”, she looks once." },
  { key: "lookCamera", title: "The camera", body: "When you ask “how do I look?”, she takes one photo. Ask her to keep the camera on, and each message brings a fresh one." },
] as const;

export type ReplyLanguage = "auto" | "en" | "jp";

/** The reply languages, named as the Mac app names them (ReplyLanguage in apps/macos). */
export const REPLY_LANGUAGES: readonly { id: ReplyLanguage; title: string; body: string }[] = [
  { id: "auto", title: "Follow my message", body: "English, or Japanese when you write in Japanese." },
  { id: "en", title: "English", body: "English, even when you write in Japanese." },
  { id: "jp", title: "Japanese", body: "New chats start in Japanese." },
];

/** The house's "speak replies" when someone has chosen it, else null (the page decides). */
export function houseSpeak(house: HubSettings["speakReplies"] | undefined): boolean | null {
  return house?.source === "owner" ? house.value : null;
}

/**
 * The Voice switch above the chat, flipped on this device: what it was set to,
 * and the house value it overrode. Kept in localStorage (`nef.voiceOverride`).
 */
export type VoiceOverride = { on: boolean; house: boolean | null };

export function parseVoiceOverride(raw: string | null): VoiceOverride | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<VoiceOverride>;
    if (typeof value.on !== "boolean" || !(value.house === null || typeof value.house === "boolean")) return null;
    return { on: value.on, house: value.house };
  } catch {
    return null;
  }
}

/**
 * Whether voice is on when the page opens. The switch flipped on this device
 * wins, until the house choice changes after it; then the house choice
 * (setup or Settings, any device) wins; with no house choice, what this
 * browser had before (`nef.voice`).
 */
export function voiceOnAtLoad(saved: string | null, override: VoiceOverride | null, house: HubSettings["speakReplies"] | undefined): boolean {
  const chosen = houseSpeak(house);
  if (override && override.house === chosen) return override.on;
  if (chosen !== null) return chosen;
  return saved !== "off";
}

/** The `settings` event on /api/events: a shared setting changed on some surface. */
export type SettingsEvent = { changed: string[]; speakReplies?: HubSettings["speakReplies"]; lookCamera?: "on" | "off" };

export function parseSettingsEvent(data: string): SettingsEvent | null {
  try {
    const value = JSON.parse(data) as { changed?: unknown; speakReplies?: { value?: unknown; source?: unknown }; lookCamera?: { value?: unknown } };
    if (!Array.isArray(value.changed) || !value.changed.every((key) => typeof key === "string")) return null;
    const speak = value.speakReplies;
    const speakReplies =
      speak && typeof speak.value === "boolean" && (speak.source === "owner" || speak.source === "env" || speak.source === "default")
        ? { value: speak.value, source: speak.source as SettingSource }
        : undefined;
    const camera = value.lookCamera?.value;
    const lookCamera = camera === "on" || camera === "off" ? camera : undefined;
    return { changed: value.changed as string[], ...(speakReplies ? { speakReplies } : {}), ...(lookCamera ? { lookCamera } : {}) };
  } catch {
    return null;
  }
}

const PROVIDER_NAMES: Record<string, string> = {
  anthropic: "Claude (Anthropic)",
  openai: "OpenAI",
  openrouter: "OpenRouter",
  gemini: "Gemini",
  ollama: "Ollama, on the hub's Mac",
  lmstudio: "LM Studio, on the hub's Mac",
  custom: "Your own server",
};

/** "Ollama, on the hub's Mac · qwen3:8b". Claude shows no model id unless one was picked. */
export function chatLabel(choice: ChatChoice): string {
  const name = PROVIDER_NAMES[choice.provider] ?? choice.provider;
  return choice.model ? `${name} · ${choice.model}` : name;
}

/** The voice sets, named as the Mac app names them (VoicePack in apps/macos). */
export const VOICE_SETS = [
  { id: "qwen", title: "Expressive", body: "Voices designed for each companion, with moods. Best on 16 GB or more." },
  { id: "kokoro", title: "Light", body: "Preset voices. Smaller and quicker to load." },
] as const;

/** Where the current value came from, in a few plain words. */
export function sourceNote(source: SettingSource): string {
  if (source === "owner") return "Your choice.";
  if (source === "env") return "Set by the hub's .env until you choose here.";
  return "The default until you choose.";
}

/** Which speech models are on the hub's machine (GET /api/voice/models, from services/voice/models.py). */
export type VoiceFile = {
  key: string;
  kind: "model" | "data";
  title: string;
  state: "installed" | "partial" | "missing" | "different";
  reason: string | null;
  bytesDone: number;
  bytesTotal: number;
  packs: string[];
  check: { ok: boolean; loaded?: boolean; reason?: string | null } | null;
};
export type VoiceFilesReport =
  | {
      available: true;
      root: string;
      items: VoiceFile[];
      references: { present: number; expected: number; missing: string[]; exact: boolean };
    }
  | { available: false; reason: string; setup: string };

/** The CLI's pack for a voice set: Expressive needs the Qwen models, Light doesn't. */
export function packFor(speech: string | undefined): "expressive" | "light" {
  return speech === "kokoro" ? "light" : "expressive";
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= 1e6) return `${Math.round(bytes / 1e6)} MB`;
  return `${Math.max(0, Math.round(bytes / 1e3))} KB`;
}

/** One line per file, in the Mac app's words. `ok` marks it ready to use. */
export function voiceFileLine(file: VoiceFile): { text: string; ok: boolean } {
  const size = formatBytes(file.bytesTotal);
  if (file.state === "installed") {
    if (file.check && !file.check.ok) return { text: `Check failed: ${file.check.reason ?? "run npm run voices:verify"}`, ok: false };
    return { text: file.check?.ok ? `Installed and checked · ${size}` : `Installed · ${size}`, ok: true };
  }
  if (file.state === "partial") return { text: `Partly downloaded · ${formatBytes(file.bytesDone)} of ${size}`, ok: false };
  if (file.state === "different") return { text: `Different version. ${file.reason ?? ""}`.trim(), ok: false };
  return { text: `Not downloaded · ${size}`, ok: false };
}

const COMPANION_NAMES: Record<string, string> = { nef: "Nefarith", yuri: "Yuri", capella: "Capella", amethyst: "Amethyst", sonora: "Sonora" };

/** Whether each companion's designed voice is saved; a missing one is made again and sounds different. */
export function referencesLine(refs: { present: number; expected: number; missing: string[] }): string {
  if (!refs.missing.length) return `Each companion's designed voice is saved (${refs.present} of ${refs.expected}).`;
  const names = refs.missing.map((key) => COMPANION_NAMES[key] ?? key);
  const who = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  return names.length === 1
    ? `No saved voice for ${who}. The first time she speaks, a new voice is designed, and she'll sound different.`
    : `No saved voice for ${who}. The first time each speaks, a new voice is designed, and they'll sound different.`;
}
