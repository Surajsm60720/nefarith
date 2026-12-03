#!/usr/bin/env node
/**
 * End-to-end: each cast agent speaks through the hub with her Kokoro voice.
 *
 * Requires Kokoro on NEF_KOKORO_URL (default http://127.0.0.1:8792).
 * Does not need Anthropic — inserts assistant lines directly into a temp DB.
 */
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadAgents } from "../../apps/hub/agents.ts";
import { createApp } from "../../apps/hub/app.ts";
import { createAnthropic } from "../../apps/hub/anthropic.ts";
import { loadConfig } from "../../apps/hub/config.ts";
import { openDb } from "../../apps/hub/db.ts";
import { createSpeechCache } from "../../apps/hub/speech-cache.ts";
import { createVoice } from "../../apps/hub/voice.ts";

const BUDGET_MS = 5000;
const LINES = {
  nef: "I'm here. Tell me what you need, and I'll keep us on track.",
  yuri: "Let me look this over carefully before anyone rushes ahead.",
  capella: "Fine. Give me the checklist and I'll finish it.",
  amethyst: "I can take the hard part. I won't let this slip.",
  sonora: "Quick pass coming up — want me to draft something now?",
};

const outDir = join(process.cwd(), "tmp/kokoro/out/hub");
mkdirSync(outDir, { recursive: true });

const dir = mkdtempSync(join(tmpdir(), "nef-kokoro-e2e-"));
const cfg = {
  ...loadConfig(),
  speech: "kokoro",
  dataDir: dir,
  dbPath: join(dir, "e2e.sqlite"),
};
const agents = loadAgents(cfg.root);
const db = openDb(cfg);
const voice = createVoice(cfg);
const speechCache = createSpeechCache();
const app = await createApp({
  cfg,
  db,
  anthropic: createAnthropic(cfg),
  voice,
  speechCache,
  agents,
});

const health = await app.inject({ method: "GET", url: "/api/health" });
const healthBody = health.json();
if (!healthBody?.voice?.ok) {
  console.error("Kokoro health failed:", healthBody?.voice);
  process.exit(1);
}
console.log("health", healthBody.voice.detail);

const results = [];
let failed = false;

for (const agent of agents.values()) {
  const created = await app.inject({
    method: "POST",
    url: "/api/threads",
    payload: { title: `Voice ${agent.shortName}` },
  });
  const threadId = created.json().thread.id;
  await app.inject({
    method: "POST",
    url: `/api/threads/${threadId}/handoff`,
    payload: { agentId: agent.id, reason: "voice e2e" },
  });

  const now = new Date().toISOString();
  const messageId = randomUUID();
  const text = LINES[agent.id];
  db.addMessage({
    id: messageId,
    thread_id: threadId,
    role: "assistant",
    content: text,
    emotion: "default",
    model: "e2e-local",
    sentences: JSON.stringify([{ text, emotion: "default" }]),
    agent_id: agent.id,
    created_at: now,
  });

  const spoken = await app.inject({
    method: "POST",
    url: `/api/threads/${threadId}/speak`,
    payload: { messageId },
  });
  const wallMs = Number(spoken.headers["x-nef-speech-ms"] || 0);
  const voiceId = String(spoken.headers["x-nef-voice-id"] || "");
  const agentHeader = String(spoken.headers["x-nef-agent-id"] || "");
  const bytes = Buffer.from(spoken.body);
  const riff = bytes.subarray(0, 4).toString("ascii");
  const wavPath = join(outDir, `${agent.id}.wav`);
  writeFileSync(wavPath, bytes);

  const ok =
    spoken.statusCode === 200 &&
    riff === "RIFF" &&
    bytes.length > 1000 &&
    wallMs > 0 &&
    wallMs <= BUDGET_MS &&
    voiceId === agent.voiceId &&
    agentHeader === agent.id;

  if (!ok) failed = true;
  const row = {
    agent: agent.id,
    voiceId,
    expectedVoice: agent.voiceId,
    agentHeader,
    status: spoken.statusCode,
    wallMs,
    bytes: bytes.length,
    riff,
    budget: wallMs <= BUDGET_MS ? "pass" : "fail",
    ok,
    wav: wavPath,
  };
  results.push(row);
  console.log(JSON.stringify(row));
}

await app.close();
db.close();
rmSync(dir, { recursive: true, force: true });

writeFileSync(join(outDir, "results.json"), JSON.stringify(results, null, 2));
console.log(failed ? "e2e FAIL" : "e2e PASS");
process.exit(failed ? 1 : 0);
