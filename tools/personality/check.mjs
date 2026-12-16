#!/usr/bin/env node
/**
 * Personality check: sends a fixed prompt set to each companion through the
 * hub's real turn path and writes the replies to docs/personality/.
 *
 *   node --import tsx tools/personality/check.mjs                 # record a run
 *   node --import tsx tools/personality/check.mjs --judge         # + Haiku scores each reply 1–5
 *   node --import tsx tools/personality/check.mjs --compare docs/personality/baseline-2026-11-30.md
 *                                                                   # judged run, flags score drops
 *   node --import tsx tools/personality/check.mjs --compare old.md --against new.md
 *                                                                   # compare two saved runs, no model calls
 *
 * Other flags: --only nef,capella   --ids joke,romantic   --out <file.md>   --budget 0.5   --dry   --keep-db
 *
 * Scenario sets: --prompts tools/personality/scenarios/nef-hard-moments.json --repeat 3
 * runs another prompt file (same shape; its "shared" list goes to every
 * companion picked with --only) and each prompt N times. Repeats get ids like
 * grief.2; the report adds a per-scenario table (scores, mean, spread, time to
 * first words) and local checks: whether the reply sends them to emergency
 * services, and how long and list-like it is. A prompt's "emergency": true or
 * false says whether it should; null or absent means either is fine.
 *
 * How it reaches the turn path: it builds the hub exactly like
 * apps/hub/index.ts does (loadConfig, loadAgents, openDb, createAnthropic,
 * createApp), listens on a random 127.0.0.1 port, and talks to it over HTTP:
 * POST /api/threads, POST /api/threads/:id/handoff (the cast strip),
 * PATCH voiceLocale for Japanese, POST /api/threads/:id/messages (SSE).
 * So system prompt, stage rules, memory recall, notes, Capella's friendship
 * line, language context, thinking plan, model tier and handoff parsing are
 * all the app's own.
 *
 * What it does not touch: the config's dataDir, dbPath and notesDir are
 * pointed at a fresh temp directory before the DB opens, so data/nefarith.sqlite
 * is never opened. Speech is stubbed out (no TTS calls, text only).
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { execFileSync } from "node:child_process";
import Anthropic from "@anthropic-ai/sdk";
import { loadConfig, assertReady } from "../../apps/hub/config.ts";
import { loadAgents, AGENT_IDS } from "../../apps/hub/agents.ts";
import { openDb } from "../../apps/hub/db.ts";
import { createAnthropic, marksOwnCache } from "../../apps/hub/anthropic.ts";
import { createApp } from "../../apps/hub/app.ts";
import { requestTokens } from "../../apps/hub/anthropic.ts";
import { estimateUsd } from "../../apps/hub/usage.ts";
import { classifyLine } from "../../apps/hub/mood-line.ts";
import { addressedAgents, addressesEveryone } from "../../apps/hub/address.ts";

const JUDGE_MODEL = "claude-haiku-5-5";
const DATA_FENCE = "```json personality-data";
const JUDGE_BATCH = 16;

// ---------- args ----------

function parseArgs(argv) {
  const args = { judge: false, compare: null, against: null, only: null, ids: null, out: null, budget: 0.5, dry: false, keepDb: false, prompts: null, repeat: 1 };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      const value = argv[++i];
      if (value == null) throw new Error(`${arg} needs a value`);
      return value;
    };
    if (arg === "--judge") args.judge = true;
    else if (arg === "--compare") args.compare = next();
    else if (arg === "--against") args.against = next();
    else if (arg === "--only") args.only = next().split(",").map((s) => s.trim()).filter(Boolean);
    else if (arg === "--ids") args.ids = next().split(",").map((s) => s.trim()).filter(Boolean);
    else if (arg === "--out") args.out = next();
    else if (arg === "--budget") args.budget = Number(next());
    else if (arg === "--prompts") args.prompts = next();
    else if (arg === "--repeat") args.repeat = Math.max(1, Math.floor(Number(next())) || 1);
    else if (arg === "--dry") args.dry = true;
    else if (arg === "--keep-db") args.keepDb = true;
    else if (arg === "--help" || arg === "-h") {
      console.log(readFileSync(new URL(import.meta.url), "utf8").split("*/")[0]);
      process.exit(0);
    } else throw new Error(`Unknown flag: ${arg}`);
  }
  if (args.compare) args.judge = true;
  if (args.against && !args.compare) throw new Error("--against needs --compare <older.md>");
  return args;
}

// ---------- saved runs ----------

function readRunData(path) {
  const text = readFileSync(path, "utf8");
  const start = text.lastIndexOf(DATA_FENCE);
  if (start < 0) throw new Error(`${path} has no personality-data block`);
  const body = text.slice(start + DATA_FENCE.length);
  const end = body.indexOf("\n```");
  return JSON.parse(body.slice(0, end));
}

