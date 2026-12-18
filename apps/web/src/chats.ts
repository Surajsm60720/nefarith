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
  /** 1 once the owner named the chat. */
  title_set?: number;
  /** The newest message, shortened, and who said it (hub, for the list). */
  preview?: string | null;
  preview_role?: "user" | "assistant" | null;
  preview_agent_id?: string | null;
  /** Her moods through the chat's last replies, oldest first (null where a reply had none). */
  moods?: (string | null)[] | null;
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

/**
 * When a chat was last talked in, as the iPhone says it: "just now", "12 min ago", "5 h ago",
 * "yesterday", "3 days ago", then "5 Nov" (with the year when it isn't this one).
 */
export function lastActiveLabel(iso: string | undefined, now = Date.now()): string {
  if (!iso) return "";
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return "";
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  if (days === 1) return "yesterday";
  if (days < 7) return `${days} days ago`;
  const sameYear = new Date(at).getFullYear() === new Date(now).getFullYear();
  return new Intl.DateTimeFormat(undefined, {
    day: "numeric",
    month: "short",
    ...(sameYear ? {} : { year: "numeric" }),
  }).format(at);
}

/**
 * The time at the right of a row, as the iPhone's Chats shows it (apps/ios chatTimeline.ts
 * `chatTime`): "21:40" today, "Yesterday", the weekday this week, then "6 Dec".
 */
export function chatTime(iso: string | null | undefined, now = new Date()): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((day(now) - day(date)) / 86_400_000);
  if (days <= 0) return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
  if (days === 1) return "Yesterday";
  if (days < 7) return ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][date.getDay()]!;
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${date.getDate()} ${months[date.getMonth()]}`;
}

/**
 * A row's name: the chat's own name once you've given it one, else who it's with ("Capella",
 * "Roundtable"), as the iPhone's list shows it.
 */
export function chatName(chat: ChatSummary, nameOf: (agentId: string | null | undefined) => string): string {
  if (chat.title_set && chat.title.trim()) return chat.title;
  return chat.roundtable ? "Roundtable" : nameOf(chat.active_agent_id);
}

/** A row's second line: the newest message ("You: …", "Yuri: …" at a table), or that nothing's been said. */
export function chatPreview(chat: ChatSummary, nameOf: (agentId: string | null | undefined) => string): string {
  const preview = chat.preview?.replace(/\s+/g, " ").trim();
  if (!preview) return chat.message_count ? chat.title : "Nothing said yet";
  if (chat.preview_role === "user") return `You: ${preview}`;
  if (chat.roundtable && chat.preview_agent_id) return `${nameOf(chat.preview_agent_id)}: ${preview}`;
  return preview;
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
