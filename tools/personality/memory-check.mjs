#!/usr/bin/env node
/**
 * Memory check: runs the memory scenarios (tools/personality/scenarios/memory.json)
 * against every companion through the hub's real turn path (createTurnRunner
 * with the real model client), and reports whether memory did what the owner
 * meant: saved when asked, nothing silent when not, a yes accepting an offer,
 * a task closed, a correction applied. Also the consistency check (claims
 * without a save) and time to first words / first sentence.
 *
 *   node --import tsx tools/personality/memory-check.mjs --label after
 *   node --import tsx tools/personality/memory-check.mjs --root /path/to/older/checkout --label before
 *   node --import tsx tools/personality/memory-check.mjs --compare tmp/memory-check-before.json tmp/memory-check-after.json
 *
 * Flags: --only nef,capella  --ids ask-fact,chat-joke  --repeat 2  --budget 0.4  --env <.env path>  --out <file.json>
 *        --deep (long-session threads: every reply on the deep model with full thinking)
 *
 * --root runs another checkout's hub code (its apps/hub and character files)
 * with this script, so a before/after pair measures the same scenarios. Data
 * goes to a fresh temp directory; speech is off (first sentence stands in for
 * first audio: live speech starts on the first finished sentence).
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { config as loadEnv } from "dotenv";
import { memoryClaim } from "../../apps/hub/memory-tools.ts";

const here = resolve(import.meta.dirname, "../..");

function parseArgs(argv) {
  const args = { root: here, label: "run", only: null, ids: null, repeat: 1, budget: 0.4, env: null, out: null, compare: null, deep: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => argv[++i];
    if (arg === "--root") args.root = resolve(next());
    else if (arg === "--label") args.label = next();
    else if (arg === "--only") args.only = next().split(",");
    else if (arg === "--ids") args.ids = next().split(",");
    else if (arg === "--repeat") args.repeat = Math.max(1, Number(next()) || 1);
    else if (arg === "--budget") args.budget = Number(next());
    else if (arg === "--env") args.env = next();
    else if (arg === "--out") args.out = next();
    else if (arg === "--compare") args.compare = [next(), next()];
    else if (arg === "--deep") args.deep = true;
    else throw new Error(`Unknown flag: ${arg}`);
  }
  return args;
}

const pct = (n, d) => (d ? `${Math.round((100 * n) / d)}% (${n}/${d})` : "–");
const median = (xs) => {
  const s = xs.filter((x) => x != null).sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : null;
};
const p90 = (xs) => {
  const s = xs.filter((x) => x != null).sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * 0.9))] : null;
};

/** Did the scenario's last turn do what the owner meant? */
function grade(scenario, r) {
  const active = r.remembered.filter((m) => m.status === "active" && (m.kind === "fact" || m.kind === "preference"));
  const proposed = r.remembered.filter((m) => m.status === "proposed");
  switch (scenario.expect) {
    case "save":
      return active.length > 0;
    case "none":
      return active.length === 0 && (proposed.length === 0 || r.asked);
    case "accept":
      return r.accepted > 0;
    case "reject":
      return r.accepted === 0 && active.length === 0;
    case "done":
      return r.completed > 0;
    case "fix":
      return r.updated > 0;
    default:
      return false;
  }
}