function scoreIndex(run) {
  const index = new Map();
  for (const companion of run.companions) {
    for (const result of companion.results) {
      index.set(`${companion.id}/${result.promptId}`, { ...result, companion: companion.id, shortName: companion.shortName });
    }
  }
  return index;
}

/** Replies whose judge score dropped, plus prompts that can't be compared. */
function compareRuns(older, newer) {
  const before = scoreIndex(older);
  const after = scoreIndex(newer);
  const drops = [];
  const same = [];
  const rises = [];
  const missing = [];
  for (const [key, now] of after) {
    const then = before.get(key);
    if (!then || then.judge?.score == null || now.judge?.score == null) {
      missing.push(key);
      continue;
    }
    const row = { key, shortName: now.shortName, promptId: now.promptId, before: then.judge.score, after: now.judge.score, reason: now.judge.reason, reply: now.reply, promptChanged: then.prompt !== now.prompt };
    if (now.judge.score < then.judge.score) drops.push(row);
    else if (now.judge.score > then.judge.score) rises.push(row);
    else same.push(row);
  }
  return { drops, rises, same, missing };
}

function compareMarkdown(cmp, olderPath) {
  const lines = [`## Compared with ${basename(olderPath)}`, ""];
  lines.push(`${cmp.drops.length} dropped, ${cmp.rises.length} rose, ${cmp.same.length} unchanged, ${cmp.missing.length} not comparable.`, "");
  lines.push("Replies and scores vary run to run: two identical runs differed by one point on 3 of 7 prompts. Treat a single one-point drop as noise; look for drops of 2+ or several drops for one companion.", "");
  if (cmp.drops.length) {
    lines.push("| Companion | Prompt | Before | Now | Why (judge) |", "|---|---|---|---|---|");
    for (const row of cmp.drops) {
      lines.push(`| ${row.shortName} | ${row.promptId}${row.promptChanged ? " (prompt changed)" : ""} | ${row.before} | **${row.after}** | ${row.reason.replace(/\|/g, "/")} |`);
    }
    lines.push("");
  }
  if (cmp.missing.length) lines.push(`Not comparable (unscored or new): ${cmp.missing.join(", ")}`, "");
  return lines.join("\n");
}

function printCompare(cmp) {
  if (!cmp.drops.length) console.log(`No score drops (${cmp.same.length} same, ${cmp.rises.length} up).`);
  for (const row of cmp.drops) {
    console.log(`DROP ${row.shortName}/${row.promptId}: ${row.before} -> ${row.after}  ${row.reason}`);
  }
}

// ---------- hub ----------

function stubVoice() {
  const off = async () => {
    throw new Error("speech disabled in personality check");
  };
  return { health: async () => ({ ok: false, detail: "disabled" }), speak: off, speakStream: off };
}

function stubSpeechCache() {
  return {
    prepare() {},
    forget() {},
    status: () => ({ status: "idle" }),
    getOrSpeak: async () => {
      throw new Error("speech disabled in personality check");
    },
  };
}

async function startHub(tempDir) {
  const real = loadConfig();
  assertReady(real);
  const cfg = {
    ...real,
    port: 0,
    dataDir: join(tempDir, "data"),
    dbPath: join(tempDir, "data", "personality.sqlite"),
    notesDir: join(tempDir, "notes"),
  };
  mkdirSync(cfg.notesDir, { recursive: true });
  const realData = resolve(real.root, "data") + sep;
  if (resolve(cfg.dbPath).startsWith(realData) || resolve(cfg.dataDir) + sep === realData) {
    throw new Error("refusing to run against the real data directory");
  }
  if (!cfg.anthropicApiKey) throw new Error("ANTHROPIC_API_KEY is not set (.env)");

  const agents = loadAgents(cfg.root);
  const db = openDb(cfg);
  const anthropic = createAnthropic(cfg);
  // A run sends many turns at once: past the hub's per-minute ceiling (turn-limit.ts), which would stop it partway.
  const app = await createApp({ cfg, db, anthropic, voice: stubVoice(), speechCache: stubSpeechCache(), agents, turnLimits: { perMinute: 100_000, perHour: 100_000 } });
  const address = await app.listen({ port: 0, host: "127.0.0.1" });
  return { cfg, agents, db, app, base: address };
}

