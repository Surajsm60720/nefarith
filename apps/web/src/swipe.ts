/**
 * Closing the drawer and the Script with a two-finger swipe, inside the Mac app.
 *
 * The Mac app reads the trackpad (gesture phases, the owner's "Swipe between pages" setting, and
 * the system's own release threshold, flick and spring, as in Safari) and sends how far along a
 * swipe is; this page moves the panel with it. The page tells the app what a swipe may close and
 * whether the pointer is over something that scrolls sideways. In a browser nothing here runs:
 * a page can't see where a trackpad gesture begins or ends, so the buttons and Escape do it.
 *
 * Host → page: { type: "swipe", target: "drawer" | "script", amount: 0..1, end?: "closed" | "open" }
 * Page → host: { type: "swipes", drawer, script, hscroll }
 */

export type SwipeTarget = "drawer" | "script";

export type SwipeCommand = { type: "swipe"; target: SwipeTarget; amount: number; end?: "closed" | "open" };

/** What a swipe may close now, for the host. */
export type SwipeState = { drawer: boolean; script: boolean; hscroll: boolean };

export function parseSwipe(d: Record<string, unknown>): SwipeCommand | null {
  if (d.type !== "swipe" || (d.target !== "drawer" && d.target !== "script")) return null;
  if (typeof d.amount !== "number" || !Number.isFinite(d.amount)) return null;
  const amount = Math.min(1, Math.max(0, d.amount));
  const end = d.end === "closed" || d.end === "open" ? d.end : undefined;
  return { type: "swipe", target: d.target, amount, ...(end ? { end } : {}) };
}

/**
 * The Library closes with a swipe left from anywhere but the Chats panel while it's open. The
 * Chats panel closes with a swipe right while the pointer is over it (both can be open); the narrow window's sheet
 * leaves downward, scrolling's own direction, so it has no swipe. With nothing open, nothing is
 * swipeable and the stage and scrolling behave as before.
 */
export function swipeState(input: {
  railOpen: boolean;
  scriptOpen: boolean;
  narrow: boolean;
  pointerInScript: boolean;
  pointerOverScroller: boolean;
}): SwipeState {
  return {
    drawer: input.railOpen && !input.pointerInScript,
    script: input.scriptOpen && !input.narrow && input.pointerInScript,
    hscroll: input.pointerOverScroller,
  };
}

type ScrollerLike = { parentElement: ScrollerLike | null; scrollWidth: number; clientWidth: number };

/** The element, or one around it, scrolls sideways itself: a swipe there is its scroll, not a close. */
export function overSidewaysScroller<T extends ScrollerLike>(element: T | null, overflowX: (element: T) => string): boolean {
  for (let node: ScrollerLike | null = element; node; node = node.parentElement) {
    const overflow = overflowX(node as T);
    if ((overflow === "auto" || overflow === "scroll") && node.scrollWidth > node.clientWidth + 1) return true;
  }
  return false;
}

type SwipeStyle = { transform?: string; opacity?: string };

/**
 * Where the panel is at `amount` of the way closed. The drawer moves left by its width and inset
 * (its closed place in the CSS) and its scrim fades; the Script moves right by its width. With
 * Reduce Motion nothing slides: the panel fades a little as you swipe, then closes in place.
 */
export function swipeStyles(target: SwipeTarget, amount: number, reduced: boolean): { panel: SwipeStyle; scrim?: SwipeStyle } {
  const a = Math.min(1, Math.max(0, amount));
  const round = (value: number) => String(Math.round(value * 1000) / 1000);
  if (reduced) {
    const panel = { opacity: round(1 - 0.4 * a) };
    return target === "drawer" ? { panel, scrim: { opacity: round(1 - a) } } : { panel };
  }
  if (target === "drawer") {
    return { panel: { transform: `translateX(calc(${round(-a)} * (100% + 24px)))` }, scrim: { opacity: round(1 - a) } };
  }
  return { panel: { transform: `translateX(${round(a * 100)}%)` } };
}

type Styled = { style: { transform: string; opacity: string } };

type SwipeDriverOptions<E extends Styled> = {
  panel: (target: SwipeTarget) => E | null;
  scrim: () => E | null;
  /** Marks a swipe in progress (`data-swiping` on the root), which turns the panels' CSS transitions off. */
  mark: (target: SwipeTarget | null) => void;
  reduced: () => boolean;
  /** Closes the panel in the page's state, synchronously, so the closed CSS matches at once. */
  close: (target: SwipeTarget) => void;
  /** Runs later; the Script waits for its column to fold away before its inline offset is dropped. */
  later: (run: () => void, ms: number) => void;
};

/** How long the Script's column takes to fold (`.room`'s grid transition), plus a frame. */
export const SCRIPT_FOLD_MS = 340;

/** A swipe that hears nothing from the host for this long is dropped and its panel put back. */
export const SWIPE_WATCHDOG_MS = 1000;

/** Applies the host's swipe messages to the panels, outside React, one style write per frame. */
export function createSwipeDriver<E extends Styled>(options: SwipeDriverOptions<E>) {
  let active: SwipeTarget | null = null;
  /** Panels closed by a swipe whose inline offset is still waiting to be dropped. */
  const settling = new Set<SwipeTarget>();
  let heard = 0;

  const paint = (target: SwipeTarget, amount: number) => {
    const styles = swipeStyles(target, amount, options.reduced());
    const panel = options.panel(target);
    if (panel) {
      panel.style.transform = styles.panel.transform ?? "";
      panel.style.opacity = styles.panel.opacity ?? "";
    }
    const scrim = styles.scrim ? options.scrim() : null;
    if (scrim) scrim.style.opacity = styles.scrim?.opacity ?? "";
  };

  const clear = (target: SwipeTarget) => {
    const panel = options.panel(target);
    if (panel) {
      panel.style.transform = "";
      panel.style.opacity = "";
    }
    if (target === "drawer") {
      const scrim = options.scrim();
      if (scrim) scrim.style.opacity = "";
    }
  };

  /** Drops what closed panels still carry; the mark goes once nothing is moving. */
  const settle = (target?: SwipeTarget) => {
    for (const waiting of target ? [target] : [...settling]) {
      if (!settling.delete(waiting)) continue;
      clear(waiting);
    }
    if (!active && settling.size === 0) options.mark(null);
  };

  /** Puts the panel back if the host goes quiet mid-swipe (a lost message, the window gone). */
  const watch = () => {
    const mine = ++heard;
    options.later(() => {
      if (mine !== heard || !active) return;
      clear(active);
      active = null;
      settle();
    }, SWIPE_WATCHDOG_MS);
  };

  return (command: SwipeCommand) => {
    const { target } = command;
    if (!command.end) {
      if (active !== target) {
        // Whatever an earlier swipe left behind is cleared before this one moves.
        for (const waiting of settling) clear(waiting);
        settling.clear();
        if (active) clear(active);
        active = target;
        options.mark(target);
      }
      paint(target, command.amount);
      watch();
      return;
    }
    if (active !== target) {
      // A three-finger swipe arrives whole, with no tracking before it: close as the Close button does.
      if (command.end === "closed") options.close(target);
      return;
    }
    active = null;
    heard += 1;
    if (command.end === "open") {
      clear(target);
      settle();
      return;
    }
    paint(target, 1);
    options.close(target);
    settling.add(target);
    options.later(() => settle(target), target === "script" ? SCRIPT_FOLD_MS : 0);
  };
}
