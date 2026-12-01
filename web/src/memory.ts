/** The house memory, as the panel and the chat see it. Pure, so it can be tested. */

export type MemoryKind = "preference" | "fact" | "task" | "development";
export type MemoryStatus = "active" | "proposed" | "completed" | "archived";

export type Memory = {
  id: number;
  content: string;
  kind: MemoryKind;
  status: MemoryStatus;
  key: string | null;
  agent_id: string | null;
  thread_id: string | null;
  created_at: string;
  updated_at: string;
};

export type MemoryFilter = "all" | "preference" | "task" | "development" | "proposed";

export const MEMORY_FILTERS: { value: MemoryFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "preference", label: "Preferences" },
  { value: "task", label: "Tasks" },
  { value: "development", label: "Developments" },
  { value: "proposed", label: "Needs OK" },
];

export const MEMORY_KINDS: { value: MemoryKind; label: string }[] = [
  { value: "preference", label: "Preference" },
  { value: "fact", label: "Fact" },
  { value: "task", label: "Task" },
  { value: "development", label: "Development" },
];

const KINDS = new Set<string>(MEMORY_KINDS.map((kind) => kind.value));
const STATUSES = new Set<string>(["active", "proposed", "completed", "archived"]);

/** Fill in fields an older hub leaves out, so the panel never trips on a missing kind. */
export function normalizeMemory(raw: Partial<Memory> & { id: number; content: string }): Memory {
  return {
    id: raw.id,
    content: raw.content,
    kind: raw.kind && KINDS.has(raw.kind) ? raw.kind : "fact",
    status: raw.status && STATUSES.has(raw.status) ? raw.status : "active",
    key: raw.key ?? null,
    agent_id: raw.agent_id ?? null,
    thread_id: raw.thread_id ?? null,
    created_at: raw.created_at ?? "",
    updated_at: raw.updated_at ?? raw.created_at ?? "",
  };
}

/**
 * What a filter shows. Archived rows never show. "All" is everything you
 * gave the OK to; proposals wait under Needs OK. Done tasks stay, after the
 * open ones.
 */
export function filterMemories(memories: Memory[], filter: MemoryFilter): Memory[] {
  const live = memories.filter((memory) => memory.status !== "archived");
  if (filter === "proposed") return live.filter((memory) => memory.status === "proposed");
  const settled = live.filter((memory) => memory.status !== "proposed");
  const shown = filter === "all" ? settled : settled.filter((memory) => memory.kind === filter);
  return [
    ...shown.filter((memory) => memory.status !== "completed"),
    ...shown.filter((memory) => memory.status === "completed"),
  ];
}

export function proposedCount(memories: Memory[]): number {
  return memories.filter((memory) => memory.status === "proposed").length;
}

/** What to say when a filter has nothing in it. */
export function emptyText(filter: MemoryFilter): string {
  switch (filter) {
    case "all":
      return "Nothing saved yet. Tell whoever's on stage “remember …”, or add it here.";
    case "preference":
      return "No preferences yet. Say “remember I like …”, or add one here.";
    case "task":
      return "No tasks. When someone takes on a job for you, it shows up here.";
    case "development":
      return "No developments yet. Big changes around the house land here.";
    case "proposed":
      return "Nothing waiting for your OK.";
  }
}

/** Replace one memory in the list, keeping its place. */
export function replaceMemory(memories: Memory[], next: Memory): Memory[] {
  return memories.map((memory) => (memory.id === next.id ? next : memory));
}

export function withoutMemory(memories: Memory[], id: number): Memory[] {
  return memories.filter((memory) => memory.id !== id);
}

/** A key like `music.likes` reads as "music likes". */
export function keyLabel(key: string): string {
  return key.replace(/[._-]+/g, " ").trim();
}

/** Trim a key as typed into something the hub will accept, or null for none. */
export function cleanKey(raw: string): string | null {
  const key = raw.trim().toLowerCase().replace(/\s+/g, ".");
  return key ? key : null;
}

// ---------- In-chat notices ----------

export type MemoryNoticeKind = "saved" | "proposed" | "done" | "accepted" | "rejected";

export type MemoryNotice = {
  /** Stable for React and for deduping the same item arriving twice. */
  id: string;
  kind: MemoryNoticeKind;
  content: string;
  /** Who asked, for proposals. */
  agentId: string | null;
  /** The chat line this follows; null puts it at the end. */
  afterId: string | null;
};

type Item = { id?: unknown; content?: unknown; status?: unknown };

function items(value: unknown): { id: number | null; content: string; status: string | null }[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((raw: Item) => {
    if (!raw || typeof raw !== "object" || typeof raw.content !== "string" || !raw.content.trim()) return [];
    return [
      {
        id: typeof raw.id === "number" ? raw.id : null,
        content: raw.content.trim(),
        status: typeof raw.status === "string" ? raw.status : null,
      },
    ];
  });
}

/**
 * Pull memory notices out of any turn event (`done`, `user`, `memory`).
 * Unknown shapes give nothing back rather than throwing.
 */
export function noticesFrom(
  payload: unknown,
  { afterId, agentId }: { afterId: string | null; agentId: string | null },
): MemoryNotice[] {
  if (!payload || typeof payload !== "object") return [];
  const body = payload as Record<string, unknown>;
  const notices: MemoryNotice[] = [];
  const push = (kind: MemoryNoticeKind, item: { id: number | null; content: string }) => {
    notices.push({
      id: `${kind}:${item.id ?? item.content}`,
      kind,
      content: item.content,
      agentId: kind === "proposed" ? agentId : null,
      afterId,
    });
  };
  for (const item of items(body.remembered)) push(item.status === "proposed" ? "proposed" : "saved", item);
  for (const item of items(body.completed)) push("done", item);
  for (const item of items(body.accepted)) push("accepted", item);
  for (const item of items(body.rejected)) push("rejected", item);
  return notices;
}

/** Add notices, letting a later word on the same memory replace the earlier one (proposed → accepted). */
export function mergeNotices(current: MemoryNotice[], incoming: MemoryNotice[]): MemoryNotice[] {
  let next = current;
  for (const notice of incoming) {
    const memoryKey = notice.id.slice(notice.id.indexOf(":") + 1);
    next = next.filter((old) => old.id !== notice.id);
    if (notice.kind === "accepted" || notice.kind === "rejected") {
      next = next.filter((old) => !(old.kind === "proposed" && old.id.endsWith(`:${memoryKey}`)));
    }
    next = [...next, notice];
  }
  return next;
}

/** The words of a notice, without the button. */
export function noticeText(notice: MemoryNotice, nameFor: (agentId: string) => string): string {
  switch (notice.kind) {
    case "saved":
    case "accepted":
      return `Saved: ${notice.content}`;
    case "proposed":
      return `${notice.agentId ? nameFor(notice.agentId) : "She"} wants to remember: ${notice.content}`;
    case "done":
      return `Done: ${notice.content}`;
    case "rejected":
      return `Not saved: ${notice.content}`;
  }
}
