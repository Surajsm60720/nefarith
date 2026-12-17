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
  /** A companion corrected this; what it said before, until the next edit. */
  previous_content?: string | null;
};

export type MemoryFilter = "all" | "preference" | "task" | "development" | "proposed";

/** "development" stays the API value; people read it as an update. */
export const MEMORY_FILTERS: { value: MemoryFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "preference", label: "Preferences" },
  { value: "task", label: "Tasks" },
  { value: "development", label: "Updates" },
  { value: "proposed", label: "Needs OK" },
];

export const MEMORY_KINDS: { value: MemoryKind; label: string }[] = [
  { value: "preference", label: "Preference" },
  { value: "fact", label: "Fact" },
  { value: "task", label: "Task" },
  { value: "development", label: "Update" },
];

export function kindLabel(kind: MemoryKind): string {
  return MEMORY_KINDS.find((entry) => entry.value === kind)?.label ?? "Fact";
}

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
    previous_content: raw.previous_content ?? null,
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
      return "No updates yet. Big changes around the house land here.";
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

/**
 * A fresh list from the hub, except rows with a change still in flight keep
 * what's on screen, so a slow refresh can't undo a click.
 */
export function mergeFresh(current: Memory[] | null, fresh: Memory[], busy: ReadonlySet<number>): Memory[] {
  if (!current || busy.size === 0) return fresh;
  const mine = new Map(current.filter((memory) => busy.has(memory.id)).map((memory) => [memory.id, memory]));
  const freshIds = new Set(fresh.map((memory) => memory.id));
  // Being added: on screen, not at the hub yet.
  const adding = [...mine.values()].filter((memory) => !freshIds.has(memory.id));
  const kept = fresh
    // Being forgotten or turned down: gone from screen, still at the hub.
    .filter((memory) => !(busy.has(memory.id) && !mine.has(memory.id)))
    .map((memory) => mine.get(memory.id) ?? memory);
  return [...adding, ...kept];
}

/** The row to land on after one leaves the list: the next one, else the one before. */
export function neighbourId(shown: Memory[], id: number): number | null {
  const index = shown.findIndex((memory) => memory.id === id);
  if (index < 0) return null;
  return shown[index + 1]?.id ?? shown[index - 1]?.id ?? null;
}

/** A key like `music.likes` reads as "music likes". */
export function keyLabel(key: string): string {
  return key.replace(/[._-]+/g, " ").trim();
}

/** A label as typed, normalised the way the hub stores keys ("Music likes" → "music.likes"). */
export function cleanKey(raw: string): string | null {
  const key = raw
    .trim()
    .toLowerCase()
    .replace(/[\s_/:]+/g, ".")
    .replace(/[^a-z0-9.-]/g, "")
    .replace(/\.{2,}/g, ".")
    .replace(/^[.-]+|[.-]+$/g, "")
    .slice(0, 64);
  return key ? key : null;
}

/** Likes and avoids add up under one label; every other label holds one value (the hub's `isListKey`). */
export function isListKey(key: string | null | undefined): boolean {
  return Boolean(key && LIST_KEY.test(key));
}
const LIST_KEY = /(?:^|\.)(?:(?:like|dislike|hate|love|favorite|favourite|avoid)s?|allergy|allergies)$/;

/** The saved preference a label would replace, if any. A like or an avoid replaces nothing. */
export function labelHolder(memories: Memory[] | null, rawKey: string): Memory | null {
  const key = cleanKey(rawKey);
  if (!key || !memories || isListKey(key)) return null;
  return memories.find((memory) => memory.key === key && memory.status === "active") ?? null;
}

/**
 * What to tell the owner after an add, from what came back. Newer hubs say
 * `replaced` (the old holder of the label) and `existing` (the words matched
 * a saved row); older ones say neither, so fall back to the list we had.
 */
export function addOutcome(
  before: Memory[],
  saved: Memory,
  asKind: MemoryKind,
  reply: { replaced?: { content: string } | null; existing?: boolean } = {},
): string {
  if (reply.replaced?.content) return `Replaced: ${reply.replaced.content}`;
  const old = before.find((memory) => memory.id === saved.id);
  if (reply.existing === false && !old) return "Saved.";
  if (reply.existing === undefined && old?.key && old.content !== saved.content) return `Replaced: ${old.content}`;
  if (reply.existing === true || old) {
    const kind = old?.kind ?? saved.kind;
    return kind !== asKind ? `Already saved as ${article(kindLabel(kind).toLowerCase())}.` : "Already saved.";
  }
  return "Saved.";
}

function article(word: string): string {
  return `${/^[aeiou]/.test(word) ? "an" : "a"} ${word}`;
}