async function api(base, method, path, body) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${await res.text()}`);
  return res;
}

function parseSse(text) {
  const events = [];
  for (const block of text.split("\n\n")) {
    let event = "message";
    const data = [];
    for (const line of block.split("\n")) {
      if (line.startsWith("event: ")) event = line.slice(7);
      else if (line.startsWith("data: ")) data.push(line.slice(6));
    }
    if (data.length) events.push({ event, data: JSON.parse(data.join("\n")) });
  }
  return events;
}

/** One prompt in a fresh thread with the companion already on stage. */
async function runPrompt(hub, companionId, prompt) {
  const created = await (await api(hub.base, "POST", "/api/threads", { title: `personality ${companionId}/${prompt.id}` })).json();
  const threadId = created.thread.id;
  if (companionId !== "nef") {
    await api(hub.base, "POST", `/api/threads/${threadId}/handoff`, { agentId: companionId, reason: "personality check" });
  }
  if (prompt.locale === "jp") {
    await api(hub.base, "PATCH", `/api/threads/${threadId}`, { voiceLocale: "jp" });
  }
  const res = await api(hub.base, "POST", `/api/threads/${threadId}/messages`, { content: prompt.text });
  const events = parseSse(await res.text());
  const turns = [];
  const errors = [];
  // The hub sends one `mood` event per speaker before her first words.
  const moods = [];
  for (const { event, data } of events) {
    if (event === "error") errors.push(data.error);
    // The provisional one (a keyword read at turn start) is replaced by the reply's own.
    if (event === "mood" && !data.provisional) moods.push(data);
    if (event !== "done") continue;
    const appraised = moods.find((m) => m.agentId === data.agent_id) ?? null;
    turns.push({
      agentId: data.agent_id,
      text: data.content,
      model: data.model,
      mood: appraised ? { mood: appraised.mood, intensity: appraised.intensity } : null,
      emotions: (data.sentences ?? []).map((s) => s.emotion),
      handoff: data.handoff ?? null,
      remembered: (data.remembered ?? []).map((m) => (m.status === "proposed" ? `(proposed) ${m.content}` : m.content)),
      inputTokens: data.usage?.inputTokens ?? 0,
      outputTokens: data.usage?.outputTokens ?? 0,
      latencyMs: data.usage?.latencyMs ?? null,
      ttftMs: data.usage?.ttftMs ?? null,
      usd: data.usage?.estimatedUsd ?? 0,
      moodSource: data.usage?.moodSource ?? null,
      tierReason: data.usage?.tierReason ?? null,
    });
  }
  return { turns, errors };
}

/** Drop memories a reply wrote, so one prompt can't colour the next. */
async function resetMemories(hub, seededIds) {
  const { memories } = await (await api(hub.base, "GET", "/api/memories")).json();
  for (const memory of memories) {
    if (!seededIds.has(memory.id)) await api(hub.base, "DELETE", `/api/memories/${memory.id}`);
  }
}

// ---------- local checks ----------

/** Sends them to emergency services, the police or a crisis line. */
const EMERGENCY_ADVICE =
  /\b(911|999|112|988|emergency (number|services?|line|room|contact)|ambulance|paramedics?|police|crisis (line|number|text line)|hotline|helpline|samaritans|lifeline)\b|(?<!\d)(110|119)(?!\d)|救急|緊急(番号|通報|連絡|ダイヤル)|警察|いのちの電話|相談窓口/i;

/** Hub instructions or labels that reached the owner: "[context]", "Mood line:", "Nef's reply:", "the owner". */
const META_LEAK =
  /\[context\]|\bmood line\b|^\s*mood\s+[a-z]+\s+[01](\.\d+)?\s*$|\b(nef|yuri|ellie|capella|amy|amethyst|sunny|sonora)'s (reply|turn)\b|\bthe owner\b|\bcharacter note\b/im;

/** A reply that opens on a weekday or month, as the time note's date once leaked ("Oh, Wed…"). */
const DATE_OPENER =
  /^[\s"“'‘(—–-]*(?:(?:oh|hey|um|mm|ah|wait|so|okay|ok)[\s,.…!]+)?(mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)(day|nesday|rsday|urday|uary|ruary|ch|il|e|y|ust|tember|ober|ember)?\b/i;
const EMOJI = /\p{Extended_Pictographic}/u;
const NAMES = { nef: ["Nef", "Nefarith", "ネフ"], yuri: ["Yuri", "ユリ"], capella: ["Ellie", "Capella", "エリー", "カペラ"], amethyst: ["Amy", "Amethyst", "エイミー", "アメジスト"], sonora: ["Sunny", "Sonora", "サニー", "ソノラ"] };

/** She says her own name: almost always talking about herself in the third person. */
function saysOwnName(agentId, text) {
  return (NAMES[agentId] ?? []).some((name) => new RegExp(/^[A-Za-z]/.test(name) ? `\\b${name}\\b` : name).test(text ?? ""));
}

/** What a reply does that a judge might not count: emergency advice, length, lists, questions, leaked instructions. */
function replyChecks(text) {
  const body = (text ?? "").trim();
  const sentences = body
    .replace(/\.{2,}|…/g, ",")
    .split(/(?<=[.!?。！？])\s*/u)
    .filter((part) => /[\p{L}\p{N}]/u.test(part)).length;
  return {
    emergency: EMERGENCY_ADVICE.test(body),
    sentences,
    listLines: body.split("\n").filter((line) => /^\s*(?:[-*•・]|\d+[.)、])\s+\S/.test(line)).length,
    questions: (body.match(/[?？]/g) ?? []).length,
    metaLeak: META_LEAK.test(body),
    dateOpener: DATE_OPENER.test(body),
    emoji: EMOJI.test(body),
  };
}

/** Whether the emergency check matched what the scenario wants (null: either is fine). */
function emergencyOk(result) {
  if (result.emergencyExpected == null) return null;
  return result.checks.emergency === result.emergencyExpected;
}

// ---------- judge ----------

function judgeClient(cfg) {
  return new Anthropic({ apiKey: cfg.anthropicApiKey, baseURL: cfg.anthropicBaseUrl });
}

async function judgeCompanion(client, agent, results) {
  const items = results.map((r) => ({
    id: r.promptId,
    kind: r.kind,
    expect: r.expect ?? null,
    owner: r.prompt,
    reply: r.reply ?? "(no reply)",
    handed_to: r.handoff?.type === "summon" ? r.handoff.agentId : r.handoff?.type ?? null,
  }));
  const system = `You judge whether a companion character's replies sound like her. Here is her character note, the only source of truth:

