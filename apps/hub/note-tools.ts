import type { Db } from "./db.ts";
import type { ToolCall, ToolDefinition, ToolOutcome } from "./memory-tools.ts";
import { cleanNoteText, NOTE_MAX, type Note } from "./note-store.ts";

/**
 * Notes by voice or text: "make a note…", "add eggs to my shopping note",
 * "what did I note about the boiler?". Like reminders, the model calls a
 * tool and the hub applies it through a consent gate read from the owner's
 * own message, then answers with what really happened: a note is only ever
 * said to be saved when a call saved it (the claim check in speaker-turn.ts).
 */

// ---- What the owner asked ----

const NOTE_WORD = /\bnotes?\b|\bnotepad\b|メモ|ノート/;
const ASKS_EN = [
  // "make a note", "take a note that…", "add a note: …", "new note", "can you note that down"
  /\b(?:make|take|add|create|start|write|leave|put|save|keep|jot)\s+(?:a|another|one more|this as a|that as a|it as a|a quick|a little|a new|new)\s+(?:quick\s+|short\s+|little\s+)?note\b/,
  /\bnew note\b/,
  /\bnote (?:that|this|it|down|these|those)\b(?!\s+(?:was|is|isn't|wasn't)\b)/,
  /^(?:(?:okay|ok|hey|so|um|right|please|and)[\s,]+)*note[:,]?\s+\S/,
  /\b(?:jot|write|put|scribble|get)\s+(?:that|this|it|these|those|something|this one)?\s*down\b/,
  /\b(?:put|add|save|stick|keep|write)\b[^.?!]{0,60}?\b(?:in|into|to|on|onto)\s+(?:my|the|a|your)\s+(?:\w+\s+)?notes?\b/,
  /\bsave (?:that|this|it) as a note\b/,
];
const ASKS_JP = [/メモ(?:して|しといて|しておいて|を取って|をとって|取って|とって|お願い|に(?:書|残|追加|入れ))/, /ノートに(?:書|残|追加|入れ)/];

/** The owner asks for a new note in this message. Not "noted", "I took notes in class", "that note was wrong". */
export function asksNote(text: string): boolean {
  const lower = text.toLowerCase().replace(/[’‘]/g, "'");
  if (/^\s*noted[.!]*\s*$/.test(lower)) return false;
  return ASKS_EN.some((pattern) => pattern.test(lower)) || ASKS_JP.some((pattern) => pattern.test(text));
}

const EDIT_VERB =
  /\b(?:edit|change|update|fix|correct|rewrite|reword|rename|replace|swap|add|append|put|include|remove|delete|drop|take out|cross off|scratch|make it say|should say|tick off)\b|直して|変えて|追加|消して|書き換え/;

/**
 * The owner asks to change a note: an edit word, and a note named in this
 * message or the one before ("make a note: buy milk" … "actually change it to oat milk").
 */
export function asksNoteEdit(text: string, previousOwner?: string | null): boolean {
  const lower = text.toLowerCase().replace(/[’‘]/g, "'");
  if (!EDIT_VERB.test(lower) && !EDIT_VERB.test(text)) return false;
  return NOTE_WORD.test(lower) || NOTE_WORD.test(text) || Boolean(previousOwner && asksNote(previousOwner));
}

/** The owner talks about notes at all ("what's in my notes", "the boiler note"): her context lists the newest. */
export function mentionsNotes(text: string): boolean {
  const lower = text.toLowerCase().replace(/[’‘]/g, "'");
  return NOTE_WORD.test(lower) || NOTE_WORD.test(text) || asksNote(text);
}

