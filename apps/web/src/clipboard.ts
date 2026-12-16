/**
 * The hub's `{ type: "clipboard", text }` action (a draft she wrote, docs/apps/connectors.md, or what she
 * copied when asked, apps/hub/clipboard-tool.ts):
 * inside the Mac app the host puts it on the clipboard; in a browser the page copies it.
 */
import { nativePlatform, postNative } from "./nativeBridge.ts";

export const COPIED = "Copied to the clipboard.";
export const NOT_COPIED = "Her draft is ready, but this browser didn't let it be copied.";

type Deps = {
  native: boolean;
  post: (text: string) => void;
  /** The Clipboard API, when there is one. */
  write?: (text: string) => Promise<void>;
  /** The old way, for browsers without it or that refuse it outside a click. */
  legacy?: (text: string) => boolean;
};

/** The text of a turn's `{ type: "clipboard", text }` action, or null when it isn't one. */
export function clipboardText(action: unknown): string | null {
  const a = action && typeof action === "object" ? (action as Record<string, unknown>) : null;
  if (!a || a.type !== "clipboard" || typeof a.text !== "string" || !a.text.trim()) return null;
  return a.text.slice(0, 100_000);
}

function legacyCopy(text: string): boolean {
  if (typeof document === "undefined") return false;
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.appendChild(area);
  area.select();
  try {
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    area.remove();
  }
}

function defaults(): Deps {
  const clip = typeof navigator === "undefined" ? undefined : navigator.clipboard;
  return {
    native: nativePlatform() === "macos",
    post: (text) => postNative({ type: "clipboard", text }),
    write: clip?.writeText ? (text) => clip.writeText(text) : undefined,
    legacy: legacyCopy,
  };
}

/** Carries out a clipboard action. Resolves to the line to show, or null when it isn't one. */
export async function copyFromAction(action: unknown, deps: Deps = defaults()): Promise<string | null> {
  const text = clipboardText(action);
  if (text === null) return null;
  if (deps.native) {
    deps.post(text);
    return COPIED;
  }
  if (deps.write) {
    try {
      await deps.write(text);
      return COPIED;
    } catch {
      // Refused (no focus, no permission): try the old way below.
    }
  }
  return deps.legacy?.(text) ? COPIED : NOT_COPIED;
}