/** Another preference holds that label (400 from older hubs, 409 from newer). */
export function labelTaken(status: number, message: string): boolean {
  return /already (uses|has) that (key|label)/i.test(message) || (status === 409 && /\b(key|label)\b/i.test(message));
}

/** Hub errors, in the owner's words. */
export function friendlyError(status: number, message: string): string {
  if (status === 0 || status >= 500) return "Couldn't reach Nefarith. Try again.";
  if (labelTaken(status, message)) return "Another preference already has that label.";
  return message || "That didn't work. Try again.";
}

/** The hub says this was already dealt with elsewhere (a spoken yes, another tab). */
export function alreadyHandled(status: number, message = ""): boolean {
  return status === 404 || (status === 409 && !labelTaken(status, message));
}

// ---------- In-chat notices ----------

/** `missed`: she said she'd keep something but saved nothing, even after the hub asked once more. */
type MemoryNoticeKind =
  | "saved"
  | "proposed"
  | "done"
  | "accepted"
  | "rejected"
  | "updated"
  | "missed"
  | "unconfirmed"
  | "cutoff"
  /** A companion wrote a note (add_note) or changed one (edit_note): it's in Notes. */
  | "noted"
  | "note-edited";

export type MemoryNotice = {
  /** `kind:memory id`, stable for React and for deduping the same item arriving twice. */
  id: string;
  kind: MemoryNoticeKind;
  content: string;
  /** Who asked, for proposals. */
  agentId: string | null;
  /** The chat line this follows; null puts it at the end. */
  afterId: string | null;
  /** A proposal from before the owner's latest line: a "yes" now wouldn't answer it. */
  stale?: boolean;
  /** For a correction: what it said before. */
  before?: string;
  /** The correction was undone: it says `before` again. */
  undone?: boolean;
  /** A missed change ("I'm fixing it" with nothing changed), not a missed save. */
  fix?: boolean;
  /** About a note (Notes), not a memory: a written or changed note, or one she said she wrote and didn't. */
  note?: boolean;
  /** A changed note: which one, and its whole text before and after, for Undo. */
  noteEdit?: { id: number; before: string; after: string };
};

type Item = { id?: unknown; content?: unknown; status?: unknown; fix?: unknown; note?: unknown };

function items(value: unknown): { id: number | null; content: string; status: string | null; fix?: boolean; note?: boolean }[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((raw: Item) => {
    if (!raw || typeof raw !== "object" || typeof raw.content !== "string" || !raw.content.trim()) return [];
    return [
      {
        id: typeof raw.id === "number" ? raw.id : null,
        content: raw.content.trim(),
        status: typeof raw.status === "string" ? raw.status : null,
        ...(raw.fix === true ? { fix: true } : {}),
        ...(raw.note === true ? { note: true } : {}),
      },
    ];
  });
}

/** A note in one line, cut short for a notice. */
function shortNote(text: unknown): unknown {
  if (typeof text !== "string") return text;
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > 140 ? `${flat.slice(0, 139).trimEnd()}…` : flat;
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
  const push = (kind: MemoryNoticeKind, item: { id: number | null; content: string; fix?: boolean; note?: boolean }) => {
    notices.push({
      id: `${kind}:${item.id ?? item.content}`,
      kind,
      content: item.content,
      agentId: kind === "proposed" || kind === "missed" ? agentId : null,
      afterId,
      ...(kind === "missed" && item.fix ? { fix: true } : {}),
      ...(item.note ? { note: true } : {}),
    });
  };
  for (const item of items(body.remembered)) push(item.status === "proposed" ? "proposed" : "saved", item);
  for (const item of items(body.completed)) push("done", item);
  for (const item of items(body.accepted)) push("accepted", item);
  for (const item of items(body.rejected)) push("rejected", item);
  for (const item of items(body.missed)) push("missed", item);
  // "Noted." with only a suggestion behind it; a reply cut off mid-way.
  for (const kind of ["unconfirmed", "cutoff"] as const) {
    if (body[kind === "cutoff" ? "cutOff" : kind] === true) {
      notices.push({ id: `${kind}:${afterId ?? "end"}`, kind, content: kind, agentId, afterId });
    }
  }
  // Notes she wrote or changed this turn (note tools): `notes: {added, edited}` of `{id, text}`.
  const notes = body.notes && typeof body.notes === "object" ? (body.notes as { added?: unknown; edited?: unknown }) : null;
  if (notes) {
    const asItems = (value: unknown) =>
      Array.isArray(value) ? value.map((raw: { id?: unknown; text?: unknown }) => ({ id: raw?.id, content: shortNote(raw?.text) })) : [];
    for (const item of items(asItems(notes.added))) push("noted", { ...item, note: true });
    // Each turn's change keeps its own line (and Undo): the id carries the line it follows.
    for (const raw of Array.isArray(notes.edited) ? (notes.edited as { id?: unknown; text?: unknown; before?: unknown }[]) : []) {
      if (!raw || typeof raw.id !== "number" || typeof raw.text !== "string" || typeof raw.before !== "string") continue;
      notices.push({
        id: `note-edited:${raw.id}@${afterId ?? "end"}`,
        kind: "note-edited",
        content: String(shortNote(raw.text)),
        before: String(shortNote(raw.before)),
        agentId: null,
        afterId,
        note: true,
        noteEdit: { id: raw.id, before: raw.before, after: raw.text },
      });
    }
  }
  if (Array.isArray(body.updated)) {
    for (const raw of body.updated as { id?: unknown; before?: unknown; after?: unknown }[]) {
      if (!raw || typeof raw.after !== "string" || !raw.after.trim()) continue;
      const id = typeof raw.id === "number" ? raw.id : null;
      notices.push({
        id: `updated:${id ?? raw.after}`,
        kind: "updated",
        content: raw.after.trim(),
        before: typeof raw.before === "string" ? raw.before.trim() : undefined,
        agentId: null,
        afterId,
      });
    }
  }
  return notices;
}

