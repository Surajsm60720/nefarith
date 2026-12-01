#!/usr/bin/env node
/**
 * Measures the mood appraisal call the hub makes before each reply.
 *
 *   node --import tsx scripts/appraisal-latency.mjs          # 20 calls
 *   node --import tsx scripts/appraisal-latency.mjs --n 40 --cap 5000   # uncapped call time
 *
 * Prints p50/p90 latency, how many fell back to the heuristic, cache reads,
 * and the estimated cost per call. Real API calls (about $0.0001 each).
 */
import { loadConfig } from "../src/server/config.ts";
import { createMoodAppraiser } from "../src/server/anthropic.ts";

const n = Number(process.argv[process.argv.indexOf("--n") + 1]) || 20;
const cfg = loadConfig();
// --cap 5000 measures the raw call; the hub caps it at 1500 ms.
const cap = process.argv.includes("--cap") ? Number(process.argv[process.argv.indexOf("--cap") + 1]) : undefined;
const appraise = createMoodAppraiser(cfg, cap);

const lines = [
  ["capella", "Ellie", "You look really cute when you're concentrating, you know."],
  ["sonora", "Sunny", "What do you call a bear with no teeth? A gummy bear."],
  ["nef", "Nef", "There's a weird scratching noise in the wall and I'm home alone."],
  ["amethyst", "Amy", "I think I've got a bit of a crush on you."],
  ["yuri", "Yuri", "Sunny's been so much fun today. I could listen to her ramble for hours."],
  ["nef", "Nef", "Can you check whether the build is actually done?"],
  ["capella", "Ellie", "Rename the twelve invoice PDFs in Downloads by date."],
];

const rows = [];
for (let i = 0; i < n; i += 1) {
  const [agentId, shortName, ownerText] = lines[i % lines.length];
  const result = await appraise({
    agentId,
    shortName,
    ownerText,
    recent: [{ speaker: "Owner", text: "hey" }, { speaker: shortName, text: "Mm. Hey." }],
    friendship: agentId === "capella" ? "guarded" : undefined,
  });
  rows.push(result);
  console.log(
    `${String(result.latencyMs).padStart(5)}ms ${result.source.padEnd(9)} ${agentId.padEnd(8)} ${result.mood} ${result.intensity}` +
      ` cache=${result.cacheReadTokens ?? "-"} in=${result.inputTokens ?? "-"}${result.fallbackReason ? ` (${result.fallbackReason})` : ""}`,
  );
}

const sorted = rows.map((r) => r.latencyMs).sort((a, b) => a - b);
const pct = (p) => sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
const model = rows.filter((r) => r.source === "model");
const usd = model.reduce((sum, r) => sum + (r.estimatedUsd ?? 0), 0);
console.log(
  `\n${rows.length} calls · p50 ${pct(50)}ms · p90 ${pct(90)}ms · max ${sorted.at(-1)}ms · heuristic fallbacks ${rows.length - model.length}` +
    ` · est. $${(usd / Math.max(1, model.length)).toFixed(6)} per call`,
);
