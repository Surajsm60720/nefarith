import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";
import { loadAgents } from "../agents.ts";
import type { createAnthropic } from "../anthropic.ts";
import { loadConfig } from "../config.ts";
import { openDb } from "../db.ts";
import { createLiveSpeech } from "../live-speech.ts";
import type { ToolCall, ToolRound } from "../memory-tools.ts";
import { createTurnRunner } from "../run-turn.ts";
import { parseReply } from "../sentences.ts";
import { createSpeechCache } from "../speech-cache.ts";
import { createSpeechJobs } from "../speech-job.ts";
import { createUsageLog } from "../usage.ts";
import { createVoice } from "../voice.ts";
import { createAppleCalendarConnector, type MacChannel, type MacEvent } from "./builtin/applecalendar.ts";
import type { ManifestFetch } from "./manifest.ts";
import type { ConnectorAdapter } from "./types.ts";

/**
 * Test-only: whole turns (speaker-turn.ts and the gateway together) against made-up connectors and a
 * scripted model. Used by consent-turn.test.ts and quick-changes.test.ts; never imported by the hub.
 */

/** One scripted reply: the tool calls, then her words, then the calls a quiet pass makes (`thenCalls`). */
export type ScriptStep = { calls: ToolCall[]; words: string; thenCalls?: ToolCall[]; error?: string };

/**
 * A hub with these connectors (on, changes on) and a scripted model (connectors from manifest files
 * reach their service through `opts.manifestFetch`): what she does on each owner
 * message is pushed to `script` (the tool calls, then her words, then the calls a quiet pass makes).
 * `restart()` closes the database and opens a new hub on the same file, as a hub restart does.
 */
