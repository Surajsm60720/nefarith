/** Past chats: what the list shows and which chats "older than" would take. */

export type ChatSummary = {
  id: string;
  title: string;
  long_session: number;
  active_agent_id?: string;
  voice_locale?: string;
  /** The newest message, or when the chat was made if it has none. */
  last_active_at?: string;
  message_count?: number;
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
