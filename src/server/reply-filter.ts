/*
 * The final reply filter. The directive gate applies it to the reply's text,
 * and display, speech, storage and replay all read the gate's text, so each
 * sees the same words.
 *
 * A rule may look ahead only across spaces: the gate never sends trailing
 * spaces until a word follows them, so a reply streamed in any chunk size is
 * filtered the same as the whole reply (the gate never takes back text it sent).
 */

/**
 * One emoji's pieces: pictographs (from U+2300 up, so ©, ®, ™, ‼ and arrows
 * stay), regional-indicator flags, skin tones, keycaps, variation selector 16
 * and the joiner. 〰 and 〽 are Japanese marks first and stay.
 */
const EMOJI_PART = String.raw`(?:(?![〰〽])(?=[⌀-\u{10FFFF}])\p{Extended_Pictographic}|[\u{1F1E6}-\u{1F1FF}\u{1F3FB}-\u{1F3FF}⃣️‍])`;
/** Before punctuation or a line end it takes the spaces on both sides ("sweet 💕." → "sweet."). */
const EMOJI_BEFORE_STOP = new RegExp(String.raw`[ \t]*${EMOJI_PART}+[ \t]*(?=[.,!?;:…。、！？）)」』]|$)`, "gmu");
/** At a line start or after a space it takes the spaces after it ("Nice 😊 job" → "Nice job"). */
const EMOJI_AFTER_SPACE = new RegExp(String.raw`(?<=^|[ \t])${EMOJI_PART}+[ \t]*`, "gmu");
const EMOJI_ANY = new RegExp(`${EMOJI_PART}+`, "gu");
const MAY_HOLD_EMOJI = /[⌀-￿\uD800-\uDBFF]/;

/** Remove emoji: a voice would read them out by name. Plain punctuation and Japanese stay. */
export function stripEmoji(text: string): string {
  if (!MAY_HOLD_EMOJI.test(text)) return text;
  return text.replace(EMOJI_BEFORE_STOP, "").replace(EMOJI_AFTER_SPACE, "").replace(EMOJI_ANY, "");
}

/** Each companion's own names, English and Japanese. Longest first, so "Nefarith" wins over "Nef". */
const SELF_NAMES: Record<string, string[]> = {
  nef: ["nefarith", "nef", "ネファリス", "ネフ"],
  yuri: ["yuri", "ユリ"],
  capella: ["capella", "ellie", "カペラ", "エリー"],
  amethyst: ["amethyst", "amy", "アメジスト", "エイミー"],
  sonora: ["sonora", "sunny", "ソノラ", "サニー"],
};

export function selfNames(agentId: string): string[] {
  return SELF_NAMES[agentId] ?? [];
}

