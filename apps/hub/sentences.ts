export const EMOTIONS = ["default", "quiet", "bright", "concerned"] as const;

export type Emotion = (typeof EMOTIONS)[number];

export type SpokenSentence = {
  index: number;
  emotion: Emotion;
  text: string;
  charStart: number;
};

export type ParsedReply = {
  emotion: Emotion;
  text: string;
  sentences: SpokenSentence[];
};

type Segment = { emotion: Emotion; text: string };
type WeightedChar = { ch: string; emotion: Emotion };

const ABBR = new Set(["mr", "mrs", "ms", "dr", "prof", "sr", "jr", "st", "vs", "etc"]);

export function isEmotion(value: string): value is Emotion {
  return (EMOTIONS as readonly string[]).includes(value);
}

function isPartialEmotionTag(tail: string): boolean {
  if (tail.includes("]")) return false;
  const lower = tail.toLowerCase();
  if ("[emotion:".startsWith(lower)) return true;
  return /^\[emotion:[a-z]*$/i.test(tail);
}

/**
 * "`[emotion:quiet]`" or "*[emotion:bright]*": models sometimes dress the tag
 * up as code or emphasis despite the rules. Unwrapped, the tag strips cleanly;
 * left alone, the wrappers survive as stray "` `" marks.
 */
const WRAPPED_TAG = /(?<![`*])(`+|\*{1,2})(\[emotion:[a-z]+\])\1(?![`*])/gi;

/** Runs of exactly `marker` (not part of a longer run of the same character). */
function markerRuns(text: string, marker: string): number {
  const ch = marker[0]!.replace(/[*]/, "\\*");
  return (text.match(new RegExp(`(?<!${ch})${ch}+(?!${ch})`, "g")) ?? []).filter((run) => run.length === marker.length)
    .length;
}

/**
 * Only markers hugging the tag on both sides count, and only when the first
 * one opens a span: in "`npm test`[emotion:quiet]`ok`" the backtick before
 * the tag closes "npm test", so nothing is unwrapped.
 */
function unwrapTags(text: string): string {
  return text.replace(WRAPPED_TAG, (match, marker: string, tag: string, offset: number) => {
    const lineStart = text.lastIndexOf("\n", offset - 1) + 1;
    const opensSpan = markerRuns(text.slice(lineStart, offset), marker) % 2 === 0;
    return opensSpan ? tag : match;
  });
}

function holdPartialTag(raw: string, final: boolean): string {
  if (final) return raw;
  let held = raw;
  const open = held.lastIndexOf("[");
  if (open >= 0 && isPartialEmotionTag(held.slice(open))) held = held.slice(0, open);
  // A wrapper may still be opening or closing around a tag: "`", "`[emoti",
  // "`[emotion:quiet]". Hold it until the wrapper resolves.
  // "**" is held too: unclosedStar skips bold markers, so "**[emotion:quiet]**"
  // would otherwise stream its first "**" out early.
  held = held.replace(/(?:`+|\*{1,2})(?:\[emotion:[a-z]+\](?:`+|\*{1,2})?)?$/i, (match) =>
    match === "*" ? match : "",
  );
  // An unclosed "*" may be a narrated action still arriving ("*She smiles");
  // hold it until it closes so it is never split into spoken sentences.
  const star = unclosedStar(held);
  return star >= 0 ? held.slice(0, star) : held;
}

/** Index of a single "*" on the last line that has no closing partner yet, or -1. */
function unclosedStar(text: string): number {
  const lineStart = text.lastIndexOf("\n") + 1;
  let open = -1;
  for (let i = lineStart; i < text.length; i += 1) {
    if (text[i] !== "*") continue;
    if (text[i + 1] === "*" || text[i - 1] === "*") continue; // **bold**
    open = open < 0 ? i : -1;
  }
  return open;
}

function appendSegment(segments: Segment[], emotion: Emotion, text: string): void {
  if (!text) return;
  const last = segments[segments.length - 1];
  if (last && last.emotion === emotion) last.text += text;
  else segments.push({ emotion, text });
}

function segmentVisible(visible: string): Segment[] {
  const re = /\[emotion:([a-z]+)\]/gi;
  const segments: Segment[] = [];
  let emotion: Emotion = "default";
  let pos = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(visible)) !== null) {
    const before = visible.slice(pos, match.index).replace(/[ \t]+$/g, "");
    appendSegment(segments, emotion, before);
    const name = match[1]?.toLowerCase() ?? "";
    emotion = isEmotion(name) ? name : "default";
    pos = match.index + match[0].length;
    while (visible[pos] === " " || visible[pos] === "\t") pos += 1;
  }
  appendSegment(segments, emotion, visible.slice(pos));
  if (segments[0]) segments[0].text = segments[0].text.replace(/^\s+/, "");
  for (let i = 1; i < segments.length; i += 1) {
    const prev = segments[i - 1]?.text ?? "";
    const current = segments[i];
    if (!current || !prev || !current.text) continue;
    if (!/\s$/.test(prev) && !/^\s/.test(current.text)) {
      current.text = ` ${current.text}`;
    }
  }
  return segments.filter((segment) => segment.text.length > 0);
}

