import { randomUUID } from "node:crypto";
import { lstat } from "node:fs/promises";
import { basename, join } from "node:path";
import { z } from "zod";
import { ownerTimeZone } from "../../reminders.ts";
import type { AdapterContext, ChangeTarget, CheckResult, ConnectorAdapter, ConnectorSync, ContextNote, SyncReceipt, Undo } from "../types.ts";
import { dayParam } from "../asked-days.ts";
import { addDays, clockWords, dayOf, dayWords, isDay, startOfDay } from "./calendar-shared.ts";
import { daysView, MAX_UPCOMING_DAYS } from "./lifeos-days.ts";
import { ago } from "./http.ts";
import {
  addEventInput,
  addFields,
  addReadBack,
  coordinatesProblem,
  editEventInput,
  editFields,
  editReadBack,
  repeatWords,
  whenWords,
  withdrawInput,
  type AddParams,
  type EditParams,
  type IntentFields,
} from "./lifeos-intents.ts";
import { askedAgainWords, buildsLifeos, impliedCategory, lifeosDrafts, questionWords, saidNo, type LifeosDrafts } from "./lifeos-draft.ts";
import { addReadBackJa, editReadBackJa, speaksJapanese } from "./lifeos-ja.ts";
import { FOLDER_WORDS, LifeosRefused, listIntents, placeholderOnly, readPlain, RECEIPT_MAX_BYTES, SNAPSHOT_MAX_BYTES, verifyFolder, withdrawIntent, writeIntent } from "./lifeos-folder.ts";
import { clean, CONTRACT_ENUMS, findByRef, isStale, matchEnum, parseSnapshot, refOf, SNAPSHOT_WORDS, typeWords, type Enums, type LifeEvent, type Snapshot } from "./lifeos-snapshot.ts";

/**
 * "LifeOS" (id `lifeos`, docs/connectors/lifeos.md and lifeos-nefarith.md): the owner's LifeOS app keeps its
 * events, pity counters and notification rules on the phone and writes `snapshot.json` to a folder both apps
 * see (iCloud Drive). Reads answer from that file, a capped slice at a time. Changes are intents: after the
 * owner's yes the hub writes one `intents/pending/<uuid>.json`, and LifeOS applies it (with its own checks)
 * the next time it opens, then leaves a receipt. The hub never opens LifeOS's database, never writes the
 * snapshot, and never deletes LifeOS's receipts.
 */

/** About as much of a slice as she gets: under the gateway's 4,000 characters, counted the way it counts. */
const SLICE_CHARS = 3600;
/** How long a look at the folder (for Settings and her context line) is reused before looking again. */
const LOOK_MS = 30_000;
/** Changes sent to LifeOS that a read mentions: from the last week, the newest few. */
const CHANGES_SHOWN = 5;
const CHANGES_DAYS = 7;
const DAY_MS = 86_400_000;
/** On each `events` and `ongoing` row: what it was made from (exact times), for the hub's notifications (notify/), never in the JSON she reads. */
export const FROM_SNAPSHOT = Symbol("fromSnapshot");
const madeFrom = <T extends object>(row: T, source: LifeEvent | Snapshot["ongoing"][number]): T => Object.defineProperty(row, FROM_SNAPSHOT, { value: source, enumerable: false });
/** Beside every list of refs: they're for her calls, never her words (8 Dec: she read two UUIDs aloud). */
const REF_NOTE = "Refs are only for edit_event. Never say, spell out or list them; name events by title and day.";

type Deps = { now?: () => number; timeZone?: () => string; drafts?: LifeosDrafts };

/** One day asked for as `date` (or `day`) is that day from start to end. */
const oneDay = (raw: unknown): unknown => {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const out: Record<string, unknown> = { ...(raw as Record<string, unknown>) };
  const day = out.date ?? out.day;
  if (typeof day === "string" && out.from === undefined && out.to === undefined) {
    out.from = day;
    out.to = day;
  }
  if (typeof day === "string") {
    delete out.date;
    delete out.day;
  }
  return out;
};

const eventsInput = z.preprocess(oneDay, z
  .object({
    from: z.string().trim().refine(isDay, "use a day like 2026-12-09").optional(),
    to: z.string().trim().refine(isDay, "use a day like 2026-12-09").optional(),
    query: z.string().trim().min(1).max(80).optional(),
    game: z.string().trim().min(1).max(60).optional(),
  })
  .strict());
/** The names she guesses for upcoming's days, read as the real ones (as the calendars' agenda does). */
const UPCOMING_ALIASES: Record<string, "date" | "from" | "to"> = { day: "date", on: "date", start: "from", startDate: "from", start_date: "from", end: "to", endDate: "to", end_date: "to", until: "to" };
const upcomingAliases = (raw: unknown): unknown => {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    const real = UPCOMING_ALIASES[key];
    if (real && !(real in raw) && !(real in out)) out[real] = value;
    else out[key] = value;
  }
  return out;
};
const dayText = z.string().trim().min(1).max(40);
const upcomingInput = z.preprocess(
  upcomingAliases,
  z
    .object({
      days: z.coerce.number().int().min(1).max(MAX_UPCOMING_DAYS).optional(),
      game: z.string().trim().min(1).max(60).optional(),
      date: dayText.optional(),
      from: dayText.optional(),
      to: dayText.optional(),
    })
    .strict()
    .refine((value) => !(value.date && (value.from || value.to)), { message: 'give "date" or "from"/"to", not both' })
    .refine((value) => !(value.to && value.days), { message: 'give "to" or "days", not both' }),
);
const gameInput = z.object({ game: z.string().trim().min(1).max(60).optional() }).strict();
const pityInput = gameInput;
const none = z.object({}).strict();

/**
 * Trims a list until the whole answer fits about `SLICE_CHARS` (as JSON with two-space indents, the way the
 * gateway counts), saying how many were left out.
 */
function fit<T>(head: Record<string, unknown>, key: string, rows: T[], tail: Record<string, unknown> = {}): Record<string, unknown> {
  let shown = rows.length;
  const build = (count: number) => ({ ...head, [key]: rows.slice(0, count), ...(count < rows.length ? { more: rows.length - count, moreNote: `${rows.length - count} more were left out: say there are more, never that there's nothing. Narrow it (a day, a game, a word) for the rest.` } : {}), ...tail });
  while (shown > 0 && JSON.stringify(build(shown), null, 2).length > SLICE_CHARS) shown -= Math.max(1, Math.ceil((shown - 1) / 8));
  return build(shown);
}

