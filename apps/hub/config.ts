import { config as loadEnv } from "dotenv";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

loadEnv();

const root = resolve(import.meta.dirname, "../..");

export type Config = {
  root: string;
  port: number;
  anthropicApiKey: string;
  anthropicBaseUrl: string;
  modelFast: string;
  modelDeep: string;
  /** Small model for display-only English glosses of Japanese lines. */
  modelGloss: string;
  elevenLabsApiKey: string;
  elevenLabsVoiceId: string;
  elevenLabsModelId: string;
  elevenLabsBaseUrl: string;
  speech: "kokoro" | "qwen" | "elevenlabs";
  kokoroUrl: string;
  kokoroModel: string;
  characterPath: string;
  dataDir: string;
  dbPath: string;
  webDir: string;
  /** Live2D runtime and built models (gitignored), served at /live2d/. */
  live2dDir: string;
  notesDir: string;
};

function speechSlot(value: string | undefined): Config["speech"] {
  const slot = value?.trim();
  if (slot === "elevenlabs" || slot === "kokoro") return slot;
  // Qwen3-TTS runs in the same local server as Kokoro and falls back to it.
  return "qwen";
}

export function loadConfig(): Config {
  // NEF_DATA_DIR: a separate database for checks (simulator runs, latency measurements), so test
  // turns never land in the owner's chats.
  const dataDir = resolve(root, process.env.NEF_DATA_DIR?.trim() || "data");
  return {
    root,
    port: Number(process.env.NEF_PORT || 8787),
    anthropicApiKey: process.env.ANTHROPIC_API_KEY?.trim() ?? "",
    anthropicBaseUrl:
      process.env.NEF_ANTHROPIC_BASE_URL?.trim() ||
      process.env.ANTHROPIC_BASE_URL?.trim() ||
      "https://api.anthropic.com",
    modelFast: process.env.NEF_MODEL_FAST?.trim() || "claude-haiku-5-5",
    modelDeep: process.env.NEF_MODEL_DEEP?.trim() || "claude-sonnet-5-5",
    modelGloss: process.env.NEF_MODEL_GLOSS?.trim() || "claude-haiku-5-5",
    elevenLabsApiKey: process.env.ELEVENLABS_API_KEY?.trim() ?? "",
    elevenLabsVoiceId: process.env.ELEVENLABS_VOICE_ID?.trim() ?? "",
    elevenLabsModelId:
      process.env.ELEVENLABS_MODEL_ID?.trim() || "eleven_flash_v2_5",
    elevenLabsBaseUrl:
      process.env.ELEVENLABS_BASE_URL?.trim() || "https://api.elevenlabs.io",
    speech: speechSlot(process.env.NEF_SPEECH),
    kokoroUrl: process.env.NEF_KOKORO_URL?.trim() || "http://127.0.0.1:8792",
    kokoroModel: process.env.NEF_KOKORO_MODEL?.trim() || "mlx-community/Kokoro-82M-bf16",
    characterPath: resolve(root, "character/nefarith.md"),
    dataDir,
    dbPath: resolve(dataDir, "nefarith.sqlite"),
    webDir: resolve(root, "dist/web"),
    live2dDir: resolve(root, process.env.NEF_LIVE2D_DIR?.trim() || "assets/live2d"),
    notesDir: resolve(root, "notes"),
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