function wordBefore(chars: WeightedChar[], dotIndex: number): string {
  let word = "";
  let i = dotIndex - 1;
  while (i >= 0 && /[A-Za-z]/.test(chars[i]?.ch ?? "")) {
    word = (chars[i]?.ch ?? "") + word;
    i -= 1;
  }
  return word;
}

function takeSentences(
  chars: WeightedChar[],
  final: boolean,
): { sentences: SpokenSentence[]; open: string; openEmotion: Emotion } {
  const sentences: SpokenSentence[] = [];
  let start = 0;
  let i = 0;
  while (i < chars.length) {
    const ch = chars[i]?.ch ?? "";
    const fullWidth = ch === "。" || ch === "！" || ch === "？";
    if (ch === "." || ch === "!" || ch === "?" || fullWidth) {
      const prev = chars[i - 1]?.ch ?? "";
      const next = chars[i + 1]?.ch;
      const abbrev = !fullWidth && ABBR.has(wordBefore(chars, i).toLowerCase());
      const decimal = /\d/.test(prev) && next !== undefined && /\d/.test(next);
      const atEnd = next === undefined;
      // Japanese full stops end a sentence with no space after them.
      const closesQuote = next === "」" || next === "』";
      // "one.Still" — a stop glued to the next capitalised word still ends a sentence.
      const after = chars[i + 2]?.ch ?? "";
      const glued =
        !fullWidth && /[a-z)]/.test(prev) && /[A-Z]/.test(next ?? "") && /[a-z']/.test(after);
      const boundary =
        !abbrev &&
        !decimal &&
        (atEnd ? final : fullWidth ? !closesQuote : /\s/.test(next) || glued);
      if (boundary) {
        const text = chars
          .slice(start, i + 1)
          .map((item) => item.ch)
          .join("")
          .trim();
        if (text) {
          sentences.push({
            index: sentences.length,
            emotion: chars[i]?.emotion ?? "default",
            text,
            charStart: 0,
          });
        }
        i += 1;
        while (i < chars.length && /\s/.test(chars[i]?.ch ?? "")) i += 1;
        start = i;
        continue;
      }
    }
    i += 1;
  }

  const openChars = chars.slice(start);
  const open = openChars.map((item) => item.ch).join("");
  const openEmotion = openChars.at(-1)?.emotion ?? "default";
  if (final) {
    const text = open.trim();
    if (text) {
      sentences.push({
        index: sentences.length,
        emotion: openChars.at(-1)?.emotion ?? "default",
        text,
        charStart: 0,
      });
    }
    return { sentences, open: "", openEmotion };
  }
  return { sentences, open, openEmotion };
}

function withStarts(sentences: SpokenSentence[]): SpokenSentence[] {
  let cursor = 0;
  return sentences.map((sentence) => {
    const next = { ...sentence, charStart: cursor };
    cursor += sentence.text.length + 1;
    return next;
  });
}

/**
 * "*Yuri turns, smiling.*" — a narrated action opens a sentence and would be
 * read aloud, so it is dropped. Emphasis inside a sentence ("when you *stop*
 * talking") keeps its words and loses only the asterisks. Bold (**x**) stays.
 */
const STAGE_DIRECTION = /(^|[.!?。！？…]\s+|\n\s*)\*(?!\*)([^*\n]{2,300}?)\*(?![*\w])(\s*)/g;
const EMPHASIS = /(?<![*\w])\*(?!\*)([^*\n]{1,120}?)\*(?![*\w])/g;

function stripNarration(text: string): string {
  const unwrapped = unwrapTags(text);
  return unwrapped
    .replace(STAGE_DIRECTION, (_match, lead: string, inner: string, gap: string, offset: number) => {
      // "Something like:\n\n*We're in beta.*" — an italic line introduced by a
      // colon is the draft itself, not narration. Keep its words.
      const before = unwrapped.slice(0, offset + lead.length).replace(/\[emotion:[a-z]+\]\s*$/i, "").trimEnd();
      return /[:：]$/.test(before) ? `${lead}${inner}${gap}` : lead;
    })
    .replace(EMPHASIS, "$1");
}

export function parseSpeech(raw: string, final: boolean): ParsedReply {
  const visible = stripNarration(holdPartialTag(unwrapTags(raw), final));
  const segments = segmentVisible(visible);
  const chars: WeightedChar[] = [];
  for (const segment of segments) {
    for (const ch of segment.text) chars.push({ ch, emotion: segment.emotion });
  }
  const taken = takeSentences(chars, final);
  const sentences = withStarts(taken.sentences);
  const openShown = taken.open.replace(/^\s+/, "").replace(/\s+$/, "");
  const text = [sentences.map((sentence) => sentence.text).join(" "), openShown]
    .filter(Boolean)
    .join(" ")
    .trim();
  const emotion = sentences.at(-1)?.emotion ?? (openShown ? taken.openEmotion : "default");
  return { emotion, text, sentences };
}