export function scriptedHub(adapters: ConnectorAdapter[], name: string, opts: { manifestFetch?: ManifestFetch } = {}) {
  const cfg = loadConfig();
  const dir = mkdtempSync(join(tmpdir(), `nef-${name}-`));
  const testCfg = { ...cfg, dataDir: dir, dbPath: join(dir, "test.sqlite") };
  let db = openDb(testCfg, { connectorAdapters: adapters, ...opts });
  for (const adapter of adapters) db.connectors.patch(adapter.manifest.id, { enabled: true, allowChanges: true }, { native: true });
  const agents = loadAgents(cfg.root);
  afterAll(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const script: ScriptStep[] = [];
  /** What the hub's end-of-turn check asked for, per scripted reply that has `thenCalls`. */
  const endTurns: unknown[] = [];
  const rounds: ToolRound[] = [];
  const trailing: string[] = [];
  const anthropic: ReturnType<typeof createAnthropic> = {
    health: async () => ({ ok: true, detail: "scripted" }),
    async streamReply(args) {
      trailing.push(args.trailingContext ?? "");
      const step = script.shift() ?? { calls: [], words: "mood calm 0.4\nOkay." };
      // The model failed before saying anything.
      if (step.error) return args.handlers.onError(new Error(step.error), { latencyMs: 1, ttftMs: null });
      if (step.calls.length) rounds.push(await args.onToolCalls!(step.calls, { hiddenWords: false }));
      args.handlers.onText(step.words);
      // Words with no call, then the hub's end-of-turn check, then the calls its quiet pass makes.
      if (step.thenCalls) {
        endTurns.push(args.onEndTurn?.(step.words));
        if (step.thenCalls.length) rounds.push(await args.onToolCalls!(step.thenCalls, { hiddenWords: false }));
      }
      const parsed = parseReply(step.words);
      args.handlers.onDone({
        text: step.words,
        emotion: parsed.emotion,
        model: "claude-haiku-5-5",
        sentences: parsed.sentences,
        latencyMs: 1,
        ttftMs: 1,
        inputTokens: 1,
        outputTokens: 1,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        thinking: "off",
      });
    },
  };
  const runnerFor = (current: typeof db) =>
    createTurnRunner({
      cfg: testCfg,
      db: current,
      anthropic,
      agents,
      liveSpeech: createLiveSpeech(),
      speech: createSpeechJobs({ cfg: testCfg, voice: createVoice({ ...testCfg, kokoroUrl: "http://127.0.0.1:59999" }), speechCache: createSpeechCache() }),
      logUsage: createUsageLog(current),
      log: { warn: () => {} },
    });
  let runner = runnerFor(db);
  const runTurn: typeof runner = (input) => runner(input);
  return {
    get db() {
      return db;
    },
    testCfg,
    script,
    endTurns,
    rounds,
    trailing,
    runTurn,
    /** A hub restart: what was in memory is gone; SQLite stays. */
    restart() {
      db.close();
      db = openDb(testCfg, { connectorAdapters: adapters, ...opts });
      runner = runnerFor(db);
    },
  };
}

/**
 * A calendar behind a stand-in Mac: the real Apple Calendar adapter (its look-up by title and day, its
 * read-backs, the Mac's agenda, get, add, edit and delete ops), under the id and name given. The Mac
 * refuses a change whose name doesn't match, and `failDeletes` turns every delete down. An event's id
 * moves with its start, as the Mac's do.
 */
export function macCalendar(id: string, name: string, events: MacEvent[], opts: { failDeletes?: boolean } = {}) {
  const asked: { op: string; params: Record<string, unknown> }[] = [];
  const removed: string[] = [];
  const added: MacEvent[] = [];
  const live = [...events];
  const reply = { id: "00000000-0000-4000-8000-000000000000" };
  let made = 0;
  const idFor = (identifier: string, start: string) => `${identifier}|${Math.floor(Date.parse(start) / 1000)}`;
  const channel: MacChannel = {
    async ask(_family, op, params) {
      const given = params as Record<string, unknown>;
      asked.push({ op, params: given });
      const at = live.findIndex((event) => event.id === given.id);
      const byId = at >= 0 ? live[at] : undefined;
      if (op === "agenda") {
        const from = Date.parse(String(given.from));
        const to = Date.parse(String(given.to));
        return { ...reply, ok: true, data: { events: live.filter((event) => Date.parse(event.start) < to && Date.parse(event.end) > from).map(({ notes: _notes, ...rest }) => rest) } };
      }
      if (op === "get") return byId ? { ...reply, ok: true, data: { event: { ...byId, notes: byId.notes ?? "" } } } : { ...reply, ok: false, status: "not_found" };
      if (op === "add") {
        made += 1;
        const event: MacEvent = {
          id: idFor(`new${made}`, String(given.start)),
          title: String(given.title),
          start: String(given.start),
          end: String(given.end),
          calendar: typeof given.calendar === "string" ? given.calendar : "Home",
          ...(given.allDay ? { allDay: true, startDate: String(given.startDate), endDate: String(given.endDate) } : {}),
          ...(typeof given.location === "string" ? { location: given.location } : {}),
          ...(typeof given.notes === "string" ? { notes: given.notes } : {}),
        };
        live.push(event);
        added.push(event);
        return { ...reply, ok: true, data: { event } };
      }
      if (op === "delete" || op === "edit") {
        if (!byId) return { ...reply, ok: false, status: "not_found" };
        if (given.name && given.name !== byId.title) return { ...reply, ok: false, status: "invalid", error: "That event has another name now." };
        if (op === "delete") {
          if (opts.failDeletes) return { ...reply, ok: false, status: "failed", error: "The calendar is read-only on this Mac." };
          live.splice(at, 1);
          removed.push(byId.id);
          return { ...reply, ok: true, data: { event: byId } };
        }
        const next: MacEvent = { ...byId };
        for (const key of ["title", "start", "end", "location", "notes"] as const) if (typeof given[key] === "string") next[key] = given[key] as string;
        next.id = idFor(byId.id.split("|")[0]!, next.start);
        live[at] = next;
        return { ...reply, ok: true, data: { event: next } };
      }
      return { ...reply, ok: false, status: "invalid" };
    },
  };
  // The calendar's clock is Sun 6 Dec 10:00 in Kolkata, so "tomorrow" is the 7th whatever day the tests run.
  const adapter = createAppleCalendarConnector({ channel, now: () => HARNESS_NOW, timeZone: () => "Asia/Kolkata" });
  return { adapter: { ...adapter, manifest: { ...adapter.manifest, id, name } } as ConnectorAdapter, asked, removed, added, live };
}

/** The stand-in calendars' clock: Sun 6 Dec 2026, 10:00 in Kolkata. */
export const HARNESS_NOW = Date.parse("2026-12-06T04:30:00Z");

/** Mon 7 Dec 2026 on the owner's clock (Kolkata): "tomorrow" on 6 Dec. */
export const at = (clock: string) => new Date(Date.parse(`2026-12-07T${clock}:00+05:30`)).toISOString();
export const event = (id: string, title: string, from: string, to: string, calendar: string, extra: Partial<MacEvent> = {}): MacEvent => ({ id, title, start: at(from), end: at(to), calendar, ...extra });

/**
 * A new event she sends with every detail settled (13 Dec: the hub asks for length, repeat and reminder first,
 * lifeos-draft.ts; lifeos-draft.test.ts covers those questions): the ones they didn't want, as declined.
 */
export const settled = (params: Record<string, unknown>) => ({
  durationSeconds: null,
  recurrence: null,
  notifications: [],
  ...(params.category === "irl" ? { locations: [], expenses: null } : {}),
  ...params,
});
