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
