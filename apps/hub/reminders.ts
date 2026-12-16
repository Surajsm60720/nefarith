import { newThreadLocale } from "./settings.ts";
import { randomUUID } from "node:crypto";
import { atRiskNow } from "./care.ts";
import type { DatabaseSync } from "node:sqlite";
import { isAgentId, normalizeVoiceLocale, type VoiceLocale } from "./agents.ts";
import type { Db, Message } from "./db.ts";
import type { ToolCall, ToolDefinition, ToolOutcome } from "./memory-tools.ts";
import { dateFormat, localTimeZone } from "./intl-cache.ts";

/**
 * Reminders: "remind me to call mum at 6". The store, the time parser, the
 * set/cancel tools and the scheduler that fires them, all without a model
 * call: a fired reminder is a short templated line in the chat plus an event
 * on /api/events.
 *
 * Times are stored as ISO UTC; everything the owner or the model reads is in
 * the owner's time zone (the Mac's, like run-turn.ts and clock.ts).
 */

const REMINDER_STATUSES = ["pending", "fired", "done", "cancelled"] as const;
export type ReminderStatus = (typeof REMINDER_STATUSES)[number];

export type Reminder = {
  id: number;
  /** What to remind, a short owner-facing phrase ("call mum"). */
  text: string;
  /** ISO UTC. */
  due_at: string;
  thread_id: string | null;
  /** The companion who set it (null: the owner, from the panel). Shown as "Sunny set this". */
  agent_id: string | null;
  created_at: string;
  status: ReminderStatus;
  fired_at: string | null;
  /** When the page showed the fired nudge; until then /api/events re-sends it on connect. */
  seen_at: string | null;
  /** 1 when it fired more than LATE_MS after it was due (the Mac slept, the hub was off). */
  late: number;
  /** The chat line it fired as. */
  message_id: string | null;
  /** When it was cancelled; Restore works for REMINDER_UNDO_MS after. */
  cancelled_at: string | null;
  /** Who said it when it fired: the companion on stage in its chat then, not necessarily the setter. */
  spoken_by: string | null;
  /** Her reply that set it (null: set from a panel, or before 15 Dec). The chat places its card after that line. */
  set_message_id: string | null;
};

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
/** Fired later than this after its time counts as late. */
const LATE_MS = 2 * MINUTE_MS;
/** How far ahead a reminder may be set. */
const MAX_AHEAD_MS = 365 * DAY_MS;
/** How long a cancelled reminder can be brought back. */
export const REMINDER_UNDO_MS = 10 * MINUTE_MS;
/** How often due reminders are checked: fine enough that "in 15 seconds" lands on time. */
export const REMINDER_TICK_MS = 5_000;
/** Reminders that went off this recently are in a turn's context when the owner talks about reminders or the time. */
export const RECENT_FIRED_MS = 3 * 60 * MINUTE_MS;
/** Pending reminders shown to the model in one turn. */
export const CONTEXT_LIMIT = 8;
export const TEXT_MAX = 200;
const NOTICE_KEY = "reminders.notice_heard";

export type ReminderUpdateResult =
  | { ok: true; reminder: Reminder }
  | { ok: false; error: "not-found" | "not-pending" | "not-cancelled" | "expired" | "cancelled" };

const COLUMNS = "id, text, due_at, thread_id, agent_id, created_at, status, fired_at, seen_at, late, message_id, cancelled_at, spoken_by, set_message_id";