/**
 * The reply as the owner should read it: emotion tags and narrated actions
 * removed, but paragraphs and list lines kept (sentences are joined with
 * spaces for speech, which flattens a checklist into one paragraph).
 */
export function displayText(raw: string): string {
  return stripNarration(raw)
    .replace(/[ \t]*\[emotion:[a-z]+\][ \t]*/gi, (match, offset: number, whole: string) => {
      const before = whole[offset - 1];
      const after = whole[offset + match.length];
      // Keep one space between words the tag sat between.
      return before && after && !/\s/.test(before) && !/\s/.test(after) ? " " : "";
    })
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function parseReply(raw: string): ParsedReply {
  return parseSpeech(raw, true);
}

export type SpeechStep = {
  displayDelta: string;
  sentences: SpokenSentence[];
  text: string;
  emotion: Emotion;
  allSentences: SpokenSentence[];
};

function displayDelta(previous: string, next: string): string {
  if (next.startsWith(previous)) return next.slice(previous.length);
  const trimmed = previous.trimEnd();
  if (trimmed === next || next.startsWith(trimmed)) return next.slice(trimmed.length);
  return "";
}

/**
 * Her words up to the last finished sentence or line: a reply cut off at the token cap ends cleanly
 * instead of mid-word. A line break ends a sentence here as it does on screen and in the gate, so a
 * list's finished lines stay and only the last unfinished line goes. A text with no finished sentence
 * or line is kept as it is.
 */
export function trimOpenSentence(text: string): string {
  const trimmed = text.replace(/\s+$/, "");
  // A line break at the very end: the last line is finished.
  if (/\n\s*$/.test(text)) return trimmed;
  let end = -1;
  for (const match of trimmed.matchAll(/[.!?…]+["”’)\]」』]*(?=\s|$)|[。！？]+[」』）]*|\n/g)) end = match.index + match[0].length;
  if (end <= 0 || end === trimmed.length) return trimmed;
  return trimmed.slice(0, end).replace(/\s+$/, "");
}

export function createSpeechReader() {
  let raw = "";
  let sentText = "";
  /**
   * What earlier segments said, frozen at a flush: a flush is a hard sentence
   * boundary, so words after it never re-split what was already handed out
   * ("No peanuts, ever" + " and that's final." stays two sentences).
   */
  let frozen: { text: string; sentences: SpokenSentence[]; emotion: Emotion } = { text: "", sentences: [], emotion: "default" };
  /** How many times each sentence text has been handed out (for speech). */
  const handedOut = new Map<string, number>();

  function step(final: boolean): SpeechStep {
    const parsed = parseSpeech(raw, final);
    const all = [...frozen.sentences, ...parsed.sentences];
    // Track by content, not position: if later text re-splits earlier
    // sentences, nothing already spoken is spoken again.
    const seen = new Map<string, number>();
    const sentences = all.filter((sentence) => {
      const count = (seen.get(sentence.text) ?? 0) + 1;
      seen.set(sentence.text, count);
      if (count <= (handedOut.get(sentence.text) ?? 0)) return false;
      handedOut.set(sentence.text, count);
      return true;
    });
    const text = [frozen.text, parsed.text].filter(Boolean).join(" ");
    const delta = displayDelta(sentText, text);
    sentText = text;
    return {
      displayDelta: delta,
      sentences,
      text,
      emotion: parsed.text ? parsed.emotion : frozen.emotion,
      allSentences: all,
    };
  }

  return {
    push(delta: string) {
      raw += delta;
      return step(false);
    },
    /** The reply is over. `cutOff`: it stopped at the token cap, so a sentence it left open is dropped, never spoken. */
    finish(cutOff = false) {
      if (cutOff) raw = trimOpenSentence(raw);
      return step(true);
    },
    /**
     * The reply pauses (a tool round): hand out the sentence in progress as
     * finished, so it's spoken now, and start a new segment. Nothing is said twice.
     */
    flush() {
      const result = step(true);
      if (raw.trim()) {
        frozen = { text: result.text, sentences: result.allSentences, emotion: result.emotion };
        raw = "";
      }
      return result;
    },
  };
}

/**
 * Past replies as the model sees them: the spoken sentences, without emotion
 * tags. Tags no longer drive anything (the mood line does), and
 * replaying them only taught the model to keep writing them.
 */
export function toModelHistory(
  messages: { role: "user" | "assistant"; content: string; sentences?: string | null }[],
): { role: "user" | "assistant"; content: string }[] {
  return messages.map((message) => {
    if (message.role !== "assistant" || !message.sentences) {
      return { role: message.role, content: message.content };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(message.sentences);
    } catch {
      return { role: message.role, content: message.content };
    }
    if (!Array.isArray(parsed) || parsed.length === 0) {
      return { role: message.role, content: message.content };
    }
    const content = parsed
      .map((sentence) => {
        if (!sentence || typeof sentence !== "object") return "";
        return "text" in sentence && typeof sentence.text === "string" ? sentence.text : "";
      })
      .filter(Boolean)
      .join(" ");
    return { role: "assistant", content: content || message.content };
  });
}
