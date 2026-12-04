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

export const SPEECH_ENGINES = ["qwen", "kokoro", "elevenlabs"] as const;
export const APPEARANCES = ["system", "light", "dark"] as const;

export const settingsPatch = z
  .object({
    speech: z.enum(SPEECH_ENGINES).nullable(),
    appearance: z.enum(APPEARANCES).nullable(),
  })
  .partial()
  .strict();
export type SettingsPatch = z.infer<typeof settingsPatch>;

export type SettingKey = keyof Required<SettingsPatch>;
export type SettingSource = "owner" | "env" | "default";
export type Resolved<T> = { value: T; source: SettingSource };
export type Settings = {
  speech: Resolved<(typeof SPEECH_ENGINES)[number]>;
  appearance: Resolved<(typeof APPEARANCES)[number]>;
};

export type SettingsEnv = { speech?: string };

// Qwen3-TTS is the default voice set (config.ts speechSlot), falling back to Kokoro in the same server.
const DEFAULTS = { speech: "qwen", appearance: "system" } as const;

function pick<T extends string>(allowed: readonly T[], owner: string | undefined, env: string | undefined, fallback: T): Resolved<T> {
  if (owner && (allowed as readonly string[]).includes(owner)) return { value: owner as T, source: "owner" };
  const fromEnv = env?.trim().toLowerCase();
  if (fromEnv && (allowed as readonly string[]).includes(fromEnv)) return { value: fromEnv as T, source: "env" };
  return { value: fallback, source: "default" };
}

export function createSettingsStore(db: DatabaseSync, env: SettingsEnv) {
  db.exec(`CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL)`);
  const read = db.prepare(`SELECT key, value FROM settings`);
  const upsert = db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  );
  const remove = db.prepare(`DELETE FROM settings WHERE key = ?`);

  function owner(): Record<string, string> {
    const rows = read.all() as { key: string; value: string }[];
    return Object.fromEntries(rows.map((row) => [row.key, row.value]));
  }

  function resolve(): Settings {
    const set = owner();
    return {
      speech: pick(SPEECH_ENGINES, set.speech, env.speech, DEFAULTS.speech),
      appearance: pick(APPEARANCES, set.appearance, undefined, DEFAULTS.appearance),
    };
  }

  return {
    resolve,
    /** Applies a validated patch: a value sets it, null goes back to env/default. Returns what changed. */
    apply(patch: SettingsPatch, now = new Date()): SettingKey[] {
      const before = resolve();
      for (const [key, value] of Object.entries(patch) as [SettingKey, string | null | undefined][]) {
        if (value === undefined) continue;
        if (value === null) remove.run(key);
        else upsert.run(key, value, now.toISOString());
      }
      const after = resolve();
      return (Object.keys(after) as SettingKey[]).filter((key) => after[key].value !== before[key].value);
    },
  };
}

export type SettingsStore = ReturnType<typeof createSettingsStore>;
