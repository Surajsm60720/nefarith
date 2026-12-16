/**
 * Another app's window covers the whole theatre: the Mac app sends `{ type: "covered", on }` on
 * `nefarith:native` (macOS still calls the page visible while the window's corners peek out). Kept
 * for the page, so a stage that mounts after the message still knows.
 */

let covered = false;
const listeners = new Set<() => void>();

/** Reads one native message; true when it was a cover change. */
export function takeCoverMessage(detail: unknown): boolean {
  const d = detail as { type?: unknown; on?: unknown } | null;
  if (!d || d.type !== "covered" || typeof d.on !== "boolean" || d.on === covered) return false;
  covered = d.on;
  for (const listener of listeners) listener();
  return true;
}

export function coveredByWindow(): boolean {
  return covered;
}

export function onCoverChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

if (typeof window !== "undefined") {
  window.addEventListener("nefarith:native", (event) => takeCoverMessage((event as CustomEvent).detail));
}

/**
 * The frame loop loads the wanted companion's model: one isn't shown, loading
 * or failed already, and the stage is in sight. A model freed while out of
 * sight stays freed until the stage is seen again.
 */
export function shouldLoadModel(s: {
  wantedId: string;
  shownId: string | null;
  loadingId: string | null;
  failedId: string | null;
  outOfSight: boolean;
}): boolean {
  return !s.outOfSight && s.wantedId !== s.shownId && s.wantedId !== s.loadingId && s.wantedId !== s.failedId;
}
