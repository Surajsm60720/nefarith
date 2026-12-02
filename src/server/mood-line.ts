import { isMood, moodFor, MOODS, type Mood, type ReplyMood } from "./mood.ts";

/**
 * The reply's hidden mood line, found and removed wherever it is.
 *
 * A reply should open with `mood <id> <intensity>`, but models dress it up
 * ("`mood: Happy (0.6)`", "Mood: happy!", "mood happy 60% ✨"), put speech
 * on the same line ("mood whisper 0.5 Hey… you okay?"), put a tag or a name
 * before it, write a second one mid-reply, or write it in Japanese. None of
 * that may ever be shown, spoken, stored or replayed.
 *
 * `extractMoodLines` is a pure function of the text so far: lines that are
 * decided never change, and a line that could still become a mood line is
 * held back (left out of `text`) until its newline, or 60 characters, settle
 * it. So streaming in any chunk size gives the same result as the whole reply.
 */

/** Past this many characters without a newline, a line is decided on what it has. */
const DECIDE_AT = 60;

/** Words a model reaches for instead of the ids it was given, English and Japanese. */
const SYNONYMS: Record<string, Mood> = {
  sad: "heartbroken",
  hurt: "heartbroken",
  grief: "heartbroken",
  sorrow: "heartbroken",
  amused: "laughing",
  playful: "laughing",
  teasing: "laughing",
  warm: "happy",
  fond: "happy",
  pleased: "happy",
  touched: "happy",
  glad: "happy",
  excited: "happy",
  joyful: "happy",
  embarrassed: "flustered",
  shy: "flustered",
  nervous: "flustered",
  worried: "scared",
  anxious: "scared",
  afraid: "scared",
  concerned: "scared",
  frightened: "scared",
  annoyed: "angry",
  irritated: "angry",
  soft: "whisper",
  tender: "whisper",
  gentle: "whisper",
  quiet: "whisper",
  calm: "neutral",
  focused: "neutral",
  pouty: "jealous",
  嬉しい: "happy",
  うれしい: "happy",
  楽しい: "happy",
  幸せ: "happy",
  笑い: "laughing",
  笑う: "laughing",
  爆笑: "laughing",
  ツンデレ: "tsundere",
  照れ: "flustered",
  照れる: "flustered",
  恥ずかしい: "flustered",
  ドキドキ: "flustered",
  嫉妬: "jealous",
  やきもち: "jealous",
  ヤキモチ: "jealous",
  怒り: "angry",
  ムカつく: "angry",
  イライラ: "angry",
  悲しい: "heartbroken",
  悲しみ: "heartbroken",
  切ない: "heartbroken",
  怖い: "scared",
  こわい: "scared",
  不安: "scared",
  恐怖: "scared",
  ささやき: "whisper",
  囁き: "whisper",
  小声: "whisper",
  普通: "neutral",
  平常: "neutral",
};

const KNOWN = [...MOODS, ...Object.keys(SYNONYMS)];

function moodWord(word: string): Mood | null {
  const lower = word.toLowerCase();
  if (isMood(lower)) return lower;
  return SYNONYMS[lower] ?? SYNONYMS[word] ?? null;
}

const CAST = ["nef", "nefarith", "yuri", "capella", "ellie", "amethyst", "amy", "sonora", "sunny"];
const CAST_RE = CAST.join("|");

/** What may come before the keyword on the same line: wrappers, tags, a name label. */
const LEAD_JUNK = new RegExp(
  `^(?:[ \\t]+|[\`*"'_~>#\\-]+|\\[[^\\]\\n]{0,24}\\]|(?:${CAST_RE})[ \\t]*[:：]|\\*\\*(?:${CAST_RE}):?\\*\\*:?)*`,
  "i",
);
/** Junk still arriving: an open bracket, a bold name, a name not yet followed by its colon. */
function partialJunk(text: string): boolean {
  if (/^\[[^\]\n]{0,24}$/.test(text)) return true;
  if (/^\*\*[a-z]{0,9}:?\*?$/i.test(text)) return true;
  const lower = text.toLowerCase().trimEnd();
  return lower.length > 0 && CAST.some((name) => name.startsWith(lower) || lower === name);
}

