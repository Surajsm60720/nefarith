import { config as loadEnv } from "dotenv";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

loadEnv();

const root = resolve(import.meta.dirname, "../..");

export type Config = {
  root: string;
  port: number;
  anthropicApiKey: string;
  modelFast: string;
  modelDeep: string;
  voiceStudioBaseUrl: string;
  voiceStudioVoiceId: string;
  voiceStudioApiKey: string;
  voiceStudioNumStep: number;
  characterPath: string;
  dataDir: string;
  dbPath: string;
  webDir: string;
};

export function loadConfig(): Config {
  const dataDir = resolve(root, "data");
  return {
    root,
    port: Number(process.env.NEF_PORT || 8787),
    anthropicApiKey: process.env.ANTHROPIC_API_KEY?.trim() ?? "",
    modelFast: process.env.NEF_MODEL_FAST?.trim() || "claude-haiku-5-5",
    modelDeep: process.env.NEF_MODEL_DEEP?.trim() || "claude-sonnet-5-5",
    voiceStudioBaseUrl:
      process.env.VOICESTUDIO_BASE_URL?.trim() || "http://127.0.0.1:3900/v1",
    voiceStudioVoiceId: process.env.VOICESTUDIO_VOICE_ID?.trim() || "22a1d915",
    voiceStudioApiKey:
      process.env.VOICESTUDIO_API_KEY?.trim() ||
      process.env.OMNIVOICE_API_KEY?.trim() ||
      "",
    // VoiceStudio default is 16 (~20s here). 8 measured ~6–7s for "Ready."
    voiceStudioNumStep: Math.min(
      128,
      Math.max(1, Number(process.env.VOICESTUDIO_NUM_STEP || 8) || 8),
    ),
    characterPath: resolve(root, "character/nefarith.md"),
    dataDir,
    dbPath: resolve(dataDir, "nefarith.sqlite"),
    webDir: resolve(root, "src/web"),
  };
}

export function assertReady(cfg: Config): void {
  if (!existsSync(cfg.characterPath)) {
    throw new Error(`Character note missing: ${cfg.characterPath}`);
  }
}
