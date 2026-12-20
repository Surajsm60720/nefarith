/**
 * Reminders on the page: the list behind the Reminders panel, what happens
 * when one goes off (/api/events: she says it, with Done and Snooze under her
 * line), the chips under a reply that set or cancelled one, and the error
 * words for each hub reason. Pure logic; the panel, the Script and App wire it
 * to React.
 */

export type ReminderStatus = "pending" | "fired" | "done" | "cancelled";

/** A reminder as GET /api/reminders lists it. */
export type Reminder = {
  id: number;
  text: string;
  dueAt: string;
  /** The hub's words for when: "today at 6:00 pm", "on Friday at 9:00 am". */
  dueLocal: string;
  status: ReminderStatus;
  late: boolean;
  /** Who set it; null when the owner added it here. */
  agentId: string | null;
  threadId: string | null;
  firedAt: string | null;
  seenAt: string | null;
  cancelledAt: string | null;
};

/** A cancel the hub can still undo. */
type CancelledReminder = Reminder & { restoreBefore: string };

export type ReminderLists = {
  pending: Reminder[];
  recent: Reminder[];
  cancelled: CancelledReminder[];
  /** The hub's clock when it answered, to place Undo deadlines on this page's clock. */
  hubNow: string | null;
};

/** The `reminder` event on /api/events: one went off (or one not yet seen, re-sent on connect). */
export type ReminderEvent = {
  id: number;
  text: string;
  dueAt: string;
  late: boolean;
  agentId: string;
  /** "" when it had no chat to land in. */
  threadId: string;
  messageId: string;
  /** Her line in the chat: "It's time: call mum." */
  line: string;
  /** When it went off; "" from an older hub. */
  firedAt: string;
  /** The hub sent it again on connect (a reload, a reconnect): never switches chats. */
  replay: boolean;
  /**
   * This page's machine says it out loud: it's where the owner talked or typed last (the hub's
   * `speakHere`). False: another device (the iPhone) says it, so this one only shows it.
   */
  speakHere: boolean;
};

const MINUTE = 60_000;

// ---------- Reading what the hub sends ----------

const str = (value: unknown) => (typeof value === "string" ? value : null);

function readReminder(raw: unknown): Reminder | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== "number" || typeof r.text !== "string" || typeof r.dueAt !== "string") return null;
  const status = r.status === "fired" || r.status === "done" || r.status === "cancelled" ? r.status : "pending";
  return {
    id: r.id,
    text: r.text,
    dueAt: r.dueAt,
    dueLocal: str(r.dueLocal) ?? "",
    status,
    late: r.late === true,
    agentId: str(r.agentId),
    threadId: str(r.threadId),
    firedAt: str(r.firedAt),
    seenAt: str(r.seenAt),
    cancelledAt: str(r.cancelledAt),
  };
}

const readAll = (raw: unknown): Reminder[] =>
  Array.isArray(raw) ? raw.map(readReminder).filter((r): r is Reminder => r !== null) : [];

/** GET /api/reminders, tolerant of an older hub without `cancelled`. */
export function readLists(raw: unknown): ReminderLists {
  const body = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const cancelled = (Array.isArray(body.cancelled) ? body.cancelled : [])
    .map((item) => {
      const reminder = readReminder(item);
      const before = str((item as Record<string, unknown> | null)?.restoreBefore);
      return reminder && before ? { ...reminder, restoreBefore: before } : null;
    })
    .filter((r): r is CancelledReminder => r !== null);
  return { pending: readAll(body.pending), recent: readAll(body.recent), cancelled, hubNow: str(body.now) };
}

/** The data of a `reminder` event, or null if it isn't one. */
export function parseReminderEvent(data: unknown): ReminderEvent | null {
  let raw = data;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw) as unknown;
    } catch {
      return null;
    }
  }
  if (!raw || typeof raw !== "object") return null;
  const e = raw as Record<string, unknown>;
  if (typeof e.id !== "number" || typeof e.text !== "string" || typeof e.dueAt !== "string") return null;
  return {
    id: e.id,
    text: e.text,
    dueAt: e.dueAt,
    late: e.late === true,
    agentId: str(e.agentId) || "nef",
    threadId: str(e.threadId) ?? "",
    messageId: str(e.messageId) ?? "",
    line: str(e.line) || e.text,
    firedAt: str(e.firedAt) ?? "",
    replay: e.replay === true,
    // An older hub doesn't say: every app speaks, as before.
    speakHere: e.speakHere !== false,
  };
}