function memoryKey(notice: MemoryNotice): string {
  return notice.id.slice(notice.id.indexOf(":") + 1);
}

/** Add notices, letting a later word on the same memory replace the earlier one (proposed → accepted). */
export function mergeNotices(current: MemoryNotice[], incoming: MemoryNotice[]): MemoryNotice[] {
  let next = current;
  for (const notice of incoming) {
    next = next.filter((old) => old.id !== notice.id);
    if (notice.kind === "accepted" || notice.kind === "rejected") {
      next = next.filter((old) => !(old.kind === "proposed" && memoryKey(old) === memoryKey(notice)));
    }
    next = [...next, notice];
  }
  return next;
}

/** The owner spoke again: open asks from before can't be answered with a "yes" any more. */
export function settleProposals(notices: MemoryNotice[]): MemoryNotice[] {
  return notices.some((notice) => notice.kind === "proposed" && !notice.stale)
    ? notices.map((notice) => (notice.kind === "proposed" ? { ...notice, stale: true } : notice))
    : notices;
}

/** A decision made in the Memory panel turns the ask in the chat into its answer, in place. */
export function decideNotice(notices: MemoryNotice[], memoryId: number, verdict: "accepted" | "rejected"): MemoryNotice[] {
  return notices.map((notice) =>
    notice.kind === "proposed" && memoryKey(notice) === String(memoryId)
      ? { ...notice, id: `${verdict}:${memoryId}`, kind: verdict, stale: false }
      : notice,
  );
}

function sentence(text: string): string {
  return /[.!?…。！？]$/.test(text) ? text : `${text}.`;
}

/** The words of a notice, without the button. */
export function noticeText(notice: MemoryNotice, nameFor: (agentId: string) => string): string {
  switch (notice.kind) {
    case "saved":
    case "accepted":
      return `Saved: ${notice.content}`;
    case "proposed":
      return `${notice.agentId ? nameFor(notice.agentId) : "Someone"} wants to remember: ${sentence(notice.content)}`;
    case "done":
      return `Done: ${notice.content}`;
    case "rejected":
      return `Not saved: ${notice.content}`;
    case "updated":
      if (notice.undone) return `Changed back: ${notice.before ?? notice.content}`;
      return notice.before ? `Updated: ${notice.before} → ${notice.content}` : `Updated: ${notice.content}`;
    case "unconfirmed":
      return `${notice.agentId ? nameFor(notice.agentId) : "She"} said it's kept, but it's waiting for your OK.`;
    case "cutoff":
      return `${notice.agentId ? nameFor(notice.agentId) : "Her"} reply was cut off.`.replace(/^(\S+) reply/, (m, name) => (name === "Her" ? m : `${name}'s reply`));
    case "missed":
      if (notice.note) return `${notice.agentId ? nameFor(notice.agentId) : "She"} didn't write that note.`;
      return `${notice.agentId ? nameFor(notice.agentId) : "She"} didn't ${notice.fix ? "change" : "save"} that.`;
    case "noted":
      return `Note saved: ${sentence(notice.content)}`;
    case "note-edited":
      if (notice.undone) return `Note changed back: ${sentence(notice.before ?? notice.content)}`;
      return `Note changed: ${sentence(notice.content)}`;
  }
}

