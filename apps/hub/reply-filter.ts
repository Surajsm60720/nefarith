import { DONE_LINE, FIX_LINE, isMemoryLine } from "./agents.ts";
import { MOODS } from "./mood.ts";
import { HELP_SAID } from "./care.ts";
import { MOMENT_HINTS } from "./turn-context.ts";
import { customShortNames } from "./cast-names.ts";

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
 * and the joiner; also ♡ ★ ☆ ♪, which a voice reads out oddly. 〰 and 〽
 * are Japanese marks first and stay, as do ※, 〜 and arrows.
 */
const EMOJI_PART = String.raw`(?:(?![\u3030\u303D])(?=[\u2300-\u{10FFFF}])\p{Extended_Pictographic}|[\u{1F1E6}-\u{1F1FF}\u{1F3FB}-\u{1F3FF}\u20E3\uFE0F\u200D\u2661\u2605\u2606\u266A-\u266C])`;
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
  const own = SELF_NAMES[agentId] ?? [];
  // The owner's own short name for her ("Elle") is hers too.
  const custom = customShortNames().filter((entry) => entry.id === agentId).map((entry) => entry.name.toLowerCase());
  if (!custom.length) return own;
  return [...new Set([...own, ...custom])].sort((a, b) => b.length - a.length);
}

function escapeRe(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Where a label may sit: a line start, or right after a sentence ends. */
const LABEL_START = String.raw`(?:^|(?<=[.!?。！？…][ \t]{1,3}))[ \t]*`;
/**
 * What may follow her name in a label: only words that say "this is me
 * talking" ("'s note", "'s two cents", "-style", " here", " says"). "Ellie's
 * rule: never skip breakfast" says something, so it stays.
 */
const LABEL_TAIL = String.raw`(?:'s[ \t]+(?:note|notes|take|two cents|verdict|thoughts|answer|reply|response|comment|opinion|pick)|-style|[ \t]+(?:here|says|said|thinks))?`;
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
 * Her own name as the subject of her own verb, mid-reply: "Mutton and pork,
 * Yuri approves wholeheartedly." (Yuri, live check 3 Dec). At a sentence or
 * clause start, her name and a verb from this list become "I" and the verb
 * ("I approve"). Anything else she says with her name is only measured
 * (`selfMentions`): "Nef should ask first" is the meta guard's, and "Yuri's
 * favourite" has no safe rewrite.
 */
const FIRST_PERSON_VERBS: Record<string, string> = {
  approves: "approve",
  agrees: "agree",
  thinks: "think",
  says: "say",
  loves: "love",
  likes: "like",
  wants: "want",
  knows: "know",
  hopes: "hope",
  guesses: "guess",
  reckons: "reckon",
  votes: "vote",
  adores: "adore",
  misses: "miss",
  feels: "feel",
  promises: "promise",
  is: "am",
  was: "was",
  has: "have",
  does: "do",
  "doesn't": "don't",
  "isn't": "am not",
  "wasn't": "wasn't",
  will: "will",
  "won't": "won't",
  can: "can",
};
/** Where a clause starts: the text or a line, after a sentence end, or after a comma, semicolon or dash. */
const CLAUSE_START = String.raw`(?<=^|\n|[.!?…。！？][ \t]+|[,;][ \t]+|[—–][ \t]*)`;
const thirdPersonPatterns = new Map<string, RegExp | null>();

/**
 * While streaming, the verb must be followed by something that ends it
 * ("is" may still become "isn't"): until then the gate holds it unchanged.
 */
function thirdPersonPattern(names: string[], final: boolean): RegExp | null {
  const key = `${final}|${names.join("|")}`;
  if (thirdPersonPatterns.has(key)) return thirdPersonPatterns.get(key)!;
  const latin = names.filter((name) => /^[a-z]+$/.test(name));
  const pattern = latin.length
    ? new RegExp(String.raw`${CLAUSE_START}(?:${latin.join("|")})[ \t]+(${Object.keys(FIRST_PERSON_VERBS).map(escapeRe).join("|")})(?=[^\p{L}'’]${final ? "|$" : ""})`, "giu")
    : null;
  thirdPersonPatterns.set(key, pattern);
  return pattern;
}

/** "Yuri approves" from Yuri → "I approve", at a clause start; `final` closes the last word. */
export function firstPersonSelf(text: string, names: string[], final = true): string {
  const pattern = thirdPersonPattern(names, final);
  if (!pattern) return text;
  return text.replace(pattern, (_match, verb: string) => `I ${FIRST_PERSON_VERBS[verb.toLowerCase().replace(/’/g, "'")] ?? verb}`);
}

/** Offset of her name at a clause start whose verb hasn't arrived yet (held until it has), or null. */
export function firstPersonHold(text: string, names: string[]): number | null {
  const latin = names.filter((name) => /^[a-z]+$/.test(name));
  if (!latin.length) return null;
  const tail = new RegExp(String.raw`${CLAUSE_START}([\p{L}]+)(?:([ \t]+)([\p{L}'’]*))?$`, "iu").exec(text);
  if (!tail) return null;
  const [, word, space, verb] = tail;
  const lower = word!.toLowerCase();
  // A word still arriving that may be her name, or her name with its verb still to come.
  if (!space) return latin.some((name) => name.startsWith(lower)) ? tail.index : null;
  if (!latin.includes(lower)) return null;
  const partial = (verb ?? "").toLowerCase().replace(/’/g, "'");
  return Object.keys(FIRST_PERSON_VERBS).some((candidate) => candidate.startsWith(partial)) ? tail.index : null;
}

/*
 * Narration of her own bookkeeping. With thinking off, the fast model
 * sometimes says its tool reasoning out loud just before a call ("Task #5 is
 * yours to close, so I'll mark it done.", "The memory fact says March, so I
 * should correct it."). A sentence that opens like that is held until it
 * ends; it's dropped only if it names an id, a tool or a memory line ("The
 * owner of that café is lovely." stays). Anything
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
  // Her mood line, narrated: "The mood line comes first."
  "the mood",
  "my mood",
  "mood",
  "first line",
];
const NARRATION_MARK =
  /#\d+|\b(?:save_memory|propose_memory|correct_memory|complete_task)\b|\bthe tool\b(?!s)|\bid \d+|\bmemory (?:fact|line|entry|note|tool)\b|\[memory|\bmood line\b|<one of the moods>|<0[–-]1>|\bon its own line\b/i;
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

function lineAt(text: string, start: number): string {
  const end = text.indexOf("\n", start);
  return text.slice(start, end < 0 ? text.length : end);
}

function isDirectiveLine(line: string): boolean {
  const trimmed = line.trim();
  return /^(?:summon|hand_back)\s/i.test(trimmed) || isMemoryLine(trimmed) || DONE_LINE.test(trimmed) || FIX_LINE.test(trimmed);
}

/** Drop finished narration sentences; `final` closes the last one. */
export function dropNarration(text: string, final: boolean): string {
  if (!/[#_[<(]|\bthe tool\b|\bid \d|memory (?:fact|line|entry|note|tool)|mood line|on its own line/i.test(text) && !mayHoldHint(text)) return text;
  let out = "";
  let cursor = 0;
  for (const start of sentenceStarts(text)) {
    if (start < cursor) continue;
    const end = sentenceEnd(text, start) ?? (final ? text.length : null);
    if (end == null) break;
    const sentence = text.slice(start, end);
    // Directive lines (summon, remember, done, fix) are the gate's business, never bookkeeping speech.
    if (isDirectiveLine(lineAt(text, start))) continue;
    if ((openerOf(sentence) === "yes" && NARRATION_MARK.test(sentence)) || isHintSentence(sentence)) {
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
  const open = text.slice(last);
  return openerOf(open) === "no" && !couldBeHint(open) ? null : last;
}

/*
 * Sentences copied out of the hub's own hints ("They're hurting. Be with them;
 * don't fix it."): never hers to say. Read from turn-context.ts so they stay in
 * step with the hints. An open sentence that could still be one is held.
 */
const HINT_SENTENCES = new Set(
  Object.values(MOMENT_HINTS)
    .flatMap((hint) => hint.split(/(?<=[.!?])\s+/))
    .map(normalizeSentence)
    .filter((sentence) => sentence.length >= 12),
);

function normalizeSentence(text: string): string {
  return text.toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, " ").trim();
}

function isHintSentence(sentence: string): boolean {
  // A line pointing them to help is never taken out, even if it echoes a hint's example.
  return HINT_SENTENCES.has(normalizeSentence(sentence)) && !HELP_SAID.test(sentence);
}

function couldBeHint(open: string): boolean {
  const head = normalizeSentence(open);
  if (!head) return false;
  for (const hint of HINT_SENTENCES) if (hint.startsWith(head)) return true;
  return false;
}

function mayHoldHint(text: string): boolean {
  const lower = text.toLowerCase();
  for (const hint of HINT_SENTENCES) if (lower.includes(hint.slice(0, 12))) return true;
  return false;
}

/*
 * Lines that narrate the hub's instructions instead of talking: a `[context]`
 * line, anything about "the mood line", her mood written as a question or a
 * trailing-off thought ("neutral? No, this is a real emergency.", "Mood:
 * neutral... actually no."), the template itself, or "First line, on its
 * own: …". A mood line followed by a hint in brackets keeps only the words
 * ("(emergency list: self-harm)" goes). Lines that could still become one
 * are held whole until they end.
 */
const MOOD_WORDS = [...MOODS, "sad", "scared", "worried", "anxious", "calm", "upset", "nervous", "excited", "embarrassed", "annoyed", "soft", "tender", "afraid", "concerned"];
const MOOD_ALT = [...new Set(MOOD_WORDS)].join("|");
/** "Mood: neutral... actually no." — the word "mood" opening the line, then a mood word. */
const MOOD_LABELLED = new RegExp(String.raw`^(?:\*\*)?mood(?:\*\*)?\s*[:：]?\s*(?:${MOOD_ALT})\b`, "i");
/** "neutral? No… scared, 0.9": a bare mood id, a stop, and a correction to another id with a number. */
const MOOD_ID_ALT = MOODS.join("|");
const MOOD_SELF_CORRECTION = new RegExp(
  String.raw`^(?:${MOOD_ID_ALT})\s*(?:[?？]|\.{2,}|…)[^\n]*\b(?:${MOOD_ID_ALT})\b[\s,:]*(?:0?\.\d+|1(?:\.0+)?|0)(?![\d.]*\d)`,
  "i",
);
/** A line is judged on its first 120 characters, so a streamed line is judged the same as a whole one. */
const LINE_JUDGED_AT = 120;
/** Brackets copied from a hint, not speech: "(emergency list: self-harm)". "(just a note: you're doing great)" stays. */
const HINT_BRACKET = /^(\s*)\((?=[^)\n]{0,100}\))[^)\n]*\b(?:emergency list|stage rules?|self-harm|\[context\]|mood line|hint)\b[^)\n]*\)[ \t]*/i;

