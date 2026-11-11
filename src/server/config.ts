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
