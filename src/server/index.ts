import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { loadAgents } from "./agents.ts";
import { createApp } from "./app.ts";
import { createAnthropic, createMoodAppraiser } from "./anthropic.ts";
import { assertReady, loadConfig } from "./config.ts";
import { openDb } from "./db.ts";
import { createSpeechCache } from "./speech-cache.ts";
import { createVoice } from "./voice.ts";

const cfg = loadConfig();
assertReady(cfg);

const agents = loadAgents(cfg.root);
const db = openDb(cfg);
const anthropic = createAnthropic(cfg);
const voice = createVoice(cfg);
const speechCache = createSpeechCache();

const appraise = createMoodAppraiser(cfg);
const app = await createApp({ cfg, db, anthropic, voice, speechCache, agents, appraise });
// The first appraisal is the slowest (new connection, schema setup, cold prompt
// cache); spend it now (~$0.0001) rather than on the owner's first message.
if (cfg.anthropicApiKey) void appraise({ agentId: "nef", shortName: "Nef", ownerText: "hey", recent: [] });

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

process.on("SIGINT", () => {
  void shutdown();
});
process.on("SIGTERM", () => {
  void shutdown();
});
