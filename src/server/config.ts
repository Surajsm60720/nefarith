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
  elevenLabsApiKey: string;
  elevenLabsVoiceId: string;
  elevenLabsModelId: string;
  elevenLabsBaseUrl: string;
  speech: "elevenlabs" | "phonon" | "zonos" | "kokoro";
  phononUrl: string;
  zonosUrl: string;
  zonosVoice: string;
  kokoroUrl: string;
  kokoroModel: string;
  characterPath: string;
  dataDir: string;
  dbPath: string;
  webDir: string;
  vrmDir: string;
};

export function loadConfig(): Config {
  const dataDir = resolve(root, "data");
  return {
    root,
    port: Number(process.env.NEF_PORT || 8787),
    anthropicApiKey: process.env.ANTHROPIC_API_KEY?.trim() ?? "",
    modelFast: process.env.NEF_MODEL_FAST?.trim() || "claude-haiku-5-5",
    modelDeep: process.env.NEF_MODEL_DEEP?.trim() || "claude-sonnet-5-5",
    elevenLabsApiKey: process.env.ELEVENLABS_API_KEY?.trim() ?? "",
    elevenLabsVoiceId: process.env.ELEVENLABS_VOICE_ID?.trim() ?? "",
    elevenLabsModelId:
      process.env.ELEVENLABS_MODEL_ID?.trim() || "eleven_flash_v2_5",
    elevenLabsBaseUrl:
      process.env.ELEVENLABS_BASE_URL?.trim() || "https://api.elevenlabs.io",
    speech: (() => {
      const value = process.env.NEF_SPEECH?.trim();
      if (value === "phonon" || value === "zonos" || value === "kokoro") return value;
      return "elevenlabs";
    })(),
    phononUrl: process.env.NEF_PHONON_URL?.trim() || "http://127.0.0.1:8791",
    zonosUrl: process.env.NEF_ZONOS_URL?.trim() || "http://127.0.0.1:1919",
    zonosVoice: process.env.NEF_ZONOS_VOICE?.trim() || "AmericanFemale",
    kokoroUrl: process.env.NEF_KOKORO_URL?.trim() || "http://127.0.0.1:8792",
    kokoroModel: process.env.NEF_KOKORO_MODEL?.trim() || "mlx-community/Kokoro-82M-bf16",
    characterPath: resolve(root, "character/nefarith.md"),
    dataDir,
    dbPath: resolve(dataDir, "nefarith.sqlite"),
    webDir: resolve(root, "dist/web"),
    vrmDir: resolve(root, "assets/vrm"),
  };
}

export function assertReady(cfg: Config): void {
  const required = [
    "nefarith.md",
    "yuri.md",
    "capella.md",
    "amethyst.md",
    "sonora.md",
  ];
  for (const file of required) {
    const path = resolve(cfg.root, "character", file);
    if (!existsSync(path)) throw new Error(`Character note missing: ${path}`);
  }
}