const KEYWORDS = ["mood", "ムード", "気分"];
const WORD = /^([a-z]+|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]+)/iu;
/** Between the mood word and its number, the number, and what closes it. */
const NUMBER = /^[ \t]*[)\]）]?[ \t]*[,;:—–\-、，：]*[ \t]*[(\[（]?[ \t]*([0-9０-９]+(?:[.,．][0-9０-９]+)?|[.,．][0-9０-９]+)?[ \t]*([%％])?[ \t]*[)\]）]?/;
/** After the mood: punctuation, emoji, emotion tags, wrappers. */
const TRAILER = /^(?:[ \t.!?…。！？`*"'_~)\]）]|\p{Extended_Pictographic}|\uFE0F|\[emotion:[a-z]*\])+/iu;
/** A trailer still arriving: those, or the start of an emotion tag. */
const TRAILER_PARTIAL = /^(?:[ \t.!?…。！？,`*"'_~)\]）]|\p{Extended_Pictographic}|\uFE0F|\[emotion:[a-z]*\])*(?:\[(?:e(?:m(?:o(?:t(?:i(?:o(?:n(?::[a-z]*)?)?)?)?)?)?)?)?)?$/iu;

/** After an unknown word: a number and a trailer, nothing else ("mood dreamy 0.5**"). */
const UNKNOWN_TAIL = /^[ \t]*[)\]）]?[ \t]*[,;:—–\-、]*[ \t]*[(\[（]?[ \t]*([0-9０-９]+(?:[.,．][0-9０-９]+)?%?|[.,．][0-9０-９]+)[ \t]*[)\]）]?[ \t.!?…*`"'_~]*$/;
const UNKNOWN_TAIL_PARTIAL = /^[ \t]*[)\]）]?[ \t]*[,;:—–\-、]*[ \t]*[(\[（]?[ \t]*[0-9０-９.,．]*%?[ \t]*[)\]）]?[ \t.!?…*`"'_~]*$/;

function toIntensity(number: string | undefined, percent: boolean): number {
  if (!number) return 0.5;
  const ascii = number.replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0)).replace(/[,．]/g, ".");
  let n = Number(ascii);
  if (!Number.isFinite(n)) return 0.5;
  if (percent || n > 10) n /= 100;
  else if (n > 1) n /= 10;
  return n;
}

export type LineVerdict =
  | { kind: "pending" }
  | { kind: "speech" }
  /** `rest`: speech that followed on the same line ("" when the line was only the mood). */
  | { kind: "mood"; word: Mood | null; intensity: number; rest: string };

/**
 * What one line is. `complete`: its newline arrived (or the reply ended, or
 * it's long enough to decide). `lenient`: the first line with words, where a
 * mood without a number ("Mood: happy!") still counts.
 */
