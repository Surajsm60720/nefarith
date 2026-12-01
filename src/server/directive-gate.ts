const DIRECTIVES = ["summon", "hand_back", "remember", "propose_remember", "done"];

/** True for a complete directive line. */
export function isDirective(line: string): boolean {
  return /^\s*(summon\s+\S+\s+\S|hand_back\s+\S|(?:propose_)?remember:?\s+\S|done\s+#?\d+\s*$)/i.test(line);
}

/**
 * A blank line or a bare code fence (possibly still arriving: "`", "``",
 * "```"). Models sometimes copy a fenced example and close the fence after
 * the summon line; those trailing lines must not hide the directive.
 */
export function isFenceOrBlank(line: string): boolean {
  return /^\s*(?:`{1,3}[\w-]*)?\s*$/.test(line);
}

/** True when `line` is, or could still grow into, a directive. */
function mayBeDirective(line: string): boolean {
  const head = line.trimStart().toLowerCase();
  if (!head) return false;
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

export function createDirectiveGate() {
  let raw = "";
  let forwarded = 0;
  let leadChecked = false;

  /** Offset where the trailing directive block starts, or -1 if there is none. */
  function blockStart(): { offset: number; complete: boolean } | null {
    const lines = raw.split("\n");
    let last = lines.length - 1;
    while (last > 0 && isFenceOrBlank(lines[last] ?? "")) last -= 1;
    if (!mayBeDirective(lines[last] ?? "")) return null;
    let first = last;
    while (first > 0 && isDirective(lines[first - 1] ?? "")) first -= 1;
    const offset = lines.slice(0, first).reduce((sum, line) => sum + line.length + 1, 0);
    const complete = lines.slice(first, last + 1).every(isDirective);
    return { offset, complete };
  }

  function release(final: boolean): string {
    // A reply must never open with a cast name tag ("[Ellie] …"). Hold the
    // opening bracket until we know, then skip the tag if it is one.
    if (!leadChecked) {
      const tag = LEAD_TAG.exec(raw);
      if (tag) {
        forwarded = tag[0].length;
        leadChecked = true;
      } else if (LEAD_TAG_PARTIAL.test(raw) && !final) {
        return "";
      } else if (raw.trim()) {
        leadChecked = true;
      }
    }
    const block = blockStart();
    let upto = raw.length;
    // Hold the block and the newline before it while it could still be one.
    if (block && (!final || block.complete)) upto = Math.max(block.offset - 1, 0);
    const out = raw.slice(forwarded, Math.max(forwarded, upto));
    forwarded = Math.max(forwarded, upto);
    return out;
  }

  return {
    push(delta: string): string {
      raw += delta;
      return release(false);
    },
    finish(): string {
      return release(true);
    },
    raw: () => raw,
  };
}
