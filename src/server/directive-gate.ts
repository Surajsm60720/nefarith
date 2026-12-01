import { DONE_LINE, FIX_LINE, isMemoryLine } from "./agents.ts";
import { isMoodLine, MOODS, mayBeMoodLine, parseMoodLine, type ReplyMood } from "./mood.ts";

/** A first line that meant to be a mood line but isn't one we can read ("mood happy", "Mood: whisper!"). */
const MOOD_LIKE = new RegExp(`^\\s*mood\\s*:?\\s*(?:${MOODS.join("|")})\\b[^\\n]{0,24}$`, "i");

const DIRECTIVES = ["summon", "hand_back", "remember", "propose_remember", "done", "fix"];

/** True for a complete directive line. */
export function isDirective(line: string): boolean {
  return (
    /^\s*(summon\s+\S+\s+\S|hand_back\s+\S)/i.test(line) ||
    isMemoryLine(line) ||
    DONE_LINE.test(line.trim()) ||
    FIX_LINE.test(line.trim())
  );
}

/**
 * Control tags a model sometimes leaks into its text
 * (`<reasoning_effort>0</reasoning_effort>`, `<thinking>…</thinking>`). Never
 * shown, spoken, stored or replayed.
 */
const CONTROL_NAMES = "reasoning_effort|thinking|thinking_mode|max_thinking_length|budget_tokens|effort|antml:[\\w-]+";
/** A control tag name: a known one, or snake_case like `reasoning_effort`. */
const CONTROL_TAG = `(${CONTROL_NAMES}|(?!tool_use|tool_result|function_calls)[a-z]+(?:_[a-z]+)+)`;
const THINKING_PAIR = /<thinking>[\s\S]*?<\/thinking>/gi;
/** A short one-line pair: `<reasoning_effort>0</reasoning_effort>`. */
const SHORT_PAIR = new RegExp(`<${CONTROL_TAG}>[^<\\n]{0,80}<\\/\\1>`, "gi");
const CONTROL_LONE_CLOSE = new RegExp(`<\\/(?:${CONTROL_NAMES})\\s*>`, "gi");
const CONTROL_LONE_OPEN = new RegExp(`<(?:${CONTROL_NAMES})\\s*\\/?>`, "gi");
/** An opening control tag whose close hasn't arrived, or a tag still arriving at the very end. */
const CONTROL_OPEN = new RegExp(`<${CONTROL_TAG}>(?![\\s\\S]*<\\/\\1>)|<\\/?[a-z_:]*$`, "i");

/**
 * Fake tool calls a model sometimes writes even though it has no tools:
 * `<invoke …>…</invoke>`, `<function_calls>`, `<parameter …>`, `<tool_use>`,
 * `<tool_result>`, or a bare `{"command": "…"}` line, usually followed by an
 * error it made up ("error: Tool 'bash' is not available…").
 */
const TOOL_NAMES = "(?:antml:)?(?:invoke|function_calls|parameter|tool_use|tool_result)";
const TOOL_BLOCK = new RegExp(`<(${TOOL_NAMES})\\b[^>]*>[\\s\\S]*?<\\/\\1>`, "gi");
const TOOL_UNCLOSED = new RegExp(`<${TOOL_NAMES}\\b[\\s\\S]*$`, "i");
const TOOL_STRAY = new RegExp(`<\\/?${TOOL_NAMES}\\b[^>]*>`, "gi");
const COMMAND_LINE = /^[ \t]*\{\s*"(?:command|cmd|tool|tool_name|name|input|arguments)"\s*:[^\n]*\}[ \t]*$/gim;
/** Where a fake tool call starts; a streaming reply is held from here to the end. */
const TOOL_START = new RegExp(`<${TOOL_NAMES}\\b|^[ \\t]*\\{\\s*"(?:command|cmd|tool|tool_name|name|input|arguments)"\\s*:`, "im");
/** The made-up error right after a fake call. */
const FAKE_ERROR = /\u0000(?:[ \t]*\n?[ \t]*\n?[ \t]*error\b[^\n]*\b(?:tools?|commands?)\b[^\n]*)?/gi;

