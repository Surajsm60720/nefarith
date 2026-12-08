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
/** Asks that name a note outright: "make a note", "add to my notes", "take note:", メモして. */
const CLEAR_EN = [
  /\b(?:make|take|add|create|start|write|leave|put|save|keep|jot)\s+(?:a|another|one more|this as a|that as a|it as a|a quick|a little|a new|new)\s+(?:quick\s+|short\s+|little\s+)?note\b/,
  /\bnew note\b/,
  /\btake note\s*[:,-]/,
  /\b(?:put|add|save|stick|keep|write|pop)\b[^.?!]{0,60}?\b(?:in|into|to|on|onto)\s+(?:(?:my|the|a|your)\s+)?(?:\w+\s+)?notes?\b/,
  /\bsave (?:that|this|it) as a note\b/,
  /\b(?:jot|scribble)\s+(?:that|this|it|these|those|this one)(?:\s+down)?\b/,
  /\b(?:jot|write|put|scribble|get)\s+(?:that|this|it|these|those|this one)\s+down\b/,
  /\bnote (?:that|this|it|these|those) down\b/,
  /\bnote down\b/,
  /^(?:(?:okay|ok|hey|so|um|right|please|and)[\s,]+)*note\s*:\s*\S/,
  /\b(?:can|could|would|will) you (?:please |pls |just )?note\b/,
];
/** Looser: "note that the wifi password…", "write down the gate code", "write that down". */
const LOOSE_EN = [
  /^(?:(?:okay|ok|hey|so|um|right|please|and|also)[\s,]+)*note (?:that|this|it|these|those)\b/,
  /\b(?:can|could|would|will) you (?:please |pls |just )?note (?:that|this|it)\b/,
  /\b(?:jot|write)\s+down\s*(?::|that\b|the\b|this\b|my\b|a\b|an\b|\d|$)/,
];
const CLEAR_JP = [/メモ(?:して|しといて|しておいて|を取って|をとって|取って|とって|お願い|に(?:書|残|追加|入れ))/, /(?:ノート|メモ帳)に(?:書|残|追加|入れ)/];

