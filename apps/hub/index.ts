import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { loadAgents } from "./agents.ts";
import { createApp } from "./app.ts";
import { createAnthropic, createTranslator } from "./anthropic.ts";
import { assertReady, loadConfig } from "./config.ts";
import { openDb } from "./db.ts";
import { createSpeechCache } from "./speech-cache.ts";
import { createSwitchableVoice } from "./voice.ts";

const cfg = loadConfig();
assertReady(cfg);

const agents = loadAgents(cfg.root);
const db = openDb(cfg);
const anthropic = createAnthropic(cfg);
// The owner's voice choice (Settings, any surface) wins over NEF_SPEECH.
cfg.speech = db.settings.resolve().speech.value;
const voice = createSwitchableVoice(cfg);
const speechCache = createSpeechCache();

// A fired reminder is said in her own words: one short call on the fast model.
const app = await createApp({ cfg, db, anthropic, voice, speechCache, agents, reminderWords: createTranslator(cfg) });

const server = await app.listen({ port: cfg.port, host: "127.0.0.1" });
console.log(`Nefarith hub on ${server}`);
console.log(`Cast: ${[...agents.keys()].join(", ")}`);
if (!existsSync(resolve(cfg.webDir, "index.html"))) {
  console.log("Page: http://127.0.0.1:5173");
}
if (!cfg.anthropicApiKey) {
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
  // tsx runs this file in a child process, so check the app's pid itself rather than our parent.
  setInterval(() => {
    try {
      process.kill(parentPid, 0);
    } catch {
      void shutdown();
    }
  }, 2000).unref();
}

process.on("SIGINT", () => {
  void shutdown();
});
process.on("SIGTERM", () => {
  void shutdown();
});