function stripToolCalls(text: string): string {
  if (!text.includes("<") && !text.includes("{")) return text;
  const marked = text
    .replace(TOOL_BLOCK, "\u0000")
    .replace(TOOL_UNCLOSED, "\u0000")
    .replace(TOOL_STRAY, "\u0000")
    .replace(COMMAND_LINE, "\u0000");
  if (!marked.includes("\u0000")) return text;
  return marked.replace(FAKE_ERROR, "").replace(/\n{3,}/g, "\n\n").replace(/[ \t]+$/gm, "");
}

/**
 * Remove control tags and fake tool calls. While a reply is still streaming
 * (`final: false`) an opening tag may yet get its close and a fake call its
 * made-up error, so lone opening tags and tool calls stay until the end (the
 * gate holds them back meanwhile).
 */
export function stripControlTags(text: string, final = true): string {
  if (!text.includes("<") && !text.includes("{")) return text;
  const stripped = text.replace(THINKING_PAIR, "").replace(SHORT_PAIR, "").replace(CONTROL_LONE_CLOSE, "");
  return final ? stripToolCalls(stripped.replace(CONTROL_LONE_OPEN, "")) : stripped;
}

/**
 * A blank line or a bare code fence (possibly still arriving: "`", "``",
 * "```"). Models sometimes copy a fenced example and close the fence after
 * the summon line; those trailing lines must not hide the directive.
 */