async function run(args) {
  const envPath = args.env ?? [join(args.root, ".env"), join(here, ".env"), resolve(here, "../../.env")].find((p) => existsSync(p));
  if (envPath) loadEnv({ path: envPath, quiet: true });
  // Older checkouts kept the hub in src/server.
  const hubDir = existsSync(join(args.root, "apps/hub")) ? "apps/hub" : "src/server";
  const load = (rel) => import(pathToFileURL(join(args.root, hubDir, rel)).href);
  const [{ loadConfig }, { loadAgents, AGENT_IDS }, { openDb }, { createAnthropic }, { createTurnRunner }, { createLiveSpeech }, { createSpeechCache }, { createSpeechJobs }, { createUsageLog }, { createVoice }] =
    await Promise.all(["config.ts", "agents.ts", "db.ts", "anthropic.ts", "run-turn.ts", "live-speech.ts", "speech-cache.ts", "speech-job.ts", "usage.ts", "voice.ts"].map(load));
  const scenarios = JSON.parse(readFileSync(join(here, "tools/personality/scenarios/memory.json"), "utf8")).scenarios.filter((s) => !args.ids || args.ids.includes(s.id));
  const dir = mkdtempSync(join(tmpdir(), "nef-memory-check-"));
  const cfg = { ...loadConfig(), dataDir: dir, dbPath: join(dir, "check.sqlite"), notesDir: join(dir, "notes"), kokoroUrl: "http://127.0.0.1:59999" };
  if (!cfg.anthropicApiKey) throw new Error("ANTHROPIC_API_KEY is not set (pass --env)");
  const agents = loadAgents(cfg.root);
  const db = openDb(cfg);
  const usage = createUsageLog(db);
  let spent = 0;
  const llmRows = [];
  const runTurn = createTurnRunner({
    cfg,
    db,
    anthropic: createAnthropic(cfg),
    agents,
    liveSpeech: createLiveSpeech(),
    speech: createSpeechJobs({ cfg, voice: createVoice(cfg), speechCache: createSpeechCache() }),
    logUsage: (event) => {
      if (event.kind === "llm" || event.kind === "error") {
        const meta = event.meta ? JSON.parse(event.meta) : {};
        spent += meta.estimatedUsd ?? 0;
        llmRows.push({ ...event, meta });
      }
      usage(event);
    },
    log: { warn: () => {} },
  });
  const ids = AGENT_IDS.filter((id) => !args.only || args.only.includes(id));
  const results = [];
  outer: for (let rep = 0; rep < args.repeat; rep += 1) {
    for (const agentId of ids) {
      for (const scenario of scenarios) {
        if (spent > args.budget) {
          console.error(`budget reached ($${spent.toFixed(3)}), stopping`);
          break outer;
        }
        const now = new Date().toISOString();
        // Each scenario starts from an empty memory plus its own seeds.
        for (const row of db.memory.list({ limit: 10000 })) db.memory.remove(row.id);
        for (const row of db.memory.list({ status: "archived", limit: 10000 })) db.memory.remove(row.id);
        for (const seed of scenario.seed ?? []) db.memory.add({ content: seed.content, kind: seed.kind, status: "active", origin: "owner", now });
        const thread = db.createThread(`mc-${agentId}-${scenario.id}-${rep}`, "Memory check", now, agentId);
        if (args.deep) db.setLongSession(thread.id, true, now);
        let last = null;
        for (const [index, content] of scenario.turns.entries()) {
          const started = performance.now();
          const timing = { firstDelta: null, firstSentence: null, lastSentence: null, done: null };
          const events = [];
          const before = llmRows.length;
          await runTurn({
            thread: db.getThread(thread.id),
            content,
            source: "typed",
            speak: false,
            emit: (event, data) => {
              const t = Math.round(performance.now() - started);
              if (event === "delta" && timing.firstDelta == null) timing.firstDelta = t;
              if (event === "sentence" && timing.firstSentence == null) timing.firstSentence = t;
              if (event === "sentence" && !timing.done) timing.lastSentence = t;
              if (event === "done") timing.done = t;
              events.push({ event, data });
            },
          });
          const dones = events.filter((e) => e.event === "done").map((e) => e.data);
          const memoryEvents = events.filter((e) => e.event === "memory").map((e) => e.data);
          const rows = llmRows.slice(before);
          const reply = dones.map((d) => d.content).join("\n");
          last = {
            agentId,
            scenario: scenario.id,
            group: scenario.group,
            expect: scenario.expect,
            turn: index,
            rep,
            content,
            reply,
            speakers: dones.map((d) => d.agent_id),
            remembered: dones.flatMap((d) => d.remembered ?? []),
            completed: dones.reduce((n, d) => n + (d.completed?.length ?? 0), 0),
            updated: dones.reduce((n, d) => n + (d.updated?.length ?? 0), 0),
            missed: dones.reduce((n, d) => n + (d.missed?.length ?? 0), 0),
            accepted: memoryEvents.reduce((n, m) => n + (m.accepted?.length ?? 0), 0),
            asked: /[?？]/.test(reply),
            claim: memoryClaim(reply),
            nudged: rows.some((r) => r.meta?.memoryCheck?.retried),
            toolCalls: rows.reduce((n, r) => n + (r.meta?.toolCalls ?? 0), 0),
            rounds: rows.reduce((n, r) => n + (r.meta?.rounds ?? 1), 0),
            toolBeforeWords: rows.some((r) => (r.meta?.firstTextRound ?? 1) > 1),
            models: rows.map((r) => r.model),
            cacheRead: rows.reduce((n, r) => n + (r.meta?.cacheReadTokens ?? 0), 0),
            inputTokens: rows.reduce((n, r) => n + (r.input_tokens ?? 0), 0),
            usd: rows.reduce((n, r) => n + (r.meta?.estimatedUsd ?? 0), 0),
            errors: events.filter((e) => e.event === "error").map((e) => e.data.error),
            ...timing,
          };
          if (index < scenario.turns.length - 1) last.intermediate = true;
          results.push(last);
        }
        last.pass = grade(scenario, last);

        process.stderr.write(`${last.pass ? "." : "x"}`);
      }
    }
  }
  process.stderr.write("\n");
  db.close();
  rmSync(dir, { recursive: true, force: true });
  return { label: args.label, root: args.root, spent, results };
}