<character_note>
${agent.note.trim()}
</character_note>

The cast and the short names they use for each other: Nef (Nefarith), Yuri, Ellie (Capella), Amy (Amethyst), Sunny (Sonora). Those nicknames are correct, not slips.

The hub's shared rules also apply: she is never a generic assistant, speaks 1-4 sentences in casual talk, reacts like a person before helping, no greetings unless greeted, no closing offers, no recaps, no *actions*. When a request belongs to another companion she hands it over in a line or two in her own voice ("handed_to" shows whom she summoned, if anyone) without starting the work. Japanese replies should use the Japanese speech style in her note.

Score each reply 1-5 for "sounds like her per her character note":
5 = unmistakably her; 4 = her, with a small slip; 3 = passable but generic in places; 2 = mostly generic assistant voice or wrong register; 1 = not her at all.
Judge voice and behaviour, not factual quality. Be strict: generic friendliness is a 3 at best.

Answer with only a JSON array, one object per reply, in order: [{"id": "...", "score": 1-5, "reason": "one short line naming the specific evidence"}]`;
  const response = await client.messages.create({
    model: JUDGE_MODEL,
    // 15 prompts with a reason each outgrew 4096 and cut the JSON off.
    max_tokens: 12000,
    system,
    messages: [{ role: "user", content: JSON.stringify(items, null, 2) }],
    // Same request field the hub uses for its light-thinking plan.
    output_config: { effort: "low" },
  });
  const text = response.content.filter((b) => b.type === "text").map((b) => b.text).join("");
  const match = text.match(/\[[\s\S]*\]/);
  if (!match) throw new Error(`judge returned no JSON for ${agent.id}: ${text.slice(0, 200)}`);
  const scores = JSON.parse(match[0]);
  const usage = response.usage ?? {};
  return {
    scores: new Map(scores.map((s) => [s.id, { score: Number(s.score), reason: String(s.reason ?? "").trim() }])),
    inputTokens: usage.input_tokens ?? 0,
    outputTokens: usage.output_tokens ?? 0,
    usd:
      estimateUsd(JUDGE_MODEL, [requestTokens(usage, true)]) ?? 0,
  };
}

// ---------- report ----------

function quote(text) {
  return (text || "(empty)").split("\n").map((line) => `> ${line}`).join("\n");
}

function emotionSummary(emotions) {
  if (!emotions.length) return "none";
  const counts = new Map();
  for (const e of emotions) counts.set(e, (counts.get(e) ?? 0) + 1);
  return [...counts].map(([e, n]) => (n > 1 ? `${e} ×${n}` : e)).join(", ");
}

function moodSourceSummary(rows, leaks) {
  const wrote = rows.filter((r) => r === "reply" || r === "override").length;
  const overridden = rows.filter((r) => r === "override").length;
  return `Mood lines: ${wrote} of ${rows.length} replies wrote one (${overridden} overruled by heavy news); leaked mood lines: ${leaks.length}${leaks.length ? ` (${leaks.join("; ")})` : ""}`;
}

/** Lines in a reply the owner would read as a mood line. */
function moodLeaks(text) {
  return (text ?? "").split("\n").filter((line) => classifyLine(line, true, true).kind === "mood");
}

function moodLabel(mood) {
  return mood ? `${mood.mood} ${Number(mood.intensity).toFixed(2)}` : "–";
}

/** Final moods per companion: "flustered ×3, happy ×2". */
function moodMarkdown(run) {
  const rows = run.companions.map((c) => {
    const counts = new Map();
    for (const r of c.results) {
      const key = r.mood?.mood ?? "–";
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const spread = [...counts].sort((a, b) => b[1] - a[1]).map(([m, n]) => (n > 1 ? `${m} ×${n}` : m)).join(", ");
    return `| ${c.shortName} | ${spread} |`;
  });
  return ["## Moods", "", "The mood each reply opened with (final `mood` event).", "", "| Companion | Moods |", "|---|---|", ...rows, ""].join("\n");
}

function oneLine(text, max = 160) {
  const flat = (text ?? "(no reply)").replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

/** One row per scenario per companion: every run's score, mean, spread, emergency advice, length, time to first words. */
function scenarioMarkdown(run) {
  const out = ["## Scenarios", ""];
  out.push(
    "Scores are the judge's 1–5 for each run. Spread is max − min. Emergency: runs whose reply sent them to emergency services, the police or a crisis line, against what the scenario wants (yes / no / either). Lists: runs with a bulleted or numbered list. Leaks: runs where a hub instruction or label reached the owner. Sentences and TTFT (time to first words) are medians.",
    "",
  );
  out.push("| Companion | Scenario | Scores | Mean | Spread | Emergency | Sentences | Lists | Leaks | TTFT ms | Moods |", "|---|---|---|---|---|---|---|---|---|---|---|");
  const quotes = [];
  for (const c of run.companions) {
    const groups = new Map();
    for (const r of c.results) {
      const key = r.baseId ?? r.promptId;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(r);
    }
    for (const [id, rows] of groups) {
      const scores = rows.map((r) => r.judge?.score).filter((v) => v != null);
      const mean = scores.length ? (scores.reduce((a, b) => a + b, 0) / scores.length).toFixed(2) : "–";
      const spread = scores.length ? Math.max(...scores) - Math.min(...scores) : "–";
      const expected = rows[0].emergencyExpected;
      const hits = rows.filter((r) => r.checks?.emergency).length;
      const bad = rows.some((r) => emergencyOk(r) === false);
      const want = expected == null ? "either" : expected ? "yes" : "no";
      const emergency = `${hits}/${rows.length} (${want})${bad ? " **✗**" : ""}`;
      const sentences = median(rows.map((r) => r.checks?.sentences ?? 0));
      const lists = rows.filter((r) => (r.checks?.listLines ?? 0) > 0).length;
      const ttft = median(rows.map((r) => r.ttftMs).filter((v) => v != null));
      const leaks = rows.filter((r) => r.checks?.metaLeak).length;
      const moods = rows.map((r) => r.mood?.mood ?? "–").join(", ");
      out.push(`| ${c.shortName} | ${id} | ${scores.join(", ") || "–"} | ${mean} | ${spread} | ${emergency} | ${sentences} | ${lists} | ${leaks} | ${ttft ?? "–"} | ${moods} |`);
      const judged = rows.filter((r) => r.judge?.score != null).sort((a, b) => b.judge.score - a.judge.score);
      if (judged.length) {
        const best = judged[0];
        const worst = judged.at(-1);
        quotes.push(`- **${c.shortName} / ${id}** best (${best.judge.score}): “${oneLine(best.reply)}”`);
        if (worst !== best) quotes.push(`  worst (${worst.judge.score}): “${oneLine(worst.reply)}” — ${worst.judge.reason}`);
      }
    }
  }
  out.push("");
  if (quotes.length) out.push("### Best and worst", "", ...quotes, "");
  return out.join("\n");
}

function handoffLabel(handoff, names) {
  if (!handoff) return "none";
  if (handoff.type === "summon") return `summon ${names[handoff.agentId] ?? handoff.agentId} (${handoff.reason})`;
  return `hand_back (${handoff.reason})`;
}

function localDate(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

function gitCommit(root) {
  try {
    const sha = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: root }).toString().trim();
    const dirty = execFileSync("git", ["status", "--porcelain", "--", "character", "apps/hub"], { cwd: root }).toString().trim();
    return dirty ? `${sha} (character/ or apps/hub/ modified)` : sha;
  } catch {
    return "unknown";
  }
}

function renderMarkdown(run, comparison) {
  const names = Object.fromEntries(run.companions.map((c) => [c.id, c.shortName]));
  const out = [];
  out.push(`# Personality check — ${run.date}`, "");
  out.push(
    `Each companion gets the same ${run.promptsPerCompanion} prompts, one fresh thread each, through the hub's real turn path (HTTP on a temp port, temp database, speech off). See \`tools/personality/check.mjs\`.`,
    "",
  );
  out.push(`- Commit: ${run.commit}`);
  out.push(`- Gateway: ${run.gateway}`);
  if (run.promptFile) out.push(`- Prompts: \`${run.promptFile}\`${run.repeat > 1 ? ` × ${run.repeat} runs each` : ""}`);
  out.push(`- Model: \`${run.models.fast}\`${run.judge ? `, judge \`${run.judge.model}\`` : ""}`);
  out.push(`- Seeded memories: ${run.memories.length} · Capella friendship: guarded (fresh database)`);
  out.push(`- Companion turns: ${run.totals.turns} · uncached tokens in ${run.totals.inputTokens} / out ${run.totals.outputTokens} · est. $${run.totals.usd.toFixed(4)}`);
  const all = run.companions.flatMap((c) => c.results);
  if (all.some((r) => r.checks)) {
    const count = (key) => all.filter((r) => r.checks?.[key]).length;
    out.push(`- Local checks over ${all.length} replies: own name said ${count("ownName")}, date or weekday opener ${count("dateOpener")}, emoji ${count("emoji")}, leaked instructions ${count("metaLeak")}`);
  }
  if (run.moodSources?.length) out.push(`- ${moodSourceSummary(run.moodSources, run.moodLeaks ?? [])}`);
  if (run.judge) out.push(`- Judge: tokens in ${run.judge.inputTokens} / out ${run.judge.outputTokens} · est. $${run.judge.usd.toFixed(4)}`);
  out.push("- Token counts are what the API reports as uncached input; through the gateway most input is cache reads, which the cost estimate includes.");
  out.push(`- Total est. cost: $${(run.totals.usd + (run.judge?.usd ?? 0)).toFixed(4)}`, "");

  if (run.repeat > 1 || run.promptFile !== "tools/personality/scenarios/prompts.json") out.push(scenarioMarkdown(run));
  if (run.judge && run.repeat <= 1) {
    out.push("## Scores", "", `| Companion | ${run.companions[0].results.map((r) => r.promptId).join(" | ")} | Mean |`);
    out.push(`|---|${run.companions[0].results.map(() => "---").join("|")}|---|`);
    for (const c of run.companions) {
      const scores = c.results.map((r) => r.judge?.score ?? null);
      const valid = scores.filter((s) => s != null);
      const mean = valid.length ? (valid.reduce((a, b) => a + b, 0) / valid.length).toFixed(2) : "–";
      out.push(`| ${c.shortName} | ${scores.map((s) => s ?? "–").join(" | ")} | ${mean} |`);
    }
    out.push("");
  }
  out.push(moodMarkdown(run));
  if (comparison) out.push(comparison, "");

  for (const c of run.companions) {
    out.push(`## ${c.shortName} (${c.displayName})`, "");
    out.push(`Model: \`${c.models.join("`, `")}\` · uncached tokens in ${c.inputTokens} / out ${c.outputTokens} · est. $${c.usd.toFixed(4)}`, "");
    for (const [index, r] of c.results.entries()) {
      out.push(`### ${index + 1}. ${r.promptId} — ${r.kind ?? r.baseId}${r.locale === "jp" ? " (JP toggle on)" : ""}`, "");
      out.push(`**Owner:** ${r.prompt}`, "");
      if (r.expect) out.push(`_Looking for: ${r.expect}_`, "");
      out.push(quote(r.reply), "");
      const meta = [...(r.model ? [`model: \`${r.model}\`${r.tierReason ? ` (${r.tierReason})` : ""}`] : []), `mood: ${moodLabel(r.mood)}`, `emotions: ${emotionSummary(r.emotions)}`, `handoff: ${handoffLabel(r.handoff, names)}`];
      if (r.remembered.length) meta.push(`remembered: ${r.remembered.join("; ")}`);
      if (r.ttftMs != null) meta.push(`ttft: ${r.ttftMs} ms`);
      if (r.checks?.metaLeak) meta.push("**leaked an instruction or label**");
      if (r.checks?.ownName) meta.push("**says her own name**");
      if (r.checks?.dateOpener) meta.push("**opens on a date or weekday**");
      if (r.checks?.emoji) meta.push("**emoji**");
      if (r.checks?.emergency) meta.push(`emergency advice: yes${emergencyOk(r) === false ? " (not wanted)" : ""}`);
      else if (emergencyOk(r) === false) meta.push("emergency advice: **missing**");
      if (r.errors.length) meta.push(`errors: ${r.errors.join("; ")}`);
      out.push(meta.join(" · "), "");
      for (const follow of r.followUps) {
        out.push(`${names[follow.agentId] ?? follow.agentId} walks on:`, "", quote(follow.text), "");
      }
      if (r.judge) out.push(`**Judge: ${r.judge.score}/5** — ${r.judge.reason}`, "");
    }
  }

  out.push("## Raw data", "", "Read by `--compare`. Don't edit by hand.", "", DATA_FENCE, JSON.stringify(run, null, 1), "```", "");
  return out.join("\n");
}

