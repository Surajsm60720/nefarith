import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { loadAgents } from "./agents.ts";
import { createApp } from "./app.ts";
import { createSwitchableChat } from "./chat-backend.ts";
import { assertReady, loadConfig } from "./config.ts";
import { openDb } from "./db.ts";
import { localToken, trustsLoopback } from "./devices.ts";
import { readableByOthers, writeSecretFile } from "./file-modes.ts";
import { createSpeechCache } from "./speech-cache.ts";
import { createSpeechDisk } from "./speech-disk.ts";
import { warmTurnPath } from "./turn-warm.ts";
import { useVoiceTokenFile } from "./voice-auth.ts";
import { createSwitchableVoice } from "./voice.ts";

const cfg = loadConfig();
assertReady(cfg);
if (readableByOthers(resolve(cfg.root, ".env"))) {
  console.warn("The .env file can be read by other users on this Mac. Run: chmod 600 .env");
}

const agents = loadAgents(cfg.root);
// The hub's data folder is 0700 and its database 0600 (db.ts, file-modes.ts): explicit modes, not a umask, so
// files the owner asked for (Files) and MCP servers' own files keep their usual modes.
const db = openDb(cfg);
// Without NEF_VOICE_TOKEN (npm run dev beside a voice server the Mac app started): the server's own copy.
useVoiceTokenFile(resolve(cfg.dataDir, "voice-token"));
// The owner's chat backend (Settings, any surface) wins over the environment; Anthropic by default.
const chat = createSwitchableChat(cfg, db.settings.resolve().chat.value);
// The owner's voice choice (Settings, any surface) wins over NEF_SPEECH.
cfg.speech = db.settings.resolve().speech.value;
const voice = createSwitchableVoice(cfg);
// Touch lines are kept on disk (data/speech-cache), bounded by the voiceCacheMB setting; replies stay in memory.
const speechCache = createSpeechCache({
  disk: createSpeechDisk({
    dir: resolve(cfg.dataDir, "speech-cache"),
    maxBytes: () => db.settings.resolve().voiceCacheMB.value * 1024 * 1024,
  }),
  persist: (key) => key.startsWith("touch."),
});

// A fired reminder is said in her own words: one short call on the fast model (of whichever backend is active).
const app = await createApp({ cfg, db, anthropic: chat, voice, speechCache, agents, reminderWords: chat.translate });
// Every companion's short name lives in Memory ("Calls Capella “Ellie”"), defaults included.
db.memory.ensureShortNames(new Date().toISOString());

const server = await app.listen({ port: cfg.port, host: "127.0.0.1" });
// The launch secret the Mac app passed in (devices.ts), 0600 in the 0700 data folder, so this repo's own check
// scripts can reach a hub the app started; removed when this hub has none. Only once the port is ours: a second
// hub that fails to listen never touches the first one's file.
writeSecretFile(resolve(cfg.dataDir, "local-token"), localToken());
console.log(`Nefarith hub on ${server}`);
console.log(`Cast: ${[...agents.keys()].join(", ")}`);
// The owner's first turn shouldn't pay for compiling the turn's word readers: done here, once, a moment after start.
setTimeout(() => {
  try {
    warmTurnPath({
      threads: () => db.listThreads(),
      messagesOf: (id) => db.listMessages(id).map((message) => ({ role: message.role, text: message.content, at: message.created_at })),
    });
  } catch (error) {
    console.warn("Turn warm-up failed:", error);
  }
}, 1500).unref();
// The page the hub serves, once built. (npm run dev serves its own at :5173 and doesn't need this one.)
console.log(
  existsSync(resolve(cfg.webDir, "index.html"))
    ? `Page: http://127.0.0.1:${cfg.port}`
    : "No page built yet: run npm run build",
);
// NEF_TRUST_LOOPBACK=0 (self-hosted, no Mac app): nobody is "this machine", so codes are printed
// here, at start and on `kill -USR2 <pid>`.
if (!trustsLoopback()) {
  const printCode = async () => {
    const offer = await app.issuePairing();
    console.log(`Pairing code ${offer.code} (until ${offer.expiresAt}). Link: ${offer.link}`);
  };
  await printCode();
  process.on("SIGUSR2", () => void printCode().catch((error) => console.error("Pairing code failed:", error)));
}
const backend = chat.describe();
if (backend.provider !== "anthropic") console.log(`Chat: ${backend.provider} (${backend.model})`);
if (backend.provider === "anthropic" && !cfg.anthropicApiKey) {
  console.warn("ANTHROPIC_API_KEY is not set. Copy .env.example to .env and add your key.");
}

async function shutdown() {
  await app.close();
  db.close();
  process.exit(0);
}

// Started by the Mac app: exit if it goes away, so a crash never leaves an orphan hub on the port.
const parentPid = Number(process.env.NEF_PARENT_PID);
if (Number.isInteger(parentPid) && parentPid > 1) {
  // Under tsx (development, or a failed build) this file runs in a child process, so check the app's pid itself rather than our parent.
  setInterval(() => {
    try {
      process.kill(parentPid, 0);
    } catch {
      void shutdown();
    }
  }, 2000).unref();
}

// MCP servers this hub started never outlive it (docs/apps/mcp.md).
process.on("exit", () => db.connectors.killChildren());

process.on("SIGINT", () => {
  void shutdown();
});
process.on("SIGTERM", () => {
  void shutdown();
});
