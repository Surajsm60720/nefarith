/**
 * What a key press in the message box does: Enter sends, Shift+Enter is a new
 * line, Enter on an empty box does nothing (no browser "fill in this field"
 * bubble), and Enter that confirms Japanese input (IME) stays with the IME.
 */
export function draftKeyAction(key: { key: string; shiftKey: boolean; isComposing?: boolean }, draft: string): "send" | "ignore" | "type" {
  if (key.key !== "Enter" || key.shiftKey || key.isComposing) return "type";
  return draft.trim() ? "send" : "ignore";
}