function isNarratedLine(line: string): boolean {
  const trimmed = line.trim().slice(0, LINE_JUDGED_AT);
  if (!trimmed) return false;
  if (/^\[context\]/i.test(trimmed)) return true;
  if (/\bmood line\b|<one of the moods>|<0[–-]1>|^first line,? on its own\b|\bmood\b[^\n]*\bthe line\b/i.test(trimmed)) return true;
  return MOOD_LABELLED.test(trimmed) || MOOD_SELF_CORRECTION.test(trimmed);
}

/** Could this open line still turn out to be narration? Held whole until it ends (or is judged at 120 characters). */
function mayBeNarratedLine(open: string): boolean {
  const head = open.trimStart();
  if (!head) return false;
  if (head.length >= LINE_JUDGED_AT) return isNarratedLine(head);
  if (isNarratedLine(head)) return true;
  const lower = head.toLowerCase();
  if ("[context]".startsWith(lower) || lower.startsWith("[context]")) return true;
  if ("first line".startsWith(lower) || lower.startsWith("first line")) return true;
  if ("mood".startsWith(lower.replace(/^\*\*/, "")) || /^(?:\*\*)?mood\b/.test(lower)) return true;
  // A lowercase mood id opening the line: "neutral? No…" may turn into narration before the line ends.
  const first = /^[a-z]+/.exec(head)?.[0] ?? "";
  if (first && first === head) return MOODS.some((mood) => mood.startsWith(first));
  return Boolean(first) && (MOODS as readonly string[]).includes(first) && /^[a-z]+\s*(?:[?？.…]|$)/.test(head);
}