/**
 * What follows a proposal: how to answer it, before the "open Memory" link.
 * Only the last open ask carries it, counting the others; an old ask says
 * it's waiting. Null means no link on this one.
 */
export function noticeAsk(notice: MemoryNotice, all: MemoryNotice[]): { before: string; link: string } | null {
  if (notice.kind === "noted" || (notice.kind === "note-edited" && !notice.undone)) return { before: "See it in", link: "Notes" };
  if (notice.kind === "missed") {
    if (notice.note) return { before: "Ask again, or write it in", link: "Notes" };
    return notice.fix ? { before: "Ask again, or change it in", link: "Memory" } : { before: "Say “remember …” again, or add it in", link: "Memory" };
  }
  if (notice.kind !== "proposed") return null;
  if (notice.stale) return { before: "Waiting in", link: "Memory" };
  const open = all.filter((other) => other.kind === "proposed" && !other.stale);
  if (open.at(-1)?.id !== notice.id) return null;
  if (open.length === 1) return { before: "Say yes, or", link: "open Memory" };
  if (open.length === 2) return { before: "Say yes to save both, or", link: "open Memory" };
  return { before: `Say yes to save all ${open.length}, or`, link: "open Memory" };
}

/** Everything a turn added, read out in one go. */
export function announceNotices(notices: MemoryNotice[], nameFor: (agentId: string) => string): string {
  return notices
    .map((notice) => {
      const ask = noticeAsk(notice, notices);
      return ask ? `${noticeText(notice, nameFor)} ${ask.before} ${ask.link}.` : noticeText(notice, nameFor);
    })
    .join(" ");
}

/** The memory a notice is about, from its id (`updated:12` → 12). */
export function noticeMemoryId(notice: MemoryNotice): number | null {
  const id = Number(notice.id.slice(notice.id.indexOf(":") + 1));
  return Number.isInteger(id) && id > 0 ? id : null;
}

/** A correction was undone (here or in Memory): its chat notice says so. */
export function undoNotice(notices: MemoryNotice[], memoryId: number): MemoryNotice[] {
  return notices.map((notice) =>
    notice.kind === "updated" && noticeMemoryId(notice) === memoryId ? { ...notice, undone: true } : notice,
  );
}

/** A companion's note change was undone: its chat notice says so. */
export function undoNoteNotice(notices: MemoryNotice[], noticeId: string): MemoryNotice[] {
  return notices.map((notice) => (notice.id === noticeId ? { ...notice, undone: true } : notice));
}

/** A memory saved in this chat and taken back with the card's Undo (forgotten): its card says "Not saved". */
export function forgetNotice(notices: MemoryNotice[], memoryId: number): MemoryNotice[] {
  return notices.map((notice) =>
    (notice.kind === "saved" || notice.kind === "accepted") && noticeMemoryId(notice) === memoryId ? { ...notice, kind: "rejected" } : notice,
  );
}

/** Whether a card can be taken back from the chat: a memory she saved, a correction, a note she changed. */
export function noticeCanUndo(notice: MemoryNotice): boolean {
  if (notice.undone) return false;
  if (notice.kind === "saved" || notice.kind === "accepted") return noticeMemoryId(notice) !== null;
  return notice.kind === "updated" || (notice.kind === "note-edited" && Boolean(notice.noteEdit));
}

/**
 * A chat card's title and the thing itself, as the iPhone's saved cards ("Saved to memory" over what
 * was kept). Notices that are only a sentence (a missed save, a cut-off reply) have no title.
 */
export function noticeCard(notice: MemoryNotice, nameFor: (agentId: string) => string): { title: string | null; body: string } {
  switch (notice.kind) {
    case "saved":
    case "accepted":
      return { title: "Saved to memory", body: notice.content };
    case "proposed":
      return { title: `${notice.agentId ? nameFor(notice.agentId) : "She"} wants to keep this`, body: sentence(notice.content) };
    case "done":
      return { title: "Done", body: notice.content };
    case "rejected":
      return { title: "Not saved", body: notice.content };
    case "updated":
      if (notice.undone) return { title: "Changed back", body: notice.before ?? notice.content };
      return { title: "Memory changed", body: notice.before ? `${notice.before} → ${notice.content}` : notice.content };
    case "noted":
      return { title: "Saved to notes", body: sentence(notice.content) };
    case "note-edited":
      return notice.undone
        ? { title: "Note changed back", body: sentence(notice.before ?? notice.content) }
        : { title: "Note changed", body: sentence(notice.content) };
    default:
      return { title: null, body: noticeText(notice, nameFor) };
  }
}