export function createReminderStore(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS reminders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      text TEXT NOT NULL,
      due_at TEXT NOT NULL,
      thread_id TEXT,
      agent_id TEXT,
      created_at TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'fired', 'done', 'cancelled')),
      fired_at TEXT,
      seen_at TEXT,
      late INTEGER NOT NULL DEFAULT 0,
      message_id TEXT,
      cancelled_at TEXT
    );
    CREATE INDEX IF NOT EXISTS reminders_status_due ON reminders(status, due_at);
    CREATE TABLE IF NOT EXISTS profile (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);
  // Added after the first release: who said it when it fired.
  const columns = (db.prepare(`PRAGMA table_info(reminders)`).all() as { name: string }[]).map((column) => column.name);
  if (!columns.includes("spoken_by")) db.exec(`ALTER TABLE reminders ADD COLUMN spoken_by TEXT`);
  // 15 Dec: the reply that set it, so a chat can place its card.
  if (!columns.includes("set_message_id")) db.exec(`ALTER TABLE reminders ADD COLUMN set_message_id TEXT`);

  const get = (id: number): Reminder | null =>
    (db.prepare(`SELECT ${COLUMNS} FROM reminders WHERE id = ?`).get(id) as Reminder | undefined) ?? null;
  const result = (id: number): ReminderUpdateResult => ({ ok: true, reminder: get(id)! });

  return {
    get,

    add(args: { text: string; dueAt: string; threadId?: string | null; agentId?: string | null; messageId?: string | null; now: string }): Reminder {
      const row = db
        .prepare(
          `INSERT INTO reminders (text, due_at, thread_id, agent_id, created_at, status, set_message_id)
           VALUES (?, ?, ?, ?, ?, 'pending', ?) RETURNING id`,
        )
        .get(args.text, args.dueAt, args.threadId ?? null, args.agentId ?? null, args.now, args.messageId ?? null) as { id: number };
      return get(row.id)!;
    },

    /** Pending reminders, soonest first. */
    pending(limit = 200): Reminder[] {
      return db
        .prepare(`SELECT ${COLUMNS} FROM reminders WHERE status = 'pending' ORDER BY due_at ASC, id ASC LIMIT ?`)
        .all(limit) as Reminder[];
    },

    /** Pending reminders whose time has come (`now` ISO UTC). */
    due(now: string): Reminder[] {
      return db
        .prepare(`SELECT ${COLUMNS} FROM reminders WHERE status = 'pending' AND due_at <= ? ORDER BY due_at ASC, id ASC`)
        .all(now) as Reminder[];
    },

    /** Fired or done reminders due since `since`, newest first. */
    recent(since: string, limit = 50): Reminder[] {
      return db
        .prepare(
          `SELECT ${COLUMNS} FROM reminders WHERE status IN ('fired', 'done') AND due_at >= ?
           ORDER BY due_at DESC, id DESC LIMIT ?`,
        )
        .all(since, limit) as Reminder[];
    },

    /** Reminders cancelled at or after `since` (still restorable), newest first. */
    cancelledSince(since: string, limit = 50): Reminder[] {
      return db
        .prepare(
          `SELECT ${COLUMNS} FROM reminders WHERE status = 'cancelled' AND cancelled_at >= ?
           ORDER BY cancelled_at DESC, id DESC LIMIT ?`,
        )
        .all(since, limit) as Reminder[];
    },

    /** Fired nudges the page hasn't shown yet, oldest first. */
    unseenFired(): Reminder[] {
      return db
        .prepare(`SELECT ${COLUMNS} FROM reminders WHERE status = 'fired' AND seen_at IS NULL ORDER BY fired_at ASC, id ASC`)
        .all() as Reminder[];
    },

    /** Claims a pending reminder for firing. False when another tick (or a cancel) got there first. */
    claimFired(id: number, now: string, late: boolean): boolean {
      return (
        db
          .prepare(`UPDATE reminders SET status = 'fired', fired_at = ?, late = ? WHERE id = ? AND status = 'pending'`)
          .run(now, late ? 1 : 0, id).changes > 0
      );
    },

    /** Where a fired reminder landed: the chat and the line. */
    setDelivery(id: number, threadId: string, messageId: string, spokenBy: string): void {
      db.prepare(`UPDATE reminders SET thread_id = ?, message_id = ?, spoken_by = ? WHERE id = ?`).run(threadId, messageId, spokenBy, id);
    },

    markSeen(id: number, now: string): ReminderUpdateResult {
      const current = get(id);
      if (!current) return { ok: false, error: "not-found" };
      db.prepare(`UPDATE reminders SET seen_at = COALESCE(seen_at, ?) WHERE id = ?`).run(now, id);
      return result(id);
    },

    /**
     * New words or a new time for one still waiting. A new time also brings
     * back one that went off and isn't done: pending again, as if it had
     * never fired, so it goes off (and is shown) at the new time.
     */
    update(id: number, patch: { text?: string; dueAt?: string }): ReminderUpdateResult {
      const current = get(id);
      if (!current) return { ok: false, error: "not-found" };
      const rescheduled = current.status === "fired" && patch.dueAt !== undefined;
      if (current.status !== "pending" && !rescheduled) return { ok: false, error: "not-pending" };
      db.prepare(
        `UPDATE reminders SET text = ?, due_at = ?, status = 'pending', fired_at = NULL, seen_at = NULL, late = 0, message_id = NULL
         WHERE id = ? AND status IN ('pending', 'fired')`,
      ).run(patch.text ?? current.text, patch.dueAt ?? current.due_at, id);
      return result(id);
    },

    /** Done, from pending or fired. Seen too: a done nudge never comes back. */
    done(id: number, now: string): ReminderUpdateResult {
      const current = get(id);
      if (!current) return { ok: false, error: "not-found" };
      if (current.status === "cancelled") return { ok: false, error: "cancelled" };
      db.prepare(`UPDATE reminders SET status = 'done', seen_at = COALESCE(seen_at, ?) WHERE id = ?`).run(now, id);
      return result(id);
    },

    /** Back to pending at a new time, as if it had never fired. */
    snooze(id: number, dueAt: string): ReminderUpdateResult {
      const current = get(id);
      if (!current) return { ok: false, error: "not-found" };
      if (current.status === "cancelled") return { ok: false, error: "cancelled" };
      db.prepare(
        `UPDATE reminders SET status = 'pending', due_at = ?, fired_at = NULL, seen_at = NULL, late = 0, message_id = NULL WHERE id = ?`,
      ).run(dueAt, id);
      return result(id);
    },

    /** Cancel a pending or fired reminder. Restore can undo it for a while. */
    cancel(id: number, now: string): ReminderUpdateResult {
      const current = get(id);
      if (!current) return { ok: false, error: "not-found" };
      if (current.status === "cancelled") return { ok: false, error: "cancelled" };
      db.prepare(`UPDATE reminders SET status = 'cancelled', cancelled_at = ? WHERE id = ?`).run(now, id);
      return result(id);
    },

    /**
     * Undo a cancel within `undoMs`: back to fired if it had fired, otherwise
     * pending (an overdue one then fires, late, on the next tick).
     */
    restore(id: number, now: string, undoMs = REMINDER_UNDO_MS): ReminderUpdateResult {
      const current = get(id);
      if (!current) return { ok: false, error: "not-found" };
      if (current.status !== "cancelled") return { ok: false, error: "not-cancelled" };
      const cancelledAt = current.cancelled_at ? Date.parse(current.cancelled_at) : Number.NaN;
      if (!Number.isFinite(cancelledAt) || Date.parse(now) - cancelledAt > undoMs) return { ok: false, error: "expired" };
      db.prepare(
        `UPDATE reminders SET status = CASE WHEN fired_at IS NULL THEN 'pending' ELSE 'fired' END, cancelled_at = NULL WHERE id = ?`,
      ).run(id);
      return result(id);
    },

    /** Whether the owner has been told reminders need the hub running and the page open. */
    noticeHeard(): boolean {
      return (db.prepare(`SELECT value FROM profile WHERE key = ?`).get(NOTICE_KEY) as { value: string } | undefined)?.value === "1";
    },
    markNoticeHeard(): void {
      db.prepare(`INSERT INTO profile (key, value) VALUES (?, '1') ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(
        NOTICE_KEY,
      );
    },
  };
}

// ---- Time: owner-local wall clock <-> UTC ----

/** The owner's time zone: the Mac's, as everywhere else in the hub. */
export function ownerTimeZone(): string {
  return localTimeZone();
}

type Wall = { year: number; month: number; day: number; hour: number; minute: number };

function wallClock(ms: number, timeZone: string): Wall {
  const parts = dateFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    hourCycle: "h23",
  }).formatToParts(new Date(ms));
  const part = (type: string) => Number(parts.find((entry) => entry.type === type)?.value ?? 0);
  const hour = part("hour");
  return { year: part("year"), month: part("month"), day: part("day"), hour: hour === 24 ? 0 : hour, minute: part("minute") };
}

/** How far the zone's clock is ahead of UTC at `ms`, to the minute. */
function zoneOffsetMs(ms: number, timeZone: string): number {
  const wall = wallClock(ms, timeZone);
  const asUtc = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute);
  return asUtc - Math.floor(ms / MINUTE_MS) * MINUTE_MS;
}

/** Seconds, if given, are dropped: reminders go off on the minute. */
const LOCAL_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/;

type LocalTimeResult = { ok: true; ms: number } | { ok: false; code: "invalid" | "ambiguous" | "nonexistent" };

/**
 * "2026-12-03T18:00" on the owner's wall clock, as a UTC instant. A time the
 * clocks skip (spring forward) or pass twice (fall back) has no single answer.
 */
export function localToUtc(local: string, timeZone: string): LocalTimeResult {
  const match = LOCAL_PATTERN.exec(local.trim());
  if (!match) return { ok: false, code: "invalid" };
  const [year, month, day, hour, minute] = match.slice(1).map(Number) as [number, number, number, number, number];
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return { ok: false, code: "invalid" };
  const naive = Date.UTC(year, month - 1, day, hour, minute);
  const check = new Date(naive);
  if (check.getUTCDate() !== day || check.getUTCMonth() !== month - 1) return { ok: false, code: "invalid" };
  // The offset either side of the wall time covers both sides of any transition.
  const offsets = new Set([zoneOffsetMs(naive - DAY_MS / 2, timeZone), zoneOffsetMs(naive + DAY_MS / 2, timeZone)]);
  const matches = [...offsets]
    .map((offset) => naive - offset)
    .filter((ms) => {
      const wall = wallClock(ms, timeZone);
      return wall.year === year && wall.month === month && wall.day === day && wall.hour === hour && wall.minute === minute;
    });
  const unique = [...new Set(matches)];
  if (!unique.length) return { ok: false, code: "nonexistent" };
  if (unique.length > 1) return { ok: false, code: "ambiguous" };
  return { ok: true, ms: unique[0]! };
}

export type ReminderTimeResult =
  | { ok: true; dueMs: number }
  | { ok: false; code: "missing" | "both" | "invalid" | "past" | "too-far" | "ambiguous" | "nonexistent"; reason: string };

/** The shortest reminder: "in 5 seconds" goes off in 10. */
export const MIN_SECONDS = 10;

const TIME_REASONS = {
  missing: "give a time: one of at, in_minutes or in_seconds",
  both: "give only one of at, in_minutes or in_seconds",
  invalid: 'at must be the owner\'s local time written like "2026-12-03T18:00", and in_minutes or in_seconds a whole number',
  past: "that time has already passed",
  "too-far": "that's more than a year away",
  ambiguous: "that time happens twice that night (the clocks go back), so it's ambiguous; ask them which one they mean",
  nonexistent: "that time doesn't exist that night (the clocks go forward); ask them for another time",
} as const;

const refuse = (code: keyof typeof TIME_REASONS): ReminderTimeResult => ({ ok: false, code, reason: TIME_REASONS[code] });

/** Past or over a year out is refused; otherwise the instant. */
function withinRange(dueMs: number, nowMs: number): ReminderTimeResult {
  if (dueMs <= nowMs) return refuse("past");
  if (dueMs - nowMs > MAX_AHEAD_MS) return refuse("too-far");
  return { ok: true, dueMs };
}

/**
 * The tool's time: exactly one of `at` (owner-local "YYYY-MM-DDTHH:MM"),
 * `in_minutes`, or `in_seconds` (at least MIN_SECONDS: "in fifteen seconds"
 * is fifteen seconds, not a minute).
 */
export function resolveReminderTime(
  input: { at?: unknown; in_minutes?: unknown; in_seconds?: unknown },
  nowMs: number,
  timeZone: string,
): ReminderTimeResult {
  const given = (value: unknown) => value !== undefined && value !== null && value !== "";
  const hasAt = given(input.at);
  const hasIn = given(input.in_minutes);
  const hasSeconds = given(input.in_seconds);
  if (Number(hasAt) + Number(hasIn) + Number(hasSeconds) > 1) return refuse("both");
  if (!hasAt && !hasIn && !hasSeconds) return refuse("missing");
  const whole = (value: unknown) => {
    const n = typeof value === "string" ? Number(value) : value;
    return typeof n === "number" && Number.isInteger(n) ? n : null;
  };
  if (hasSeconds) {
    const seconds = whole(input.in_seconds);
    if (seconds == null) return refuse("invalid");
    if (seconds <= 0) return refuse("past");
    return withinRange(nowMs + Math.max(MIN_SECONDS, seconds) * 1000, nowMs);
  }
  if (hasIn) {
    const minutes = whole(input.in_minutes);
    if (minutes == null) return refuse("invalid");
    return withinRange(nowMs + minutes * MINUTE_MS, nowMs);
  }
  if (typeof input.at !== "string") return refuse("invalid");
  const local = localToUtc(input.at, timeZone);
  if (!local.ok) return refuse(local.code);
  return withinRange(local.ms, nowMs);
}

const OFFSET_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/;

/**
 * A time from the page: ISO with an offset, or owner-local "YYYY-MM-DDTHH:MM".
 * Stored as a fixed instant: if the owner's time zone changes later, it still
 * goes off at that instant, not at the same wall-clock time in the new zone.
 */
export function resolveApiTime(at: string, nowMs: number, timeZone: string): ReminderTimeResult {
  const text = at.trim();
  if (OFFSET_PATTERN.test(text)) {
    const ms = Date.parse(text);
    if (!Number.isFinite(ms)) return refuse("invalid");
    return withinRange(ms, nowMs);
  }
  return resolveReminderTime({ at: text }, nowMs, timeZone);
}

// ---- Words ----

const sameDay = (a: Wall, b: Wall) => a.year === b.year && a.month === b.month && a.day === b.day;

function clockWords(ms: number, timeZone: string): string {
  return dateFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit", hour12: true })
    .format(new Date(ms))
    .replace(/ |\s+/g, " ")
    .toLowerCase();
}

/** The calendar-day distance between two instants on the owner's wall clock. */
function dayDistance(fromMs: number, toMs: number, timeZone: string): number {
  const a = wallClock(fromMs, timeZone);
  const b = wallClock(toMs, timeZone);
  return Math.round((Date.UTC(b.year, b.month - 1, b.day) - Date.UTC(a.year, a.month - 1, a.day)) / DAY_MS);
}

/** "today at 6:00 pm", "tomorrow at 9:00 am", "on Friday at 6:00 pm", "on Fri 11 Dec at 6:00 pm", "yesterday at …". */
export function localWhen(ms: number, nowMs: number, timeZone: string): string {
  const clock = clockWords(ms, timeZone);
  const days = dayDistance(nowMs, ms, timeZone);
  if (days === 0) return `today at ${clock}`;
  if (days === 1) return `tomorrow at ${clock}`;
  if (days === -1) return `yesterday at ${clock}`;
  const date = new Date(ms);
  if (days > 1 && days < 7) return `on ${dateFormat("en-GB", { timeZone, weekday: "long" }).format(date)} at ${clock}`;
  const sameYear = wallClock(ms, timeZone).year === wallClock(nowMs, timeZone).year;
  const day = dateFormat("en-GB", {
    timeZone,
    weekday: "short",
    day: "numeric",
    month: "short",
    ...(sameYear ? {} : { year: "numeric" }),
  })
    .format(date)
    .replace(",", "");
  return `on ${day} at ${clock}`;
}

/** "in 20 s", "in 5 min", "in 2 h 10 min", "in 3 days". */
export function inWords(deltaMs: number): string {
  if (deltaMs < 90_000) return `in ${Math.max(1, Math.round(deltaMs / 1000))} s`;
  const minutes = Math.max(1, Math.round(deltaMs / MINUTE_MS));
  if (minutes < 60) return `in ${minutes} min`;
  if (minutes < 48 * 60) {
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    return `in ${hours} h${rest ? ` ${rest} min` : ""}`;
  }
  return `in ${Math.round(minutes / (24 * 60))} days`;
}

/** Japanese: "今日 18:00", "12月3日 18:00". */
function localWhenJa(ms: number, nowMs: number, timeZone: string): string {
  const clock = dateFormat("ja-JP", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(ms));
  if (sameDay(wallClock(ms, timeZone), wallClock(nowMs, timeZone))) return `今日の${clock}`;
  const day = dateFormat("ja-JP", { timeZone, month: "long", day: "numeric" }).format(new Date(ms));
  return `${day}${clock}`;
}

/** The exact clock for the model: "Thursday 3 December 2026, 3:50 pm (2026-12-03T15:50)". */
export function clockLine(nowMs: number, timeZone: string): string {
  const date = new Date(nowMs);
  const day = dateFormat("en-GB", { timeZone, weekday: "long", day: "numeric", month: "long", year: "numeric" })
    .format(date)
    .replace(",", "");
  const wall = wallClock(nowMs, timeZone);
  const pad = (n: number) => String(n).padStart(2, "0");
  const iso = `${wall.year}-${pad(wall.month)}-${pad(wall.day)}T${pad(wall.hour)}:${pad(wall.minute)}`;
  return `Right now it's ${day}, ${clockWords(nowMs, timeZone)} on the owner's clock (${iso}, ${timeZone}). For set_reminder, give "at" in that same local form, YYYY-MM-DDTHH:MM, or in_minutes from now, or in_seconds for anything under a few minutes.`;
}

/** `[reminder #4] call mum — today at 6:00 pm` */
export function reminderContextLine(reminder: Pick<Reminder, "id" | "text" | "due_at">, nowMs: number, timeZone: string): string {
  return `[reminder #${reminder.id}] ${reminder.text} — ${localWhen(Date.parse(reminder.due_at), nowMs, timeZone)}`;
}

/** `[reminder #2 went off today at 5:30 pm] drink some water (they marked it done)` */
export function firedContextLine(reminder: Pick<Reminder, "id" | "text" | "due_at" | "fired_at" | "status">, nowMs: number, timeZone: string): string {
  const at = Date.parse(reminder.fired_at ?? reminder.due_at);
  const done = reminder.status === "done" ? " (they marked it done)" : "";
  return `[reminder #${reminder.id} went off ${localWhen(at, nowMs, timeZone)}] ${reminder.text}${done}`;
}

/**
 * The chat line a fired reminder becomes. Templated: no model call. A late
 * one says plainly when it was due, without putting it on the owner.
 */
export function reminderLine(args: { text: string; late: boolean; dueMs: number; nowMs: number; timeZone: string; locale: VoiceLocale }): string {
  const text = args.text.trim().replace(/[.。!！]+$/u, "");
  if (args.locale === "jp") {
    return args.late ? `${localWhenJa(args.dueMs, args.nowMs, args.timeZone)}の予定でした：${text}。` : `時間だよ：${text}。`;
  }
  if (!args.late) return `It's time: ${text}.`;
  const days = dayDistance(args.nowMs, args.dueMs, args.timeZone);
  const clock = clockWords(args.dueMs, args.timeZone);
  const when = days === 0 ? clock : days === -1 ? `${clock} yesterday` : localWhen(args.dueMs, args.nowMs, args.timeZone).replace(/^on (.*) at (.*)$/, "$2 on $1");
  return `This was due at ${when}: ${text}.`;
}

// ---- Reading the owner's words ----

/**
 * The owner asks for a reminder: "remind me to…", "set a reminder", "don't let
 * me forget", "nudge me at 6", "set an alarm/timer", リマインドして, 思い出させて,
 * 6時に教えて, 忘れないように. Not "remind me what we talked about" (recall),
 * "that reminds me of school", "I keep forgetting my keys" or "what reminders
 * do I have" (a question about the list).
 */
const ASKS_EN = [
  // Not recall: "remind me what…", "remind me, what's…", "remind me later what…", "remind me your name".
  /\bremind\s+(?:me|us)\b(?!\s*,?\s*(?:again\s+|later\s+|quickly\s+)?(?:what|what's|who|who's|whom|whose|where|which|why|how|whether|if|of|your|my\s+name)\b)(?!\s*,[^.!]*\?)/,
  /\b(?:set|add|make|create|schedule|put in|need|want)\s+(?:me\s+)?(?:a|another|one more|the)\s+reminder\b/,
  /\breminder\s+(?:to|for|at|in|on|tomorrow|tonight)\b/,
  /^\s*reminder\s*:/,
  /\b(?:don't|do not|dont)\s+let\s+me\s+forget\b/,
  /\bnudge\s+me\s+(?:at|in|on|tomorrow|tonight|when|before|after|later|to)\b/,
  /\bset\s+(?:me\s+)?(?:an?|the)\s+(?:alarm|timer)\b/,
  /\b(?:ping|poke)\s+me\s+(?:at|in)\s+\d/,
  /\bwake\s+me(?:\s+up)?\s+(?:at|in|by)\b/,
  /\balert\s+me\s+(?:at|in|when|before|tomorrow|tonight)\b/,
  /\btell\s+me\s+(?:at|in)\s+[^.?!]{1,20}?\bto\b/,
];
/** A real time in Japanese: 6時, 30分, 10分後, 2時間後, 18:30, 明日の朝7時. Bare 朝/夜/昼/後で are not times. */
const JP_TIME = String.raw`(?:[0-9０-９一二三四五六七八九十]+\s*(?:時(?!間(?!後))|分後?|時間後)|\d{1,2}[:：]\d{2})`;
const ASKS_JP = [
  /リマインド(?!ダー)/,
  /思い出させて/,
  new RegExp(`${JP_TIME}[^。！？?!]{0,12}(?:教えて|知らせて)`),
  /忘れないように/,
  /(?:アラーム|タイマー)[^。！？?!]{0,6}(?:セット|かけて|設定)/,
  /起こして/,
  new RegExp(`${JP_TIME}[^。！？?!]{0,12}声(?:を)?かけて`),
];

export function asksReminder(text: string): boolean {
  const lower = text.toLowerCase().replace(/[’‘]/g, "'");
  return ASKS_EN.some((pattern) => pattern.test(lower)) || ASKS_JP.some((pattern) => pattern.test(text));
}

/**
 * The owner asks to call one off: cancel, delete, remove, never mind, don't
 * remind me, no longer need, やめて, キャンセル, 消して, いらない. Not "my alarm
 * didn't go off" or "set a timer".
 */
export function asksCancel(text: string): boolean {
  const lower = text.toLowerCase().replace(/[’‘]/g, "'");
  return (
    /\b(?:cancel|delete|remove|scrap|call off|never\s?mind|nvm|(?:don't|do not|dont)\s+(?:remind|bother)|no longer need|(?:don't|do not|dont)\s+need\s+(?:it|that|the)|forget\s+(?:about\s+)?(?:it|that|the)\s+(?:reminder|alarm|timer|one))\b/.test(lower) ||
    /やめて|止めて|キャンセル|消して|いらない|取り消|削除/.test(text)
  );
}

const NUMBER_WORDS = "one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve";
/**
 * The owner talks about the time: "what time is it", "it's five thirty
 * already", "it's 6pm", "half past", 何時. Then she should know what went off.
 */
export function mentionsTime(text: string): boolean {
  const lower = text.toLowerCase().replace(/[’‘]/g, "'");
  return (
    /\bwhat time\b|\bthe time\b|\btime is it\b|\bo'clock\b|\bhalf past\b|\bquarter (?:past|to)\b/.test(lower) ||
    /\b\d{1,2}(?::\d{2})?\s*(?:am|pm|a\.m\.|p\.m\.)/.test(lower) ||
    /\b\d{1,2}:\d{2}\b/.test(lower) ||
    new RegExp(String.raw`\b(?:it's|its|it is)\s+(?:already\s+)?(?:${NUMBER_WORDS})(?:\s+(?:thirty|fifteen|forty(?:-|\s)five|o'clock))?\b`).test(lower) ||
    /何時|時間/.test(text)
  );
}

/**
 * The owner talks about reminders without asking for one: "what reminders do I
 * have", "cancel the 6pm one", "snooze that alarm", リマインダー.
 */
export function mentionsReminders(text: string): boolean {
  const lower = text.toLowerCase().replace(/[’‘]/g, "'");
  if (/\breminders?\b|\balarms?\b|\btimers?\b/.test(lower)) return true;
  if (/リマインダー|リマインド|アラーム|タイマー/.test(text)) return true;
  return /\b(?:cancel|delete|remove|scrap|drop|snooze|move|push back|reschedule|change)\b[^.?!]*\b(?:\d{1,2}(?::\d{2})?\s*(?:am|pm)|o'clock|\d{1,2}:\d{2})(?:\s*one)?\b/.test(lower);
}

// ---- Tools ----

const REMINDER_TOOL_NAMES = ["set_reminder", "cancel_reminder"] as const;
type ReminderToolName = (typeof REMINDER_TOOL_NAMES)[number];

/** Sent after MEMORY_TOOLS on every reply, in this fixed order: part of the cached prefix. */
export const REMINDER_TOOLS: readonly ToolDefinition[] = Object.freeze([
  {
    name: "set_reminder",
    description:
      "Only when the owner asks to be reminded (\"remind me to…\", \"don't let me forget\", \"set a timer\", リマインドして). The hub sends the reminder at that time; saying you'll remind them without this call does nothing. Give exactly one of at (their local time, from the clock line), in_minutes, or in_seconds (for anything under a few minutes: \"in fifteen seconds\" is in_seconds 15).",
    input_schema: {
      type: "object",
      properties: {
        text: { type: "string", description: 'What to remind them of, a short phrase in their words, e.g. "call mum".' },
        at: { type: "string", description: "Their local date and time, YYYY-MM-DDTHH:MM." },
        in_minutes: { type: "integer", description: "Minutes from now, for \"in 20 minutes\"." },
        in_seconds: { type: "integer", description: "Seconds from now, for \"in 15 seconds\" or \"in 90 seconds\" (at least 10)." },
      },
      required: ["text"],
      additionalProperties: false,
    },
  },
  {
    name: "cancel_reminder",
    description: "The owner wants a reminder cancelled. The id is the number in its [reminder #id] line.",
    input_schema: {
      type: "object",
      properties: { id: { type: "integer", description: "The id from its [reminder #id] line." } },
      required: ["id"],
      additionalProperties: false,
    },
  },
] satisfies ToolDefinition[]);

const NOTICE =
  "Reminders arrive while the hub is running and the page is open; if the Mac is asleep it comes when it wakes. Say this once if they haven't heard it.";
/** Most reminders one reply may set. */
const SET_CAP = 5;

function isReminderTool(name: string): name is ReminderToolName {
  return (REMINDER_TOOL_NAMES as readonly string[]).includes(name);
}

const reminderId = (value: unknown): number | null => {
  const n = typeof value === "string" ? Number(value.replace(/^#/, "")) : value;
  return typeof n === "number" && Number.isInteger(n) && n > 0 ? n : null;
};

/**
 * Applies one reply's reminder tool calls. Consent: a reminder is set only
 * when the owner's own message asked for one, and cancelled only when their
 * message asked to cancel and its [reminder #id] line was in front of her.
 */
export function createReminderToolbox(args: {
  db: Pick<Db, "reminders">;
  ownerText: string;
  agentId: string;
  threadId: string;
  /** Her reply's id (it's saved under this when it ends): kept on what she sets, so the chat can place it. */
  messageId?: string;
  /** Reminder ids this turn's context listed: the only ones she may cancel. */
  listedIds: Set<number>;
  timeZone?: string;
  /**
   * What text anyone could have written this turn read (a file, the screen), asked at save time (the
   * gateway's `outsideTextIn`), or null. Set, a reminder isn't set on her word: it's held for their yes.
   */
  outsideText?: () => string | null;
  /** Holds a reminder for the owner's yes (held-saves.ts); `apply` sets it and says what was set. */
  hold?: (summary: string, apply: () => string | null) => void;
  now?: () => Date;
}) {
  const { db, agentId, threadId, listedIds } = args;
  const timeZone = args.timeZone ?? ownerTimeZone();
  const now = args.now ?? (() => new Date());
  const asked = asksReminder(args.ownerText);
  const cancelAsked = asksCancel(args.ownerText);
  const effects = { set: [] as Reminder[], cancelled: [] as Reminder[] };
  let noticeGiven = false;
  let calls = 0;
  let duplicates = 0;
  let held = 0;

  function set(input: Record<string, unknown>): ToolOutcome {
    const refused = (why: string): ToolOutcome => ({ content: `Not set: ${why}.`, is_error: true, status: "refused" });
    const text = typeof input.text === "string" ? input.text.trim().replace(/\s+/g, " ").slice(0, TEXT_MAX) : "";
    if (!asked) return refused("they didn't ask for a reminder in their latest message");
    if (!text) return refused("give the reminder's text, a short phrase");
    if (effects.set.length >= SET_CAP) return refused("that's the most reminders you can set in one reply");
    const nowMs = now().getTime();
    const time = resolveReminderTime(input, nowMs, timeZone);
    if (!time.ok) return refused(time.reason);
    const dueAt = new Date(time.dueMs).toISOString();
    // Two companions answering together, or a repeated call: one reminder.
    const twin = db.reminders.pending().find((r) => r.due_at === dueAt && r.text.toLowerCase() === text.toLowerCase());
    if (twin) {
      duplicates += 1;
      return { content: `Already set: reminder #${twin.id}, ${localWhen(time.dueMs, nowMs, timeZone)}.`, status: "duplicate" };
    }
    let read: string | null = null;
    try {
      read = args.outsideText?.() ?? null;
    } catch {
      read = "outside text";
    }
    if (read) {
      const when = localWhen(time.dueMs, nowMs, timeZone);
      if (!args.hold) return refused(`this turn read ${read}, so nothing is set from it on your word; tell them what you'd set, and they can ask again`);
      args.hold(`a reminder “${text}” ${when}`, () => {
        const kept = db.reminders.add({ text, dueAt, threadId, agentId, messageId: args.messageId, now: now().toISOString() });
        return `set a reminder "${kept.text}"`;
      });
      held += 1;
      return {
        content: `Held for their yes: this turn read ${read}, so the reminder “${text}” (${when}) isn't set on your word. Say what you'd set and ask ("Want me to set that?"); it's set when they say yes.`,
        status: "pending",
      };
    }
    const reminder = db.reminders.add({ text, dueAt, threadId, agentId, messageId: args.messageId, now: new Date(nowMs).toISOString() });
    effects.set.push(reminder);
    const words = `Reminder #${reminder.id} set for ${localWhen(time.dueMs, nowMs, timeZone)} (${inWords(time.dueMs - nowMs)}).`;
    if (noticeGiven || db.reminders.noticeHeard()) return { content: words, status: "saved" };
    // Marked heard only once the reply carrying it has finished (markNoticeIfGiven).
    noticeGiven = true;
    return { content: `${words} ${NOTICE}`, status: "saved", tellOwner: true };
  }

  function cancel(id: number | null): ToolOutcome {
    const refused = (why: string): ToolOutcome => ({ content: `Not cancelled: ${why}.`, is_error: true, status: "refused" });
    if (!cancelAsked) return refused("they didn't ask to cancel anything in their latest message");
    if (id == null) return refused("the id must be a reminder number");
    if (!listedIds.has(id)) return refused("that isn't one of the [reminder #id] lines in front of you");
    if (effects.cancelled.some((r) => r.id === id)) return { content: "Already cancelled.", status: "duplicate" };
    const current = db.reminders.get(id);
    if (!current || (current.status !== "pending" && current.status !== "fired")) return refused("that reminder isn't waiting any more");
    const result = db.reminders.cancel(id, now().toISOString());
    if (!result.ok) return refused("that reminder can't be cancelled");
    effects.cancelled.push(result.reminder);
    return { content: "Reminder cancelled.", status: "cancelled" };
  }

  return {
    effects,
    asked,
    handles: isReminderTool,
    /** One reminder tool call, through the gates. Never throws. */
    apply(call: ToolCall): ToolOutcome {
      calls += 1;
      const input = (call.input && typeof call.input === "object" ? call.input : {}) as Record<string, unknown>;
      try {
        if (call.name === "set_reminder") return set(input);
        if (call.name === "cancel_reminder") return cancel(reminderId(input.id));
        return { content: `There is no tool called ${call.name}.`, is_error: true, status: "refused" };
      } catch (error) {
        return { content: `Not done: ${error instanceof Error ? error.message : String(error)}`, is_error: true, status: "refused" };
      }
    },
    calls: () => calls,
    /** The reply finished: if it carried the once-only notice, it has now been heard. */
    markNoticeIfGiven() {
      if (noticeGiven) db.reminders.markNoticeHeard();
    },
    /** Anything that landed: set, cancelled, or already set this turn. */
    landed: () => effects.set.length + effects.cancelled.length + duplicates + held,
  };
}

export type ReminderToolbox = ReturnType<typeof createReminderToolbox>;

// ---- Firing ----

/** The `reminder` event on /api/events. */
export type ReminderEvent = {
  id: number;
  text: string;
  dueAt: string;
  late: boolean;
  agentId: string;
  threadId: string;
  messageId: string;
  /** When it went off (this time: a snoozed one goes off again). */
  firedAt: string;
  line: string;
  /** Sent again on connect because the page hadn't seen it: never a reason to switch chats. */
  replay?: boolean;
  /**
   * Added per stream on /api/events: this app says it out loud (it's on the device the owner
   * used last, speaker.ts). False: show it, stay quiet. Missing (older hubs): say it as before.
   */
  speakHere?: boolean;
};

type SchedulerDb = Pick<
  Db,
  "reminders" | "getThread" | "listThreads" | "createThread" | "addMessage" | "touchThread" | "getMessage" | "inTransaction" | "listMessages"
> &
  Partial<Pick<Db, "settings">>;

/**
 * Who says a fired reminder: whoever said its chat line, else whoever was
 * recorded saying it, else the companion on stage in its chat, else Nef.
 * Never the setter as such: the stage doesn't switch companions mid-scene.
 */
function speakerFor(db: Pick<Db, "getMessage" | "getThread">, reminder: Reminder): string {
  const message = reminder.message_id ? db.getMessage(reminder.message_id) : undefined;
  const thread = reminder.thread_id ? db.getThread(reminder.thread_id) : undefined;
  const pick = [message?.agent_id, reminder.spoken_by, thread?.active_agent_id].find((id) => id && isAgentId(id));
  return pick ?? "nef";
}

/** The event for a reminder that has fired (or the re-send of one the page hasn't seen). */
/** Her words are written for at most this many reminders at once, and this many per tick; the rest get the template. */
export const COMPOSE_PARALLEL = 2;
export const COMPOSE_MAX_PER_TICK = 6;

export function reminderEvent(db: Pick<Db, "getMessage" | "getThread">, reminder: Reminder, timeZone = ownerTimeZone()): ReminderEvent {
  const message = reminder.message_id ? db.getMessage(reminder.message_id) : undefined;
  const firedMs = reminder.fired_at ? Date.parse(reminder.fired_at) : Date.now();
  return {
    id: reminder.id,
    text: reminder.text,
    dueAt: reminder.due_at,
    late: Boolean(reminder.late),
    agentId: speakerFor(db, reminder),
    threadId: reminder.thread_id ?? "",
    messageId: reminder.message_id ?? "",
    firedAt: reminder.fired_at ?? new Date(firedMs).toISOString(),
    line:
      message?.content ??
      reminderLine({ text: reminder.text, late: Boolean(reminder.late), dueMs: Date.parse(reminder.due_at), nowMs: firedMs, timeZone, locale: "en" }),
  };
}

/** The chat is at risk level right now (care.ts): fired reminders wait. */
function inRiskSession(db: Pick<Db, "listMessages">, threadId: string, now: Date): boolean {
  const messages = db.listMessages(threadId).map((message) => ({ role: message.role, text: message.content, at: message.created_at }));
  return atRiskNow(messages, now);
}

/** Her words for a reminder going off, or null for the templated line. Never throws. */
export type ComposeReminder = (args: {
  reminder: Reminder;
  agentId: string;
  late: boolean;
  nowMs: number;
  timeZone: string;
  locale: VoiceLocale;
  threadId: string | null;
}) => Promise<string | null>;

/** A line written ahead of firing, used only if the reminder still fires as planned (same speaker, same lateness). */
type ComposedLine = { line: string; agentId: string; late: boolean };

/**
 * Who will say a due reminder and whether it's late, as fireDueReminders
 * will decide it; null while its chat is in a risk session (it waits).
 */
export function firingPlan(
  db: Pick<SchedulerDb, "getThread" | "listThreads" | "listMessages">,
  reminder: Reminder,
  now: Date,
): { agentId: string; late: boolean; locale: VoiceLocale; threadId: string | null } | null {
  const target = (reminder.thread_id ? db.getThread(reminder.thread_id) : undefined) ?? db.listThreads()[0];
  if (target && inRiskSession(db, target.id, now)) return null;
  const late = now.getTime() - Date.parse(reminder.due_at) > LATE_MS;
  const agentId = target
    ? target.active_agent_id && isAgentId(target.active_agent_id)
      ? target.active_agent_id
      : "nef"
    : reminder.agent_id && isAgentId(reminder.agent_id)
      ? reminder.agent_id
      : "nef";
  return { agentId, late, locale: normalizeVoiceLocale(target?.voice_locale), threadId: target?.id ?? null };
}

/**
 * Fires every pending reminder whose time has come: marks it fired (late when
 * over LATE_MS overdue), puts a line from its companion in its chat (the
 * newest chat when that one is gone, a new one when there is none), and
 * returns the events to send. The line is her own words from `lines` when one
 * was written for this firing, else the template. Safe to call again: a fired
 * reminder is claimed once.
 */
export function fireDueReminders(args: { db: SchedulerDb; now: Date; timeZone?: string; lines?: Map<number, ComposedLine> }): ReminderEvent[] {
  const { db } = args;
  const timeZone = args.timeZone ?? ownerTimeZone();
  const nowMs = args.now.getTime();
  const nowIso = args.now.toISOString();
  const events: ReminderEvent[] = [];
  for (const reminder of db.reminders.due(nowIso)) {
    // A chat in a risk session isn't interrupted by "water the plants": it waits, pending, until it isn't.
    const target = (reminder.thread_id ? db.getThread(reminder.thread_id) : undefined) ?? db.listThreads()[0];
    if (target && inRiskSession(db, target.id, args.now)) continue;
    const dueMs = Date.parse(reminder.due_at);
    // Decided when it fires: a restored cancel under LATE_MS overdue still gets the on-time words.
    const late = nowMs - dueMs > LATE_MS;
    // Claim, line and delivery land together, so a crash can't leave a fired reminder with no line.
    const event = db.inTransaction((): ReminderEvent | null => {
      if (!db.reminders.claimFired(reminder.id, nowIso, late)) return null;
      const thread =
        (reminder.thread_id ? db.getThread(reminder.thread_id) : undefined) ??
        db.listThreads()[0] ??
        db.createThread(
          randomUUID(),
          "Reminders",
          nowIso,
          reminder.agent_id && isAgentId(reminder.agent_id) ? reminder.agent_id : "nef",
          newThreadLocale(db.settings?.resolve().replyLanguage.value ?? "auto"),
        );
      // Whoever is on stage in that chat says it, whoever set it.
      const agentId = thread.active_agent_id && isAgentId(thread.active_agent_id) ? thread.active_agent_id : "nef";
      const composed = args.lines?.get(reminder.id);
      const line =
        composed && composed.agentId === agentId && composed.late === late
          ? composed.line
          : reminderLine({ text: reminder.text, late, dueMs, nowMs, timeZone, locale: normalizeVoiceLocale(thread.voice_locale) });
      const message: Message = {
        id: randomUUID(),
        thread_id: thread.id,
        role: "assistant",
        content: line,
        emotion: "default",
        model: null,
        sentences: JSON.stringify([{ index: 0, emotion: "default", text: line, charStart: 0 }]),
        agent_id: agentId,
        created_at: nowIso,
      };
      db.addMessage(message);
      db.touchThread(thread.id, nowIso);
      db.reminders.setDelivery(reminder.id, thread.id, message.id, agentId);
      return { id: reminder.id, text: reminder.text, dueAt: reminder.due_at, late, agentId, threadId: thread.id, messageId: message.id, firedAt: nowIso, line };
    });
    if (event) events.push(event);
  }
  return events;
}

/**
 * Checks for due reminders every `intervalMs` (and once at start). Timers
 * pause while the Mac sleeps; the first tick after it wakes, or after the hub
 * restarts, fires everything overdue, marked late. Returns stop().
 */
export function startReminderScheduler(args: {
  db: SchedulerDb;
  now?: () => Date;
  emit: (event: "reminder", data: ReminderEvent) => void;
  intervalMs?: number;
  timeZone?: string;
  onError?: (error: unknown) => void;
  /** Her words for each reminder as it goes off; without it, the templated line. */
  compose?: ComposeReminder;
}): () => void {
  const now = args.now ?? (() => new Date());
  const emitAll = (events: ReminderEvent[]) => {
    for (const event of events) args.emit("reminder", event);
  };
  /** A tick still writing lines: the next one waits, so a reminder is never composed twice. */
  let running = false;
  const tick = () => {
    if (running) return;
    try {
      const at = now();
      const compose = args.compose;
      const due = compose ? args.db.reminders.due(at.toISOString()) : [];
      if (!compose || !due.length) {
        emitAll(fireDueReminders({ db: args.db, now: at, timeZone: args.timeZone }));
        return;
      }
      running = true;
      const zone = args.timeZone ?? ownerTimeZone();
      const lines = new Map<number, ComposedLine>();
      // After downtime many may be due at once: two calls at a time, and past the first few the template.
      const queue = due.slice(0, COMPOSE_MAX_PER_TICK);
      const worker = async () => {
        for (let reminder = queue.shift(); reminder; reminder = queue.shift()) {
          const plan = firingPlan(args.db, reminder, at);
          if (!plan) continue;
          const line = await compose({ reminder, ...plan, nowMs: at.getTime(), timeZone: zone }).catch(() => null);
          if (line) lines.set(reminder.id, { line, agentId: plan.agentId, late: plan.late });
        }
      };
      void Promise.all(Array.from({ length: COMPOSE_PARALLEL }, worker))
        .then(() => emitAll(fireDueReminders({ db: args.db, now: now(), timeZone: args.timeZone, lines })))
        .catch((error) => args.onError?.(error))
        .finally(() => {
          running = false;
        });
    } catch (error) {
      running = false;
      args.onError?.(error);
    }
  };
  tick();
  const timer = setInterval(tick, args.intervalMs ?? REMINDER_TICK_MS);
  timer.unref();
  return () => clearInterval(timer);
}

/** A reminder as the page sees it. */
export function reminderView(reminder: Reminder, nowMs: number, timeZone = ownerTimeZone()) {
  return {
    id: reminder.id,
    text: reminder.text,
    dueAt: reminder.due_at,
    dueLocal: localWhen(Date.parse(reminder.due_at), nowMs, timeZone),
    status: reminder.status,
    late: Boolean(reminder.late),
    agentId: reminder.agent_id,
    threadId: reminder.thread_id,
    firedAt: reminder.fired_at,
    seenAt: reminder.seen_at,
    cancelledAt: reminder.cancelled_at,
    createdAt: reminder.created_at,
    /** Her reply that set it; null when set from a panel or before 15 Dec. */
    messageId: reminder.set_message_id ?? null,
  };
}

/**
 * Her words say a reminder is set ("Set the 7:30pm reminder, then.", "Reminder's set.", 「リマインダーをセットしたよ」).
 * Per sentence: never a question ("Want me to set a reminder?") or a no ("I haven't set it"). 16 Dec, a real-model
 * run: "Set the 7:30pm reminder" with no call.
 */
export function claimsReminderSet(said: string): boolean {
  const sentences = said.replace(/[’‘]/g, "'").split(/(?<=[.!?。！？])\s*|\n+/);
  return sentences.some((sentence) => {
    const text = sentence.trim();
    if (!text || /[?？]$/.test(text)) return false;
    if (/リマインダー(?:を)?(?:セット|設定|登録)(?:した|しといた|しておいた|済み)|通知(?:を)?設定した/.test(text)) return true;
    if (/\b(?:haven't|hasn't|not|can't|cannot|couldn't|didn't|won't|unable|no\s+reminder)\b/i.test(text)) return false;
    // Advice to them ("Remember to set your alarm tonight"), not her claim.
    if (/^(?:remember|don't\s+forget|make\s+sure|be\s+sure|you\s+(?:should|could|might|can)|try\s+to|maybe)\b/i.test(text)) return false;
    return (
      /\breminder'?s\s+(?:set|in|on|added|done|scheduled)\b/i.test(text) ||
      /\b(?:reminders?|alarm|alert)\b.{0,40}?\b(?:set|added|scheduled|created)\b/i.test(text) ||
      /\b(?:set|added|scheduled|created)\b.{0,40}?\b(?:reminders?|alarm|alert)\b/i.test(text)
    );
  });
}

/** The hub's line when she said a reminder was set and none was (after one pass to make the call). */
export const REMINDER_NOT_SET = { en: "I haven't set that reminder yet.", ja: "まだリマインダーは設定してないよ。" } as const;