export function isFenceOrBlank(line: string): boolean {
  return /^\s*(?:`{1,3}[\w-]*)?\s*$/.test(line) || EMOTION_ONLY.test(line);
}

/** A line holding nothing but emotion tags ("[emotion:quiet]"): no words to say or hide behind. */
const EMOTION_ONLY = /^\s*(?:\[emotion:[a-z]+\]\s*)+$/i;
const EMOTION_PARTIAL = /^\s*\[(?:e(?:m(?:o(?:t(?:i(?:o(?:n(?::[a-z]*)?)?)?)?)?)?)?)?$/i;

/** True when `line` is, or could still grow into, a directive. */
function mayBeDirective(line: string): boolean {
  const head = line.trimStart().toLowerCase();
  if (!head) return false;
  // "Fix the bug first." is speech; only `fix #12 …` (or what could still become it) is held.
  if (head.startsWith("fix")) return /^[Ff](?:[Ii](?:[Xx](?::?\s*(?:#\d*(?:\s+(?:[^\sa-z].*)?)?)?)?)?)?$/.test(line.trimStart());
  return DIRECTIVES.some((word) => word.startsWith(head) || head.startsWith(`${word} `) || head.startsWith(`${word}:`) || head === word);
}

/**
 * Sits between the model stream and the speech reader. Trailing lines that are
 * (or could become) directives — summon, hand_back, remember — are held back,
 * so the owner never sees or hears them. `finish` drops them if they really
 * were directives; `raw` keeps everything for parsing.
 */
const CAST_NAMES = "nef|nefarith|yuri|capella|ellie|amethyst|amy|sonora|sunny";
/** A reply opening with a name label: "[Ellie] …", "# Capella", "**Sunny:**", "Amy: …", or "Nef" alone on the first line. */
const LEAD_TAG = new RegExp(
  `^\\s*(?:\\[(?:${CAST_NAMES})(?: said)?\\]|#{1,3}\\s*(?:${CAST_NAMES})\\b[^\\n]*\\n|\\*\\*(?:${CAST_NAMES}):?\\*\\*:?|(?:${CAST_NAMES}):|(?:${CAST_NAMES})[ \\t]*\\n)\\s*`,
  "i",
);
/** Could still become a name label; hold it until it's clear. */
const LEAD_TAG_PARTIAL = /^\s*(?:\[[a-z ]{0,16}|#{1,3}[^\n]{0,24}|\*\*[a-z:]{0,12}|[a-z]{1,9})$/i;

export function createDirectiveGate(options: { moodFor?: string } = {}) {
  let raw = "";
  /**
   * With `moodFor` (the speaker's id) the reply is expected to open with a
   * hidden `mood <id> <intensity>` line. It is held, never forwarded, and
   * parsed: undefined while that's still unknown, null when the reply had none.
   */
  let mood: ReplyMood | null | undefined = options.moodFor ? undefined : null;
  let skipSpace = false;
  /** Where the text after the mood line starts. */
  let moodEnd = 0;
  /** `raw` without control tags; everything below reads this. */
  let clean = "";
  let forwarded = 0;
  let leadChecked = false;

  /** Offset where the trailing directive block in `text` starts, or null if there is none. */
  function blockStart(text: string): { offset: number; complete: boolean } | null {
    const lines = text.split("\n");
    let last = lines.length - 1;
    // An emotion tag still arriving ("[emot") is skipped like a blank: it may close a directive block.
    while (last > 0 && (isFenceOrBlank(lines[last] ?? "") || (last === lines.length - 1 && EMOTION_PARTIAL.test(lines[last] ?? "")))) {
      last -= 1;
    }
    if (!mayBeDirective(lines[last] ?? "")) return null;
    let first = last;
    while (first > 0 && (isDirective(lines[first - 1] ?? "") || EMOTION_ONLY.test(lines[first - 1] ?? ""))) first -= 1;
    const offset = lines.slice(0, first).reduce((sum, line) => sum + line.length + 1, 0);
    const complete = lines.slice(first, last + 1).every((line) => isDirective(line) || EMOTION_ONLY.test(line));
    return { offset, complete };
  }

  /** Read (and swallow) the opening mood line. False while it's still arriving. */
  function takeMood(final: boolean): boolean {
    if (mood !== undefined) return true;
    const newline = clean.indexOf("\n");
    const first = newline < 0 ? clean : clean.slice(0, newline);
    if (newline < 0 && !final) {
      if (mayBeMoodLine(first)) return false;
      mood = null;
      return true;
    }
    mood = parseMoodLine(options.moodFor!, first);
    if (mood || isMoodLine(first) || MOOD_LIKE.test(first)) {
      forwarded = newline < 0 ? clean.length : newline + 1;
      moodEnd = forwarded;
      skipSpace = true;
    }
    return true;
  }

  function release(final: boolean): string {
    if (!takeMood(final)) return "";
    // The reply proper starts after any blank lines that follow the mood line.
    if (skipSpace) {
      while (forwarded < clean.length && /\s/.test(clean[forwarded]!)) forwarded += 1;
      if (forwarded >= clean.length && !final) return "";
      skipSpace = false;
    }
    // A reply must never open with a cast name tag ("[Ellie] …"). Hold the
    // opening bracket until we know, then skip the tag if it is one.
    if (!leadChecked) {
      const head = clean.slice(forwarded);
      const tag = LEAD_TAG.exec(head);
      if (tag) {
        forwarded += tag[0].length;
        leadChecked = true;
      } else if (LEAD_TAG_PARTIAL.test(head) && !final) {
        return "";
      } else if (head.trim()) {
        leadChecked = true;
      }
    }
    // Hold back a control tag that hasn't closed yet; it disappears once it does.
    const open = final ? null : CONTROL_OPEN.exec(clean);
    const tool = final ? null : TOOL_START.exec(clean);
    let upto = Math.min(open ? open.index : clean.length, tool ? tool.index : clean.length);
    // A directive may sit just before that tag.
    const block = blockStart(clean.slice(0, upto));
    // Hold the block and the newline before it while it could still be one.
    if (block && (!final || block.complete)) upto = Math.min(upto, Math.max(block.offset - 1, 0));
    const out = clean.slice(forwarded, Math.max(forwarded, upto));
    forwarded = Math.max(forwarded, upto);
    return out;
  }

  return {
    push(delta: string): string {
      raw += delta;
      clean = stripControlTags(raw, false);
      return release(false);
    },
    finish(): string {
      clean = stripControlTags(raw).replace(/<\/?[a-z_:]*$/i, "");
      return release(true);
    },
    /** Everything the model wrote, minus control tags and the mood line, for parsing directives. */
    raw: () => clean.slice(moodEnd),
    /** The reply's own mood line: undefined until known, null when it had none. */
    mood: () => mood,
  };
}