/** Which device plays her voice (the hub's `speaker` event): this one, or another by name. */
/** `seq` goes up with every claim: an event older than this page's own claim is stale. */
export type SpeakerEvent = { here: boolean; name: string; kind: "mac" | "ios" | "web"; seq: number };

export function parseSpeakerEvent(data: unknown): SpeakerEvent | null {
  let raw = data;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw) as unknown;
    } catch {
      return null;
    }
  }
  if (!raw || typeof raw !== "object") return null;
  const e = raw as { here?: unknown; seq?: unknown; speaker?: { name?: unknown; kind?: unknown } };
  if (typeof e.here !== "boolean") return null;
  const kind = e.speaker?.kind === "ios" || e.speaker?.kind === "web" ? e.speaker.kind : "mac";
  const seq = typeof e.seq === "number" && Number.isFinite(e.seq) ? e.seq : 0;
  return { here: e.here, name: typeof e.speaker?.name === "string" ? e.speaker.name : "", kind, seq };
}

// ---------- Words ----------

function clock(date: Date): string {
  return date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true }).replace(/\s+/g, " ").toLowerCase();
}

function dayGap(from: Date, to: Date): number {
  const a = Date.UTC(from.getFullYear(), from.getMonth(), from.getDate());
  const b = Date.UTC(to.getFullYear(), to.getMonth(), to.getDate());
  return Math.round((b - a) / 86_400_000);
}

/**
 * When, in words, on this page's clock (the hub runs on the same Mac): "today
 * at 6:00 pm", "yesterday at 9:00 am", "on Friday at …", "on Fri 11 Dec at …".
 * Matches the hub's dueLocal, for times the hub didn't word (events).
 */
export function whenWords(iso: string, now = Date.now()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const today = new Date(now);
  const days = dayGap(today, date);
  const at = clock(date);
  if (days === 0) return `today at ${at}`;
  if (days === 1) return `tomorrow at ${at}`;
  if (days === -1) return `yesterday at ${at}`;
  if (days > 1 && days < 7) return `on ${date.toLocaleDateString("en-GB", { weekday: "long" })} at ${at}`;
  const day = date
    .toLocaleDateString("en-GB", {
      weekday: "short",
      day: "numeric",
      month: "short",
      ...(date.getFullYear() === today.getFullYear() ? {} : { year: "numeric" }),
    })
    .replace(",", "");
  return `on ${day} at ${at}`;
}

/** "today at 6:00 pm" → "today 6:00 pm"; "on Friday at 9:00 am" → "Friday 9:00 am". For chips. */
export function shortWhen(words: string): string {
  return words.replace(/^on /, "").replace(/ at /, " ");
}

/** How far off: "in 5 min", "in 2 h 10 min", "in 3 days"; "now" inside a minute. */
export function untilWords(iso: string, now = Date.now()): string {
  const delta = Date.parse(iso) - now;
  if (!Number.isFinite(delta)) return "";
  if (delta < 30_000) return "now";
  const minutes = Math.round(delta / MINUTE);
  if (minutes < 60) return `in ${minutes} min`;
  if (minutes < 48 * 60) {
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    return `in ${hours} h${rest ? ` ${rest} min` : ""}`;
  }
  return `in ${Math.round(minutes / (24 * 60))} days`;
}

/** First letter up: reminder text is stored as said ("call mum"). */
export function sentenceCase(text: string): string {
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}

/** Who set it, from the owner's side. */
export function setBy(reminder: Pick<Reminder, "agentId">, nameFor: (agentId: string) => string): string {
  return reminder.agentId ? `${nameFor(reminder.agentId)} set this` : "You set this";
}

/** The tag on a recent one: done, went off late (missed while away), or went off and not marked done. */
export function recentTag(reminder: Pick<Reminder, "status" | "late">): { label: string; tone: "done" | "late" | "missed" } {
  if (reminder.status === "done") return { label: "Done", tone: "done" };
  if (reminder.late) return { label: "Went off late", tone: "late" };
  return { label: "Went off, not marked done", tone: "missed" };
}