function escapeRe(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Where a label may sit: a line start, or right after a sentence ends. */
const LABEL_START = String.raw`(?:^|(?<=[.!?。！？…][ \t]{1,3}))[ \t]*`;
/** What may follow her name in a label: "'s note", "'s two cents", "-style", " here", " says". */
const LABEL_TAIL = String.raw`(?:'s(?:[ \t]+[a-z]+){1,2}|-[a-z]+|[ \t]+(?:here|says|said|thinks|style|mode|time))?`;
const patterns = new Map<string, RegExp | null>();

function selfLabelPattern(names: string[]): RegExp | null {
  const cacheKey = names.join("|");
  if (patterns.has(cacheKey)) return patterns.get(cacheKey)!;
  const alt = names.map(escapeRe).join("|");
  // A Latin name must end at a word boundary ("Nefarious:" isn't hers); kana names have none.
  const pattern = names.length
    ? new RegExp(String.raw`${LABEL_START}(?:\*\*)?(?:${alt})(?![a-z])${LABEL_TAIL}(?:\*\*)?[ \t]*[:：](?:\*\*)?[ \t]*`, "gimu")
    : null;
  patterns.set(cacheKey, pattern);
  return pattern;
}

/** Labels of her own name ("Nef's note:", "Nef-style:", "Amy:") wherever a line or sentence starts. */
export function stripSelfLabels(text: string, names: string[]): string {
  const pattern = selfLabelPattern(names);
  return pattern ? text.replace(pattern, "") : text;
}

/**
 * Offset in `text` from which its end could still grow into one of her own
 * labels ("Nef's no…" before the colon arrives), or null. The gate holds the
 * text from there until it's clear.
 */
export function selfLabelHold(text: string, names: string[]): number | null {
  if (!names.length || !text) return null;
  const tail = text.slice(-48);
  const sentenceEnds = [...tail.matchAll(/[.!?。！？…][ \t]{1,3}/g)].map((m) => m.index + m[0].length);
  const start = Math.max(tail.lastIndexOf("\n") + 1, ...sentenceEnds);
  const head = tail.slice(start);
  const words = head.replace(/^[ \t]*(?:\*\*)?/, "");
  if (!words || words.length > 32) return null;
  const lower = words.toLowerCase();
  for (const name of names) {
    if (name.startsWith(lower)) return text.length - head.length;
    if (!lower.startsWith(name)) continue;
    const rest = lower.slice(name.length);
    if (/^(?:'s?(?:[ \t]+[a-z]*){0,2}|-[a-z]*|[ \t]+[a-z]*)?(?:\*\*)?[ \t]*$/.test(rest)) return text.length - head.length;
  }
  return null;
}

/**
 * How often she says her own name, labels aside ("Amy thinks you're right",
 * "Oh, Amy…" from Amy). Measured, not rewritten: there's no safe rewrite.
 */
export function selfMentions(text: string, names: string[]): number {
  let rest = text;
  let count = 0;
  for (const name of names) {
    const pattern = /^[a-z]+$/.test(name)
      ? new RegExp(String.raw`(?<![\p{L}\p{N}])${name}(?![\p{L}\p{N}])`, "giu")
      : new RegExp(escapeRe(name), "gu");
    count += rest.match(pattern)?.length ?? 0;
    // Counted once: "ネファリス" isn't also a "ネフ".
    rest = rest.replace(pattern, " ");
  }
  return count;
}

/*
 * Narration of her own bookkeeping. With thinking off, the fast model
 * sometimes says its tool reasoning out loud just before a call ("Task #5 is
 * yours to close, so I'll mark it done.", "The memory fact says March, so I
 * should correct it."). A sentence that opens like that is held until it
 * ends; if it names an id, a tool, or "the owner", it's dropped. Anything
 * else is let through as soon as it ends.
 */
const NARRATION_OPENERS = [
  "task",
  "the owner",
  "the user",
  "the memory",
  "the task",
  "the fact",
  "memory",
  "fact",
  "this is a correction",
  "correcting",
  "i'll use",
  "i'll call",
  "i'll mark",
  "i'll close",
  "i will use",
  "i will call",
  "i'm marking",
  "i'm closing",
  "i'm calling",
  "i'm using",
  "i should correct",
  "i should save",
  "i should close",
  "i should mark",
  "i should use",
  "i should call",
  "marking",
  "[memory",
];
const NARRATION_MARK =
  /#\d+|\b(?:the owner|the user)\b|\b(?:save_memory|propose_memory|correct_memory|complete_task)\b|\btools?\b|\bid \d+|\bmemory (?:fact|line|entry|note)\b/i;
/** Sentence starts: the text start, a line start, or after a sentence end and a space. */
const SENTENCE_START = /(?:^|\n|[.!?。！？…]+[ \t]+)/g;

function sentenceStarts(text: string): number[] {
  const starts: number[] = [];
  for (const match of text.matchAll(SENTENCE_START)) starts.push(match.index + match[0].length);
  return [...new Set(starts)].filter((start) => start <= text.length);
}

function openerOf(sentence: string): "yes" | "maybe" | "no" {
  const head = sentence.replace(/^[ \t]*(?:\*\*)?/, "").toLowerCase().replace(/[’‘]/g, "'");
  if (!head) return "maybe";
  for (const opener of NARRATION_OPENERS) {
    if (head.startsWith(opener) && !/[a-z]/.test(head[opener.length] ?? "")) return "yes";
    if (opener.startsWith(head)) return "maybe";
  }
  return "no";
}

/** End of the sentence starting at `start` (after its punctuation), or null while it's still open. */
function sentenceEnd(text: string, start: number): number | null {
  const rest = text.slice(start);
  const match = /[.!?。！？…]+(?=[ \t\n]|$)|\n/.exec(rest);
  if (!match) return null;
  const end = start + match.index + match[0].length;
  // Punctuation at the very end may still grow ("…" or "?!"): not closed until something follows.
  return end === text.length && match[0] !== "\n" ? null : end;
}

/** Drop finished narration sentences; `final` closes the last one. */
export function dropNarration(text: string, final: boolean): string {
  if (!/[#_]|\b(?:owner|user|tools?|id \d)\b|memory (?:fact|line|entry|note)/i.test(text)) return text;
  let out = "";
  let cursor = 0;
  for (const start of sentenceStarts(text)) {
    if (start < cursor) continue;
    const end = sentenceEnd(text, start) ?? (final ? text.length : null);
    if (end == null) break;
    const sentence = text.slice(start, end);
    if (openerOf(sentence) === "yes" && NARRATION_MARK.test(sentence)) {
      out += text.slice(cursor, start);
      // Take the spaces after it too, so the next sentence doesn't start with a gap.
      cursor = end + (/^[ \t]+/.exec(text.slice(end))?.[0].length ?? 0);
    }
  }
  return out + text.slice(cursor);
}

/** Offset of an open sentence that may be narration (held until it ends), or null. */
export function narrationHold(text: string): number | null {
  const starts = sentenceStarts(text);
  const last = starts.at(-1);
  if (last == null || sentenceEnd(text, last) != null) return null;
  return openerOf(text.slice(last)) === "no" ? null : last;
}
