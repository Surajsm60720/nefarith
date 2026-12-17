/**
 * The small "how to touch her" hint on the stage: it shows the first 3 times the pointer comes
 * onto her, or until the first pat, whichever comes first, then never again on this device.
 * Kept in localStorage; a browser that can't keep it shows the hint for this page's life at most.
 */

export const HINT_HOVERS = 3;
const KEY = "nef.touchHint";

export type HintState = { hovers: number; patted: boolean };

export function readHint(): HintState {
  try {
    const raw = localStorage.getItem(KEY);
    const parsed = raw ? (JSON.parse(raw) as Partial<HintState>) : null;
    const hovers = typeof parsed?.hovers === "number" && Number.isFinite(parsed.hovers) ? Math.max(0, Math.floor(parsed.hovers)) : 0;
    return { hovers, patted: parsed?.patted === true };
  } catch {
    return { hovers: 0, patted: false };
  }
}

function write(state: HintState) {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    // Not kept: the page's own copy still counts.
  }
}

/** Whether the hint may still show. */
export function hintDue(state: HintState): boolean {
  return !state.patted && state.hovers < HINT_HOVERS;
}

/** The pointer came onto her: counts one hover. Returns the new state and whether to show the hint now. */
export function hintHover(state: HintState): { state: HintState; show: boolean } {
  if (!hintDue(state)) return { state, show: false };
  const next = { ...state, hovers: state.hovers + 1 };
  write(next);
  return { state: next, show: true };
}

/** She was patted: the hint is done for good. */
export function hintPatted(state: HintState): HintState {
  if (state.patted) return state;
  const next = { ...state, patted: true };
  write(next);
  return next;
}
