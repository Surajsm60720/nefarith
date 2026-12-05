/** Shared settings as the hub returns them (GET /api/settings, apps/hub/settings.ts). */
export type SettingSource = "owner" | "env" | "default";
export type ChatChoice = { provider: string; model?: string; deepModel?: string; baseUrl?: string };
export type HubSettings = {
  speech: { value: string; source: SettingSource };
  appearance: { value: string; source: SettingSource };
  /** Which model the companions chat through. Chosen in the Mac app, where the keys live. */
  chat?: { value: ChatChoice; source: SettingSource };
};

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

const COMPANION_NAMES: Record<string, string> = { nef: "Nef", yuri: "Yuri", capella: "Ellie", amethyst: "Amy", sonora: "Sunny" };

/** Whether each companion's designed voice is saved; a missing one is made again and sounds different. */
export function referencesLine(refs: { present: number; expected: number; missing: string[] }): string {
  if (!refs.missing.length) return `Each companion's designed voice is saved (${refs.present} of ${refs.expected}).`;
  const names = refs.missing.map((key) => COMPANION_NAMES[key] ?? key);
  const who = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  return names.length === 1
    ? `No saved voice for ${who}. The first time she speaks, a new voice is designed, and she'll sound different.`
    : `No saved voice for ${who}. The first time each speaks, a new voice is designed, and they'll sound different.`;
}
