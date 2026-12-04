/** Shared settings as the hub returns them (GET /api/settings, apps/hub/settings.ts). */
export type SettingSource = "owner" | "env" | "default";
export type HubSettings = {
  speech: { value: string; source: SettingSource };
  appearance: { value: string; source: SettingSource };
};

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
