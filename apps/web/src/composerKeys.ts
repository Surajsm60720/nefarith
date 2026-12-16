/**
 * What a key press in the message box does: Enter sends, Shift+Enter is a new
 * line, Enter on an empty box does nothing (no browser "fill in this field"
 * bubble), and Enter that confirms Japanese input (IME) stays with the IME.
 *
 * WebKit (the Mac app's window, Safari) fires `compositionend` before the
 * keydown of the Enter that confirms, with `isComposing` false but
 * `keyCode` 229; `composing` covers what the box saw just before (see
 * createCompositionGuard).
 */
export function draftKeyAction(
  key: { key: string; shiftKey: boolean; isComposing?: boolean; keyCode?: number },
  draft: string,
  composing = false,
): "send" | "ignore" | "type" {
  if (key.key !== "Enter" || key.shiftKey) return "type";
  if (key.isComposing || key.keyCode === 229 || composing) return "type";
  return draft.trim() ? "send" : "ignore";
}

/** After compositionend, an Enter this soon still belongs to the IME. */
export const COMPOSITION_GRACE_MS = 50;

/** Follows the box's compositionstart/compositionend; `active()` is true while composing and just after. */
export function createCompositionGuard(now: () => number = () => performance.now()) {
  let composing = false;
  let endedAt = -Infinity;
  return {
    start() {
      composing = true;
    },
    end() {
      composing = false;
      endedAt = now();
    },
    active(): boolean {
      return composing || now() - endedAt < COMPOSITION_GRACE_MS;
    },
  };
}
