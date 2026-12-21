import { DONE_LINE, FIX_LINE, isMemoryLine } from "./agents.ts";
import type { ReplyMood } from "./mood.ts";
import { extractMoodLines } from "./mood-line.ts";
import { dropsAsEcho, mayEcho, trimOpenSentence, type EarlierLine } from "./reply-shape.ts";
import { dropMetaLead, dropNarratedLines, dropPlans, dropSentencesWhere, firstSentenceWhere, removeSentencesWhere, firstPersonHold, isMachineryTalk, mayBeMachineryTalk, opensLikeMachinery, firstPersonSelf, dropNarration, dropRefusalNarration, dropRepeats, heardSentences, dropToolCallText, metaLeadHold, narratedLineHold, narrationHold, selfLabelHold, selfNames, spokenIdHold, stripEmoji, stripSelfLabels, stripSpokenIds, stripUuids, toolCallHold, uuidHold } from "./reply-filter.ts";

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
function isFenceOrBlank(line: string): boolean {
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

/** Spoken ids become "it", line by line, leaving directive lines (and lines that may still become one) alone. */
function stripIdsOutsideDirectives(text: string): string {
  if (!text.includes("#")) return text;
  const lines = text.split("\n");
  return lines.map((line, index) => (isDirective(line) || (index === lines.length - 1 && mayBeDirective(line)) ? line : stripSpokenIds(line))).join("\n");
}

/** UUIDs out of every line but a directive (or the last line, while it may become one): no connector's long id is shown or said. */
function stripUuidsOutsideDirectives(text: string, final: boolean): string {
  if (!/[0-9a-f]{8}-[0-9a-f]{4}-/i.test(text)) return text;
  const lines = text.split("\n");
  return lines.map((line, index) => (isDirective(line) || (index === lines.length - 1 && !final && mayBeDirective(line)) ? line : stripUuids(line, final || index < lines.length - 1))).join("\n");
}

function uuidHoldOutsideDirectives(text: string): number | null {
  const lineStart = text.lastIndexOf("\n") + 1;
  if (mayBeDirective(text.slice(lineStart))) return null;
  return uuidHold(text);
}

function idHoldOutsideDirectives(text: string): number | null {
  const lineStart = text.lastIndexOf("\n") + 1;
  if (mayBeDirective(text.slice(lineStart))) return null;
  return spokenIdHold(text);
}

function minOf(a: number | null, b: number | null): number | null {
  return a == null ? b : b == null ? a : Math.min(a, b);
}

export function createDirectiveGate(
  options: {
    moodFor?: string;
    /**
     * Sentences from the chat's recent replies (reply-shape.ts `earlierLines`): one of hers that says one
     * of them again, nearly word for word, is dropped before it's shown, spoken or kept (`dropsAsEcho`).
     */
    earlier?: EarlierLine[];
    /**
     * A connector change is asked for in this turn (read when the reply streams): her sentences that say she's
     * making it now (`promisesChange`, "Adding that now.") are dropped, since nothing is written or held until
     * the hub has it, and every sentence is held until it ends.
     */
    changeTalk?: () => boolean;
    promisesChange?: (sentence: string) => boolean;
    /**
     * In a change turn, her read-back in her own words and her bare consent ask ("Shall I?", 「これで進めていい？」)
     * wait until the reply ends (`holdToEnd`). Then, when the hub reads the change back after her words
     * (`dropHeld`, given what she said), they go: one read-back, one ask. Otherwise they're said as she wrote them.
     */
    holdToEnd?: (sentence: string) => boolean;
    dropHeld?: (said: string) => boolean;
    /** Of the held sentences, those that go when `dropHeld` says so (all of them when not given). */
    dropWhich?: (sentence: string) => boolean;
    /**
     * The reply made a connector call or got a refused tool result (read as it streams): only then do the wide
     * machinery patterns apply ("That didn't go through, the schema…"). Elsewhere only the hub's own words go:
     * the owner may be a developer, and "The request failed because the JSON payload was invalid." is theirs.
     */
    machineryRound?: () => boolean;
    /**
     * A turn about a day's plans (21 Dec): every sentence waits until it ends, and one that says a day has nothing
     * with no read behind it (`holdNothing`) waits for the end of the reply. Then it goes if it still has none
     * behind it: the hub's pass to read that day puts it right instead.
     */
    nothingTurn?: () => boolean;
    holdNothing?: (sentence: string) => boolean;
  } = {},
) {
  let raw = "";
  /**
   * With `moodFor` (the speaker's id) the reply is expected to open with a
   * `mood <id> <intensity>` line. Every mood line, wherever it is and however
   * it's dressed, is held and taken out (apps/hub/mood-line.ts); the first
   * one is her mood: undefined while that's unknown, null when she wrote none.
   */
  let mood: ReplyMood | null | undefined = options.moodFor ? undefined : null;
  /** Her own names: a label made of one ("Nef's note:") is taken out. */
  const names = selfNames(options.moodFor ?? "");
  let written: string | null = null;
  /** `raw` without control tags (and mood lines); everything below reads this. */
  let clean = "";
  let forwarded = 0;
  let leadChecked = false;
  /**
   * Where she was told a memory or reminder call was refused (an offset in
   * `clean`; everything before it is already out), or null. From there a
   * sentence reporting the refusal is dropped (reply-filter.ts).
   */
  let refusedAt: number | null = null;
  /** An open sentence after a refusal, held until it ends: it may report it. */
  let refusalHoldAt: number | null = null;
  /**
   * Where her first tool round came (an offset in `clean`), and what she had
   * said before it: after it, a sentence saying one of those again is dropped.
   */
  let roundAt: number | null = null;
  /**
   * Where each tool round's words start (offsets in `clean`): with the reply's
   * start, each is a round's lead line, where a lookup plan is dropped.
   */
  const roundStarts: number[] = [];
  let planHoldAt: number | null = null;
  let heard: Set<string>[] = [];
  let repeatHoldAt: number | null = null;
  /** An open sentence held until it ends: it may say again a line from a recent reply. */
  let echoHoldAt: number | null = null;
  /** An open sentence held until it ends: it may be her machinery said out loud, or a promise of a change. */
  let machineHoldAt: number | null = null;
  /** Her promises of a change dropped from what's said ("Adding that now."), for the hub's check of what she meant to do. */
  const droppedPromises = new Set<string>();
  /** Where her first read-back or consent ask starts (held to the end), and those taken out at the end. */
  let heldAt: number | null = null;
  let heldDropped: string[] = [];
  /** Where her first unbacked "nothing" (or, in a plans turn, the open sentence) starts: held to the end. */
  let nothingAt: number | null = null;
  /** The reply hit the token cap: at the end, her words stop at the last finished sentence. */
  let cut = false;
  /**
   * Directive lines lifted out of the text between tool rounds: a summon
   * written before a tool call must stay the last line, not get buried (and
   * spoken) under what she says after it. Parsed at the end, never shown.
   */
  const lifted: string[] = [];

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

  function refresh(final: boolean) {
    let base = final ? stripControlTags(raw).replace(/<\/?[a-z_:]*$/i, "") : stripControlTags(raw, false);
    // Emoji never reach display, speech or storage; half an emoji (a lone high surrogate) waits for the rest.
    base = stripEmoji(final ? base : base.replace(/[\uD800-\uDBFF]$/, ""));
    if (!options.moodFor) {
      clean = stripUuidsOutsideDirectives(base, final);
      return;
    }
    // Nothing after an unclosed control tag is read yet: it may hide what comes first.
    const open = final ? null : CONTROL_OPEN.exec(base);
    if (open) base = base.slice(0, open.index);
    const found = extractMoodLines(base, options.moodFor, final);
    const filtered = dropMetaLead(dropNarration(dropNarratedLines(firstPersonSelf(stripSelfLabels(dropToolCallText(found.text, final), names), names, final), final), final), final, names);
    // Ids are stripped outside directive lines only: `done #12` and `fix #3 …` must still parse.
    clean = stripUuidsOutsideDirectives(stripIdsOutsideDirectives(filtered), final);
    // First of the sentence filters, from the start: every offset taken later (tool rounds, a refusal) sits after it.
    echoHoldAt = null;
    if (options.earlier?.length) {
      const echoes = dropSentencesWhere(clean, final, 0, (sentence) => !isDirective(sentence) && dropsAsEcho(sentence, options.earlier!, names), (open) => mayEcho(open, options.earlier!, names));
      clean = echoes.text;
      echoHoldAt = echoes.hold;
    }
    // Her machinery said out loud ("Trying again with the right fields.", "The context says…"), from the start: a
    // sentence that opens like it is held until it ends. In a turn that asks for a change, every sentence is held,
    // and her promise to make it now ("Adding that now.") goes too: nothing is written or held until the hub has it.
    machineHoldAt = null;
    const changeTurn = Boolean(options.changeTalk?.());
    const broad = Boolean(options.machineryRound?.());
    {
      const promised = (sentence: string) => {
        if (!changeTurn || !options.promisesChange?.(sentence)) return false;
        droppedPromises.add(sentence.trim());
        return true;
      };
      const machinery = dropSentencesWhere(
        clean,
        final,
        0,
        (sentence) => !isDirective(sentence) && ((isMachineryTalk(sentence, broad) && (changeTurn || opensLikeMachinery(sentence, broad))) || promised(sentence)),
        (open) => changeTurn || mayBeMachineryTalk(open, broad),
      );
      clean = machinery.text;
      machineHoldAt = machinery.hold;
    }
    // Her own read-back and consent ask wait for the end: the hub's read-back may stand in for both.
    heldAt = null;
    if (changeTurn && options.holdToEnd) {
      const held = (sentence: string) => !isDirective(sentence) && options.holdToEnd!(sentence);
      if (!final) heldAt = firstSentenceWhere(clean, held);
      else {
        heldDropped = [];
        if (firstSentenceWhere(`${clean}\n`, held) != null && options.dropHeld?.(clean)) {
          const taken = removeSentencesWhere(clean, (sentence) => held(sentence) && (options.dropWhich?.(sentence) ?? true));
          clean = taken.text;
          heldDropped = taken.removed;
        }
      }
    }
    nothingAt = null;
    if (options.holdNothing && options.nothingTurn?.()) {
      const unbacked = (sentence: string) => !isDirective(sentence) && options.holdNothing!(sentence);
      if (!final) nothingAt = minOf(firstSentenceWhere(clean, unbacked), dropSentencesWhere(clean, false, 0, () => false, () => true).hold);
      else {
        // Never the whole reply: with nothing else said, it stays.
        const taken = removeSentencesWhere(clean, unbacked);
        if (taken.removed.length && taken.text.trim()) clean = taken.text;
      }
    }
    // Each round's lead line loses its lookup plan ("so I'll pull those now"): the reply's first, then each after a tool round.
    planHoldAt = null;
    // The client ends a round's words with a newline (`closeLine`); the mood-line reader holds it, but the line is done.
    const lineClosed = /\n[ \t]*$/.test(base);
    for (const at of [0, ...roundStarts]) {
      const plans = dropPlans(clean, final, Math.min(at, clean.length), lineClosed);
      clean = plans.text;
      planHoldAt = minOf(planHoldAt, plans.hold);
    }
    refusalHoldAt = null;
    repeatHoldAt = null;
    if (roundAt != null && heard.length) {
      const repeats = dropRepeats(clean, final, Math.min(roundAt, clean.length), heard, names);
      clean = repeats.text;
      repeatHoldAt = repeats.hold;
    }
    // After a connector round (or a refused call) every sentence waits until it ends: one about the call itself goes
    // ("Trying again…"). After a memory or reminder call nothing waits: there's no machinery talk to catch.
    if (roundAt != null && !changeTurn && broad) {
      const after = dropSentencesWhere(clean, final, Math.min(roundAt, clean.length), (sentence) => !isDirective(sentence) && isMachineryTalk(sentence));
      clean = after.text;
      machineHoldAt = minOf(machineHoldAt, after.hold);
    }
    if (refusedAt != null) {
      const refusal = dropRefusalNarration(clean, final, Math.min(refusedAt, clean.length));
      clean = refusal.text;
      refusalHoldAt = refusal.hold;
    }
    // Cut off at the cap: no half sentence is shown, spoken or kept.
    if (final && cut) clean = trimOpenSentence(clean);
    mood = found.mood;
    written = found.written;
  }

  function release(final: boolean): string {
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
    // A line or sentence that could still become her own name label ("Nef's no…") waits for its colon.
    const label = final ? null : selfLabelHold(clean, names);
    // A companion's sentence that opens like bookkeeping ("Task #5 is…") waits until it ends: it may be dropped.
    const narration =
      final || !options.moodFor
        ? null
        : minOf(minOf(minOf(minOf(minOf(narrationHold(clean), narratedLineHold(clean)), idHoldOutsideDirectives(clean)), metaLeadHold(clean, names)), toolCallHold(clean)), minOf(minOf(minOf(minOf(minOf(minOf(minOf(refusalHoldAt, repeatHoldAt), echoHoldAt), planHoldAt), machineHoldAt), heldAt), nothingAt), firstPersonHold(clean, names)));
    // Trailing spaces wait for the next word: an emoji after them may take them away ("sweet 💕." → "sweet.").
    const spaced = final ? clean.length : clean.replace(/[ \t]+$/, "").length;
    // The end that could still become a UUID (or its "is", its "ID") waits: any companion, any connector.
    const uuid = final ? null : uuidHoldOutsideDirectives(clean);
    let upto = Math.min(open ? open.index : clean.length, tool ? tool.index : clean.length, label ?? clean.length, narration ?? clean.length, uuid ?? clean.length, spaced);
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
      refresh(false);
      return release(false);
    },
    /** The reply is over. `cutOff`: it stopped at the token cap, so it ends at her last finished sentence. */
    finish(cutOff = false): string {
      cut = cutOff;
      refresh(true);
      return release(true);
    },
    /** Everything the model wrote, minus control tags and mood lines, for parsing directives (lifted lines last). */
    raw: () => (lifted.length ? `${clean.replace(/\s+$/, "")}\n${lifted.join("\n")}` : clean),
    /** Words she has said so far, without any directive lines. */
    spoken: () => {
      const block = blockStart(clean);
      return (block?.complete ? clean.slice(0, block.offset) : clean).trim();
    },
    /** Take the trailing directive block out of the text (to be parsed at the end), so more words can follow. */
    lift(): string[] {
      const lines = raw.split("\n");
      let end = lines.length;
      while (end > 0 && isFenceOrBlank(lines[end - 1] ?? "")) end -= 1;
      let start = end;
      while (start > 0 && isDirective(lines[start - 1] ?? "")) start -= 1;
      if (start === end) return [];
      const taken = lines.slice(start, end).map((line) => line.trim());
      lifted.push(...taken);
      raw = lines.slice(0, start).join("\n") + (start > 0 ? "\n" : "");
      refresh(false);
      forwarded = Math.min(forwarded, clean.length);
      return taken;
    },
    /**
     * A memory or reminder call was just refused: from what's not yet out, a
     * sentence reporting it ("that one didn't go through") is dropped. Call
     * after `lift`, before her next words.
     */
    /**
     * A tool round just ended: what she says next carries on, so a sentence
     * saying again one she already said is dropped. Call after `lift`.
     */
    noteToolRound() {
      roundStarts.push(forwarded);
      if (roundAt != null) return;
      roundAt = forwarded;
      heard = heardSentences(clean.slice(0, forwarded), names);
    },
    noteRefusal() {
      if (refusedAt == null) refusedAt = forwarded;
    },
    /** Her promises of a change taken out of her words this reply ("Adding that now."). */
    droppedPromises: () => [...droppedPromises],
    /** Her own read-back and consent ask, taken out at the end because the hub read the change back. */
    heldDropped: () => [...heldDropped],
    /** Directive lines found elsewhere (a quiet round's words), parsed with the rest. */
    addLines(lines: string[]) {
      lifted.push(...lines.map((line) => line.trim()).filter(Boolean));
    },
    /** Directive lines lifted or added so far. */
    liftedLines: () => [...lifted],
    /** The mood her first line gave: undefined until known, null when it had none. */
    mood: () => mood,
    /** That mood as she wrote it ("happy 0.6"), for replaying her history. */
    written: () => written,
  };
}