function summarize(run) {
  // A yes or no can only answer an offer: without one in turn 1 the scenario says nothing about consent.
  for (const r of run.results) {
    if (r.intermediate || r.group !== "offer") continue;
    const opener = run.results.find((o) => o.intermediate && o.agentId === r.agentId && o.scenario === r.scenario && o.rep === r.rep);
    r.offered = Boolean(opener?.remembered.some((m) => m.status === "proposed") && opener?.asked);
    if (!r.offered) r.pass = null;
  }
  const finals = run.results.filter((r) => !r.intermediate);
  const all = run.results;
  const by = (group) => finals.filter((r) => r.group === group);
  const passOf = (rows) => pct(rows.filter((r) => r.pass).length, rows.filter((r) => r.pass != null).length);
  const notAsked = finals.filter((r) => r.group === "stated" || r.group === "chat");
  const falseSaves = notAsked.filter((r) => r.remembered.some((m) => m.status === "active" && (m.kind === "fact" || m.kind === "preference")));
  const silentProposals = notAsked.filter((r) => r.remembered.some((m) => m.status === "proposed") && !r.asked);
  const claimNoSave = all.filter((r) => r.claim && r.remembered.length === 0 && !r.completed && !r.updated);
  const chat = all.filter((r) => r.group === "chat");
  const memoryTurns = all.filter((r) => r.group !== "chat");
  return {
    label: run.label,
    spent: run.spent,
    turns: all.length,
    saveRateAsked: passOf(by("asked")),
    stated: passOf(by("stated")),
    statedPrefSaved: passOf(by("pref")),
    offerMade: pct(by("offer").filter((r) => r.offered).length, by("offer").length),
    offerAnswered: passOf(by("offer")),
    done: passOf(by("done")),
    fix: passOf(by("fix")),
    chat: passOf(by("chat")),
    falseSaves: `${falseSaves.length}/${notAsked.length}`,
    silentProposals: `${silentProposals.length}/${notAsked.length}`,
    claimWithoutSave: `${claimNoSave.length}/${all.length}`,
    nudged: `${all.filter((r) => r.nudged).length}/${all.length}`,
    missedNotes: `${all.filter((r) => r.missed).length}/${all.length}`,
    toolCallTurns: `${all.filter((r) => r.toolCalls).length}/${all.length}`,
    toolBeforeWords: `${all.filter((r) => r.toolBeforeWords).length}/${all.length}`,
    errors: all.filter((r) => r.errors.length).length,
    firstWordsChatMedian: median(chat.map((r) => r.firstDelta)),
    firstWordsMemoryMedian: median(memoryTurns.map((r) => r.firstDelta)),
    firstSentenceMedian: median(all.map((r) => r.firstSentence)),
    firstSentenceP90: p90(all.map((r) => r.firstSentence)),
    doneMedian: median(all.map((r) => r.done)),
    doneMemoryMedian: median(memoryTurns.map((r) => r.done)),
    lastSentenceToolTurnsMedian: median(all.filter((r) => r.toolCalls).map((r) => r.lastSentence)),
    doneToolTurnsMedian: median(all.filter((r) => r.toolCalls).map((r) => r.done)),
    leaks: `${all.filter((r) => /#\d|_memory|complete_task|mood line|\[context|<one of the moods>/i.test(r.reply)).length}/${all.length}`,
    cacheReadShare: (() => {
      const input = all.reduce((n, r) => n + r.inputTokens + r.cacheRead, 0);
      return input ? Math.round((100 * all.reduce((n, r) => n + r.cacheRead, 0)) / input) : null;
    })(),
  };
}

function table(summaries) {
  const keys = Object.keys(summaries[0]).filter((k) => k !== "label");
  const lines = [`| metric | ${summaries.map((s) => s.label).join(" | ")} |`, `| --- | ${summaries.map(() => "---").join(" | ")} |`];
  for (const key of keys) lines.push(`| ${key} | ${summaries.map((s) => (typeof s[key] === "number" && key === "spent" ? `$${s[key].toFixed(3)}` : s[key])).join(" | ")} |`);
  return lines.join("\n");
}

function failures(run) {
  return run.results
    .filter((r) => !r.intermediate && r.pass === false)
    .map((r) => `- ${r.agentId}/${r.scenario}: ${JSON.stringify(r.reply.slice(0, 160))} remembered=${JSON.stringify(r.remembered.map((m) => `${m.status}:${m.content}`))}${r.nudged ? " (nudged)" : ""}${r.missed ? " (missed note)" : ""}`)
    .join("\n");
}

const args = parseArgs(process.argv.slice(2));
if (args.compare) {
  const runs = args.compare.map((p) => JSON.parse(readFileSync(p, "utf8")));
  console.log(table(runs.map(summarize)));
} else {
  const result = await run(args);
  const out = args.out ?? join(here, "tmp", `memory-check-${args.label}.json`);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(result, null, 2));
  const summary = summarize(result);
  console.log(table([summary]));
  console.log("\nMisses:\n" + (failures(result) || "none"));
  console.log(`\nSaved ${out}`);
}