/** Drop finished narrated lines and hint brackets; `final` closes the last line. */
export function dropNarratedLines(text: string, final: boolean): string {
  if (!/context|mood|first line|\(|<|[?？…]|\.\./i.test(text)) return text;
  const lines = text.split("\n");
  const out: string[] = [];
  for (const [index, line] of lines.entries()) {
    const closed = index < lines.length - 1 || final;
    if (closed && isNarratedLine(line)) continue;
    // A hint in brackets at a line start (what's left of "mood scared 0.9 (emergency list: …)").
    out.push(closed || !/^\s*\([^)]*$/.test(line) ? line.replace(HINT_BRACKET, "$1") : line);
  }
  return out.join("\n");
}

/** Offset of an open last line that may be narration or a hint bracket (held whole until it ends), or null. */
export function narratedLineHold(text: string): number | null {
  const start = text.lastIndexOf("\n") + 1;
  const open = text.slice(start);
  if (!open) return null;
  if (mayBeNarratedLine(open)) return start;
  if (/^\s*\([^)]{0,100}$/.test(open)) return start;
  return null;
}

/*
 * Ids said out loud from anywhere in a sentence ("Since that was task #9,
 * I'll mark it done."). A sentence that names one mid-way can't be taken back,
 * so the id itself becomes "it": "Since that was it, I'll mark it done."
 * A trailing "task " or "#1" waits a character to see whether an id follows.
 */
const ID_WORDS = "task|fact|memory|preference|development|item|note|entry";
const SAID_ID = new RegExp(String.raw`\b(?:the\s+)?(?:${ID_WORDS})\s*#\s?\d+|#\d+`, "gi");

function replaceIds(text: string): string {
  return text.replace(SAID_ID, (match) => (/^#/.test(match) ? "" : "it")).replace(/[ \t]{2,}/g, " ");
}

/**
 * Spoken ids become "it", except in a sentence that opens like bookkeeping:
 * that one is held whole and dropped by `dropNarration`, which needs the id to know.
 */
export function stripSpokenIds(text: string): string {
  if (!text.includes("#")) return text;
  let out = "";
  let cursor = 0;
  const starts = sentenceStarts(text);
  for (const [index, start] of starts.entries()) {
    const end = starts[index + 1] ?? text.length;
    if (start < cursor) continue;
    const sentence = text.slice(start, end);
    out += text.slice(cursor, start) + (openerOf(sentence) === "no" ? replaceIds(sentence) : sentence);
    cursor = end;
  }
  return out + text.slice(cursor);
}

/** Offset from which the end of `text` could still become a spoken id, or null. */
export function spokenIdHold(text: string): number | null {
  const match = new RegExp(String.raw`(?:\b(?:the\s+)?(?:${ID_WORDS})\s*(?:#\s?\d*)?|#\d*)$`, "i").exec(text);
  if (match) return match.index;
  // A word still arriving that may become one ("tas…").
  const partial = /\b([a-z]{1,11})$/i.exec(text);
  if (partial && ID_WORDS.split("|").some((word) => word.startsWith(partial[1]!.toLowerCase()))) return partial.index;
  return null;
}

/*
 * Her reasoning said out loud before she talks ("The message is 「明日決行する」
 * … so I'll ask what it is before I say anything else.", "Nef should ask
 * first."). Only the lead is read: lines before her first spoken words. A
 * lead line that opens on the message, the owner or the hint loses its
 * sentences up to the last one with a reasoning shape ("so I'll", "I should",
 * "before I say", "the hint says"); one that opens on her own name and a
 * "should" loses those sentences. Nothing after them, nothing that points
 * them to help, and never the whole reply. A lead line that may be one of
 * these is held until it ends, so none of it reaches speech.
 */
const META_SUBJECT =
  /^(?:\*\*)?(?:(?:the|this|their) (?:owner's |user's )?(?:message|hint|context line)\b|the (?:owner|user)\b|they(?:'re| are) (?:asking|saying|telling me)\b|they (?:didn't|did not|haven't|have not|never) (?:answer|repl|respond|say|tell)|they (?:skipped|ignored|dodged|brushed off|sidestepped) (?:my|the|what)\b)/i;
const META_PREFIXES = ["the message", "this message", "their message", "the hint", "the context line", "the owner", "the user", "they're asking", "they are asking", "they didn't", "they haven't", "they never", "they skipped", "they ignored", "they dodged", "they brushed off", "they sidestepped"];
const REASONING =
  /\bso i(?:'ll| will| should| need to| want to| have to|'m (?:not )?going to| am (?:not )?going to|'m not (?:moving on|dropping|letting))\b|\bi should (?:ask|answer|reply|respond|keep|check|say|name|mention|take|treat|go|stay)\b|\bbefore i say\b|\bthe hint (?:says|tells|asks|wants)\b|\bi'll take (?:that|it) at face value\b/i;
/*
 * Her plan for a tool call, said out loud (6 Dec, a Prometheus turn: "The
 * owner is asking about server uptime… I'll pull the health picture."). The
 * owner or user as the one asking is her narrating them to herself; she talks
 * to them as "you". Right after such a sentence, a plan to look something up
 * ("I'll pull…", "Let me check…", "I need to query…") goes with it. A plain
 * "Let me check the disk." on its own is speech and stays.
 */
const OWNER_ASKS =
  /^(?:\*\*)?the (?:owner|user)(?:'s| is| was| has| just| also| now| still)*\s+(?:asking|asked|asks|wants|wanted|would like|requesting|requested|requests|curious|wondering|interested in|looking for)\b/i;
const PLAN =
  /^(?:\*\*)?(?:(?:so|okay|ok|alright|right|first|now),?\s+)?(?:i(?:'ll| will| need to| have to| should| must|'m going to| am going to| want to)|let me|let's)\s+(?:(?:quickly|just|also|go|first|then)\s+)*(?:check|pull|look|grab|get|fetch|query|run|see|find|read|use|dig|scan|peek|search|gather|have a look|take a look)\b/i;
const THIRD_PERSON_VERB = String.raw`(?:should|needs? to|must|has to|is going to|wants to|will (?:ask|answer|reply|respond|say|tell|check)|decides|replies|responds|answers)`;

function plainHead(text: string): string {
  return text.trim().replace(/^\*\*/, "").replace(/[’‘]/g, "'");
}

/** "Nef should ask first.": her own name and a deliberating verb. */
function namesHerself(sentence: string, names: string[]): boolean {
  const head = plainHead(sentence);
  return names.some((name) => new RegExp(String.raw`^${escapeRe(name)}\s+${THIRD_PERSON_VERB}\b`, "i").test(head));
}

/** Could this open lead line still turn out to open with her reasoning? Held whole until it ends. */
function mayBeMetaLine(open: string, names: string[]): boolean {
  const head = plainHead(open).toLowerCase();
  if (!head) return false;
  if (META_SUBJECT.test(head) || namesHerself(head, names)) return true;
  if (META_PREFIXES.some((prefix) => prefix.startsWith(head) || head.startsWith(`${prefix} `))) return true;
  return names.some((name) => {
    const lower = name.toLowerCase();
    if (lower.startsWith(head)) return true;
    // Her name and a word still arriving: wait for the word.
    return head.startsWith(`${lower} `) && /^\S*$/.test(head.slice(lower.length + 1)) && !head.endsWith(" ");
  });
}

/** Offsets of the sentences in `line`: [start, end) pairs, the last running to the line end. */
function lineSentences(line: string): [number, number][] {
  const out: [number, number][] = [];
  const re = /[.!?。！？…]+["」』）)]*(?=\s|$)/g;
  let start = 0;
  for (const match of line.matchAll(re)) {
    const end = match.index + match[0].length;
    out.push([start, end]);
    start = end;
  }
  if (start < line.length) out.push([start, line.length]);
  return out;
}

/** How much of a closed lead line is her reasoning (an offset into the line, 0 for none). */
function metaCut(line: string, names: string[]): number {
  const sentences = lineSentences(line);
  const first = sentences[0];
  if (!first) return 0;
  const text = (range: [number, number]) => line.slice(...range);
  let cut = 0;
  if (META_SUBJECT.test(plainHead(text(first)))) {
    // "The hint says this is an emergency, so I'm putting that first: call…": only the lead clause goes.
    const clause = /^[^:]*\b(?:so i(?:'m| am| will|'ll)|the hint (?:says|tells|asks|wants))\b[^:]*:\s*/i.exec(text(first));
    if (clause && HELP_SAID.test(text(first)) && !HELP_SAID.test(clause[0])) return first[0] + clause[0].length;
    // Up to the last sentence with a reasoning shape, stopping at any help.
    // Stops at the first sentence that is neither reasoning nor about the message, so help
    // worded without HELP_SAID words ("Go to the hospital now.") is never cut.
    for (const [index, range] of sentences.entries()) {
      if (HELP_SAID.test(text(range))) break;
      if (REASONING.test(text(range)) || OWNER_ASKS.test(plainHead(text(range))) || (cut === range[0] && PLAN.test(plainHead(text(range))))) cut = range[1];
      else if (index > 0 && !META_SUBJECT.test(plainHead(text(range)))) break;
    }
  } else if (namesHerself(text(first), names)) {
    for (const range of sentences) {
      if (HELP_SAID.test(text(range)) || !(namesHerself(text(range), names) || REASONING.test(text(range)))) break;
      cut = range[1];
    }
  }
  return cut ? cut + /^\s*/.exec(line.slice(cut))![0].length : 0;
}

/** The span of leading reasoning to drop, and an open lead line to hold. */
function metaLead(text: string, final: boolean, names: string[]): { from: number; to: number; hold: number | null } {
  let pos = 0;
  let from = -1;
  let to = -1;
  const result = (hold: number | null) => {
    if (from < 0 || to <= from) return { from: 0, to: 0, hold };
    // Never empty a reply: if nothing but her reasoning is there at the end, keep it all.
    if (final && !text.slice(to).trim() && !text.slice(0, from).trim()) return { from: 0, to: 0, hold };
    return { from, to, hold };
  };
  while (pos <= text.length) {
    const newline = text.indexOf("\n", pos);
    const closed = newline >= 0 || final;
    const end = newline >= 0 ? newline : text.length;
    const line = text.slice(pos, end);
    if (!closed) return result(mayBeMetaLine(line, names) ? pos : null);
    if (!line.trim()) {
      if (newline < 0) break;
      pos = newline + 1;
      continue;
    }
    const cut = metaCut(line, names);
    if (!cut) break;
    if (from < 0) from = pos;
    if (cut < line.length) {
      to = pos + cut;
      break;
    }
    to = newline < 0 ? text.length : newline + 1;
    if (newline < 0) break;
    pos = newline + 1;
  }
  return result(null);
}

/** Drop her leading reasoning, and any later line that opens on the owner asking; `final` closes the last line. */
export function dropMetaLead(text: string, final: boolean, names: string[]): string {
  const { from, to } = metaLead(text, final, names);
  return dropOwnerNarration(to > from ? text.slice(0, from) + text.slice(to) : text, final);
}

/** Offset of an open line that may be her reasoning (held whole until it ends), or null. */
export function metaLeadHold(text: string, names: string[]): number | null {
  const lead = metaLead(text, false, names).hold;
  const owner = ownerNarrationHold(text);
  return lead == null ? owner : owner == null ? lead : Math.min(lead, owner);
}

/*
 * Past the lead, too: a tool round's words start a new line, so planning
 * before a later call ("The owner also asked about CPU. I need to check the
 * processes next.") is a line of its own. A closed line that opens on the
 * owner or user asking loses its sentences up to the last one of that shape
 * (a plan right after it included); the whole line, newline and all, when
 * nothing else is on it. Never the whole reply.
 */
function dropOwnerNarration(text: string, final: boolean): string {
  if (!/\bthe (?:owner|user)\b/i.test(text)) return text;
  const lines = text.split("\n");
  const out: string[] = [];
  let changed = false;
  for (const [index, line] of lines.entries()) {
    const closed = index < lines.length - 1 || final;
    const cut = closed && OWNER_ASKS.test(plainHead(line)) ? metaCut(line, []) : 0;
    if (!cut) {
      out.push(line);
      continue;
    }
    changed = true;
    // A line that was all narration goes with its newline; the last line leaves an empty end.
    if (cut < line.length) out.push(line.slice(cut));
    else if (index === lines.length - 1) out.push("");
  }
  if (!changed) return text;
  const result = out.join("\n");
  // Never empty a reply: if that was all she said, keep it at the end.
  return final && !HAS_WORDS.test(result) ? text : result;
}

/** An open line that may yet open on the owner or user asking: held whole until it ends. */
function ownerNarrationHold(text: string): number | null {
  const start = text.lastIndexOf("\n") + 1;
  const head = plainHead(text.slice(start)).toLowerCase();
  if (!head) return null;
  return ["the owner", "the user"].some((prefix) => prefix.startsWith(head) || head.startsWith(prefix)) ? start : null;
}

/*
 * Her plan for a lookup, said as she starts a round (live check, 6 Dec: "Battery
 * and memory are a separate check, and I only have the system overview and
 * process list from here, so I'll pull those now." before a System Analyzer
 * call). Read only in a round's lead line: the reply's first line, or the
 * first line after a tool round. A sentence there that plans a lookup ("so
 * I'll pull those", "I need to check the processes", "I'll query it", "let
 * me check the system connector") is dropped; one that only names a
 * connector or the tool is an answer and stays; each sentence of that line is held until
 * it ends (speech goes by sentences anyway). A plain "Let me check the disk
 * and battery." is speech and stays, as does "so I'll check in tomorrow".
 */
const PLAN_FILLER = String.raw`(?:(?:quickly|just|also|go|first|then|now|and)\s+)*`;
const LOOKUP_VERB = String.raw`(?:pull|fetch|query|look(?!\s+(?:after|forward|out for))|check(?!\s+(?:in|back|on you|up on you)\b)|dig|scan|search|run (?:a |the |some )?(?:check|query|scan|search))`;
const PLAN_SHAPES = [
  // "…, so I'll pull those now", "then I'll check the processes".
  new RegExp(String.raw`\b(?:so|then|first)\s*,?\s+(?:i(?:'ll| will|'m going to| am going to| need to| should| have to| must)|let me)\s+${PLAN_FILLER}${LOOKUP_VERB}\b`, "i"),
  // "I need to check the processes next.", "I should pull uptime first."
  new RegExp(String.raw`^(?:(?:okay|ok|alright|right|first|now),?\s+)?i(?: need to| have to| should| must|'m going to| am going to)\s+${PLAN_FILLER}${LOOKUP_VERB}\b`, "i"),
  // "I'll pull the health picture.", "I'll query Prometheus."
  new RegExp(String.raw`^(?:(?:okay|ok|alright|right|first|now),?\s+)?(?:i'll|i will|let me)\s+${PLAN_FILLER}(?:pull|fetch|query)\b`, "i"),
  // Her tools by name in a plan: "Let me check the system connector.", "I'll use the tool." Naming one
  // alone is an answer, not a plan ("System Analyzer shows 82 GB free.", "Connectors are off right now.").
  new RegExp(
    String.raw`^(?:(?:okay|ok|alright|right|first|now|so),?\s+)?(?:i'll|i will|let me|i need to|i have to|i'm going to|i am going to)\s+${PLAN_FILLER}(?:${LOOKUP_VERB}|use|call|ask|try|open|read)\b.*\b(?:connectors?|system analyzer|top_processes|tool calls?|the tool)\b`,
    "i",
  ),
];

/**
 * Where her lookup stands, said before she makes it (21 Dec: "I haven't actually checked LifeOS yet, so I can't say for
 * sure." just after a reply that had read it): about her steps, never the owner's answer. Kept when its line ends in an
 * offer or a question ("I haven't looked at next week yet, want me to?").
 */
const NOT_LOOKED_YET = /^(?:(?:okay|ok|alright|right|so|well|actually|honestly),?\s+)?i\s+(?:haven't|have\s+not|didn't|did\s+not)\s+(?:actually\s+|really\s+|properly\s+|even\s+)?(?:check(?:ed)?|look(?:ed)?(?:\s+(?:at|in|into|through))?|open(?:ed)?|read|pull(?:ed)?|search(?:ed)?)\b.*\byet\b/i;
const OFFER_OR_QUESTION = /[?？]\s*$|\bwant\s+me\b|\bshall\s+i\b|\bshould\s+i\b|\bif\s+you\s+(?:want|like)\b/i;

function isPlanSentence(sentence: string): boolean {
  const head = plainHead(sentence);
  return PLAN_SHAPES.some((shape) => shape.test(head));
}

/**
 * Drop lookup plans from the lead line that starts at `from` (everything
 * before it is already out); `final` closes it, and so does
 * `lastLineClosed` (the stream's newline came, though a filter before this one
 * still holds it). `hold` is where an open sentence of that line starts, or
 * null. Never empties a reply.
 */
export function dropPlans(text: string, final: boolean, from = 0, lastLineClosed = false): { text: string; hold: number | null } {
  const start = from + /^\s*/.exec(text.slice(from))![0].length;
  if (start >= text.length) return { text, hold: null };
  const newline = text.indexOf("\n", start);
  const lineEnd = newline < 0 ? text.length : newline;
  const line = text.slice(start, lineEnd);
  const closedLine = newline >= 0 || final || lastLineClosed;
  const pieces = lineSentences(line);
  let kept = "";
  let open: string | null = null;
  let dropped = false;
  for (const [index, range] of pieces.entries()) {
    const piece = line.slice(...range);
    // The line's last piece may still grow until the line closes: held, judged later.
    if (index === pieces.length - 1 && !closedLine) {
      kept += piece;
      // With its spaces: if it's dropped, they go with it.
      if (HAS_WORDS.test(piece)) open = piece;
      break;
    }
    if (isPlanSentence(piece) || (NOT_LOOKED_YET.test(plainHead(piece)) && !OFFER_OR_QUESTION.test(line))) dropped = true;
    else kept += piece;
  }
  const holdIn = (keptLine: string) => (open == null ? null : start + keptLine.length - open.length);
  if (!dropped) return { text, hold: holdIn(kept) };
  // Pieces carry their leading spaces: with the first one gone, the next starts the line.
  kept = kept.replace(/^[ \t]+/, "");
  // A line that was all plan goes with its newline.
  const out = text.slice(0, start) + kept + (!kept.trim() && newline >= 0 ? text.slice(newline + 1) : text.slice(lineEnd));
  // Never empty a reply: if that was all she said, keep it at the end.
  if (final && !HAS_WORDS.test(out)) return { text, hold: null };
  return { text: out, hold: holdIn(kept) };
}

/*
 * Pseudo tool calls: a tool's name written as text instead of called. On
 * 3 Dec Sunny's reply carried "bright_set_reminder: game night" (her old
 * emotion word glued to the tool's name) on a line of its own, shown and
 * spoken. A line that opens with a hub tool's name is dropped whole; a name
 * mid-line goes with its arguments ("(…)", "{…}" or ": …" to the sentence end).
 */

/** Every tool the hub gives a companion (HUB_TOOLS); a test keeps the two in step. */
export const HUB_TOOL_NAMES = ["save_memory", "propose_memory", "complete_task", "correct_memory", "set_reminder", "cancel_reminder", "add_note", "edit_note", "find_notes", "open_view", "open_app", "control_window", "arrange_windows", "copy_to_clipboard", "fill_fields", "control_system", "list_connectors", "connector_invoke", "connector_confirm", "connector_undo"] as const;
/** Every name she may write out as a call: the hub's tools, and LifeOS's add (in her list only while LifeOS takes changes). */
const CALL_NAMES = [...HUB_TOOL_NAMES, "lifeos_add_event"] as const;
const TOOL_ALT = CALL_NAMES.join("|");
/** Markup a pseudo call may sit behind: backticks, bold, a bullet, a bracket. */
const CALL_MARKUP = String.raw`[ \t\`*_>\-•\[(]*`;
const PSEUDO_CALL_LINE = new RegExp(String.raw`^${CALL_MARKUP}(?:(?:\*\*)?mood(?:\*\*)?[: \t]+)?[\w.]*?(?:${TOOL_ALT})\w*`, "i");
/**
 * A name mid-line with its arguments and one space after. Never the space
 * before: that may already be out, and the gate never takes text back.
 */
const TOOL_MENTION = new RegExp(
  String.raw`(?<![\w.])\`?[\w.]*?(?:${TOOL_ALT})\w*\`?(?:[ \t]*\([^)\n]*\)|[ \t]*\{[^}\n]*\}|[ \t]*:[^\n.!?]*)?[ \t]?`,
  "gi",
);
const MAY_NAME_TOOL = new RegExp(TOOL_ALT, "i");
/*
 * A call written out in words at a line start: "Open View: settings.voice."
 * (qwen3:8b through Ollama, 4 Dec). Only with a colon or bracket after, so
 * "Complete task three first" is speech, not a call.
 */
const SPACED_NAMES = CALL_NAMES.map((name) => name.replace(/_/g, " "));
const SPACED_CALL_LINE = new RegExp(String.raw`^${CALL_MARKUP}(?:${SPACED_NAMES.map((name) => name.replace(" ", "[ \\t-]+")).join("|")})[ \t]*[:(]`, "i");

/** An open line that could still become a call written in words: held until the next word decides. */
function mayBecomeSpacedCall(open: string): boolean {
  const head = open.replace(new RegExp(String.raw`^${CALL_MARKUP}`), "").toLowerCase().replace(/[-\t]/g, " ").replace(/ +/g, " ");
  if (!head) return false;
  return SPACED_NAMES.some((name) => name.startsWith(head) || (head.startsWith(name) && /^ ?$/.test(head.slice(name.length))));
}

/** Drop pseudo tool-call lines and tool names; `final` closes the last line. */
export function dropToolCallText(text: string, final: boolean): string {
  if (!MAY_NAME_TOOL.test(text) && !text.split("\n").some((line) => SPACED_CALL_LINE.test(line))) return text;
  const lines = text.split("\n");
  const out: string[] = [];
  for (const [index, line] of lines.entries()) {
    const closed = index < lines.length - 1 || final;
    if (PSEUDO_CALL_LINE.test(line) || SPACED_CALL_LINE.test(line)) {
      // An open line stays (held by the gate) until it ends.
      if (closed) continue;
      out.push(line);
      continue;
    }
    // Mid-line, a name goes with its arguments once the line is closed; until then the gate holds it.
    out.push(closed ? line.replace(TOOL_MENTION, "") : line);
  }
  return out.join("\n");
}

/**
 * Offset from which the end of `text` could still turn into a pseudo call,
 * or null. Held: a line opening with a tool's name until it ends, a name
 * mid-line until the line ends (it goes with its arguments), and a run of
 * letters, digits and underscores still arriving that could yet become one:
 * a line's first word ("bright" → "bright_set_reminder"), or mid-line a
 * prefix of a name ("set_rem", "functions.cancel"). A finished word
 * ("beef.", "Okay ") goes out at once: her last sentence before a tool call
 * is spoken whole.
 */
export function toolCallHold(text: string): number | null {
  const start = text.lastIndexOf("\n") + 1;
  const open = text.slice(start);
  if (!open) return null;
  // The newline before it waits too: if the line turns out to be a directive, the gate holds that newline.
  const lineHold = Math.max(0, start - 1);
  if (PSEUDO_CALL_LINE.test(open) || SPACED_CALL_LINE.test(open) || mayBecomeSpacedCall(open)) return lineHold;
  // A name mid-line: held from there to the line's end, when it's taken out with its arguments.
  const named = new RegExp(String.raw`(?<![\w.])\`?[\w.]*?(?:${TOOL_ALT})`, "i").exec(open);
  if (named) return start + named.index;
  const run = /(?<![\w.])[\w.]+$/.exec(open);
  if (!run) return null;
  const word = run[0];
  // "beef." is finished; only a namespace waits for the name after its dot ("functions.").
  if (word.endsWith(".") && !NAMESPACE_DOT.test(word)) return null;
  if (new RegExp(String.raw`^${CALL_MARKUP}$`).test(open.slice(0, run.index))) return lineHold;
  return mayBecomeToolName(word) ? start + run.index : null;
}

/** Where a model writes its tools from: "functions.set_reminder". */
const NAMESPACE_DOT = /^(?:functions|tools|default_api)\.$/i;
const NAME_STARTS = [...CALL_NAMES, "functions.", "tools.", "default_api."];

/** A run still arriving could become a hub tool's name: it, or the part after a "_" or ".", begins one. */
function mayBecomeToolName(run: string): boolean {
  const lower = run.toLowerCase();
  for (let at = 0; at < lower.length; at += 1) {
    if (at > 0 && lower[at - 1] !== "_" && lower[at - 1] !== ".") continue;
    const tail = lower.slice(at);
    if (tail && NAME_STARTS.some((name) => name.startsWith(tail))) return true;
  }
  // "bright_": nothing ends a word with a glue but a name on its way.
  return /_$/.test(lower);
}

/*
 * A refused memory or reminder call, narrated. The guidance after a refusal
 * says not to report it, but Haiku kept doing so in fresh words (owner,
 * 3 Dec 13:44–13:48: "Hm, that one didn't go through.", "the fish one is only
 * a suggestion until you say yes", "The beef line didn't take, so I'll leave
 * it for now."). Only after a call was refused this turn (the gate is told),
 * and only for what she says after it: a sentence whose subject is the
 * memory, the change or "that one" and whose verb says it failed is dropped
 * whole. "The call didn't go through" and "my plan didn't work out" stay, and
 * a reply is never emptied: with nothing else said, it's kept at the end.
 */
const FAIL_NOUN = "memory|memories|note|notes|line|correction|change|edit|update|save|entry|fix|reminder|one";
/** The thing that failed: "that one", "it", "the beef correction", "your allergy line". */
const FAIL_SUBJECT = String.raw`(?:(?<=^|[,;:—–]\s*|\b(?:and|but|so|because|since|though|hm+|mm+|ah|oh|ugh|sorry|okay|ok)[,\s]+)(?:that one|this one|that|this|it)|\b(?:the|your|my|that|this) (?:[\p{L}'-]+ ){0,3}?(?:${FAIL_NOUN}))`;
/** Where the failing verb's clause ends: "didn't take" yes, "didn't take long" no. */
const CLAUSE_END = String.raw`(?=(?:\s+(?:just now|right now|now|earlier|before|there|then|yet|either|this time|that time|after all|properly|again|on my (?:end|side)))*(?:\s*(?:[,.!?…;:—–)]|$)|\s+(?:and|but|so|because)\b))`;
const FAIL_VERB = String.raw`(?:(?:didn't|did not|hasn't|has not|won't|wouldn't|doesn't|does not)\s+(?:go through|come through|change|take|work|save|stick|update|land|open|load|show up|get (?:saved|changed|updated|through))|(?:wasn't|was not|isn't|is not|hasn't been|has not been)\s+(?:saved|changed|updated|corrected|kept)|failed|got refused|was refused)${CLAUSE_END}`;
const FAILED_SUBJECT = new RegExp(String.raw`${FAIL_SUBJECT}\s+(?:(?:still|really|actually|just|quite)\s+)?${FAIL_VERB}`, "iu");
/** "I couldn't update it", "I wasn't able to change the chicken line". */
const COULD_NOT = new RegExp(
  String.raw`\bi\s+(?:couldn't|could not|can't|cannot|wasn't able to|was not able to|was unable to|didn't manage to|failed to)\s+(?:update|change|save|correct|fix|edit|swap|switch|rewrite|set|cancel)\s+(?:it|that|that one|this|this one|the (?:[\p{L}'-]+ ){0,3}?(?:${FAIL_NOUN})|your (?:[\p{L}'-]+ ){0,2}?(?:${FAIL_NOUN}))${CLAUSE_END}`,
  "iu",
);
/** "the fish one is only a suggestion until you say yes". */
const ONLY_SUGGESTION = /\b(?:is|it's|that's|stays|remains)\s+(?:only|just|still)\s+a\s+suggestion\b/i;
/** 変更できなかった, 保存できなかった, 更新されませんでした, 直せなかった. */
const JP_FAILED = /(?:変更|保存|更新|修正|訂正|記録|登録|メモ|書き換え|設定|取り消し|キャンセル)(?:が|は)?(?:でき|され)(?:なかった|ませんでした|てない|ていない)|直せなかった|書き換えられなかった|反映されなかった/;

export function reportsRefusal(sentence: string): boolean {
  const text = sentence.replace(/[’‘]/g, "'").trim();
  return FAILED_SUBJECT.test(text) || COULD_NOT.test(text) || ONLY_SUGGESTION.test(text) || JP_FAILED.test(text);
}

/** Sentences in `text`: [start, end, closed]. Japanese ends need no space after them. */
function refusalSpans(text: string, final: boolean): [number, number, boolean][] {
  const spans: [number, number, boolean][] = [];
  const re = /[.!?…]+["”’)\]」』]*(?=\s|$)|[。！？]+[」』）]*|\n/g;
  let start = 0;
  for (const match of text.matchAll(re)) {
    const end = match.index + match[0].length;
    // Punctuation at the very end may still grow ("…", "?!"): not closed until something follows.
    if (end === text.length && match[0] !== "\n" && !final) break;
    spans.push([start, end, true]);
    start = end;
  }
  if (start < text.length) spans.push([start, text.length, final]);
  return spans;
}

const HAS_WORDS = /[\p{L}\p{N}]/u;

/**
 * What to drop from `text` after `from` (where the tool round or refusal
 * came; everything before it is already out), and where to hold an open
 * sentence. Never empties a reply.
 */
function dropSentencesAfter(
  text: string,
  from: number,
  final: boolean,
  drop: (sentence: string) => boolean,
  /** Whether an open sentence, as far as it's come, could still be dropped; unset, any open sentence with words is held. */
  mayDrop?: (open: string) => boolean,
): { out: string; hold: number | null } {
  const tail = text.slice(from);
  const spans = refusalSpans(tail, final);
  const dropped: [number, number][] = [];
  let kept = HAS_WORDS.test(text.slice(0, from));
  let hold: number | null = null;
  for (const [start, end, closed] of spans) {
    const lead = /^\s*/.exec(tail.slice(start, end))![0].length;
    const sentence = tail.slice(start + lead, end);
    if (!closed) {
      // An open sentence after a refusal waits until it ends: it may be one.
      if (HAS_WORDS.test(sentence) && (!mayDrop || mayDrop(sentence))) hold = from + start + lead;
      continue;
    }
    if (drop(sentence)) dropped.push([start + lead, end + (/^[ \t]*/.exec(tail.slice(end))![0].length)]);
    else if (HAS_WORDS.test(sentence) && !isDirectiveLine(sentence)) kept = true;
  }
  if (!dropped.length) return { out: text, hold };
  // Never empty a reply: until she says something else, hold; at the end, keep it all.
  if (!kept) return final ? { out: text, hold: null } : { out: text, hold: from + dropped[0]![0] };
  let out = text.slice(0, from);
  let cursor = 0;
  for (const [start, end] of dropped) {
    out += tail.slice(cursor, start);
    cursor = end;
  }
  out += tail.slice(cursor);
  // The hold moves with the text taken out before it.
  const removed = dropped.reduce((sum, [start, end]) => sum + end - start, 0);
  return { out, hold: hold == null ? null : hold - removed };
}

/**
 * Drop sentences after `from` that report a refused memory or reminder call;
 * `final` closes the last one. `hold` is where an open sentence after `from`
 * starts in the returned text (it may still be one), or null.
 */
export function dropRefusalNarration(text: string, final: boolean, from = 0): { text: string; hold: number | null } {
  const { out, hold } = dropSentencesAfter(text, from, final, reportsRefusal);
  return { text: out, hold: final || hold == null ? null : Math.min(hold, out.length) };
}

/**
 * Drop whole sentences after `from` that `drop` picks (reply-shape.ts uses it for lines said in recent
 * replies); `hold` as in `dropRefusalNarration`. Never empties a reply.
 */
export function dropSentencesWhere(
  text: string,
  final: boolean,
  from: number,
  drop: (sentence: string) => boolean,
  mayDrop?: (open: string) => boolean,
): { text: string; hold: number | null } {
  const { out, hold } = dropSentencesAfter(text, from, final, drop, mayDrop);
  return { text: out, hold: final || hold == null ? null : Math.min(hold, out.length) };
}

/**
 * Where the first finished sentence that `pick` takes starts, or null: held from there until the reply ends
 * (directive-gate.ts `holdToEnd`). An open sentence isn't read yet.
 */
export function firstSentenceWhere(text: string, pick: (sentence: string) => boolean): number | null {
  for (const [start, end, closed] of refusalSpans(text, false)) {
    if (!closed) continue;
    const lead = /^\s*/.exec(text.slice(start, end))![0].length;
    if (pick(text.slice(start + lead, end).trim())) return start + lead;
  }
  return null;
}

/** `text` without the sentences `pick` takes, and those sentences. Unlike `dropSentencesWhere`, it may empty it. */
export function removeSentencesWhere(text: string, pick: (sentence: string) => boolean): { text: string; removed: string[] } {
  const removed: string[] = [];
  let out = "";
  for (const [start, end] of refusalSpans(text, true)) {
    const piece = text.slice(start, end);
    const lead = /^\s*/.exec(piece)![0];
    const sentence = piece.slice(lead.length).trim();
    if (sentence && pick(sentence)) {
      removed.push(sentence);
      out += lead.includes("\n") ? "\n" : lead;
      continue;
    }
    out += piece;
  }
  return { text: HAS_WORDS.test(out) ? out.replace(/\n{3,}/g, "\n\n") : "", removed };
}

/*
 * Her reply said again after a tool round. On 3 Dec (live check) Yuri's words
 * after a refused call started her whole reply over in other words ("Mutton
 * and pork, Yuri approves wholeheartedly." then "Mutton and pork, I approve
 * wholeheartedly."): the owner heard it twice. After a tool round, a sentence
 * that says again one she already said this reply is dropped.
 */
function sentenceWords(sentence: string): Set<string> {
  return new Set(
    (sentence.toLowerCase().replace(/[’‘]/g, "'").match(/[\p{L}\p{N}][\p{L}\p{N}'-]*/gu) ?? [])
      .map((word) => word.replace(/'s$/, ""))
      .filter((word) => word.length >= 3 && !REPEAT_STOP.has(word))
      // "approves" and "approve": one word.
      .map((word) => (word.length > 3 && !word.endsWith("ss") ? word.replace(/s$/, "") : word)),
  );
}
const REPEAT_STOP = new Set("the and that this with you your for are was were have has had but not just it's i'm i'll i've love".split(" "));

/** The sentences she has already said, as word sets, for `dropRepeats`. */
export function heardSentences(text: string, names: string[] = []): Set<string>[] {
  const own = new Set(names.map((name) => name.toLowerCase()));
  return refusalSpans(text, true)
    .map(([start, end]) => new Set([...sentenceWords(text.slice(start, end))].filter((word) => !own.has(word))))
    .filter((words) => words.size >= 3);
}

/** Says again one she already said: most of its words are in one of `heard` (her own name aside). */
function repeatsHeard(sentence: string, heard: Set<string>[], names: string[] = []): boolean {
  const own = new Set(names.map((name) => name.toLowerCase()));
  const words = [...sentenceWords(sentence)].filter((word) => !own.has(word));
  if (words.length < 3) return false;
  return heard.some((before) => {
    const shared = words.filter((word) => before.has(word)).length;
    return shared >= 3 && shared / Math.min(words.length, before.size) >= 0.7;
  });
}

/** Drop sentences after `from` that repeat what she said before it; `hold` as in `dropRefusalNarration`. */
export function dropRepeats(text: string, final: boolean, from: number, heard: Set<string>[], names: string[] = []): { text: string; hold: number | null } {
  const { out, hold } = dropSentencesAfter(text, from, final, (sentence) => repeatsHeard(sentence, heard, names));
  return { text: out, hold: final || hold == null ? null : Math.min(hold, out.length) };
}

/*
 * UUIDs (8-4-4-4-12 hex) never reach her shown or spoken words, from any connector (8 Dec: "The sync test
 * is 57BB3D6A-5214-4AE3-B0BA01C91577…"). Ids are for tool calls; read aloud they're half a minute of
 * letters. The UUID goes with what only introduces it: a copula right before ("is", "are"), an id word
 * ("ID", "id:", "uuid is"), brackets, quotes or bold around it. Shorter ids are left alone: a GitHub #42, a
 * commit's short hash, a time or a year; so is a link that carries one (a meeting's URL still works).
 *
 * Streaming: the end of the text that could still become one (a copula, an id word, an opening bracket,
 * a run of hex with hyphens, or the start of any of them) is held until it's settled, so nothing it would
 * take was already sent. Spaces between the parts (at most three) and marks around it (at most four) are
 * capped, so a long run of either is never searched over and over.
 */
const UUID_BODY = String.raw`[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}`;
/** The start of one still arriving: hex, then hyphens and hex in its shape. */
const UUID_BODY_START = String.raw`[0-9a-f]{1,8}(?:-[0-9a-f]{0,4}(?:-[0-9a-f]{0,4}(?:-[0-9a-f]{0,4}(?:-[0-9a-f]{0,12})?)?)?)?`;
const UUID_COPULAS = ["is", "are", "was", "were"];
const UUID_LABELS = ["ids", "id", "uuids", "uuid", "identifiers", "identifier"];
const UUID_SP = String.raw`[ \t]{0,3}`;
const UUID_COPULA = String.raw`(?:[ \t]{1,3}(?:${UUID_COPULAS.join("|")})\b)?`;
const UUID_LABEL_HEAD = String.raw`${UUID_SP}[(\[]?${UUID_SP}`;
const UUID_LABEL = String.raw`(?:${UUID_LABEL_HEAD}\b(?:${UUID_LABELS.join("|")})\b${UUID_SP}(?:(?:is|are)\b|[:=#])?)?`;
const UUID_OPEN = String.raw`${UUID_SP}[(\[“"'\`*]{0,4}`;
const UUID_CLOSE = String.raw`[)\]”"'\`*]{0,4}`;
/** Not inside a link: its UUID is part of where it goes. */
const UUID_NOT_LINK = String.raw`(?<![0-9a-z-])(?=[0-9a-f]{1,8}(?:-|$))(?<!(?:https?:\/\/|www\.)\S*)`;
/** One UUID, or a few joined by ":" or "/" (an Apple Calendar id is two). */
const UUID_RUN = String.raw`${UUID_BODY}(?:[:/]${UUID_BODY})*`;
/** Settled at the end of the text: nothing after it could carry the run on. */
const UUID_END_FINAL = String.raw`(?![0-9a-z-]|[:/]${UUID_BODY})`;
/** Settled mid-stream: the next character ends it, or a ":" or "/" is followed by what can't start another. */
const UUID_END_OPEN = String.raw`(?=[^0-9a-z:/-]|[:/](?!${UUID_BODY})(?!(?:${UUID_BODY_START})?$))`;
const UUID_SAID = (final: boolean) =>
  new RegExp(String.raw`${UUID_COPULA}${UUID_LABEL}${UUID_OPEN}${UUID_NOT_LINK}${UUID_RUN}${final ? UUID_END_FINAL : UUID_END_OPEN}${UUID_CLOSE}`, "gi");
const UUID_SAID_FINAL = UUID_SAID(true);
const UUID_SAID_OPEN = UUID_SAID(false);
/** Every start of a word but the whole word ("i", "ar" for "are"), longest first. */
const startsOf = (words: string[]) => [...new Set(words.flatMap((word) => [...word].map((_, index) => word.slice(0, index)).filter(Boolean)))].sort((a, b) => b.length - a.length).join("|");
/** The end of the text that may still become one: any start of what `UUID_SAID` takes. */
const UUID_TAIL = new RegExp(
  String.raw`(?:` +
    // A copula still arriving ("i" → "is").
    String.raw`[ \t]{1,3}(?:${startsOf(UUID_COPULAS)})` +
    // An id word still arriving ("(I" → "(ID").
    String.raw`|${UUID_COPULA}${UUID_LABEL_HEAD}(?:\b(?:${startsOf(UUID_LABELS)}))?` +
    // An id word, then its "is" still arriving ("ID i").
    String.raw`|${UUID_COPULA}${UUID_LABEL_HEAD}\b(?:${UUID_LABELS.join("|")})\b${UUID_SP}(?:${startsOf(["is", "are"])})?` +
    // All before the UUID, and as much of it (and any joined to it) as has come.
    String.raw`|${UUID_COPULA}${UUID_LABEL}${UUID_OPEN}(?:${UUID_NOT_LINK}(?:${UUID_BODY}[:/])*(?:${UUID_BODY_START})?)?` +
    String.raw`)$`,
  "i",
);
/** How far back the held end is looked for first (it's at most a few words and one run of UUIDs). */
const UUID_TAIL_WINDOW = 400;
const UUID_PAIRS: Record<string, string> = { ")": "(", "]": "[", "”": "“", '"': '"', "'": "'", "`": "`", "*": "*" };

/** A UUID's match, less the closing marks that close nothing it opened ("(see X)" keeps its ")"). */
function uuidGone(match: string): string {
  const close = /[)\]”"'`*]{0,4}$/.exec(match)![0];
  if (!close) return "";
  const opened = [...match.slice(0, match.length - close.length).replace(/[0-9a-f:/-]+$/i, "")].filter((char) => "([“\"'`*".includes(char));
  let kept = "";
  for (const char of close) {
    const at = opened.lastIndexOf(UUID_PAIRS[char]!);
    if (at >= 0) opened.splice(at, 1);
    else kept += char;
  }
  return kept;
}

/** The text without UUIDs (and what only introduces them). `final: false` leaves one at the very end for `uuidHold`. */
export function stripUuids(text: string, final = true): string {
  if (!/[0-9a-f]{8}-[0-9a-f]{4}-/i.test(text)) return text;
  return text.replace(final ? UUID_SAID_FINAL : UUID_SAID_OPEN, uuidGone);
}

/** Offset from which the end of `text` could still become a UUID (or what introduces one), or null. */
export function uuidHold(text: string): number | null {
  const from = Math.max(0, text.length - UUID_TAIL_WINDOW);
  let tail = UUID_TAIL.exec(text.slice(from));
  let at = tail ? from + tail.index : null;
  // It fills the window, or carries on a run of joined UUIDs from before it: look in all the text.
  if (tail && from > 0 && (tail.index === 0 || /[:/]/.test(text[from + tail.index - 1]!))) {
    tail = UUID_TAIL.exec(text);
    at = tail ? tail.index : null;
  }
  return tail && tail[0].trim() ? at : null;
}

/*
 * Her own machinery, said out loud (16 Dec, a real-model run, all kept in her replies): "That didn't go through,
 * the schema doesn't take that field.", "Trying again with the right fields.", "The reminder format was wrong,
 * so I'm trying once more with the correct trigger.", "The call was refused because of a field name. I'll retry
 * with the parameters that LifeOS accepts." (in English, inside a Japanese chat), "Calling add_event now…",
 * "The context says to confirm the pending change once, now, so I'm calling it.", "The owner said "not yet", so
 * it should cancel.", "I need to confirm the pending Lantern Rite change first". None of it is for the owner.
 *
 * Conservative: a sentence goes only when it talks about the machinery itself: a word for it (schema, field,
 * parameter, the call, a tool's name) beside a retry or a failure, what "the context", "the system" or "the
 * hub" says, the owner in the third person, or a tool's snake_case name. "Let me try again" alone, "the field
 * trip was wrong" and "the owner of that café" stay.
 */
const MACHINE_NOUN = String.raw`(?:schema|parameters?|params|field\s+names?|fields?(?!\s+(?:trip|day|work|test|goal|hockey|notes?|research|guide|marshal|mouse|mice))|json|payload|tool\s+calls?|function\s+calls?|arguments|(?:reminder|date|time)\s+format|trigger)`;
const MACHINE_TROUBLE = String.raw`(?:retry(?:ing)?|re-?try(?:ing)?|try(?:ing)?\s+(?:it\s+|that\s+)?(?:again|once\s+more)|once\s+more|did(?:n['’]?t|\s+not)\s+(?:take|go\s+through|fit|match|work)|does(?:n['’]?t|\s+not)\s+(?:take|accept|fit|match|allow)|was(?:n['’]?t|\s+not)\s+(?:right|accepted|valid|correct)|(?:was|were|got)\s+(?:wrong|refused|rejected|invalid)|failed|refused|rejected|invalid|wrong|(?:right|correct|proper|valid)\s+(?:${MACHINE_NOUN}|names?|ones?))`;
const MACHINE_TALK = new RegExp(String.raw`\b${MACHINE_NOUN}\b[^.!?。！？]*\b${MACHINE_TROUBLE}\b|\b${MACHINE_TROUBLE}\b[^.!?。！？]*\b${MACHINE_NOUN}\b`, "i");
/** What the hub's lines say, quoted as such: "The context says…", "my instructions tell me…". */
const META_SAYS =
  /\b(?:the|my|this|that)\s+(?:context(?:\s+line)?|system\s+prompt|hub)\s+(?:says?|said|tells?|told|asks?|asked|wants?|wanted|requires?|required|is\s+telling|is\s+asking)\b|\baccording\s+to\s+(?:the|my)\s+(?:context|system\s+prompt)\b/i;
/** The owner, in the third person, at a sentence's start: "The owner said “not yet”…". */
const OWNER_THIRD = /^(?:(?:so|and|but|okay|ok)[,]?\s+)?the\s+(?:owner|user)\s+(?:(?:just|already|clearly)\s+)?(?:said|says|wants|wanted|asked|didn['’]?t|did\s+not|hasn['’]?t|has\s+not|gave|replied|answered|is\s+asking)\b/i;
/** Her own steps with a change, named the hub's way: "confirm the pending change", "wasn't a clear yes", "so I'm calling it". */
const CONSENT_STEPS =
  /\b(?:need\s+to|have\s+to|must|going\s+to|let\s+me|i['’]ll|i\s+will|i['’]m)\s+(?:first\s+)?(?:confirm|cancel)(?:ing)?\s+the\s+pending\b|\bpending\s+id\b|\b(?:was(?:n['’]?t|\s+not)|is(?:n['’]?t|\s+not)|not)\s+a\s+clear\s+(?:yes|no)\b/i;
/** The hub, as a doer in her change ("the hub will read it back for your yes"), or her call named as one ("I'm calling it in"). */
const HUB_STEPS =
  /\bthe\s+hub\s+(?:will|would|'ll|is\s+going\s+to|reads?|asks?|needs?|wants?|handles?|checks?|confirms?|sends?|runs?|holds?|keeps?)\b|\b(?:read|reads|reading)\s+(?:it|this|that|them)\s+back\s+(?:to\s+you\s+)?for\s+your\s+(?:yes|ok|okay|go[- ]ahead)\b|\bcall(?:ing|ed)?\s+it\s+in\b/i;
/** A tool or action named the hub's way (add_event, connector_confirm): only names the hub knows, never any snake_case ("get_user" is code). */
const TOOL_NAMED = new RegExp(String.raw`\b(?:${CALL_NAMES.join("|")}|add_event|edit_event)\b`, "i");
/** Her own call, said to have been the wrong one: "I called the wrong thing", "I used the wrong tool". */
const WRONG_CALL = /\bi\s+(?:just\s+)?(?:called|used|ran|tried|picked|hit)\s+the\s+wrong\s+(?:thing|tool|one|action|function|call|connector)\b/i;
/** The same in Japanese: a word for the machinery beside a retry or a failure, or what the context says. */
const JP_MACHINE = /スキーマ|パラメー?タ|フィールド|引数|キー名|JSON|ツール|関数|API|形式|フォーマット|呼び出し/;
const JP_TROUBLE = /再試行|リトライ|もう一度|やり直|試し直|失敗|拒否|弾かれ|通らなかった|合わなかった|間違|正しい/;
const JP_META = /コンテキスト|システムプロンプト|保留中の変更を確認|はっきりした(?:はい|イエス)|ハブ[^。！？!?]*(?:読み上げ|確認)|(?:読み上げ|確認)[^。！？!?]*ハブ/;

/**
 * One sentence of hers is about her own machinery, never for the owner. `broad` adds the wide patterns (a word
 * for the machinery beside a failure, the owner in the third person): only in a reply that made a connector call
 * or got a refused tool result. Elsewhere the owner may be a developer talking about their own code ("The
 * request failed because the JSON payload was invalid."), so only the hub's own vocabulary goes.
 */
export function isMachineryTalk(sentence: string, broad = true): boolean {
  const text = sentence.replace(/[’‘]/g, "'").trim();
  if (!text) return false;
  if (META_SAYS.test(text) || CONSENT_STEPS.test(text) || TOOL_NAMED.test(text) || JP_META.test(text)) return true;
  // The hub as a doer, or her call named as one, only beside the hub's own words for a change ("The hub will be closed
  // on Sunday." and "Calling it in sick was smart." are the owner's world, 16 Dec review).
  if ((HUB_STEPS.test(text) || /\bso\s+i'm\s+calling\s+it\b/i.test(text)) && HUB_WORDS.test(text)) return true;
  if (!broad) return false;
  if (MACHINE_TALK.test(text)) return true;
  // 21 Dec, a live run: "I called the wrong thing there, and nothing was added." after a refused call.
  if (WRONG_CALL.test(text)) return true;
  // The owner in the third person, about the change and her steps with it (never "The owner just said they took pills.").
  if (OWNER_THIRD.test(text) && HUB_ANCHOR.test(text)) return true;
  return JP_MACHINE.test(text) && JP_TROUBLE.test(text);
}

/** The hub's words for a change and its consent: what "the hub will…" or "calling it in" must sit beside to be machinery. */
const HUB_WORDS = /\b(?:read(?:s|ing)?\s+(?:it|this|that|them)\s+back|read[- ]?backs?|your\s+(?:yes|ok|okay|go[- ]?ahead)|go[- ]?ahead|confirm\w*|pending|connectors?|lifeos|calendar|the\s+change|add_event|tool\s+calls?)\b/i;

/** The hub's own words for a change, which "the request", "the user" or "the owner" must sit beside to be machinery. */
const HUB_ANCHOR = /\b(?:cancel\w*|confirm\w*|calling|call\s+it|pending|connectors?|add_event|go[- ]?ahead|clear\s+yes|not\s+yet|read[- ]?back)\b/i;

/** How such a sentence opens: held from here until it ends, so the whole of it can go. The hub's own words, in any reply. */
const NARROW_OPENERS = ["calling", "i'm calling", "i'll call", "the context", "the system", "the hub", "the tool", "i need to confirm", "i have to confirm", "according to"];
/** Openers of the wide patterns: only in a reply that made a connector call or got a refused tool result. */
const BROAD_OPENERS = [
  "that didn't",
  "that did not",
  "that wasn't",
  "that failed",
  "it didn't take",
  "trying again",
  "trying once",
  "retrying",
  "i'll retry",
  "i'll try again",
  "let me retry",
  "let me try again",
  "the first",
  "the call",
  "the schema",
  "the field",
  "the params",
  "the parameters",
  "the format",
  "the reminder format",
];
/** Openers that are everyday words too: they count only beside the hub's own words (pending, connector, read-back…). */
const ANCHORED_OPENERS = ["the request", "the owner", "the user"];

const headOf = (text: string) => text.replace(/^[ \t]*(?:\*\*)?/, "").replace(/^(?:(?:okay|ok|so|and|but|alright)[,.]?\s+)+/i, "").toLowerCase().replace(/[’‘]/g, "'");
const openersFor = (broad: boolean) => (broad ? [...NARROW_OPENERS, ...BROAD_OPENERS, ...ANCHORED_OPENERS] : NARROW_OPENERS);

/**
 * An open sentence that could still be machinery talk: what it opens with so far is, or could still become, one of
 * its openers. Held from its start, so the whole of it can go (what's out is never taken back).
 */
export function mayBeMachineryTalk(open: string, broad = true): boolean {
  const head = headOf(open);
  if (!head) return false;
  // "Okay" and "so" may still lead into one.
  if (/^(?:o|ok|oka|okay|s|so|a|an|and|b|bu|but|al|alr|alri|alrig|alrigh|alright)[,.]?$/.test(head)) return true;
  return openersFor(broad).some((opener) => head.startsWith(opener) || opener.startsWith(head));
}

/** A finished sentence opens like machinery talk (one of its openers), so it was held whole from its start. */
export function opensLikeMachinery(sentence: string, broad = true): boolean {
  const head = headOf(sentence);
  const opens = (opener: string) => head.startsWith(opener) && !/[a-z]/.test(head[opener.length] ?? "");
  if (openersFor(false).some(opens)) return true;
  if (!broad) return false;
  return BROAD_OPENERS.some(opens) || (ANCHORED_OPENERS.some(opens) && HUB_ANCHOR.test(sentence));
}
