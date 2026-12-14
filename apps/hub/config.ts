import { config as loadEnv } from "dotenv";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");

// The repo's .env, found from this file (apps/hub/, or dist/hub/ when bundled), not the folder the
// hub was started in. Variables already in the environment win: dotenv never overrides them.
loadEnv({ path: resolve(root, ".env") });

export type Config = {
  root: string;
  port: number;
  anthropicApiKey: string;
  anthropicBaseUrl: string;
  /** The one chat model every reply runs on. */
  modelFast: string;
  /** Small model for display-only English glosses of Japanese lines. */
  modelGloss: string;
  elevenLabsApiKey: string;
  elevenLabsVoiceId: string;
  elevenLabsModelId: string;
  elevenLabsBaseUrl: string;
  speech: "qwen" | "elevenlabs";
  /** The local voice server (services/voice/serve.py); the name is from an earlier voice model. */
  kokoroUrl: string;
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
  if (slot === "elevenlabs") return slot;
  // The local voice server (Qwen3-TTS, Irodori-TTS). "kokoro", a removed engine, reads as it too.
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
    modelGloss: process.env.NEF_MODEL_GLOSS?.trim() || "claude-haiku-5-5",
    elevenLabsApiKey: process.env.ELEVENLABS_API_KEY?.trim() ?? "",
    elevenLabsVoiceId: process.env.ELEVENLABS_VOICE_ID?.trim() ?? "",
    elevenLabsModelId:
      process.env.ELEVENLABS_MODEL_ID?.trim() || "eleven_flash_v2_5",
    elevenLabsBaseUrl:
      process.env.ELEVENLABS_BASE_URL?.trim() || "https://api.elevenlabs.io",
    speech: speechSlot(process.env.NEF_SPEECH),
    kokoroUrl: process.env.NEF_KOKORO_URL?.trim() || "http://127.0.0.1:8792",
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
