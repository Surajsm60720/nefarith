/**
 * Whether Chats and Library can both be open (chrome.css): only when the room left between them
 * still holds the message box with its mic and Send, and never on a narrow window, where each
 * takes the whole width. Widths follow chrome.css `--library-w` and `--script-width`.
 */
export const ROOM_BETWEEN = 520;
export const NARROW = 900;

export function panelsFit(viewportWidth: number): boolean {
  if (viewportWidth <= NARROW) return false;
  const library = Math.min(400, viewportWidth - 16);
  const chats = Math.min(440, Math.max(340, viewportWidth * 0.3));
  return viewportWidth - library - chats - 32 >= ROOM_BETWEEN;
}

/** Which panel to close when both are open and don't fit: the one that was open before. */
export function panelToClose(
  before: { library: boolean; chats: boolean },
  now: { library: boolean; chats: boolean },
  viewportWidth: number,
): "library" | "chats" | null {
  if (!now.library || !now.chats || panelsFit(viewportWidth)) return null;
  if (now.library && !before.library) return "chats";
  if (now.chats && !before.chats) return "library";
  // Both were open and the window shrank: keep Chats, the conversation.
  return "library";
}