/** The value a datetime-local input wants, on this page's clock: "2026-12-03T18:00". */
export function toLocalInput(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** A sensible first pick for a new reminder: the next whole hour at least 15 minutes out. */
export function suggestedTime(now = Date.now()): string {
  const date = new Date(now + 15 * MINUTE);
  date.setMinutes(0, 0, 0);
  date.setHours(date.getHours() + 1);
  return toLocalInput(date);
}

// ---------- Errors ----------

type ReminderReason =
  | "invalid"
  | "past"
  | "too-far"
  | "ambiguous"
  | "nonexistent"
  | "missing"
  | "both"
  | "not-found"
  | "not-pending"
  | "not-cancelled"
  | "expired"
  | "cancelled";

const REASON_COPY: Record<ReminderReason, string> = {
  invalid: "Pick a date and time.",
  missing: "Pick a date and time.",
  both: "Pick a date and time.",
  past: "That time has passed. Pick a later one.",
  "too-far": "That's more than a year away. Pick a time within a year.",
  ambiguous: "That time happens twice when the clocks go back. Pick another time.",
  nonexistent: "That time is skipped when the clocks go forward. Pick another time.",
  "not-found": "That reminder is gone.",
  "not-pending": "It went off before you saved. Pick a new time to bring it back.",
  "not-cancelled": "That reminder is already back.",
  expired: "Too late to bring that one back.",
  cancelled: "That reminder was deleted.",
};

/** An error from the hub: its status, reason code and wording. */
export class ReminderError extends Error {
  constructor(
    readonly status: number,
    readonly reason: string | null,
    message: string,
  ) {
    super(message);
  }
}

/**
 * The hub's refusal in the owner's words. A bad-text "invalid" (empty or too
 * long) is told apart from a bad time by the hub's wording.
 */
export function reminderErrorText(error: unknown): string {
  const status = error instanceof ReminderError ? error.status : 0;
  const reason = error instanceof ReminderError ? error.reason : null;
  const message = error instanceof Error ? error.message : "";
  if (status === 0 || status >= 500) return "Couldn't reach Nefarith. Try again.";
  if (reason === "invalid" && /\btext\b/i.test(message)) {
    return /at most/i.test(message) ? "That's too long. Keep it under 200 characters." : "Write what to remind you about.";
  }
  if (reason && reason in REASON_COPY) return REASON_COPY[reason as ReminderReason];
  return message || "That didn't work. Try again.";
}

/** Checked before sending, so the obvious misses don't need the hub. */
export function draftProblem(text: string, at: string, now = Date.now()): string | null {
  if (!text.trim()) return "Write what to remind you about.";
  if (!at) return "Pick a date and time.";
  const when = new Date(at).getTime();
  if (Number.isFinite(when) && when <= now) return REASON_COPY.past;
  return null;
}

// ---------- Undo for a delete ----------

/** A delete that can still be undone, on this page's clock. */
export type ReminderUndo = { id: number; text: string; endsAt: number };

/** Undo stops being offered a second before the hub's deadline. */
export const UNDO_MARGIN_MS = 1000;

/** Undo entries from the hub's list (after a reload, or another tab), moved onto this page's clock. */
export function undosFromLists(lists: Pick<ReminderLists, "cancelled" | "hubNow">, localNow = Date.now()): ReminderUndo[] {
  const offset = lists.hubNow ? localNow - Date.parse(lists.hubNow) : 0;
  return lists.cancelled
    .map((r) => ({ id: r.id, text: r.text, endsAt: Date.parse(r.restoreBefore) + (Number.isFinite(offset) ? offset : 0) - UNDO_MARGIN_MS }))
    .filter((undo) => undo.endsAt > localNow)
    .sort((a, b) => a.endsAt - b.endsAt);
}

export function liveUndos(undos: ReminderUndo[], now = Date.now()): ReminderUndo[] {
  return undos.filter((undo) => undo.endsAt > now);
}

/** The bar's words for the newest delete, and how many more are waiting. */
export function undoWords(undos: ReminderUndo[]): string {
  const newest = undos.at(-1);
  if (!newest) return "";
  const more = undos.length - 1;
  return `Deleted “${newest.text}”${more ? ` and ${more} more` : ""}.`;
}

// ---------- A reminder going off ----------

/*
 * A reminder that goes off is her reply, on the stage and in its chat, said
 * in her voice (owner, 3 Dec: "instead of the toast … the companion told it
 * out loud"). Under it sit two quiet actions, Done and Snooze 10 min.
 */

/**
 * One going-off of a reminder. A snoozed reminder goes off again with the
 * same id but a new chat line, so the line is part of the key.
 */
export function nudgeKey(event: Pick<ReminderEvent, "id" | "messageId">): string {
  return `${event.id}:${event.messageId}`;
}

/** "at 11:59 am" today, else "yesterday at 9:00 am", "on Friday at …". */
function dueWhen(iso: string, now: number): string {
  return whenWords(iso, now).replace(/^today /, "");
}

/** What screen readers hear when one goes off. */
export function nudgeAnnouncement(event: ReminderEvent, nameFor: (agentId: string) => string, now = Date.now()): string {
  return event.late
    ? `${nameFor(event.agentId)}: ${event.line} Reminder due ${dueWhen(event.dueAt, now)}, went off late.`
    : `${nameFor(event.agentId)}: ${event.line}`;
}

/**
 * What happens when one goes off:
 * - in the open chat, it's reloaded so her line is the last one ("open"),
 *   never mid-turn ("none": the turn's own reload brings it in);
 * - in another chat, that chat opens ("switch") only when the page is idle
 *   (nothing typed, the mic shut, nothing speaking, no turn running) and it
 *   wasn't sent again on reconnect. Otherwise she says it on the stage that's
 *   showing and its chat is marked in the list ("stay").
 * Spoken whenever voice is on.
 */
export function nudgePlan(
  event: ReminderEvent,
  page: { openThreadId: string | null; turnBusy: boolean; voiceOn: boolean; idle: boolean },
): { chat: "open" | "switch" | "stay" | "none"; speak: boolean } {
  const speak = page.voiceOn && Boolean(event.messageId && event.threadId);
  if (!event.threadId) return { chat: "none", speak };
  if (event.threadId === page.openThreadId) return { chat: page.turnBusy ? "none" : "open", speak };
  return { chat: page.idle && !page.turnBusy && !event.replay ? "switch" : "stay", speak };
}

/** The page has nothing going on a chat switch would cut into. */
export function pageIdle(page: { draft: string; micPhase: string; speechBusy: boolean; turnBusy: boolean }): boolean {
  return !page.draft.trim() && page.micPhase !== "listening" && page.micPhase !== "opening" && !page.speechBusy && !page.turnBusy;
}

/** A line waiting for a tap to be heard goes stale: handled already, or said more than this long ago. */
export const SAY_LATER_MS = 5 * 60_000;

/**
 * Still worth saying when the owner first taps: its Done/Snooze are still up
 * and it went off lately (`heardAt`, when the page got it, stands in for an
 * older hub that doesn't say when it went off).
 */
export function stillWorthSaying(event: Pick<ReminderEvent, "messageId" | "firedAt">, chips: ReminderChip[], heardAt: number, now: number): boolean {
  if (!chips.some((chip) => chip.kind === "fired" && chip.afterId === event.messageId)) return false;
  const fired = Date.parse(event.firedAt);
  return now - (Number.isFinite(fired) ? fired : heardAt) <= SAY_LATER_MS;
}

/** At most this many reminders sent again on connect are said, one after another. */
export const REPLAY_SAY_MAX = 3;

/**
 * Of the reminders sent again on connect (missed while the page was shut),
 * the ones worth saying now: each that went off within SAY_LATER_MS, the
 * latest REPLAY_SAY_MAX of them, in the order they went off. The rest are
 * shown only (her line and its Done/Snooze), so a page opened after a burst
 * doesn't ask for a voice render per reminder. Returns their indices.
 */
export function replayToSay(events: Pick<ReminderEvent, "firedAt">[], now: number): number[] {
  const recent = events
    .map((event, index) => {
      const fired = Date.parse(event.firedAt);
      // An older hub doesn't say when it went off: arriving now stands in.
      return { index, at: Number.isFinite(fired) ? fired : now };
    })
    .filter((entry) => now - entry.at <= SAY_LATER_MS);
  recent.sort((x, y) => x.at - y.at || x.index - y.index);
  return recent.slice(-REPLAY_SAY_MAX).map((entry) => entry.index);
}

/** How long replays are gathered before picking the one to say (they arrive together on connect). */
export const REPLAY_GATHER_MS = 400;

/**
 * Gathers replayed reminders that arrive together and passes on only the ones
 * to say now (see replayToSay).
 */
export function createReplayGate<E extends Pick<ReminderEvent, "firedAt">>(
  say: (event: E) => void,
  opts: { gatherMs?: number; now?: () => number } = {},
): { add: (event: E) => void; stop: () => void } {
  const now = opts.now ?? Date.now;
  let batch: E[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    timer = undefined;
    const events = batch;
    batch = [];
    // Each waits its turn in the speech queue, so they're said one after another.
    for (const index of replayToSay(events, now())) say(events[index]!);
  };
  return {
    add(event) {
      batch.push(event);
      timer ??= setTimeout(flush, opts.gatherMs ?? REPLAY_GATHER_MS);
    },
    stop() {
      clearTimeout(timer);
      timer = undefined;
      batch = [];
    },
  };
}

/** The Done / Snooze 10 min actions under the line a reminder went off as. */
function firedChip(event: ReminderEvent): ReminderChip {
  return {
    key: `fired-${nudgeKey(event)}`,
    kind: "fired",
    afterId: event.messageId,
    reminderId: event.id,
    text: event.text,
    dueLocal: "",
  };
}

/** Add or update the actions for a going-off; the same reminder going off again replaces its older actions. */
export function addFiredChip(chips: ReminderChip[], event: ReminderEvent): ReminderChip[] {
  const chip = firedChip(event);
  if (chips.some((current) => current.key === chip.key)) return chips;
  return [...chips.filter((current) => !(current.kind === "fired" && current.reminderId === event.id)), chip];
}

/** Without the actions for this reminder (handled: done, snoozed, or gone). */
export function withoutFired(chips: ReminderChip[], reminderId: number): ReminderChip[] {
  return chips.filter((chip) => !(chip.kind === "fired" && chip.reminderId === reminderId));
}

export function patchFired(chips: ReminderChip[], reminderId: number, patch: Pick<ReminderChip, "busy" | "error">): ReminderChip[] {
  return chips.map((chip) => (chip.kind === "fired" && chip.reminderId === reminderId ? { ...chip, ...patch } : chip));
}

/** How long a going-off must be on screen, with the tab in view, before it counts as seen. */
const SEEN_AFTER_MS = 4000;

/**
 * When to tell the hub a nudge was seen: when the owner acts on it, or once
 * it has been on screen for SEEN_AFTER_MS while the tab is visible. Until
 * then the hub re-sends it on the next connect, so one that arrives in a
 * background tab, or just before a reload, comes back.
 */
export function createSeenTracker(deps: { post: (id: number) => void; afterMs?: number }) {
  const afterMs = deps.afterMs ?? SEEN_AFTER_MS;
  const shownFor = new Map<number, number>();
  const posted = new Set<number>();
  const post = (id: number) => {
    if (posted.has(id)) return;
    posted.add(id);
    shownFor.delete(id);
    deps.post(id);
  };
  return {
    /** `elapsedMs` passed with these nudges on screen; it only counts while the tab is visible. */
    tick(ids: number[], visible: boolean, elapsedMs: number) {
      for (const id of [...shownFor.keys()]) if (!ids.includes(id)) shownFor.delete(id);
      if (!visible) return;
      for (const id of ids) {
        if (posted.has(id)) continue;
        const total = (shownFor.get(id) ?? 0) + elapsedMs;
        if (total >= afterMs) post(id);
        else shownFor.set(id, total);
      }
    },
    /** The owner acted on it (Done, Snooze, Dismiss). */
    acted: post,
    /** It went off again (after a snooze): it needs seeing again. */
    reset(id: number) {
      posted.delete(id);
      shownFor.delete(id);
    },
  };
}

// ---------- Chips under a reply ----------

export type ReminderChip = {
  key: string;
  /** set / cancelled: a reply did that. fired: the line it went off as, with Done and Snooze. */
  kind: "set" | "cancelled" | "fired";
  /** The line the chip sits under. */
  afterId: string;
  reminderId: number;
  text: string;
  dueLocal: string;
  /** Fired: Done or Snooze on its way. */
  busy?: boolean;
  /** Fired: why Done or Snooze didn't go through. */
  error?: string;
};

/** Chips from a turn's `done` event: what it set and what it cancelled. */
export function chipsFrom(payload: unknown, afterId: string | null | undefined): ReminderChip[] {
  if (!afterId || !payload || typeof payload !== "object") return [];
  const reminders = (payload as { reminders?: { set?: unknown; cancelled?: unknown } }).reminders;
  if (!reminders || typeof reminders !== "object") return [];
  const make = (kind: ReminderChip["kind"]) => (r: Reminder): ReminderChip => ({
    key: `${kind}-${r.id}-${afterId}`,
    kind,
    afterId,
    reminderId: r.id,
    text: r.text,
    dueLocal: r.dueLocal || whenWords(r.dueAt),
  });
  return [...readAll(reminders.set).map(make("set")), ...readAll(reminders.cancelled).map(make("cancelled"))];
}

/** Add chips, one per kind and reminder under each line. */
export function mergeChips(current: ReminderChip[], incoming: ReminderChip[]): ReminderChip[] {
  const seen = new Set(current.map((chip) => chip.key));
  return [...current, ...incoming.filter((chip) => !seen.has(chip.key))];
}

/** "Reminder set · today 6:00 pm" / "Reminder cancelled · call mum" / "Reminder · drink water". */
export function chipText(chip: ReminderChip): string {
  if (chip.kind === "fired") return `Reminder · ${chip.text}`;
  return chip.kind === "set" ? `Reminder set · ${shortWhen(chip.dueLocal)}` : `Reminder cancelled · ${chip.text}`;
}

/** The chip's full name for screen readers. */
export function chipLabel(chip: ReminderChip): string {
  if (chip.kind === "fired") return `Reminder: ${chip.text}`;
  return chip.kind === "set"
    ? `Reminder set: ${chip.text}, ${chip.dueLocal}. Open Reminders.`
    : `Reminder cancelled: ${chip.text}. Open Reminders.`;
}

// ---------- The push channel ----------

/** What createEventChannel needs from EventSource; a fake stands in for tests. */
export type EventSourceLike = {
  readyState: number;
  onopen: ((event: unknown) => void) | null;
  onerror: ((event: unknown) => void) | null;
  addEventListener(type: string, listener: (event: { data: string }) => void): void;
  close(): void;
};

/** Wait before reconnect attempt `attempt` (0-based): 1 s doubling to 30 s, with a little jitter. */
export function backoffMs(attempt: number, random = Math.random): number {
  const base = Math.min(30_000, 1000 * 2 ** Math.min(attempt, 5));
  return Math.round(base * (0.8 + random() * 0.4));
}

/**
 * One EventSource to `url` for the page's lifetime. On an error it closes
 * and reconnects after a growing wait (reset once a connection opens), and
 * at once when the browser comes back online or the tab is shown again.
 */
export function createEventChannel(deps: {
  url: string;
  open: (url: string) => EventSourceLike;
  onReminder: (event: ReminderEvent) => void;
  /** A shared setting changed on some surface (`settings` event, raw JSON). */
  onSettings?: (data: string) => void;
  /** A note was added, changed or deleted on some surface (`notes` event, raw JSON). */
  onNotes?: (data: string) => void;
  /** A connector, or the master switch, changed on some surface (`connectors` event, raw JSON). */
  onConnectors?: (data: string) => void;
  /** What the owner calls someone changed on some surface, or by asking her (`names` event, raw JSON). */
  onNames?: (data: string) => void;
  /** Which device plays her voice now (`speaker` event): on connect and whenever another is used. */
  onSpeaker?: (event: SpeakerEvent) => void;
  /** Camera mode on or off (`camera_mode` event, raw JSON): on connect and whenever it changes (cameraMode.ts). */
  onCameraMode?: (data: string) => void;
  /** Her local voice stopped answering or came back (`voice_status` event, raw JSON): on connect and on each change (voiceStatus.ts). */
  onVoiceStatus?: (data: string) => void;
  onState?: (state: "open" | "waiting") => void;
  setTimer?: (run: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
  random?: () => number;
}) {
  const setTimer = deps.setTimer ?? ((run, ms) => setTimeout(run, ms));
  const clearTimer = deps.clearTimer ?? ((timer) => clearTimeout(timer as ReturnType<typeof setTimeout>));
  let source: EventSourceLike | null = null;
  let timer: unknown = null;
  let attempt = 0;
  let stopped = false;

  function connect() {
    timer = null;
    if (stopped) return;
    const es = deps.open(deps.url);
    source = es;
    es.onopen = () => {
      if (source !== es) return;
      attempt = 0;
      deps.onState?.("open");
    };
    es.onerror = () => {
      if (source !== es) return;
      // Our own backoff, not the browser's fixed retry, and never two sources at once.
      es.close();
      source = null;
      deps.onState?.("waiting");
      schedule();
    };
    es.addEventListener("reminder", (message) => {
      if (source !== es) return;
      const event = parseReminderEvent(message.data);
      if (event) deps.onReminder(event);
    });
    es.addEventListener("settings", (message) => {
      if (source !== es) return;
      deps.onSettings?.(message.data);
    });
    es.addEventListener("notes", (message) => {
      if (source !== es) return;
      deps.onNotes?.(message.data);
    });
    es.addEventListener("connectors", (message) => {
      if (source !== es) return;
      deps.onConnectors?.(message.data);
    });
    es.addEventListener("names", (message) => {
      if (source !== es) return;
      deps.onNames?.(message.data);
    });
    es.addEventListener("camera_mode", (message) => {
      if (source !== es) return;
      deps.onCameraMode?.(message.data);
    });
    es.addEventListener("voice_status", (message) => {
      if (source !== es) return;
      deps.onVoiceStatus?.(message.data);
    });
    es.addEventListener("speaker", (message) => {
      if (source !== es) return;
      const event = parseSpeakerEvent(message.data);
      if (event) deps.onSpeaker?.(event);
    });
  }

  function schedule() {
    if (stopped || timer !== null) return;
    timer = setTimer(connect, backoffMs(attempt++, deps.random));
  }

  connect();
  return {
    /** Back now (online again, tab shown): skip the rest of the wait. */
    retryNow() {
      if (stopped || source) return;
      if (timer !== null) clearTimer(timer);
      timer = null;
      connect();
    },
    stop() {
      stopped = true;
      if (timer !== null) clearTimer(timer);
      timer = null;
      source?.close();
      source = null;
    },
    /** For tests: whether a source is open or opening. */
    connected: () => source !== null,
  };
}

// ---------- Speaking nudges in turn ----------

/**
 * Lines spoken one after another, each waiting until nothing else is
 * speaking (a reply, a replay, a turn on its way), so a nudge never cuts in.
 * clear() drops what hasn't started, as stopping speech does for replies.
 */
export function createSpeechLine(deps: {
  /** Something else is speaking or about to. */
  busy: () => boolean;
  sleep?: (ms: number) => Promise<void>;
  /** How often to look again while busy. */
  pollMs?: number;
  /** Give up on a line that waited this long; the nudge is still on screen. */
  maxWaitMs?: number;
  now?: () => number;
}) {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const now = deps.now ?? Date.now;
  const pollMs = deps.pollMs ?? 250;
  const maxWaitMs = deps.maxWaitMs ?? 120_000;
  let tail: Promise<void> = Promise.resolve();
  let generation = 0;
  let waiting = 0;

  /** Queue `speak`; resolves to whether it ran. */
  function add(speak: () => Promise<void>): Promise<boolean> {
    const mine = generation;
    waiting += 1;
    const run = tail.then(async () => {
      try {
        const started = now();
        while (mine === generation && deps.busy()) {
          if (now() - started > maxWaitMs) return false;
          await sleep(pollMs);
        }
        if (mine !== generation) return false;
        await speak();
        return true;
      } finally {
        waiting -= 1;
      }
    });
    tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  return {
    add,
    clear() {
      generation += 1;
    },
    /** Lines queued or speaking. */
    size: () => waiting,
  };
}
