/** Past chats: what the list shows and which chats "older than" would take. */

export type ChatSummary = {
  id: string;
  title: string;
  long_session: number;
  /** 1 for a roundtable ("Invite everyone"): all five present. */
  roundtable?: number;
  active_agent_id?: string;
  voice_locale?: string;
  /** The newest message, or when the chat was made if it has none. */
  last_active_at?: string;
  message_count?: number;
  /** The lock is on and this device is locked: a chat with private things in it, listed without its name. */
  locked?: boolean;
};

const DAY_MS = 86_400_000;

/** The "older than" choices: no messages in this long. */
export const PRUNE_CHOICES = [
  { days: 7, label: "a week" },
  { days: 30, label: "a month" },
  { days: 90, label: "3 months" },
] as const;

export const TITLE_MAX = 80;

export function chatsWord(n: number): string {
  return n === 1 ? "1 chat" : `${n} chats`;
}

function startOfDay(ms: number): number {
  const day = new Date(ms);
  day.setHours(0, 0, 0, 0);
  return day.getTime();
}

/** When a chat was last talked in, the way you'd say it: "Today", "3 days ago", "5 Nov". */
export function lastActiveLabel(iso: string | undefined, now = Date.now()): string {
  if (!iso) return "";
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return "";
  const days = Math.round((startOfDay(now) - startOfDay(at)) / DAY_MS);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 7) return `${days} days ago`;
  const sameYear = new Date(at).getFullYear() === new Date(now).getFullYear();
  return new Intl.DateTimeFormat(undefined, {
    day: "numeric",
    month: "short",
    ...(sameYear ? {} : { year: "numeric" }),
  }).format(at);
}

/** The ids the hub would delete for "older than `days`": nothing said since then. Matches the hub's rule. */
export function olderThan(chats: ChatSummary[], days: number, now = Date.now()): string[] {
  const cutoff = now - days * DAY_MS;
  return chats
    .filter((chat) => {
      const at = Date.parse(chat.last_active_at ?? "");
      return !Number.isNaN(at) && at < cutoff;
    })
    .map((chat) => chat.id);
}

/** Where focus goes after rows are removed: the next row that stays, else the one before. */
export function focusAfterRemoval(order: string[], removed: string[]): string | null {
  const gone = new Set(removed);
  const firstGone = order.findIndex((id) => gone.has(id));
  if (firstGone < 0) return null;
  for (let i = firstGone + 1; i < order.length; i += 1) if (!gone.has(order[i]!)) return order[i]!;
  for (let i = firstGone - 1; i >= 0; i -= 1) if (!gone.has(order[i]!)) return order[i]!;
  return null;
}

/** The owner's name for a chat, tidied the way the hub stores it; null when there's nothing left. */
export function cleanTitle(raw: string): string | null {
  const title = raw.replace(/\s+/g, " ").trim().slice(0, TITLE_MAX);
  return title ? title : null;
}

/** What the undo bar says. */
export function deletedText(titles: string[]): string {
  if (titles.length === 1) return `Deleted “${titles[0]}”.`;
  return `Deleted ${chatsWord(titles.length)}.`;
}

/** One delete that can still be undone: what went, and how long the hub keeps it. */
export type UndoBatch = { ids: string[]; titles: string[]; at: number; undoMs: number };

/** Undo is offered until a second before the hub purges, so it's never offered too late. */
export const UNDO_MARGIN_MS = 1000;

export function batchEnds(batch: UndoBatch): number {
  return batch.at + batch.undoMs - UNDO_MARGIN_MS;
}

/** Batches that can still be undone at `now`. */
export function liveBatches(batches: UndoBatch[], now = Date.now()): UndoBatch[] {
  return batches.filter((batch) => batchEnds(batch) > now);
}

/** The newest delete, and how many more chats Undo would bring back with it. */
export function undoText(batches: UndoBatch[]): string {
  const newest = batches.at(-1);
  if (!newest) return "";
  const more = batches.slice(0, -1).reduce((total, batch) => total + batch.ids.length, 0);
  const head = deletedText(newest.titles).replace(/\.$/, "");
  return more ? `${head} and ${more} more.` : `${head}.`;
}

/** Everything Undo would bring back, with names for the announcement. */
export function undoAll(batches: UndoBatch[]): { ids: string[]; titles: Map<string, string> } {
  const titles = new Map<string, string>();
  for (const batch of batches) batch.ids.forEach((id, i) => titles.set(id, batch.titles[i] ?? "Chat"));
  return { ids: [...titles.keys()], titles };
}

/** A deletion the hub is still holding, as GET /api/threads/deleted lists it. */
export type PendingDeletion = { id: string; title: string; deleted_at: string; purgeAt: string };

/**
 * Undo batches rebuilt from the hub (after a reload, or another tab): one per
 * delete (same deleted_at), each keeping the time it has left. Time is read
 * off the hub's clock (`hubNow`) and placed on this page's (`localNow`).
 */
export function batchesFromPending(
  pending: PendingDeletion[],
  hubNow: string,
  undoMs: number,
  localNow = Date.now(),
): UndoBatch[] {
  const groups = new Map<string, PendingDeletion[]>();
  for (const row of pending) groups.set(row.deleted_at, [...(groups.get(row.deleted_at) ?? []), row]);
  const offset = localNow - Date.parse(hubNow);
  return [...groups.entries()]
    .sort(([a], [b]) => Date.parse(a) - Date.parse(b))
    .map(([, rows]) => ({
      ids: rows.map((row) => row.id),
      titles: rows.map((row) => row.title),
      // Ends where the hub says, moved onto this page's clock.
      at: Date.parse(rows[0]!.purgeAt) + offset - undoMs,
      undoMs,
    }))
    .filter((batch) => batchEnds(batch) > localNow);
}