/** Words that make a sentence not an ask: a negation, someone else doing it, or a remark. */
const NOT_AN_ASK = [
  // "please don't make a note of that", "no need to note that", "you don't have to write it down"
  /\b(?:don't|dont|do not|never|no need to|not|needn't|you don't have to|you do not have to|don't need to|stop)\b[^.?!]{0,30}\b(?:note|notes|write|jot|put|save|make|add|keep|take)\b/,
  // "I'll write it down myself", "I note that you're late", "I'm going to jot that"
  /\bmyself\b/,
  /^(?:(?:okay|ok|so|well|and|but|yeah)[\s,]+)*i(?:'ll| will|'m going to| am going to|'m gonna| should| need to| have to| can| could)?\s+(?:just\s+)?(?:note|write|jot|put|add|take|make|save)\b/,
  // "how do I write this down in Japanese", "did you put that in your notes?"
  /^(?:(?:okay|ok|so|um|and|but)[\s,]+)*(?:how|what|why|when|where|did|do|does|is|are|was|were|have|has)\b/,
  // "write down your thoughts": the second person's own writing
  /\b(?:write|jot)\s+down\s+your\b/,
  // "note that I'm tired", "note how quiet it is": a remark, not something to keep
  /^(?:(?:okay|ok|hey|so|um|right|please|and|also)[\s,]+)*note (?:that\s+)?(?:i'm|i am|i was|you're|you are|you were|it's so|how|the way)\b/,
];
const REQUEST_SHAPE = /^(?:(?:okay|ok|hey|so|um|right|and|also)[\s,]+)*(?:please\s+)?(?:can|could|would|will) you\b/;

/**
 * How plainly the owner's message asks for a new note: "clear" when it names a note
 * ("make a note", "add to my notes", メモして), "loose" for "note that…" or "write that down",
 * or null. Each sentence is read on its own; a negation, a question that isn't a request,
 * or the owner doing it themself is never an ask.
 */
export function noteAskStrength(text: string): "clear" | "loose" | null {
  if (CLEAR_JP.some((pattern) => pattern.test(text)) && !/(?:しないで|しなくて|いらない|不要|しなくていい)/.test(text)) return "clear";
  const lower = text.toLowerCase().replace(/[’‘]/g, "'");
  let best: "clear" | "loose" | null = null;
  for (const raw of lower.match(/[^.!?\n]+[.!?]*/g) ?? []) {
    const sentence = raw.trim();
    if (!sentence || /^\s*noted[.!]*$/.test(sentence)) continue;
    const request = REQUEST_SHAPE.test(sentence);
    if (sentence.endsWith("?") && !request) continue;
    if (NOT_AN_ASK.some((pattern) => pattern.test(sentence)) && !(request && !/\b(?:don't|do not|not|never|no need)\b/.test(sentence))) continue;
    if (CLEAR_EN.some((pattern) => pattern.test(sentence))) return "clear";
    if (LOOSE_EN.some((pattern) => pattern.test(sentence))) best = "loose";
  }
  return best;
}

/** The owner asks for a new note in this message (`noteAskStrength`, either strength). */
export function asksNote(text: string): boolean {
  return noteAskStrength(text) !== null;
}

const EDIT_VERB =
  /\b(?:edit|change|update|fix|correct|rewrite|reword|rename|replace|swap|add|append|put|include|remove|delete|drop|take out|cross off|scratch|make it say|should say|tick off|indent|reformat|format|sort|tidy up)\b|直して|変えて|追加|消して|書き換え/;
/** They asked for things to go: a removal may drop most of a note. */
const REMOVAL = /\b(?:remove|delete|drop|take out|take off|cross off|scratch|clear|rewrite|start over|shorten|trim|cut|replace (?:it|the whole|everything)|just say|only say|should only)\b|消して|削除/;
/** They talked about how the note is laid out: its shape is theirs to change. */
const LAYOUT = /\b(?:one line|single line|same line|indent\w*|reformat|format\w*|numbered|number them|bullets?|bullet points|as a list|into a list|line breaks?|new lines?|separate lines|own line|each line)\b/;

/**
 * The owner asks to change a note: an edit word, and a note named in this
 * message or the one before ("make a note: buy milk" … "actually change it to oat milk").
 */
export function asksNoteEdit(text: string, previousOwner?: string | null): boolean {
  const lower = text.toLowerCase().replace(/[’‘]/g, "'");
  if (!EDIT_VERB.test(lower) && !EDIT_VERB.test(text)) return false;
  if (/^(?:(?:okay|ok|so|um|and|but)[\s,]+)*(?:how|what|why|did|do|does)\b/.test(lower) && /\?\s*$/.test(lower)) return false;
  return NOTE_WORD.test(lower) || NOTE_WORD.test(text) || Boolean(previousOwner && asksNote(previousOwner));
}

/** The owner talks about notes at all ("what's in my notes", "the boiler note"): her context lists the newest. */
export function mentionsNotes(text: string): boolean {
  const lower = text.toLowerCase().replace(/[’‘]/g, "'");
  return NOTE_WORD.test(lower) || NOTE_WORD.test(text) || asksNote(text);
}

/**
 * She says outright that a note is saved: "it's in your notes", "saved that as a note",
 * "I've added it to your shopping note", "note's saved", メモした.
 */
const STRONG_CLAIMS = [
  /\b(?:i've|i have|i)\s+(?:(?:just|already|now)\s+)*(?:made|added|saved|put|written|wrote|jotted|left|updated|changed|edited)\b[^.!?]{0,40}\b(?:a |your |the |my )?(?:\w+\s+)?notes?\b/,
  /\b(?:it's|that's|its|thats|it is|that is|they're|those are)\s+(?:now\s+|all\s+)?(?:in|on|added to|saved (?:in|to))\s+(?:your|my|the)\s+(?:\w+\s+)?notes?\b/,
  /\bnote(?:'s| is)\s+(?:saved|made|done|added|updated|changed|in)\b/,
  /\bsaved (?:that|it|this) as a note\b/,
  /^(?:(?:done|okay|ok|sure|there|all set|got it|right)[\s,!—–-]+)*(?:added|saved|put|jotted|wrote|written|updated|changed)\b[^.!?]{0,40}\b(?:your |the |my )(?:\w+\s+)?notes?\b/,
  /メモ(?:した|しました|しておいた|しといた)/,
];
/** Softer: "jotted it down", "written down", メモしておく. Never a bare "Noted." */
const SOFT_CLAIMS = [/\b(?:jotted (?:it |that |this )?down|(?:it's|that's) written down|wrote (?:it|that|this) down|i'll (?:write|jot) (?:it|that|this) down)\b/, /メモ(?:しておく|しとく|しておきます|しときます)/];

/** Whether her reply says a note was written: "strong" (plainly saved), "soft", or null. "Noted." and "I've noted that you're tired" are neither. */
export function noteClaim(reply: string): "strong" | "soft" | null {
  const lower = reply.toLowerCase().replace(/[’‘]/g, "'");
  const sentences = lower.match(/[^.!?。！？\n]+(?:[.!?。！？…]+|$)/g) ?? [lower];
  let found: "strong" | "soft" | null = null;
  for (const raw of sentences) {
    const sentence = raw.trim();
    if (!sentence || /[?？]$/.test(sentence)) continue;
    if (/\b(?:if|once|whenever|want me to|shall i|should i)\b|もし|たら|なら/.test(sentence)) continue;
    if (/\b(?:didn't|did not|haven't|have not|couldn't|can't|cannot|won't|not)\b/.test(sentence)) continue;
    if (STRONG_CLAIMS.some((pattern) => pattern.test(sentence))) return "strong";
    if (SOFT_CLAIMS.some((pattern) => pattern.test(sentence))) found = "soft";
  }
  return found;
}

// ---- Tools ----

export const NOTE_TOOL_NAMES = ["add_note", "edit_note", "find_notes"] as const;
export type NoteToolName = (typeof NOTE_TOOL_NAMES)[number];

/** Sent after REMINDER_TOOLS on every reply, in this fixed order: part of the cached prefix. */
export const NOTE_TOOLS: readonly ToolDefinition[] = Object.freeze([
  {
    name: "add_note",
    description:
      "Only when the owner asks you to write something down as a note (\"make a note…\", \"jot this down\", \"add it to my notes\", メモして). It goes in their Notes tab, word for word. Saying you noted it without this call writes nothing. For something about them you should remember, use save_memory instead.",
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
      "The owner asks to change one of their notes. The id is the number in its [note #id] line. mode append adds text at the end (\"add eggs to my shopping note\": text \"eggs\"; a list keeps its bullets). mode replace swaps the words in find for text (\"change 6pm to 7pm\": find \"6pm\", text \"7pm\"; text \"\" removes them). mode rewrite replaces the whole note, only when its full text is in front of you and they asked to rewrite it. Deleting a whole note is done in the Notes tab.",
    input_schema: {
      type: "object",
      properties: {
        id: { type: "integer", description: "The id from its [note #id] line." },
        mode: { type: "string", enum: ["append", "replace", "rewrite"], description: "append, replace or rewrite." },
        text: { type: "string", description: "append: what to add. replace: the new words (\"\" to remove). rewrite: the whole new note." },
        find: { type: "string", description: "replace only: the exact words in the note to change." },
      },
      required: ["id", "mode", "text"],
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
/** How much of a listed note her context carries; the note being changed comes whole. */
export const NOTE_PREVIEW_CHARS = 160;

/** `[note #id] text`, line breaks kept so an edit can keep a list a list. Cut at `max` with "…" (say so). */
export function noteLine(note: Pick<Note, "id" | "text">, max = NOTE_PREVIEW_CHARS): string {
  const text = note.text.trim();
  const cut = text.length > max ? `${text.slice(0, max).trimEnd()}… (cut short)` : text;
  return `[note #${note.id}] ${cut.split("\n").map((line) => line.trim()).filter(Boolean).join("\n")}`;
}

/** Whether `noteLine(note, max)` shows all of it. */
export const shownWhole = (note: Pick<Note, "text">, max: number) => note.text.trim().length <= max;

const BULLET = /^(\s*)([-*•]|\d+[.)])(\s+)/;

/** Their list's next bullet: "- " stays "- ", "3. " becomes "4. ". */
function nextBullet(lastLine: string): string {
  const m = lastLine.match(BULLET);
  if (!m) return "";
  const mark = /^\d/.test(m[2]!) ? m[2]!.replace(/\d+/, (n) => String(Number(n) + 1)) : m[2]!;
  return `${m[1]}${mark}${m[3]}`;
}

/** "eggs" added to a note: a new line, with the list's next bullet when the last line has one. */
export function appendToNote(before: string, added: string): string {
  const base = before.replace(/\s+$/, "");
  const lines = base.split("\n");
  const bullet = nextBullet(lines.at(-1)!);
  const parts = added.split("\n").filter((line) => line.trim());
  const shaped = parts.map((line, i) => {
    if (!bullet || BULLET.test(line)) return line;
    // "2. " for the first, then counting on.
    if (/\d/.test(bullet)) return `${bullet.replace(/\d+/, (n) => String(Number(n) + i))}${line.trim()}`;
    return `${bullet}${line.trim()}`;
  });
  return `${base}\n${shaped.join("\n")}`;
}

/** The words in `find` swapped for `text`, case-insensitive; a line left empty (or only a bullet) goes. Null if not there. */
export function replaceInNote(before: string, find: string, text: string): string | null {
  const at = before.toLowerCase().indexOf(find.toLowerCase());
  if (!find || at < 0) return null;
  const after = `${before.slice(0, at)}${text}${before.slice(at + find.length)}`;
  let lines = after.split("\n").filter((line) => !/^\s*(?:[-*•]|\d+[.)])\s*$/.test(line));
  // Blank lines they never had (the removed item's line) go; ones they wrote stay.
  if (!before.split("\n").some((line) => !line.trim())) lines = lines.filter((line) => line.trim());
  return lines
    .map((line) => line.replace(/(\S)[ \t]{2,}/g, "$1 ").replace(/,(?:\s*,)+/g, ",").replace(/([:;])\s*,\s*/g, "$1 ").replace(/,\s*$/, ""))
    .join("\n")
    .trim();
}

const words = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []);

/** How much of the old note's words are gone from the new one (0–1). */
export function droppedShare(before: string, after: string): number {
  const old = words(before);
  if (!old.size) return 0;
  const now = words(after);
  return [...old].filter((word) => !now.has(word)).length / old.size;
}

/**
 * A whole-note rewrite of a note with line breaks that came back on one line ("Shopping: - oat milk - eggs - bread"):
 * when it's the old note plus a list item or words at a word boundary, keep the old lines and add the rest as a line.
 * Anything else ("Call mummy", ", bread and butter", "(all from Tesco)"), or an ask about layout, is taken as written.
 */
export function keepNoteShape(before: string, after: string, ownerText = ""): string {
  if (!before.includes("\n") || after.includes("\n") || LAYOUT.test(ownerText.toLowerCase())) return after;
  const flat = (text: string) => text.replace(/\s+/g, " ").trim();
  const old = flat(before);
  const now = flat(after);
  if (!now.startsWith(old) || now.length === old.length || now[old.length] !== " ") return after;
  const added = now.slice(old.length).trim();
  const lastLine = before.trimEnd().split("\n").at(-1)!;
  const bullet = lastLine.match(BULLET);
  if (bullet) {
    const numbered = /^\d/.test(bullet[2]!);
    // Only items in the same style as the list: "- bread - jam", "2. flights and hotel 3. car".
    const marker = numbered ? /^\d+[.)]\s/ : new RegExp(`^${bullet[2]!.replace(/[*]/, "\\*")}\\s`);
    if (!marker.test(added)) return after;
    const items = numbered ? added.split(/\s+(?=\d+[.)]\s)/) : added.split(new RegExp(`\\s+(?=${bullet[2]!.replace(/[*]/, "\\*")}\\s)`));
    return `${before.trimEnd()}\n${items.map((item) => `${bullet[1]}${item}`).join("\n")}`;
  }
  if (!/^[\p{L}\p{N}]/u.test(added)) return after;
  return `${before.trimEnd()}\n${added}`;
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
 * (in her context, or found with find_notes this reply). A whole rewrite needs
 * the whole note to have been in front of her, and may drop most of it only
 * when they asked for things to go.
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
  /** Of those, the ones her context showed whole. */
  wholeIds?: Set<number>;
  /**
   * What text anyone could have written this turn read (a file, the screen), asked at save time (the
   * gateway's `outsideTextIn`), or null. Set, a note isn't kept on her word: it's held for their yes.
   */
  outsideText?: () => string | null;
  /** Holds a note for the owner's yes (held-saves.ts); `apply` keeps it and says what was kept. */
  hold?: (summary: string, apply: () => string | null) => void;
  now?: () => Date;
}) {
  const { db, agentId, threadId } = args;
  const now = args.now ?? (() => new Date());
  const strength = noteAskStrength(args.ownerText);
  const asked = strength !== null;
  const editAsked = asksNoteEdit(args.ownerText, args.previousOwner);
  const ownerLower = args.ownerText.toLowerCase();
  const known = new Set(args.listedIds);
  const whole = new Set(args.wholeIds ?? []);
  const effects = { added: [] as Note[], edited: [] as { note: Note; before: string }[] };
  let calls = 0;
  let duplicates = 0;
  let held = 0;
  /** This turn read a file or the screen: the note waits for their yes instead (null when it can be kept now). */
  function holdInstead(summary: string, apply: () => string | null): ToolOutcome | null {
    let read: string | null = null;
    try {
      read = args.outsideText?.() ?? null;
    } catch {
      read = "outside text";
    }
    if (!read) return null;
    if (!args.hold) return { content: `Not saved: this turn read ${read}, so nothing is kept from it on your word. Tell them what you'd keep; they can ask again.`, is_error: true, status: "refused" };
    args.hold(summary, apply);
    held += 1;
    return {
      content: `Held for their yes: this turn read ${read}, so ${summary} isn't kept on your word. Say in a few words what you'd keep and ask ("Want me to save that?"); it's kept when they say yes.`,
      status: "pending",
    };
  }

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
    const waits = holdInstead(`the note “${text.slice(0, 80)}”`, () => {
      const kept = db.notes.add({ text, agentId, threadId, now: now().toISOString() });
      return `wrote the note "${kept.text}"`;
    });
    if (waits) return waits;
    const note = db.notes.add({ text, agentId, threadId, now: at.toISOString() });
    known.add(note.id);
    whole.add(note.id);
    effects.added.push(note);
    return { content: "Note saved in their Notes tab.", status: "saved" };
  }

  function edit(id: number | null, input: Record<string, unknown>): ToolOutcome {
    const refused = (why: string): ToolOutcome => ({ content: `Not changed: ${why}.`, is_error: true, status: "refused" });
    if (!editAsked) return refused("they didn't ask to change a note");
    if (id == null) return refused("the id must be a note number");
    if (!known.has(id)) return refused("that isn't one of the [note #id] lines in front of you; use find_notes first");
    if (effects.edited.length >= EDIT_CAP) return refused("that's the most notes you can change in one reply");
    const before = db.notes.get(id);
    if (!before) return refused("that note is gone");
    const mode = input.mode === "replace" || input.mode === "rewrite" ? input.mode : "append";
    const raw = typeof input.text === "string" ? input.text : "";
    // Lines that weren't indented stay that way, whatever spacing came back, unless they asked about indenting.
    const unindented = before.text.split("\n").every((line) => !/^\s/.test(line)) && !/\bindent/.test(ownerLower);
    const tidy = (text: string) => {
      const clean = cleanNoteText(text);
      return unindented ? clean.split("\n").map((line) => line.trimStart()).join("\n") : clean;
    };
    let text: string;
    if (mode === "append") {
      const added = tidy(raw);
      if (!added) return refused("give the words to add");
      text = appendToNote(before.text, added);
    } else if (mode === "replace") {
      const find = typeof input.find === "string" ? input.find.trim() : "";
      if (!find) return refused("give the exact words to change in find");
      const swapped = replaceInNote(before.text, find, raw.trim());
      if (swapped == null) return refused(`"${find.slice(0, 60)}" isn't in that note; check its words`);
      if (!swapped.trim()) return refused("that would leave the note empty; deleting a note is done in the Notes tab");
      text = swapped;
    } else {
      if (!whole.has(id)) return refused("you haven't seen all of that note; use append or replace, or find_notes for its full text");
      const written = tidy(raw);
      if (!written) return refused("give the whole new text; deleting a note is done in the Notes tab");
      text = keepNoteShape(before.text, written, args.ownerText);
    }
    text = text.slice(0, NOTE_MAX);
    if (droppedShare(before.text, text) > 0.5 && !REMOVAL.test(ownerLower) && !/消して|削除/.test(args.ownerText)) {
      return refused("that would drop most of the note, and they didn't ask to remove anything; use append or replace");
    }
    if (before.text === text) return { content: "Already says that.", status: "duplicate" };
    const changed = text;
    const waits = holdInstead(`the change to note #${id}`, () => {
      // Kept only while the note still says what it said when she asked.
      if (db.notes.get(id)?.text !== before.text) return null;
      const kept = db.notes.update(id, changed, now().toISOString());
      return kept ? `changed note #${kept.id} to "${kept.text}"` : null;
    });
    if (waits) return waits;
    const note = db.notes.update(id, text, now().toISOString());
    if (!note) return refused("that note is gone");
    effects.edited.push({ note, before: before.text });
    return { content: `Note changed. It now reads:\n${noteLine(note, NOTE_MAX)}`, status: "corrected" };
  }

  function find(input: Record<string, unknown>): ToolOutcome {
    const query = typeof input.query === "string" ? input.query.trim().slice(0, 200) : "";
    const found = query ? db.notes.search(query, 5) : db.notes.list(5);
    if (!found.length) {
      return { content: db.notes.count() ? "No notes match that." : "They have no notes yet.", status: "found" };
    }
    // The best two come whole when they asked to change one; the rest, enough to answer from.
    const lines = found.map((note, i) => {
      known.add(note.id);
      const max = editAsked && i < 2 ? NOTE_MAX : 400;
      if (shownWhole(note, max)) whole.add(note.id);
      return noteLine(note, max);
    });
    return { content: `Their notes that match, best first:\n${lines.join("\n")}`, status: "found" };
  }

  return {
    effects,
    asked,
    /** "clear": the ask names a note; "loose": "note that…", "write that down". */
    strength,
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
    landed: () => effects.added.length + effects.edited.length + duplicates + held,
  };
}

export type NoteToolbox = ReturnType<typeof createNoteToolbox>;

/** The one quiet follow-up when she said a note was written and nothing was. */
export function noteCorrectiveNote(): string {
  return "[context] You told them a note is written, but you didn't call add_note (or edit_note), so nothing was written. If they asked for a note, call add_note now with their words (edit_note with its id to change one). Write no words: nothing you write now is shown. If there's nothing to write, reply with nothing.";
}

/**
 * What her context shows of their notes this turn. Not about notes: at most one
 * short note that strongly matches (two or more of its words, 200 characters or
 * less), else none. About notes: the best matches and the newest, cut at
 * NOTE_PREVIEW_CHARS; when they asked to change one, the likeliest target comes whole.
 */
export function notesForTurn(
  db: Pick<Db, "notes">,
  args: { content: string; recallText: string; previousOwner?: string | null; threadId: string },
): { lines: { note: Note; max: number }[]; talks: boolean; total?: number } {
  const talks = mentionsNotes(args.content) || asksNote(args.previousOwner ?? "");
  if (!talks) {
    const [best] = db.notes.search(args.recallText, 1);
    if (!best || best.text.length > 200) return { lines: [], talks };
    const text = best.text.toLowerCase();
    const hits = [...words(args.recallText)].filter((word) => text.includes(word)).length;
    return { lines: hits >= 2 ? [{ note: best, max: 200 }] : [], talks };
  }
  const picked = new Map<number, { note: Note; max: number }>();
  if (asksNoteEdit(args.content, args.previousOwner)) {
    // Their words name it ("my shopping note"), else the note this chat just wrote.
    const target =
      db.notes.search(args.content, 1)[0] ??
      db.notes.list(5).find((note) => note.thread_id === args.threadId && Date.now() - Date.parse(note.updated_at) < 15 * 60_000);
    if (target) picked.set(target.id, { note: target, max: NOTE_MAX });
  }
  for (const note of [...db.notes.search(args.recallText, 4), ...db.notes.list(NOTE_CONTEXT_LIMIT)]) {
    if (!picked.has(note.id)) picked.set(note.id, { note, max: NOTE_PREVIEW_CHARS });
  }
  return { lines: [...picked.values()].slice(0, NOTE_CONTEXT_LIMIT + 4), talks, total: db.notes.count() };
}