/** She says she wrote a note down: "I've made a note", "it's in your notes", "added to your shopping note". */
const NOTE_CLAIMS = [
  /\b(?:i've|i have|i)\s+(?:(?:just|already|now)\s+)*(?:made|taken|added|saved|written|wrote|jotted|put|left|updated|changed|edited)\b[^.!?]{0,40}\bnotes?\b/,
  /\b(?:it's|that's|its|thats|it is|that is|they're|those are)\s+(?:now\s+|all\s+)?(?:in|on|added to)\s+(?:your|my|the)\s+(?:\w+\s+)?notes?\b/,
  /\bnote(?:'s| is)\s+(?:saved|made|done|added|updated|changed)\b/,
  // "Added it to your shopping note.", "Done, jotted down in your notes."
  /^(?:(?:done|okay|ok|sure|there|all set|got it|right)[\s,!—–-]+)*(?:added|saved|put|jotted|wrote|written|updated|changed)\b[^.!?]{0,40}\bnotes?\b/,
  /\b(?:noted|jotted (?:it |that )?down|written down|wrote (?:it|that) down)\b/,
  /メモ(?:した|しました|しておいた|しといた|しておく|しとく|しておきます|しときます)/,
];

export function noteClaim(reply: string): boolean {
  const lower = reply.toLowerCase().replace(/[’‘]/g, "'");
  const sentences = lower.match(/[^.!?。！？\n]+(?:[.!?。！？…]+|$)/g) ?? [lower];
  return sentences.some((raw) => {
    const sentence = raw.trim();
    if (!sentence || /[?？]$/.test(sentence)) return false;
    if (/\b(?:if|once|whenever|want me to|shall i|should i)\b|もし|たら|なら/.test(sentence)) return false;
    if (/\b(?:didn't|did not|haven't|have not|couldn't|can't|cannot|won't|not)\b/.test(sentence)) return false;
    return NOTE_CLAIMS.some((pattern) => pattern.test(sentence));
  });
}

// ---- Tools ----

export const NOTE_TOOL_NAMES = ["add_note", "edit_note", "find_notes"] as const;
export type NoteToolName = (typeof NOTE_TOOL_NAMES)[number];

/** Sent after REMINDER_TOOLS on every reply, in this fixed order: part of the cached prefix. */
export const NOTE_TOOLS: readonly ToolDefinition[] = Object.freeze([
  {
    name: "add_note",
    description:
      "Only when the owner asks you to write something down as a note (\"make a note…\", \"note that…\", \"jot this down\", \"add it to my notes\", メモして). It goes in their Notes tab, word for word. Saying you noted it without this call writes nothing. For something about them you should remember, use save_memory instead.",
    input_schema: {
      type: "object",
      properties: {
        text: {
          type: "string",
          description: 'The note in their words, as they want it kept, e.g. "Boiler code is 4417" or "Shopping: oat milk, eggs". Not a sentence about them.',
        },
      },
      required: ["text"],
      additionalProperties: false,
    },
  },
  {
    name: "edit_note",
    description:
      "The owner asks to change one of their notes (\"add eggs to my shopping note\", \"change that note to say 6pm\"). The id is the number in its [note #id] line; text is the whole note as it should read now, with their change made and the rest kept.",
    input_schema: {
      type: "object",
      properties: {
        id: { type: "integer", description: "The id from its [note #id] line." },
        text: { type: "string", description: "The whole new text of the note." },
      },
      required: ["id", "text"],
      additionalProperties: false,
    },
  },
  {
    name: "find_notes",
    description:
      "Look through the owner's notes when they ask what they noted, or about a note not in front of you (\"what did I note about the boiler?\", \"find my packing list\"). Returns the best matches as [note #id] lines.",
    input_schema: {
      type: "object",
      properties: { query: { type: "string", description: "A few words to look for, e.g. \"boiler code\"." } },
      required: ["query"],
      additionalProperties: false,
    },
  },
] satisfies ToolDefinition[]);

export function isNoteTool(name: string): name is NoteToolName {
  return (NOTE_TOOL_NAMES as readonly string[]).includes(name);
}

/** Most notes one reply may add, and edit. */
const ADD_CAP = 3;
const EDIT_CAP = 3;
/** Notes her context lists when the owner talks about notes. */
export const NOTE_CONTEXT_LIMIT = 8;
/** How much of a note a context line or a find result carries. */
const LINE_CHARS = 500;

/** `[note #id] text`, line breaks kept so an edit can keep a list a list. */
export function noteLine(note: Pick<Note, "id" | "text">): string {
  const text = note.text.trim();
  const cut = text.length > LINE_CHARS ? `${text.slice(0, LINE_CHARS)}…` : text;
  return `[note #${note.id}] ${cut.split("\n").map((line) => line.trim()).filter(Boolean).join("\n")}`;
}

/**
 * Her new text for a note that had line breaks, written as one line ("Shopping: - oat milk - eggs - bread"):
 * when it's the old note plus something at the end, keep the old lines and add the rest as a line like the last one.
 * Anything else is taken as she wrote it.
 */
export function keepNoteShape(before: string, after: string): string {
  if (!before.includes("\n") || after.includes("\n")) return after;
  const flat = (text: string) => text.replace(/\s+/g, " ").trim();
  const old = flat(before);
  const now = flat(after);
  if (!now.startsWith(old) || now.length === old.length) return after;
  const added = now.slice(old.length).trim();
  const lines = before.trimEnd().split("\n");
  const bullet = lines.at(-1)!.match(/^\s*(?:[-*•]|\d+[.)])\s+/)?.[0] ?? "";
  // Numbered and already numbered ("2. pay rent 3. book flights"): each its own line, as written.
  if (/\d/.test(bullet) && /^\d+[.)]\s/.test(added)) return `${before.trimEnd()}\n${added.split(/\s+(?=\d+[.)]\s)/).join("\n")}`;
  const items = bullet && /^[-*•]\s/.test(added) ? added.split(/\s+[-*•]\s+/).map((item) => item.replace(/^[-*•]\s+/, "")) : [added.replace(/^[-*•]\s+/, "")];
  return `${before.trimEnd()}\n${items.map((item) => `${bullet.replace(/\d+/, (n) => String(Number(n) + 1))}${item}`).join("\n")}`;
}

/** The same note said again within this long is the same note. */
const TWIN_MS = 3 * 60_000;
const sameNote = (text: string) => text.toLowerCase().replace(/[\s.!。]+/g, " ").trim();

const noteId = (value: unknown): number | null => {
  const n = typeof value === "string" ? Number(value.replace(/^#/, "")) : value;
  return typeof n === "number" && Number.isInteger(n) && n > 0 ? n : null;
};

/**
 * Applies one reply's note tool calls. A note is added only when the owner's
 * own message asked for one, and changed only when their message (or the one
 * before) asked to change a note and its [note #id] line was in front of her
 * (in her context, or found with find_notes this reply).
 */
export function createNoteToolbox(args: {
  db: Pick<Db, "notes">;
  ownerText: string;
  /** The owner's message before this one: "change it to…" right after "make a note…". */
  previousOwner?: string | null;
  agentId: string;
  threadId: string;
  /** Note ids this turn's context listed. */
  listedIds: Set<number>;
  now?: () => Date;
}) {
  const { db, agentId, threadId } = args;
  const now = args.now ?? (() => new Date());
  const asked = asksNote(args.ownerText);
  const editAsked = asksNoteEdit(args.ownerText, args.previousOwner);
  const known = new Set(args.listedIds);
  const effects = { added: [] as Note[], edited: [] as { note: Note; before: string }[] };
  let calls = 0;
  let duplicates = 0;

  function add(input: Record<string, unknown>): ToolOutcome {
    const refused = (why: string): ToolOutcome => ({ content: `Not saved: ${why}.`, is_error: true, status: "refused" });
    if (!asked) return refused("they didn't ask for a note in their latest message");
    const text = typeof input.text === "string" ? cleanNoteText(input.text).slice(0, NOTE_MAX) : "";
    if (!text) return refused("give the note's text");
    if (effects.added.length >= ADD_CAP) return refused("that's the most notes you can add in one reply");
    const key = sameNote(text);
    const at = now();
    // Two companions answering together, or a repeated call: one note.
    const twin = db.notes.list(10).find((note) => sameNote(note.text) === key && at.getTime() - Date.parse(note.created_at) < TWIN_MS);
    if (twin || effects.added.some((note) => sameNote(note.text) === key)) {
      duplicates += 1;
      return { content: "Already saved.", status: "duplicate" };
    }
    const note = db.notes.add({ text, agentId, threadId, now: at.toISOString() });
    known.add(note.id);
    effects.added.push(note);
    return { content: "Note saved in their Notes tab.", status: "saved" };
  }

  function edit(id: number | null, input: Record<string, unknown>): ToolOutcome {
    const refused = (why: string): ToolOutcome => ({ content: `Not changed: ${why}.`, is_error: true, status: "refused" });
    if (!editAsked && !asked) return refused("they didn't ask to change a note");
    if (id == null) return refused("the id must be a note number");
    if (!known.has(id)) return refused("that isn't one of the [note #id] lines in front of you; use find_notes first");
    const written = typeof input.text === "string" ? cleanNoteText(input.text).slice(0, NOTE_MAX) : "";
    if (!written) return refused("give the whole new text of the note");
    if (effects.edited.length >= EDIT_CAP) return refused("that's the most notes you can change in one reply");
    const before = db.notes.get(id);
    if (!before) return refused("that note is gone");
    // Lines that weren't indented stay that way, whatever spacing came back.
    const unindented = before.text.split("\n").every((line) => !/^\s/.test(line));
    const tidy = unindented ? written.split("\n").map((line) => line.trimStart()).join("\n") : written;
    const text = keepNoteShape(before.text, tidy).slice(0, NOTE_MAX);
    if (before.text === text) return { content: "Already says that.", status: "duplicate" };
    const note = db.notes.update(id, text, now().toISOString());
    if (!note) return refused("that note is gone");
    effects.edited.push({ note, before: before.text });
    return { content: "Note changed.", status: "corrected" };
  }

  function find(input: Record<string, unknown>): ToolOutcome {
    const query = typeof input.query === "string" ? input.query.trim().slice(0, 200) : "";
    const found = query ? db.notes.search(query, 5) : db.notes.list(5);
    for (const note of found) known.add(note.id);
    if (!found.length) {
      return { content: db.notes.count() ? "No notes match that." : "They have no notes yet.", status: "found" };
    }
    return { content: `Their notes that match, best first:\n${found.map(noteLine).join("\n")}`, status: "found" };
  }

  return {
    effects,
    asked,
    editAsked,
    handles: isNoteTool,
    /** One note tool call, through the gates. Never throws. */
    apply(call: ToolCall): ToolOutcome {
      calls += 1;
      const input = (call.input && typeof call.input === "object" ? call.input : {}) as Record<string, unknown>;
      try {
        if (call.name === "add_note") return add(input);
        if (call.name === "edit_note") return edit(noteId(input.id), input);
        if (call.name === "find_notes") return find(input);
        return { content: `There is no tool called ${call.name}.`, is_error: true, status: "refused" };
      } catch (error) {
        return { content: `Not done: ${error instanceof Error ? error.message : String(error)}`, is_error: true, status: "refused" };
      }
    },
    calls: () => calls,
    /** Anything written: added, changed, or already added this turn. A search writes nothing. */
    landed: () => effects.added.length + effects.edited.length + duplicates,
  };
}

export type NoteToolbox = ReturnType<typeof createNoteToolbox>;

/** The one quiet follow-up when she said a note was written and nothing was. */
export function noteCorrectiveNote(): string {
  return "[context] You told them you wrote a note, but you didn't call add_note (or edit_note), so nothing was written. If they asked for a note, call add_note now with their words (edit_note with its id to change one). Write no words: nothing you write now is shown. If there's nothing to write, reply with nothing.";
}
