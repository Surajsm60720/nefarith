const DIRECTIVES = ["summon", "hand_back"];

/** True when `line` is, or could still grow into, a summon/hand_back directive. */
function mayBeDirective(line: string): boolean {
  const head = line.trimStart().toLowerCase();
  if (!head) return false;
  return DIRECTIVES.some(
    (word) => word.startsWith(head) || head.startsWith(`${word} `) || head === word,
  );
}

/**
 * Sits between the model stream and the speech reader. A trailing line that
 * could be a handoff directive is held back, so the owner never sees or hears
 * it. `finish` drops it if it really was one; the raw text keeps it for parsing.
 */
export function createDirectiveGate() {
  let raw = "";
  let forwarded = 0;

  function release(final: boolean): string {
    const lastBreak = raw.lastIndexOf("\n");
    const tail = raw.slice(lastBreak + 1);
    const hold = mayBeDirective(tail);
    // Hold the line and its newline while it could still be a directive. On
    // finish, a real directive is dropped; anything else is released.
    let upto = raw.length;
    if (hold && (!final || isDirective(tail))) upto = Math.max(lastBreak, 0);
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

function isDirective(line: string): boolean {
  return /^\s*(summon\s+\S+\s+\S|hand_back\s+\S)/i.test(line);
}
