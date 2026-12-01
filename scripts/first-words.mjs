#!/usr/bin/env node
/**
 * Time to first words: sends a few short messages through the hub's real turn
 * path (temp database, speech off) and times, from the POST, the first `mood`
 * event, the final `mood` event and the first `delta`.
 *
 *   node --import tsx scripts/first-words.mjs            # 10 turns
 *   node --import tsx scripts/first-words.mjs --n 20
 *
 * Real model calls (Haiku replies, about $0.002 a turn).
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/server/config.ts";
import { loadAgents } from "../src/server/agents.ts";
import { openDb } from "../src/server/db.ts";
import * as anthropicModule from "../src/server/anthropic.ts";
import { createApp } from "../src/server/app.ts";

const n = Number(process.argv[process.argv.indexOf("--n") + 1]) || 10;
const lines = [
  ["capella", "You look really cute when you're concentrating, you know."],
  ["sonora", "What do you call a bear with no teeth? A gummy bear."],
  ["nef", "There's a weird scratching noise in the wall and I'm home alone."],
  ["yuri", "Sunny's been so much fun today. I could listen to her ramble for hours."],
  ["nef", "ugh. finally done with work for today."],
];

const off = async () => {
  throw new Error("speech disabled");
};
const dir = mkdtempSync(join(tmpdir(), "nef-first-words-"));
const real = loadConfig();
const cfg = { ...real, port: 0, dataDir: join(dir, "data"), dbPath: join(dir, "data", "fw.sqlite"), notesDir: join(dir, "notes") };
mkdirSync(cfg.notesDir, { recursive: true });
const db = openDb(cfg);
const agents = loadAgents(cfg.root);
// Older hubs took a separate appraiser; pass it when it exists so a before/after compare is fair.
const appraise = anthropicModule.createMoodAppraiser?.(cfg);
if (appraise) await appraise({ agentId: "nef", shortName: "Nef", ownerText: "hey", recent: [] });
const app = await createApp({
  cfg,
  db,
  anthropic: anthropicModule.createAnthropic(cfg),
  voice: { health: async () => ({ ok: false, detail: "off" }), speak: off, speakStream: off },
  speechCache: { prepare() {}, status: () => ({ status: "idle" }), getOrSpeak: off },
  agents,
  ...(appraise ? { appraise } : {}),
});
const base = await app.listen({ port: 0, host: "127.0.0.1" });
const post = async (path, body) =>
  fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

const rows = [];
for (let i = 0; i < n + 1; i += 1) {
  const [agentId, text] = lines[i % lines.length];
  const { thread } = await (await post("/api/threads", { title: "first words" })).json();
  if (agentId !== "nef") await post(`/api/threads/${thread.id}/handoff`, { agentId, reason: "timing" });
  const started = performance.now();
  const res = await post(`/api/threads/${thread.id}/messages`, { content: text });
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const at = { provisional: null, mood: null, delta: null };
  let mood = null;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let cut;
    while ((cut = buffer.indexOf("\n\n")) >= 0) {
      const block = buffer.slice(0, cut);
      buffer = buffer.slice(cut + 2);
      const event = block.match(/^event: (.*)$/m)?.[1];
      const data = JSON.parse(block.match(/^data: (.*)$/m)?.[1] ?? "null");
      const t = Math.round(performance.now() - started);
      if (event === "mood" && data?.provisional) at.provisional ??= t;
      else if (event === "mood") {
        at.mood ??= t;
        mood ??= `${data.mood} ${data.intensity}`;
      } else if (event === "delta") at.delta ??= t;
    }
  }
  // The first turn warms connections and caches; don't count it.
  if (i === 0) continue;
  rows.push(at);
  console.log(`${agentId.padEnd(8)} provisional ${String(at.provisional ?? "-").padStart(5)}ms  mood ${String(at.mood).padStart(5)}ms  first delta ${String(at.delta).padStart(5)}ms  ${mood}`);
}
const p50 = (key) => {
  const v = rows.map((r) => r[key]).filter((x) => x != null).sort((a, b) => a - b);
  return v.length ? v[Math.floor(v.length / 2)] : "-";
};
console.log(`\n${rows.length} turns · p50 provisional mood ${p50("provisional")}ms · final mood ${p50("mood")}ms · first delta ${p50("delta")}ms`);
await app.close();
db.close();
rmSync(dir, { recursive: true, force: true });
process.exit(0);