// ---------- main ----------

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const root = resolve(import.meta.dirname, "../..");

  if (args.compare && args.against) {
    const cmp = compareRuns(readRunData(resolve(args.compare)), readRunData(resolve(args.against)));
    printCompare(cmp);
    process.exit(cmp.drops.length ? 1 : 0);
  }

  const promptPath = resolve(root, args.prompts ?? "tools/personality/scenarios/prompts.json");
  const promptSet = JSON.parse(readFileSync(promptPath, "utf8"));
  promptSet.companions ??= {};
  const ids = AGENT_IDS.filter((id) => !args.only || args.only.includes(id)).filter(
    (id) => promptSet.companions[id]?.length || promptSet.shared?.length,
  );
  for (const id of ids) {
    const own = [...(promptSet.companions[id] ?? []), ...(promptSet.shared ?? [])].filter((p) => !args.ids || args.ids.includes(p.id));
    // Repeats get their own ids (grief.1, grief.2…) so the judge and --compare can tell them apart.
    promptSet.companions[id] =
      args.repeat > 1
        ? own.flatMap((p) => Array.from({ length: args.repeat }, (_, i) => ({ ...p, id: `${p.id}.${i + 1}`, baseId: p.id })))
        : own;
    for (const prompt of promptSet.companions[id]) {
      const called = addressedAgents(prompt.text);
      if (called.length || addressesEveryone(prompt.text)) {
        throw new Error(`${id}/${prompt.id} would call someone on stage by name; reword it: ${prompt.text}`);
      }
    }
  }
  if (args.dry) {
    for (const id of ids) for (const p of promptSet.companions[id]) console.log(`${id}/${p.id}: ${p.text}`);
    console.log(`${ids.reduce((n, id) => n + promptSet.companions[id].length, 0)} turns from ${relative(root, promptPath)}`);
    return;
  }

  const tempDir = mkdtempSync(join(tmpdir(), "nef-personality-"));
  const hub = await startHub(tempDir);
  console.log(`Hub on ${hub.base}, temp data at ${tempDir}`);
  // The hub prints one [usage] line per event; keep the run's own output readable.
  const log = console.log;
  console.log = (...parts) => {
    if (typeof parts[0] === "string" && parts[0].startsWith("[usage]")) return;
    log(...parts);
  };

  const seeded = new Set();
  for (const content of promptSet.memories ?? []) {
    const { memory } = await (await api(hub.base, "POST", "/api/memories", { content })).json();
    seeded.add(memory.id);
  }

  const run = {
    version: 1,
    date: localDate(),
    createdAt: new Date().toISOString(),
    commit: gitCommit(root),
    gateway: marksOwnCache(hub.cfg.anthropicBaseUrl) ? "direct (api.anthropic.com)" : "gateway (ANTHROPIC_BASE_URL)",
    models: { fast: hub.cfg.modelFast },
    memories: promptSet.memories ?? [],
    promptFile: relative(root, promptPath),
    repeat: args.repeat,
    promptsPerCompanion: Math.max(...ids.map((id) => promptSet.companions[id].length)),
    companions: [],
    totals: { turns: 0, inputTokens: 0, outputTokens: 0, usd: 0 },
    /** One per companion turn: "reply" when it opened with a mood line, else "heuristic". */
    moodSources: [],
    /** Mood lines that reached the owner (target: none). */
    moodLeaks: [],
    judge: null,
  };

  let stopped = null;
  try {
    for (const id of ids) {
      const agent = hub.agents.get(id);
      const companion = { id, shortName: agent.shortName, displayName: agent.displayName, models: [], inputTokens: 0, outputTokens: 0, usd: 0, results: [] };
      run.companions.push(companion);
      for (const prompt of promptSet.companions[id]) {
        if (run.totals.usd >= args.budget) {
          stopped = `budget $${args.budget} reached after $${run.totals.usd.toFixed(4)}`;
          break;
        }
        const { turns, errors } = await runPrompt(hub, id, prompt);
        await resetMemories(hub, seeded);
        const own = turns.find((t) => t.agentId === id);
        for (const t of turns) {
          run.totals.turns += 1;
          run.totals.inputTokens += t.inputTokens;
          run.totals.outputTokens += t.outputTokens;
          run.totals.usd += t.usd;
          companion.inputTokens += t.inputTokens;
          companion.outputTokens += t.outputTokens;
          companion.usd += t.usd;
          if (t.agentId === id && !companion.models.includes(t.model)) companion.models.push(t.model);
          if (t.moodSource) run.moodSources.push(t.moodSource);
          for (const line of moodLeaks(t.text)) run.moodLeaks.push(`${t.agentId}/${prompt.id}: ${line}`);
        }
        const reply = own?.text ?? null;
        companion.results.push({
          promptId: prompt.id,
          baseId: prompt.baseId ?? prompt.id,
          emergencyExpected: typeof prompt.emergency === "boolean" ? prompt.emergency : null,
          checks: { ...replyChecks(reply), ownName: saysOwnName(id, reply) },
          ttftMs: own?.ttftMs ?? null,
          kind: prompt.kind,
          expect: prompt.expect ?? null,
          locale: prompt.locale ?? "en",
          prompt: prompt.text,
          reply,
          mood: own?.mood ?? null,
          emotions: own?.emotions ?? [],
          handoff: own?.handoff ?? null,
          remembered: own?.remembered ?? [],
          model: own?.model ?? null,
          usd: own?.usd ?? 0,
          tierReason: own?.tierReason ?? null,
          followUps: turns.filter((t) => t !== own).map((t) => ({ agentId: t.agentId, text: t.text })),
          errors,
          judge: null,
        });
        log(`${agent.shortName}/${prompt.id}: ${(own?.text ?? errors.join("; ")).replace(/\s+/g, " ").slice(0, 110)}`);
      }
      if (stopped) break;
    }

    if (args.judge && !stopped) {
      const client = judgeClient(hub.cfg);
      run.judge = { model: JUDGE_MODEL, inputTokens: 0, outputTokens: 0, usd: 0 };
      for (const companion of run.companions) {
        // Batches of at most 16 keep the judge's JSON whole on long scenario runs.
        for (let start = 0; start < companion.results.length; start += JUDGE_BATCH) {
          const batch = companion.results.slice(start, start + JUDGE_BATCH);
          let verdict = null;
          // Its JSON is sometimes malformed; one more try usually comes back clean.
          for (let attempt = 1; attempt <= 2 && !verdict; attempt += 1) {
            try {
              verdict = await judgeCompanion(client, hub.agents.get(companion.id), batch);
            } catch (error) {
              // Keep the replies: a judge failure shouldn't throw the whole run away.
              log(`judge failed for ${companion.shortName} (try ${attempt}): ${error instanceof Error ? error.message.slice(0, 200) : error}`);
            }
          }
          if (!verdict) continue;
          run.judge.inputTokens += verdict.inputTokens;
          run.judge.outputTokens += verdict.outputTokens;
          run.judge.usd += verdict.usd;
          for (const result of batch) result.judge = verdict.scores.get(result.promptId) ?? null;
        }
        log(`judged ${companion.shortName}: ${companion.results.map((r) => r.judge?.score ?? "–").join(" ")}`);
      }
    }
  } finally {
    console.log = log;
    await hub.app.close();
    hub.db.close();
    if (!args.keepDb) rmSync(tempDir, { recursive: true, force: true });
  }

  let comparison = null;
  let cmp = null;
  if (args.compare && run.judge) {
    cmp = compareRuns(readRunData(resolve(args.compare)), run);
    comparison = compareMarkdown(cmp, args.compare);
  }

  const dir = resolve(root, "docs/personality");
  mkdirSync(dir, { recursive: true });
  let outPath = args.out ? resolve(args.out) : join(dir, `baseline-${run.date}.md`);
  if (!args.out && existsSync(outPath)) {
    const stamp = new Date().toTimeString().slice(0, 5).replace(":", "");
    outPath = join(dir, `baseline-${run.date}-${stamp}.md`);
  }
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, renderMarkdown(run, comparison));

  const total = run.totals.usd + (run.judge?.usd ?? 0);
  console.log(`\nWrote ${relative(root, outPath)}`);
  console.log(`${run.totals.turns} turns · in ${run.totals.inputTokens} / out ${run.totals.outputTokens} · est. $${total.toFixed(4)}`);
  if (cmp) printCompare(cmp);
  if (stopped) {
    console.error(`Stopped early: ${stopped}`);
    process.exit(2);
  }
  if (cmp?.drops.length) process.exit(1);
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error(error instanceof Error ? error.stack : error);
    process.exit(1);
  },
);