export function classifyLine(line: string, complete: boolean, lenient: boolean): LineVerdict {
  const junk = LEAD_JUNK.exec(line)?.[0] ?? "";
  const s = line.slice(junk.length);
  const keyword = KEYWORDS.find((k) => s.toLowerCase().startsWith(k.toLowerCase()));
  if (!keyword) {
    // On the first line only: "neutral 0.3", "`happy: 0.6`", "(scared, 80%)." with the word "mood" left off.
    if (lenient) {
      const bare = bareMoodLine(s, complete);
      if (bare) return bare;
    }
    if (complete) return { kind: "speech" };
    if (!s) return { kind: "pending" };
    if (KEYWORDS.some((k) => k.toLowerCase().startsWith(s.toLowerCase()))) return { kind: "pending" };
    return partialJunk(s) ? { kind: "pending" } : { kind: "speech" };
  }
  const t = s.slice(keyword.length);
  const sep = /^[ \t]*[:：]?[ \t]*[(\[（]?[ \t]*/.exec(t)![0];
  const t2 = t.slice(sep.length);
  // "Moody", "moodboard": the keyword must stand on its own (Japanese needs no space).
  if (keyword === "mood" && !sep && t2) return { kind: "speech" };
  const wordMatch = WORD.exec(t2);
  if (!wordMatch) return !complete && !t2 ? { kind: "pending" } : { kind: "speech" };
  const word = wordMatch[1]!;
  const after = t2.slice(word.length);
  const mood = moodWord(word);
  if (!mood) {
    // An unknown word: on the first line, `mood dreamy 0.5` is still her mood
    // line (taken out, no mood read from it); anywhere else it's prose.
    if (!lenient) {
      if (complete || after) return { kind: "speech" };
      const lower = word.toLowerCase();
      return KNOWN.some((k) => k.startsWith(lower) || k.startsWith(word)) ? { kind: "pending" } : { kind: "speech" };
    }
    if (!complete && UNKNOWN_TAIL_PARTIAL.test(after)) return { kind: "pending" };
    const tail = UNKNOWN_TAIL.exec(after);
    return tail && tail[1] ? { kind: "mood", word: null, intensity: 0.5, rest: "" } : { kind: "speech" };
  }
  if (!after && !complete) return { kind: "pending" };
  const number = NUMBER.exec(after)!;
  const afterNumber = after.slice(number[0].length);
  if (!complete && TRAILER_PARTIAL.test(afterNumber)) return { kind: "pending" };
  const trailer = TRAILER.exec(afterNumber)?.[0] ?? "";
  const rest = afterNumber.slice(trailer.length).replace(/^[ \t,、]+/, "");
  if (!number[1]) {
    // No number: only a bare line ("Mood: happy!") at the top counts; prose stays prose.
    if (!lenient || rest) return { kind: "speech" };
  }
  return { kind: "mood", word: mood, intensity: toIntensity(number[1], Boolean(number[2])), rest };
}

/** Between a bare mood word and its number: spaces, a colon or comma, an opening bracket. */
const BARE_NUMBER =
  /^[ \t]*[:：,、]?[ \t]*[(\[（]?[ \t]*(0?[.,．][0-9０-９]+|[01０１](?:[.,．][0-9０-９]+)?|[0-9０-９]{1,3}[ \t]*[%％])[ \t]*[)\]）]?/;
const BARE_NUMBER_PARTIAL = /^[ \t]*[:：,、]?[ \t]*[(\[（]?[ \t]*[0-9０-９.,．]*[ \t]*[%％]?[ \t]*[)\]）]?$/;

/**
 * A first line that is her mood without the keyword: a mood id or synonym and
 * an intensity, nothing else ("neutral 0.3", "`happy: 0.6`", "(scared, 80%)."),
 * null when it isn't one. Prose stays prose: "Neutral ground, then.",
 * "Happy? me? always.", "Scared? Of course I'm scared." all have words after.
 */
function bareMoodLine(s: string, complete: boolean): LineVerdict | null {
  const open = /^[(\[（][ \t]*/.exec(s)?.[0] ?? "";
  const body = s.slice(open.length);
  const wordMatch = WORD.exec(body);
  // A lone opening bracket may still open "(scared, 80%)".
  if (!wordMatch) return !complete && open && !body ? { kind: "pending" } : null;
  const word = wordMatch[1]!;
  const after = body.slice(word.length);
  const mood = moodWord(word);
  if (!complete && !after) {
    // Still arriving: hold only while it can still be a mood word.
    const lower = word.toLowerCase();
    return KNOWN.some((k) => k.startsWith(lower) || k.startsWith(word)) ? { kind: "pending" } : null;
  }
  if (!mood) return null;
  const number = BARE_NUMBER.exec(after);
  if (!number) {
    if (!complete && BARE_NUMBER_PARTIAL.test(after)) return { kind: "pending" };
    return null;
  }
  const afterNumber = after.slice(number[0].length);
  if (!complete && TRAILER_PARTIAL.test(afterNumber)) return { kind: "pending" };
  const trailer = TRAILER.exec(afterNumber)?.[0] ?? "";
  if (afterNumber.slice(trailer.length).trim()) return null;
  const raw = number[1]!.replace(/[ \t]/g, "");
  const percent = /[%％]$/.test(raw);
  return { kind: "mood", word: mood, intensity: toIntensity(raw.replace(/[%％]$/, ""), percent), rest: "" };
}

/** A line with nothing to say: blank, a fence, tags only, or a name label. */
function isJunkLine(line: string): boolean {
  return (LEAD_JUNK.exec(line)?.[0] ?? "").length === line.length || /^\s*`{3}[\w-]*\s*$/.test(line);
}
const FENCE = /^\s*`{3}[\w-]*\s*$/;
const NAME_LABEL = new RegExp(`^\\s*(?:\\[(?:${CAST_RE})(?: said)?\\]|(?:${CAST_RE})\\s*[:：]|\\*\\*(?:${CAST_RE}):?\\*\\*:?|#{1,3}\\s*(?:${CAST_RE}))\\s*$`, "i");

export type MoodExtraction = {
  /** The reply without mood lines; a line still undecided is left out. */
  text: string;
  /** The mood her first line with words gave: undefined while undecided, null when it had none. */
  mood: ReplyMood | null | undefined;
  /** That mood exactly as she wrote it (before any override), for replaying history. */
  written: string | null;
  /** How many mood lines were taken out. */
  removed: number;
};

/**
 * Take every mood line out of `text`. `agentId` maps tsundere for everyone
 * but Ellie. `final`: the reply has ended, so the last line is complete.
 */
export function extractMoodLines(text: string, agentId: string, final: boolean): MoodExtraction {
  const lines = text.split("\n");
  const out: string[] = [];
  let mood: ReplyMood | null | undefined = undefined;
  let written: string | null = null;
  let removed = 0;
  let seenWords = false;
  /** A fence held back because a mood line may follow it. */
  let heldFence: string | null = null;
  let droppedAfterFence = false;

  for (let i = 0; i < lines.length; i += 1) {
    const full = lines[i]!;
    const isLast = i === lines.length - 1;
    const hasNewline = !isLast;
    const line = full.length > DECIDE_AT ? full.slice(0, DECIDE_AT) : full;
    const complete = hasNewline || final || full.length >= DECIDE_AT;
    const verdict = classifyLine(line, complete, !seenWords);
    if (verdict.kind === "pending") {
      // Hold this line (and a fence just before it) until it settles.
      return { text: finish(out), mood: seenWords ? mood : undefined, written, removed };
    }
    if (verdict.kind === "mood") {
      removed += 1;
      if (!seenWords && mood === undefined) {
        mood = verdict.word ? moodFor(agentId, verdict.word, verdict.intensity) : null;
        written = mood ? `${mood.mood} ${mood.intensity}` : null;
      }
      if (heldFence != null) droppedAfterFence = true;
      heldFence = null;
      if (verdict.rest) {
        const rest = full.length > DECIDE_AT ? verdict.rest + full.slice(DECIDE_AT) : verdict.rest;
        out.push(rest);
        seenWords = true;
      }
      continue;
    }
    // Speech (or junk). A bare name label at the top ("Yuri:", "[Yuri]") is dropped
    // here, so a mood line after it can't leave a stray newline behind.
    if (!seenWords && hasNewline && NAME_LABEL.test(full)) continue;
    if (FENCE.test(full) && hasNewline && !seenWords) {
      // A fence at the top may wrap the mood line; decide once the next line is known.
      if (droppedAfterFence) {
        droppedAfterFence = false;
        continue;
      }
      if (heldFence != null) out.push(heldFence);
      heldFence = full;
      continue;
    }
    if (droppedAfterFence && FENCE.test(full)) {
      droppedAfterFence = false;
      continue;
    }
    droppedAfterFence = false;
    if (heldFence != null) {
      out.push(heldFence);
      heldFence = null;
    }
    out.push(full);
    if (!isJunkLine(full) && full.trim()) {
      if (!seenWords && mood === undefined) mood = null;
      seenWords = true;
    }
  }
  if (heldFence != null && final) out.push(heldFence);
  return { text: finish(out), mood: final && mood === undefined ? null : mood, written, removed };

  function finish(kept: string[]): string {
    // A dropped or held line takes its newline with it; leading blank lines never show.
    return kept.join("\n").replace(/^\s+/, "");
  }
}