export function createLifeosConnector(deps: Deps = {}): ConnectorAdapter {
  const now = deps.now ?? Date.now;
  const zone = deps.timeZone ?? ownerTimeZone;
  const drafts = deps.drafts ?? lifeosDrafts;
  /** The parsed snapshot per folder, kept while the file is the same one (inode, size, time). */
  const snapshots = new Map<string, { key: string; snapshot: Snapshot }>();
  /** The last look at each folder, for Settings and her context line. */
  const looks = new Map<string, { at: number; sync: ConnectorSync }>();
  const inFlight = new Map<string, Promise<ConnectorSync>>();
  /** What each change the hub wrote said, by intent id (receipts don't carry it), the newest 200. */
  const written = new Map<string, string>();

  /** Snapshot reads under way, per folder: one at a time (a file iCloud is still downloading can hold a read for long). */
  const reading = new Map<string, Promise<Snapshot | null>>();

  async function loadSnapshot(folder: string): Promise<Snapshot | null> {
    const path = join(folder, "snapshot.json");
    const stat = await lstat(path).catch(() => null);
    const key = stat ? `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}` : "";
    const kept = snapshots.get(folder);
    if (stat && kept && kept.key === key) return kept.snapshot;
    const running = reading.get(folder);
    if (running) return running;
    const work = readSnapshot(folder).finally(() => reading.delete(folder));
    reading.set(folder, work);
    return work;
  }

  async function readSnapshot(folder: string): Promise<Snapshot | null> {
    const file = await readPlain(folder, ["snapshot.json"], SNAPSHOT_MAX_BYTES);
    if (!file) {
      snapshots.delete(folder);
      return null;
    }
    const snapshot = parseSnapshot(file.text);
    snapshots.set(folder, { key: `${file.stat.dev}:${file.stat.ino}:${file.stat.size}:${file.stat.mtimeMs}`, snapshot });
    return snapshot;
  }

  /** The folder (checked) and its snapshot, or her refusal. */
  async function need(ctx: AdapterContext): Promise<{ folder: string; snapshot: Snapshot }> {
    const folder = await verifyFolder(ctx.config.folder);
    const snapshot = await loadSnapshot(folder);
    if (!snapshot) throw new LifeosRefused((await placeholderOnly(folder, "snapshot.json")) ? FOLDER_WORDS.notDownloaded : FOLDER_WORDS.noSnapshot);
    return { folder, snapshot };
  }

  /** What became of one change: LifeOS's receipt, read as outside data. */
  async function receipt(folder: string, box: "applied" | "rejected", entry: { id: string; name: string; mtimeMs: number }, snapshot: Snapshot | null): Promise<SyncReceipt> {
    let reason = "";
    let entryId = "";
    try {
      const file = await readPlain(folder, ["intents", box, entry.name], RECEIPT_MAX_BYTES);
      const raw = file ? (JSON.parse(file.text) as Record<string, unknown>) : {};
      reason = clean(raw.reason, 300);
      entryId = clean(raw.entryId, 64);
    } catch {
      reason = box === "rejected" ? "LifeOS didn't say why." : "";
    }
    const title = entryId ? snapshot?.events.find((event) => event.id.toLowerCase() === entryId.toLowerCase())?.title : undefined;
    const change = written.get(entry.id) ?? (title ? `“${title}”` : null);
    return { intentId: entry.id, status: box, reason, at: new Date(entry.mtimeMs).toISOString(), change };
  }

  /** The folder as Settings shows it: the snapshot, changes waiting, and what LifeOS did with the latest. */
  async function look(folder: string): Promise<ConnectorSync> {
    const base: ConnectorSync = { state: "waiting", folderName: basename(folder) || folder, folder, problem: null, exportedAt: null, stale: false, pending: 0, lastRejection: null, receipts: [] };
    try {
      await verifyFolder(folder);
    } catch (error) {
      return { ...base, state: "folder_problem", problem: (error as Error).message };
    }
    let snapshot: Snapshot | null = null;
    try {
      snapshot = await loadSnapshot(folder);
      if (snapshot) Object.assign(base, { state: "ready", exportedAt: snapshot.exportedAt, stale: isStale(snapshot, now()) });
      else if (await placeholderOnly(folder, "snapshot.json")) base.problem = FOLDER_WORDS.notDownloaded;
    } catch (error) {
      const words = (error as Error).message;
      Object.assign(base, { state: words === SNAPSHOT_WORDS.newer ? "newer" : "unreadable", problem: words });
    }
    try {
      base.pending = (await listIntents(folder, "pending")).length;
      const applied = (await listIntents(folder, "applied")).slice(0, CHANGES_SHOWN).map((entry) => ({ entry, box: "applied" as const }));
      const rejected = (await listIntents(folder, "rejected")).slice(0, CHANGES_SHOWN).map((entry) => ({ entry, box: "rejected" as const }));
      const newest = [...applied, ...rejected].sort((a, b) => b.entry.mtimeMs - a.entry.mtimeMs).slice(0, CHANGES_SHOWN);
      base.receipts = await Promise.all(newest.map(({ entry, box }) => receipt(folder, box, entry, snapshot)));
      const lastRejected = rejected[0];
      base.lastRejection = lastRejected ? (base.receipts.find((entry) => entry.intentId === lastRejected.entry.id) ?? (await receipt(folder, "rejected", lastRejected.entry, snapshot))) : null;
    } catch {
      // The intents folders are LifeOS's: one it can't list now just shows nothing.
    }
    return base;
  }

  /** One look at a time per folder; the result is kept for Settings and the context line. */
  function refresh(folder: string): Promise<ConnectorSync> {
    const running = inFlight.get(folder);
    if (running) return running;
    const work = look(folder)
      .then((sync) => {
        looks.set(folder, { at: now(), sync });
        return sync;
      })
      .finally(() => inFlight.delete(folder));
    inFlight.set(folder, work);
    return work;
  }

  /** The changes sent to LifeOS lately and what became of them, for a read (so she can say whether LifeOS took one). */
  async function recentChanges(folder: string, snapshot: Snapshot): Promise<Record<string, unknown>[]> {
    try {
      const since = now() - CHANGES_DAYS * DAY_MS;
      const waiting = (await listIntents(folder, "pending")).filter((entry) => entry.mtimeMs >= since).map((entry) => ({ entry, box: "pending" as const }));
      const done = [
        ...(await listIntents(folder, "applied")).map((entry) => ({ entry, box: "applied" as const })),
        ...(await listIntents(folder, "rejected")).map((entry) => ({ entry, box: "rejected" as const })),
      ].filter(({ entry }) => entry.mtimeMs >= since);
      const newest = [...waiting, ...done].sort((a, b) => b.entry.mtimeMs - a.entry.mtimeMs).slice(0, CHANGES_SHOWN);
      return await Promise.all(
        newest.map(async ({ entry, box }) => {
          if (box === "pending") return { status: "waiting for LifeOS to open", change: written.get(entry.id) ?? "a change from Nefarith", sent: ago(entry.mtimeMs, now()) };
          const got = await receipt(folder, box, entry, snapshot);
          return { status: box === "applied" ? "LifeOS made it" : "LifeOS turned it down", change: got.change ?? "a change from Nefarith", ...(got.reason ? { reason: got.reason } : {}), when: ago(entry.mtimeMs, now()) };
        }),
      );
    } catch {
      return [];
    }
  }

  /** What every read starts and ends with: when LifeOS wrote it, whether that's old, and recent changes. */
  async function frame(folder: string, snapshot: Snapshot): Promise<{ head: Record<string, unknown>; tail: Record<string, unknown> }> {
    const stale = isStale(snapshot, now());
    const head: Record<string, unknown> = {
      exportedAt: snapshot.exportedAt,
      written: ago(snapshot.exportedMs, now()) ?? "at an unknown time",
      ...(stale ? { stale: true, staleNote: "LifeOS last wrote this over a week ago, so it may be out of date. Opening LifeOS on the phone refreshes it." } : {}),
    };
    const changes = await recentChanges(folder, snapshot);
    // Settings and her context line catch up with what this read found.
    const kept = looks.get(folder);
    if (!kept || now() - kept.at > LOOK_MS || kept.sync.exportedAt !== snapshot.exportedAt) void refresh(folder).catch(() => undefined);
    return { head, tail: changes.length ? { yourChanges: changes } : {} };
  }

  const tz = () => zone();

  /** An event as a row: its short ref (for a change, never said), title, kind, and when in words (the owner's clock), kept short. */
  function eventRow(snapshot: Snapshot, event: LifeEvent): Record<string, unknown> {
    const row: Record<string, unknown> = {
      ref: refOf(snapshot.events, event),
      title: event.title,
      category: event.category,
      ...(event.subCategory ? { subCategory: event.subCategory } : {}),
      ...(event.eventType ? { eventType: event.eventType } : {}),
      when: event.recurrence
        ? `${repeatWords(event.recurrence)}, ${event.isAllDay ? "all day" : `at ${clockWords(event.startMs, tz())}`}, since ${dayWords(dayOf(event.startMs, tz()))}`
        : whenWords({ startMs: event.startMs, isAllDay: event.isAllDay, durationSeconds: Number.isFinite(event.endMs) ? Math.round((event.endMs - event.startMs) / 1000) : event.durationSeconds }, tz()),
    };
    if (event.locations.length) row.place = event.locations.map((place) => place.name).join(", ");
    return row;
  }

  /** The game she named, as LifeOS names it; undefined for none; refused when LifeOS doesn't know it. */
  function gameOf(snapshot: Snapshot, wanted: string | undefined): string | undefined {
    if (!wanted) return undefined;
    const known = [...new Set([...snapshot.enums.games, ...snapshot.pity.map((row) => row.game), ...snapshot.ongoing.flatMap((row) => row.game ?? [])])];
    return matchEnum(wanted, known, "games") ?? refuseGame(wanted, known);
  }
  const refuseGame = (wanted: string, known: string[]): never => {
    throw new LifeosRefused(`LifeOS doesn't know a game called “${clean(wanted, 60)}”. It knows ${known.join(", ")}.`);
  };

  /** Whether an event (or a repeating one's run of repeats) touches [from, to). */
  function touches(event: LifeEvent, fromMs: number, toMs: number): boolean {
    const endMs = Number.isFinite(event.endMs) ? event.endMs : event.isAllDay ? startOfDay(addDays(dayOf(event.startMs, tz()), 1), tz()) : event.startMs + 1;
    if (!event.recurrence) return event.startMs < toMs && endMs > fromMs;
    const until = event.recurrence.end ? Date.parse(event.recurrence.end) : Number.POSITIVE_INFINITY;
    return event.startMs < toMs && until >= fromMs;
  }

  async function events(params: z.infer<typeof eventsInput>, ctx: AdapterContext) {
    const { folder, snapshot } = await need(ctx);
    const today = dayOf(now(), tz());
    const fromDay = params.from ?? (params.to || params.query ? undefined : today);
    const fromMs = fromDay ? startOfDay(fromDay, tz()) : Number.NEGATIVE_INFINITY;
    const toMs = params.to ? startOfDay(addDays(params.to, 1), tz()) : Number.POSITIVE_INFINITY;
    const query = params.query?.toLowerCase();
    const game = gameOf(snapshot, params.game);
    const from = Number.isFinite(fromMs) ? fromMs : Number.NEGATIVE_INFINITY;
    const matches = snapshot.events.filter((event) => {
      if (!touches(event, fromMs, toMs)) return false;
      if (game && event.subCategory !== game) return false;
      if (!query) return true;
      return [event.title, event.subCategory ?? "", event.eventType ?? "", event.eventType ? typeWords(event.eventType) : "", event.category].some((text) => text.toLowerCase().includes(query));
    });
    // What starts in the stretch first, by its start (21 Dec: windows already running filled the slice and the day's own
    // events were cut); then what started before it and still runs, marked so.
    const before = (event: LifeEvent) => !event.recurrence && event.startMs < from;
    matches.sort((a, b) => Number(before(a)) - Number(before(b)) || a.startMs - b.startMs || a.title.localeCompare(b.title));
    const { head, tail } = await frame(folder, snapshot);
    const range = fromDay || params.to ? { from: fromDay ?? "the start", to: params.to ?? "on" } : {};
    const rows = matches.map((event) => madeFrom({ ...eventRow(snapshot, event), ...(before(event) ? { alreadyRunning: true } : {}) }, event));
    return fit({ ...head, ...range, ...(query ? { query: params.query } : {}), ...(game ? { game } : {}), count: matches.length }, "events", rows, { ...(matches.length ? { refNote: REF_NOTE } : {}), ...tail });
  }

  /** A day she gave upcoming ("2026-12-23", "tomorrow", 「23日」), else her refusal. */
  function upcomingDay(value: string): string {
    const day = dayParam(value, now(), tz());
    if (!day) throw new LifeosRefused(`“${clean(value, 40)}” isn't a day LifeOS can read: give it as YYYY-MM-DD.`);
    return day;
  }

  /**
   * What's on, day by day: a `date` (and `days` from it), `from`/`to`, or today and the next six. Each day lists what
   * starts then (earlier today included), grouped by game; lifeos-days.ts `daysView`.
   */
  async function upcoming(params: z.infer<typeof upcomingInput>, ctx: AdapterContext) {
    const { folder, snapshot } = await need(ctx);
    const today = dayOf(now(), tz());
    let first: string;
    let last: string;
    if (params.date) {
      first = upcomingDay(params.date);
      last = addDays(first, (params.days ?? 1) - 1);
    } else if (params.from || params.to) {
      first = params.from ? upcomingDay(params.from) : today;
      last = params.to ? upcomingDay(params.to) : addDays(first, (params.days ?? 7) - 1);
    } else {
      first = today;
      last = addDays(today, (params.days ?? 7) - 1);
    }
    if (last < first) throw new LifeosRefused("That stretch ends before it starts.");
    if (startOfDay(last, tz()) - startOfDay(first, tz()) >= MAX_UPCOMING_DAYS * DAY_MS) throw new LifeosRefused(`Ask about ${MAX_UPCOMING_DAYS} days or fewer at a time.`);
    const game = gameOf(snapshot, params.game);
    const mine = snapshot.events.filter((event) => !game || event.subCategory === game);
    const { head, tail } = await frame(folder, snapshot);
    return daysView(mine, first, last, tz(), { ...head, ...(game ? { game } : {}) }, tail, SLICE_CHARS);
  }

  async function ongoing(params: z.infer<typeof gameInput>, ctx: AdapterContext) {
    const { folder, snapshot } = await need(ctx);
    const game = gameOf(snapshot, params.game);
    const rows = snapshot.ongoing
      .filter((row) => (!Number.isFinite(row.endMs) || row.endMs > now()) && (!game || row.game === game))
      .sort((a, b) => (Number.isFinite(a.endMs) ? a.endMs : Infinity) - (Number.isFinite(b.endMs) ? b.endMs : Infinity))
      .map((row) => madeFrom({
        title: row.title,
        ...(row.game && !game ? { game: row.game } : {}),
        ...(row.eventType ? { eventType: row.eventType } : {}),
        ...(Number.isFinite(row.endMs) ? { lastDay: dayWords(dayOf(row.endMs - 1, tz())) } : {}),
        ...(row.daysLeft !== null ? { daysLeft: row.daysLeft } : {}),
      }, row));
    // Without a game, how many each game has: the whole list may not fit, but the counts always do.
    const byGame: Record<string, number> = {};
    if (!game) for (const row of snapshot.ongoing) if (!Number.isFinite(row.endMs) || row.endMs > now()) byGame[row.game ?? "Other"] = (byGame[row.game ?? "Other"] ?? 0) + 1;
    const { head, tail } = await frame(folder, snapshot);
    return fit(
      { ...head, ...(game ? { game } : { byGame }), count: rows.length, note: "Ending soonest first. daysLeft is LifeOS's own count, as of when it wrote this." },
      "ongoing",
      rows,
      tail,
    );
  }

  async function pity(params: z.infer<typeof pityInput>, ctx: AdapterContext) {
    const { folder, snapshot } = await need(ctx);
    const game = gameOf(snapshot, params.game);
    const rows = game ? snapshot.pity.filter((row) => row.game === game) : snapshot.pity;
    const { head, tail } = await frame(folder, snapshot);
    return fit(
      { ...head, count: rows.length },
      "pity",
      rows.map((row) => ({
        game: row.game,
        banner: row.name,
        currentPity: row.currentPity,
        softPity: row.softPity,
        hardPity: row.hardPity,
        ...(row.hardPity !== null && row.currentPity !== null ? { pullsToHardPity: Math.max(0, row.hardPity - row.currentPity) } : {}),
        isGuaranteed: row.isGuaranteed,
        guaranteeKind: row.guaranteeKind,
        lifetimePulls: row.lifetimePulls,
        updated: row.updatedAt ? ago(row.updatedAt, now()) : null,
      })),
      tail,
    );
  }

  async function notifications(_params: unknown, ctx: AdapterContext) {
    const { folder, snapshot } = await need(ctx);
    // The event a rule belongs to, by its title (and ref): never LifeOS's own long ids.
    const eventOf = (entryId: string | null) => (entryId ? snapshot.events.find((event) => event.id.toLowerCase() === entryId.toLowerCase()) : undefined);
    const rows = snapshot.notifications.map((rule) => {
      const event = eventOf(rule.entryId);
      return { title: rule.title, ...(event ? { event: event.title, ref: refOf(snapshot.events, event) } : {}), triggerKind: rule.triggerKind, fireHint: rule.fireHint, isActive: rule.isActive };
    });
    const { head, tail } = await frame(folder, snapshot);
    return fit({ ...head, count: rows.length }, "notifications", rows, tail);
  }

  /** The values a change may use: the snapshot's (a newer format refuses), else the contract's when there's none yet. */
  async function enumsFor(ctx: AdapterContext): Promise<{ folder: string; snapshot: Snapshot | null; enums: Enums }> {
    const folder = await verifyFolder(ctx.config.folder);
    const snapshot = await loadSnapshot(folder);
    return { folder, snapshot, enums: snapshot?.enums ?? { ...CONTRACT_ENUMS } };
  }

  /** The one event a ref names in this snapshot, else her refusal (none, or more than one). */
  function eventByRef(snapshot: Snapshot, ref: string): LifeEvent {
    const got = findByRef(snapshot.events, ref);
    if ("found" in got) return got.found;
    if ("ambiguous" in got) throw new LifeosRefused(`That ref fits ${got.ambiguous} LifeOS events, so nothing was read back. Look the event up with events and use the ref it gives (don't say it to them), then call again.`);
    throw new LifeosRefused("There's no LifeOS event with that ref in its last snapshot. Look it up with events and use the ref it gives (don't say it to them), then call again.");
  }

  /**
   * What she filled in that their words never give, each on its own evidence (review, 14 and 16 Dec): a repeat
   * needs a word for one ("weekly", 「毎週」); a reminder needs a word for one and when ("30 minutes before", "at
   * 9pm", 「30分前に通知」); a cost a word for money; a length a word for how long. Never just any number.
   */
  function unsaidExtras(input: AddParams, words: readonly string[]): string[] {
    const text = words.join("\n").replace(/[’‘]/g, "'");
    const unsaid: string[] = [];
    const has = (value: unknown) => value !== undefined && value !== null && !(Array.isArray(value) && value.length === 0) && value !== "";
    // Their latest word on it wins: "no reminder" beats a reminder she made up, a later "remind me…" beats an earlier no.
    if (has(input.recurrence) && latestSay(words, "recurrence", (line) => REPEAT_WORD.test(line)) !== "yes") unsaid.push("repeat");
    if (has(input.notifications) && latestSay(words, "notifications", remindsWhen) !== "yes") unsaid.push("reminder");
    if (has(input.expenses) && !/\b(?:costs?|price|pay|paid|spend|spent|bucks|rupees?|dollars?|yen|euros?|pounds?|rs\.?)\b|[$₹€£¥]|円|費用/i.test(text)) unsaid.push("cost");
    const timed = input.isAllDay !== true && !/^\d{4}-\d{2}-\d{2}$/.test(input.start ?? "");
    if (timed && (has(input.durationSeconds) || has(input.end)) && !/\b(?:hours?|hrs?|minutes?|mins?|until|till|long|to\s+\d|ends?)\b|\d\s*[-–]\s*\d|時間|分間|まで/i.test(text)) unsaid.push("length");
    return unsaid;
  }
  const REPEAT_WORD = /\b(?:repeat\w*|every|daily|weekly|monthly|yearly|each|weekdays?|weekends?|recurring)\b|毎|繰り返/i;
  /**
   * Their latest message that speaks to this detail: "no" when it turns it down (saidNo), "yes" when it gives it,
   * null when none does (16 Dec review: "…at 6pm for an hour, no reminder" read back her made-up reminder).
   */
  function latestSay(words: readonly string[], field: "recurrence" | "notifications", gives: (line: string) => boolean): "yes" | "no" | null {
    for (let index = words.length - 1; index >= 0; index -= 1) {
      const line = words[index]!.replace(/[’‘]/g, "'");
      if (saidNo([line]).includes(field)) return "no";
      if (gives(line)) return "yes";
    }
    return null;
  }
  /**
   * A reminder they gave: its word and when it goes off in the same clause (or the one right after it), with no
   * "no", "don't" or "without" before the word ("for an hour, no reminder" is no reminder at 6pm).
   */
  function remindsWhen(line: string): boolean {
    const clauses = line.split(/[,;.!?\n、。！？]+|\s+(?:and|but)\s+/i);
    return clauses.some((clause, index) => {
      const at = clause.search(REMINDER_WORD);
      if (at < 0) return false;
      if (/\b(?:no|not|don't|dont|do\s+not|without|never|skip)\b/i.test(clause.slice(0, at))) return false;
      return REMINDER_WHEN.test(clause) || (!REMINDER_WORD.test(clauses[index + 1] ?? "") && REMINDER_WHEN.test(clauses[index + 1] ?? "") && /\b(?:before|prior|ahead|early|after)\b|前/i.test(clauses[index + 1] ?? ""));
    });
  }
  /** A word for a reminder ("remind me", "a notification", 「通知」). */
  const REMINDER_WORD = /\b(?:remind\w*|notif\w*|alerts?|alarms?|ping)\b|リマインド|リマインダー|通知|アラーム/i;
  /** When it goes off: a clock time, an amount before or after, or the start ("30 minutes before", "at 9pm", 「30分前」). */
  const REMINDER_WHEN =
    /\b\d{1,2}(?::\d{2})?\s*(?:am|pm|a\.m\.|p\.m\.)|\b\d{1,2}:\d{2}\b|\b(?:\d+|an?|one|two|five|ten|fifteen|twenty|thirty|half\s+an?)\s*(?:min(?:ute)?s?|hours?|hrs?|h|days?)\b|\b(?:before|prior|early|in\s+advance|at\s+the\s+start|when\s+it\s+starts|(?<!go\s)ahead)\b|\d+\s*(?:分|時間|日)前|\d+時|開始時|始まる(?:とき|時)/i;

  /** What each extra is when it's none. */
  const EXTRA_FIELDS: Record<string, { keys: (keyof AddParams)[]; declined: unknown }> = {
    repeat: { keys: ["recurrence"], declined: null },
    reminder: { keys: ["notifications"], declined: [] },
    cost: { keys: ["expenses"], declined: null },
    length: { keys: ["durationSeconds", "end"], declined: undefined },
  };

  /** Words a note may hold that only restate the event or answers to the hub's questions ("one-off, no reminder"). */
  const NOTE_FILLER = new Set(
    "a an the it its is it's this that and or but no not none one off oneoff once only just any some reminder reminders notification notifications notify alert alerts repeat repeats repeating recurring recurrence event events game games irl in on at for to of with need needed want wanted don't dont do all day tomorrow today tonight add added lifeos entry plan".split(" "),
  );
  const NOTE_FILLER_JA = /一回きり|一回だけ|一度だけ|単発|通知|リマインダー|リマインド|いらない|要らない|不要|なし|無し|繰り返し|イベント|予定|追加|して|で|は|の|を|に|、|。/g;
  const latinWords = (text: string) => (text.toLowerCase().replace(/[’‘]/g, "'").match(/[\p{Script=Latin}\p{N}][\p{Script=Latin}\p{N}']*/gu) ?? []).map((word) => word.replace(/'s$/, ""));
  const bigrams = (text: string) => {
    const flat = text.replace(/\s+/g, "");
    return flat.length < 2 ? (flat ? [flat] : []) : [...flat].slice(0, -1).map((char, index) => char + [...flat][index + 1]);
  };

  /**
   * A note she sent, kept only when it's theirs (16 Dec, a real-model run: “Honkai Star Rail banner window, Firefly
   * rerun. One-off, no reminder.” as a note they never gave): empty when it only restates the event's own details
   * and their answers, or when most of its words aren't in what they said.
   */
  function ownNote(notes: string | undefined, words: readonly string[], restates: readonly string[]): string {
    const flat = (notes ?? "").trim();
    if (!flat) return "";
    const own = new Set(latinWords(restates.join(" ")));
    const said = new Set(latinWords(words.join(" ")));
    const latin = latinWords(flat).filter((word) => !own.has(word) && !NOTE_FILLER.has(word) && !/^\d+$/.test(word));
    let cjk = flat.replace(/[\p{Script=Latin}\p{N}\p{P}\p{S}\s]+/gu, " ");
    for (const value of restates) if (value) cjk = cjk.split(value).join(" ");
    // A one-character run counts when it's a word (「傘」), not a particle left over (「て」).
    const runs = cjk.replace(NOTE_FILLER_JA, " ").split(/\s+/).filter((run) => run.length > 1 || /[\p{Script=Han}\p{Script=Katakana}]/u.test(run));
    if (!latin.length && !runs.length) return "";
    const theirs = words.join("");
    const hits = latin.filter((word) => said.has(word)).length + runs.filter((run) => {
      if (run.length === 1) return theirs.includes(run);
      const pairs = bigrams(run);
      return pairs.filter((pair) => theirs.includes(pair)).length * 2 >= pairs.length;
    }).length;
    return hits * 2 >= latin.length + runs.length ? flat : "";
  }

  const WAITS = "LifeOS adds it when it next opens";
  const WAITS_EDIT = "LifeOS changes it when it next opens";
  const WAITS_JA = "LifeOSを次に開いたときに追加されます";
  const WAITS_EDIT_JA = "LifeOSを次に開いたときに変更されます";
  /** The chat is in Japanese: its latest owner words are (16 Dec: a Japanese chat heard an English read-back). */
  const inJapanese = (ctx: AdapterContext) => speaksJapanese(ctx.conversation?.ownerWords?.at(-1) ?? "");

  /**
   * A new event: in a chat, what she sends joins what was said before (lifeos-draft.ts), and until it's complete
   * she's told everything still to ask, as one question. Then it's checked whole and read back, with the event as
   * the owner would name it (`target`), so a go-ahead they already gave can send it with no second ask.
   *
   * What their words never gave is never read back as if they had (16 Dec, a real-model run: "yes" to "a repeat,
   * and a reminder?" came back as "a reminder at the start"): a repeat, a reminder, a cost or a length she filled
   * in goes back to asked (when the hub hasn't asked yet) or to none (when it has), and a note goes unless it's theirs.
   */
  async function prepareAdd(params: unknown, ctx: AdapterContext) {
    const chat = ctx.conversation;
    const words = chat?.ownerWords ?? [];
    // 16 Dec, a real-model run: "Add dark mode to LifeOS" came back as an event called “Add dark mode to LifeOS”. Work
    // on the app itself is never an event, unless they're answering her question about one.
    const latest = words.at(-1);
    if (latest && buildsLifeos(latest) && !(chat?.threadId && drafts.recent(chat.threadId, chat.agent ?? null))) {
      throw new LifeosRefused("Not read back: they're talking about building LifeOS itself, not an event in it. Nothing goes in LifeOS: answer what they said, and call add_event for none of it.");
    }
    // Merged before anything is awaited: two calls in one reply join the draft in the order she made them.
    const { params: merged, draft } = chat?.threadId ? drafts.merge(chat.threadId, chat.agent, params as Record<string, unknown>, words) : { params: params as Record<string, unknown>, draft: null };
    const { enums } = await enumsFor(ctx);
    const reparsed = addEventInput.safeParse(merged);
    if (!reparsed.success) throw new LifeosRefused("Not read back: those details didn't fit together. Call add_event again with every detail they've given.");
    const input: AddParams = { ...reparsed.data, category: impliedCategory(reparsed.data, enums) ?? reparsed.data.category };
    // Only in a chat, with their words to hold it to (the routes and tests send none): what they never gave is none,
    // and the read-back says so.
    for (const extra of words.length ? unsaidExtras(input, words) : []) {
      const spec = EXTRA_FIELDS[extra]!;
      for (const key of spec.keys) (input as Record<string, unknown>)[key] = spec.declined;
      if (draft) for (const key of spec.keys) draft.params[key] = spec.declined;
    }
    if (draft) {
      const asks = drafts.questions(draft, input, enums, words);
      if (asks.length) {
        const again = drafts.askedAgain(draft, asks);
        drafts.asking(draft, asks);
        throw new LifeosRefused(again ? askedAgainWords(asks) : questionWords(asks));
      }
      drafts.complete(draft);
    }
    // A note is theirs when its words are: this message, every answer in the draft, or what they said just before it.
    const noteWords = [...words, ...(draft?.words ?? []), ...(draft?.before ?? [])];
    const notes = input.notes === undefined || !words.length ? undefined : ownNote(input.notes, noteWords, [input.title ?? "", input.subCategory ?? "", input.eventType ?? "", input.eventType ? typeWords(input.eventType) : "", input.category ?? ""]);
    const kept: AddParams = notes === undefined ? input : { ...input, notes };
    const { whole } = addFields(kept, enums, tz());
    const readBack = addReadBack(whole, tz());
    const said = inJapanese(ctx) ? `${addReadBackJa(whole, tz())}。${WAITS_JA}。` : `${readBack}; ${WAITS}.`;
    const unsaid = unsaidExtras(kept, words);
    const target: ChangeTarget = {
      title: whole.title,
      today: dayOf(now(), tz()),
      day: dayOf(whole.startMs, tz()),
      ...(whole.isAllDay ? {} : { clock: clockWords(whole.startMs, tz()) }),
      ...(unsaid.length ? { unsaid } : {}),
      details: [whole.category, whole.subCategory ?? "", whole.eventType ?? "", whole.eventType ? typeWords(whole.eventType) : ""].filter(Boolean),
      ...(whole.notes.trim() || whole.locations.length ? { set: { ...(whole.notes.trim() ? { notes: whole.notes } : {}), ...(whole.locations.length ? { location: whole.locations.map((place) => place.name).join(", ") } : {}) } } : {}),
    };
    return { summary: said, params: { ...kept, intentId: randomUUID(), readBack: `${readBack}.` }, target };
  }

  async function prepareEdit(params: unknown, ctx: AdapterContext) {
    const input = params as EditParams;
    const { snapshot, enums } = await enumsFor(ctx);
    if (!snapshot) throw new LifeosRefused(FOLDER_WORDS.noSnapshot);
    const event = eventByRef(snapshot, input.ref);
    const { fields, whole, before } = editFields(input, event, enums, tz());
    const readBack = editReadBack(fields, whole, before, tz());
    const said = inJapanese(ctx) ? `${editReadBackJa(fields, whole, before, tz())}。${WAITS_EDIT_JA}。` : `${readBack}; ${WAITS_EDIT}.`;
    // From here the change holds the event's full id: the one event read back is the one changed.
    return { summary: said, params: { ...input, ref: event.id, intentId: randomUUID(), readBack: `${readBack}.` } };
  }

  /** After their yes: the change, checked again against the folder as it is now, written as one pending intent. */
  async function send(op: "add" | "edit", params: AddParams | EditParams, ctx: AdapterContext) {
    if (!params.intentId || !params.readBack) throw new LifeosRefused("That change has to be read back first. Nothing was sent to LifeOS.");
    const { folder, snapshot, enums } = await enumsFor(ctx);
    let fields: IntentFields;
    let entryId: string | null = null;
    if (op === "add") fields = addFields(params as AddParams, enums, tz()).fields;
    else {
      const input = params as EditParams;
      if (!snapshot) throw new LifeosRefused(FOLDER_WORDS.noSnapshot);
      // Its full id, set at the read-back: only that exact event, never a ref's best match in a newer snapshot.
      const event = snapshot.events.find((entry) => entry.id.toLowerCase() === input.ref.toLowerCase());
      if (!event) throw new LifeosRefused("That event isn't in LifeOS's snapshot any more, so nothing was sent.");
      entryId = event.id;
      fields = editFields(input, event, enums, tz()).fields;
    }
    const intent = { schemaVersion: 1, id: params.intentId, op, createdAt: new Date(now()).toISOString().replace(/\.\d{3}Z$/, "Z"), source: "nefarith", entryId, readBack: params.readBack, fields };
    await writeIntent(folder, params.intentId, `${JSON.stringify(intent, null, 2)}\n`);
    written.set(params.intentId, params.readBack.replace(/[.\s]+$/, ""));
    if (written.size > 200) written.delete(written.keys().next().value!);
    looks.delete(folder);
    return {
      sent: true,
      waiting: `Written for LifeOS. It isn't in LifeOS yet: LifeOS ${op === "add" ? "adds" : "changes"} it the next time it opens on their phone, checks it with its own rules, and shows them a card with what changed; there is nothing for them to confirm there. Say it's waiting for LifeOS, not that it's done.`,
      ...(snapshot ? {} : { note: "LifeOS hasn't written a snapshot to this folder yet, so check sync is on in LifeOS." }),
    };
  }

  const undoSend = ({ params }: { params: unknown }): Undo => {
    const given = params as { intentId?: string; readBack?: string };
    if (!given.intentId) return { none: "the change had no id" };
    return { action: "withdraw", params: { intentId: given.intentId }, summary: `Take back the change waiting for LifeOS (${(given.readBack ?? "").replace(/[.\s]+$/, "").slice(0, 160)}), if LifeOS hasn't picked it up yet` };
  };

  return {
    manifest: {
      id: "lifeos",
      name: "LifeOS",
      blurb: "Reads your LifeOS events, ongoing windows, pity and reminders, and sends it new events after your yes.",
      kind: "builtin",
      version: 1,
      category: "day",
      icon: "calendar.day.timeline.left",
      docs: "lifeos.md",
      auth: { kind: "none" },
      actions: [
        {
          id: "events",
          tier: "read",
          description:
            "Events in LifeOS, the owner's planner on their phone (games, IRL plans, shows): ref, title, category, game or kind, event type, when. A ref is only for edit_event: never say, spell out or list refs or ids to them; name events by title and day. Params {from?, to? (days, YYYY-MM-DD; one day is from and to the same day), game?, query? (a word in the title or a type)}: with none, from today on. Answers from the last snapshot LifeOS wrote; stale means it's over a week old.",
          input: eventsInput,
          readsText: true,
        },
        {
          id: "ongoing",
          tier: "read",
          description: "What's running now in LifeOS (banners, events, battle passes and other windows) and how many days each has left, as LifeOS counted them. Params {game?}: one game (genshin, star rail, wuwa).",
          input: gameInput,
          readsText: true,
        },
        {
          id: "upcoming",
          tier: "read",
          description:
            'What\'s on in LifeOS, day by day: what starts each day (grouped by game), the repeating ones, and how many windows already run through it. For a day they name ("the 23rd", "tomorrow", 「23日」) always give it: {"date": "2026-12-23"}; {"from", "to"} for a stretch; {} is today and the next six days. Params {date?, from?, to? (YYYY-MM-DD), days?: 1–14, game?}. Say it back briefly, as speech; when leftOut is there, say there are more, never that there\'s nothing. It gives no refs: to change one of these, look it up with events first (its ref is in that answer).',
          input: upcomingInput,
          readsText: true,
        },
        {
          id: "pity",
          tier: "read",
          description:
            'Gacha pity from LifeOS: current pity, soft and hard pity, pulls to hard pity, the guarantee, lifetime pulls. Params {game?}: "Genshin Impact", "Honkai Star Rail", "Wuthering Waves" (or genshin, star rail, wuwa). Read-only: she never changes pity.',
          input: pityInput,
          readsText: true,
        },
        {
          id: "notifications",
          tier: "read",
          description: "The reminders LifeOS has planned for its events (its own notification rules), with when each one fires.",
          input: none,
          readsText: true,
        },
        {
          id: "add_event",
          tier: "write",
          change: "add",
          alwaysAsk: true,
          description:
            'Sends LifeOS a new event; LifeOS adds it the next time it opens on their phone. The lifeos_add_event tool takes these same fields; use it when you have it. Params {title, category: irl|game|entertainment, subCategory (the game, or Anime, Manga, Manhwa, Book, Show), eventType (Genshin Impact, Honkai Star Rail and Wuthering Waves only; "in-game event" is inGameEvents), start ("2026-12-09T18:00" on their clock, or a day for all day), end? or durationSeconds?, notes? (only words they gave; never make one up), locations? [{name}] (IRL only; latitude and longitude only when they say them), expenses? {lines: [{title, amount}]} (IRL, not repeating), recurrence? {frequency: daily|weekly|monthly|everyNMonths, interval?, daysOfWeek? (1 = Sunday … 7 = Saturday), end? (a day) or occurrenceCount?} or words ("weekly", "every 2 weeks", "every weekday"), notifications? (reminders: [{minutesBefore}] , [{at: "21:00"}], [{ifNotDoneBy: "21:00"}] for games, or words like "30 minutes before")}. Call it as soon as they want an event, with whatever they’ve said (even nothing): until the event is complete the hub answers with the one short question to ask next; ask only that, then call again with their answer. For something they don’t want, send it as null ([] for notifications and locations). Always read back; it runs only after their yes.',
          input: addEventInput,
          prepare: prepareAdd,
          ownerCheck: (params, words) => coordinatesProblem(params as AddParams, words),
          undoable: () => null,
          undo: undoSend,
          readBackMax: 300,
        },
        {
          id: "edit_event",
          tier: "write",
          change: "edit",
          alwaysAsk: true,
          readsText: true,
          description:
            "Sends LifeOS a change to one of its events; LifeOS changes it the next time it opens. Params {ref (the event's ref from events; for this call only, never said to them), then only the fields that change, named as in add_event}. It can't delete: LifeOS changes only add and edit, so for a delete tell them once, in one sentence, that they delete it in LifeOS on their phone, and don't call this. Always read back; it runs only after their yes.",
          input: editEventInput,
          prepare: prepareEdit,
          ownerCheck: (params, words) => coordinatesProblem(params as EditParams, words),
          undoable: () => null,
          undo: undoSend,
          readBackMax: 300,
        },
        {
          id: "withdraw",
          tier: "write",
          change: "delete",
          undoOnly: true,
          description: "Undo of a change sent to LifeOS: takes back its pending file while LifeOS hasn't picked it up.",
          input: withdrawInput,
          summary: () => "Take back the change waiting for LifeOS, if LifeOS hasn't picked it up yet.",
        },
      ],
      secrets: [],
      config: [{ key: "folder", label: "LifeOS folder", type: "folder", placeholder: "The folder LifeOS syncs to, in iCloud Drive", required: true }],
    },

    async refreshStatus(config) {
      if (config.folder) await refresh(config.folder);
    },

    syncStatus(config): ConnectorSync {
      const folder = config.folder;
      if (!folder) return { state: "no_folder", folderName: null, folder: null, problem: null, exportedAt: null, stale: false, pending: 0, lastRejection: null, receipts: [] };
      const kept = looks.get(folder)?.sync;
      // A snapshot of no known age stays stale, as reads say.
      if (kept) return { ...kept, stale: kept.state === "ready" && (kept.exportedAt ? now() - Date.parse(kept.exportedAt) > 7 * DAY_MS : kept.stale) };
      return { state: "waiting", folderName: basename(folder) || folder, folder, problem: null, exportedAt: null, stale: false, pending: 0, lastRejection: null, receipts: [] };
    },

    contextNote(config): ContextNote | null {
      const folder = config.folder;
      if (!folder) return null;
      const kept = looks.get(folder);
      if (!kept || now() - kept.at > LOOK_MS) void refresh(folder).catch(() => undefined);
      if (kept?.sync.state === "newer") return null;
      const enums = snapshots.get(folder)?.snapshot.enums ?? CONTRACT_ENUMS;
      return {
        before: "For a LifeOS event, use only these values:",
        data: `categories ${enums.categories.join(", ")}; games ${enums.games.join(", ")}; game event types ${enums.gameEventTypes.join(", ")}`,
        after: `(event types only for Genshin Impact, Honkai Star Rail and Wuthering Waves; “in-game event” is inGameEvents). A change waits until LifeOS next opens on their phone.`,
      };
    },

    async check(ctx): Promise<CheckResult> {
      const folder = ctx.config.folder;
      if (!folder) return { ok: false, error: FOLDER_WORDS.noFolder };
      const sync = await refresh(folder);
      switch (sync.state) {
        case "folder_problem":
        case "newer":
        case "unreadable":
          return { ok: false, error: sync.problem ?? "LifeOS's folder couldn't be read." };
        case "waiting":
          return { ok: true, detail: sync.problem ?? "The folder is fine. Waiting for LifeOS's first snapshot: open LifeOS with sync on." };
        default: {
          const snapshot = snapshots.get(folder)?.snapshot;
          const counts = snapshot ? ` ${snapshot.events.length} events, ${snapshot.pity.length} pity counters.` : "";
          return { ok: true, detail: `Snapshot from ${ago(sync.exportedAt, now()) ?? "an unknown time"}.${counts}${sync.stale ? " It's over a week old: open LifeOS to refresh it." : ""}` };
        }
      }
    },

    async invoke(action, params, ctx) {
      switch (action) {
        case "events":
          return events(params as z.infer<typeof eventsInput>, ctx);
        case "ongoing":
          return ongoing(params as z.infer<typeof gameInput>, ctx);
        case "upcoming":
          return upcoming(params as z.infer<typeof upcomingInput>, ctx);
        case "pity":
          return pity(params as z.infer<typeof pityInput>, ctx);
        case "notifications":
          return notifications(params, ctx);
        case "add_event":
          return send("add", params as AddParams, ctx);
        case "edit_event":
          return send("edit", params as EditParams, ctx);
        case "withdraw": {
          const folder = await verifyFolder(ctx.config.folder);
          const { intentId } = params as z.infer<typeof withdrawInput>;
          await withdrawIntent(folder, intentId);
          looks.delete(folder);
          // iCloud can lag: the phone may have picked it up before its answer reached this Mac.
          return { withdrawn: true, note: "Taken back from the folder before LifeOS answered it. If LifeOS already picked it up on the phone before iCloud caught up, it's in LifeOS and can be changed there." };
        }
        default:
          throw new LifeosRefused(`LifeOS can't do "${action}".`);
      }
    },
  };
}

export const lifeosConnector = createLifeosConnector();
