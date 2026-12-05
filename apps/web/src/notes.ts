/**
 * The Notes tab: the owner's own notes, word for word (GET/POST/PATCH/DELETE
 * /api/notes). Companions add and change them with their note tools; every
 * change, from anywhere, comes as a `notes` event on /api/events.
 */

export type Note = {
  id: number;
  text: string;
  /** Who wrote it down: a companion, or null when the owner did. */
  agentId: string | null;
  createdAt: string;
  updatedAt: string;
};

export type NoteList = { notes: Note[]; total: number; query: string };

/** Longest note, as the hub allows. */
export const NOTE_MAX = 4000;

export class NoteError extends Error {
  constructor(
    readonly status: number,
    readonly reason: string | null,
    message: string,
  ) {
    super(message);
  }
}

function readNote(raw: unknown): Note | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== "number" || typeof r.text !== "string") return null;
  const createdAt = typeof r.createdAt === "string" ? r.createdAt : "";
  return {
    id: r.id,
    text: r.text,
    agentId: typeof r.agentId === "string" && r.agentId ? r.agentId : null,
    createdAt,
    updatedAt: typeof r.updatedAt === "string" ? r.updatedAt : createdAt,
  };
}

/** The list from GET /api/notes; unknown shapes give an empty list rather than throwing. */
export function readNoteList(body: unknown): NoteList {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const notes = Array.isArray(b.notes) ? b.notes.flatMap((raw) => readNote(raw) ?? []) : [];
  return { notes, total: typeof b.total === "number" ? b.total : notes.length, query: typeof b.query === "string" ? b.query : "" };
}

/** One note from a POST or PATCH body. */
export function readOneNote(body: unknown): Note | null {
  return body && typeof body === "object" ? readNote((body as { note?: unknown }).note) : null;
}

export function noteErrorText(error: unknown): string {
  if (error instanceof NoteError) {
    if (error.status === 0) return "Can't reach Nefarith. Check it's running, then try again.";
    if (error.message) return /[.!?]$/.test(error.message) ? error.message : `${error.message}.`;
    return `Something went wrong (${error.status}). Try again.`;
  }
  return "Something went wrong. Try again.";
}

/** What's wrong with a draft before it's sent, or "". */
export function noteProblem(text: string): string {
  if (!text.trim()) return "Write something first.";
  if (text.length > NOTE_MAX) return `A note can be at most ${NOTE_MAX} characters.`;
  return "";
}

/** "Today, 14:05", "Yesterday, 09:30", "3 Dec", "3 Dec 2025": when it last changed, in the owner's time. */
export function noteWhen(iso: string, now = Date.now()): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  const time = at.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((day(new Date(now)) - day(at)) / 86_400_000);
  if (days === 0) return `Today, ${time}`;
  if (days === 1) return `Yesterday, ${time}`;
  const sameYear = at.getFullYear() === new Date(now).getFullYear();
  return at.toLocaleDateString(undefined, { day: "numeric", month: "short", ...(sameYear ? {} : { year: "numeric" }) });
}

/** Who wrote it: "By you" or "By Yuri". */
export function noteBy(note: Pick<Note, "agentId">, nameFor: (agentId: string) => string): string {
  return note.agentId ? `By ${nameFor(note.agentId)}` : "By you";
}

/** "3 notes", "1 of 12 notes" for a search. */
export function countWords(shown: number, total: number, searching: boolean): string {
  const noun = (n: number) => (n === 1 ? "note" : "notes");
  return searching ? `${shown} of ${total} ${noun(total)}` : `${total} ${noun(total)}`;
}

/** The `notes` event on /api/events: something changed; the page reloads its list. */
export function parseNotesEvent(data: string): { change: "added" | "edited" | "deleted"; id: number } | null {
  try {
    const raw = JSON.parse(data) as { change?: unknown; id?: unknown };
    if ((raw.change === "added" || raw.change === "edited" || raw.change === "deleted") && typeof raw.id === "number") {
      return { change: raw.change, id: raw.id };
    }
  } catch {
    // Not one of ours.
  }
  return null;
}

/**
 * Whether a `notes` event means the note open for editing changed somewhere else: only a change
 * to that note, newer than when the edit began, and not this panel's own save in flight.
 */
export function editClash(
  last: { id: number; change: "added" | "edited" | "deleted"; seq: number } | null,
  editingId: number | null,
  sinceSeq: number,
  saving: boolean,
): "edited" | "deleted" | null {
  if (!last || last.id !== editingId || last.seq <= sinceSeq || saving) return null;
  return last.change === "edited" || last.change === "deleted" ? last.change : null;
}
