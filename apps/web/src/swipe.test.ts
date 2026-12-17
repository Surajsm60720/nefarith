import { describe, expect, it } from "vitest";
import { parseCommand } from "./nativeBridge.ts";
import { SCRIPT_FOLD_MS, SWIPE_WATCHDOG_MS, createSwipeDriver, overSidewaysScroller, parseSwipe, swipeState, swipeStyles, type SwipeTarget } from "./swipe.ts";

type Fake = { style: { transform: string; opacity: string } };
const fake = (): Fake => ({ style: { transform: "", opacity: "" } });

function rig(reduced = false) {
  const drawer = fake();
  const script = fake();
  const scrim = fake();
  const marks: (SwipeTarget | null)[] = [];
  const closed: SwipeTarget[] = [];
  const pending: { run: () => void; ms: number }[] = [];
  const drive = createSwipeDriver<Fake>({
    panel: (target) => (target === "drawer" ? drawer : script),
    scrim: () => scrim,
    mark: (target) => marks.push(target),
    reduced: () => reduced,
    close: (target) => closed.push(target),
    later: (run, ms) => pending.push({ run, ms }),
  });
  /** Runs what's due within `ms` (clean-ups at 0 and the Script's fold, not the watchdog). */
  const flush = (ms = SCRIPT_FOLD_MS) => {
    const due = pending.filter((job) => job.ms <= ms);
    pending.splice(0, pending.length, ...pending.filter((job) => job.ms > ms));
    due.forEach((job) => job.run());
  };
  const watchdog = () => pending.splice(0).filter((job) => job.ms === SWIPE_WATCHDOG_MS).forEach((job) => job.run());
  return { drawer, script, scrim, marks, closed, pending, drive, flush, watchdog };
}

describe("swipe to close", () => {
  it("reads the host's swipe messages, and nothing else", () => {
    expect(parseCommand({ type: "swipe", target: "drawer", amount: 0.4 })).toEqual({ type: "swipe", target: "drawer", amount: 0.4 });
    expect(parseCommand({ type: "swipe", target: "script", amount: 1, end: "closed" })).toEqual({ type: "swipe", target: "script", amount: 1, end: "closed" });
    expect(parseSwipe({ type: "swipe", target: "drawer", amount: 7 })?.amount).toBe(1);
    expect(parseSwipe({ type: "swipe", target: "drawer", amount: -1 })?.amount).toBe(0);
    expect(parseSwipe({ type: "swipe", target: "drawer", amount: 0.5, end: "maybe" })).toEqual({ type: "swipe", target: "drawer", amount: 0.5 });
    expect(parseCommand({ type: "swipe", target: "stage", amount: 0.5 })).toBeNull();
    expect(parseCommand({ type: "swipe", target: "drawer", amount: Number.NaN })).toBeNull();
    expect(parseCommand({ type: "swipe", target: "drawer" })).toBeNull();
  });

  it("offers a swipe only for what's open: the Library anywhere but Chats, Chats under the pointer", () => {
    const none = { railOpen: false, scriptOpen: false, narrow: false, pointerInScript: false, pointerOverScroller: false };
    expect(swipeState(none)).toEqual({ drawer: false, script: false, hscroll: false });
    expect(swipeState({ ...none, railOpen: true })).toEqual({ drawer: true, script: false, hscroll: false });
    expect(swipeState({ ...none, scriptOpen: true })).toEqual({ drawer: false, script: false, hscroll: false });
    expect(swipeState({ ...none, scriptOpen: true, pointerInScript: true })).toEqual({ drawer: false, script: true, hscroll: false });
    // The narrow window's sheet leaves downward: no sideways swipe for it.
    expect(swipeState({ ...none, scriptOpen: true, pointerInScript: true, narrow: true }).script).toBe(false);
    // Both open side by side: the pointer says which one a swipe closes.
    expect(swipeState({ ...none, railOpen: true, scriptOpen: true, pointerInScript: true })).toEqual({ drawer: false, script: true, hscroll: false });
    expect(swipeState({ ...none, railOpen: true, scriptOpen: true })).toEqual({ drawer: true, script: false, hscroll: false });
    expect(swipeState({ ...none, railOpen: true, pointerOverScroller: true }).hscroll).toBe(true);
  });

  it("leaves a sideways swipe to anything that scrolls sideways itself", () => {
    type Node = { parentElement: Node | null; scrollWidth: number; clientWidth: number; overflow: string };
    const page: Node = { parentElement: null, scrollWidth: 800, clientWidth: 800, overflow: "visible" };
    const tabs: Node = { parentElement: page, scrollWidth: 420, clientWidth: 320, overflow: "auto" };
    const tab: Node = { parentElement: tabs, scrollWidth: 60, clientWidth: 60, overflow: "visible" };
    const roomy: Node = { parentElement: page, scrollWidth: 300, clientWidth: 320, overflow: "auto" };
    const style = (node: Node) => node.overflow;
    expect(overSidewaysScroller(tab, style)).toBe(true);
    expect(overSidewaysScroller(roomy, style)).toBe(false);
    expect(overSidewaysScroller({ ...tabs, overflow: "hidden" }, style)).toBe(false);
    expect(overSidewaysScroller(null, style)).toBe(false);
  });

  it("moves each panel the way it leaves, ending exactly where its CSS puts it closed", () => {
    expect(swipeStyles("drawer", 0, false)).toEqual({ panel: { transform: "translateX(calc(0 * (100% + 24px)))" }, scrim: { opacity: "1" } });
    expect(swipeStyles("drawer", 0.5, false)).toEqual({ panel: { transform: "translateX(calc(-0.5 * (100% + 24px)))" }, scrim: { opacity: "0.5" } });
    // .menu closed: translateX(calc(-100% - 24px)).
    expect(swipeStyles("drawer", 1, false).panel.transform).toBe("translateX(calc(-1 * (100% + 24px)))");
    expect(swipeStyles("script", 0.25, false)).toEqual({ panel: { transform: "translateX(25%)" } });
    expect(swipeStyles("script", 3, false)).toEqual({ panel: { transform: "translateX(100%)" } });
  });

  it("with Reduce Motion, fades a little instead of sliding", () => {
    expect(swipeStyles("drawer", 0.5, true)).toEqual({ panel: { opacity: "0.8" }, scrim: { opacity: "0.5" } });
    expect(swipeStyles("script", 1, true)).toEqual({ panel: { opacity: "0.6" } });
  });

  it("follows the fingers, then closes when the swipe completes", () => {
    const { drawer, scrim, marks, closed, pending, drive, flush } = rig();
    drive({ type: "swipe", target: "drawer", amount: 0 });
    drive({ type: "swipe", target: "drawer", amount: 0.6 });
    expect(marks).toEqual(["drawer"]);
    expect(drawer.style.transform).toBe("translateX(calc(-0.6 * (100% + 24px)))");
    expect(scrim.style.opacity).toBe("0.4");
    drive({ type: "swipe", target: "drawer", amount: 1, end: "closed" });
    expect(closed).toEqual(["drawer"]);
    // Still at its closed place until the closed CSS has taken over.
    expect(drawer.style.transform).toBe("translateX(calc(-1 * (100% + 24px)))");
    expect(pending.some((job) => job.ms === 0)).toBe(true);
    flush();
    expect(drawer.style.transform).toBe("");
    expect(scrim.style.opacity).toBe("");
    expect(marks).toEqual(["drawer", null]);
  });

  it("springs back without closing when the swipe doesn't complete", () => {
    const { drawer, scrim, marks, closed, drive } = rig();
    drive({ type: "swipe", target: "drawer", amount: 0.2 });
    drive({ type: "swipe", target: "drawer", amount: 0.05 });
    drive({ type: "swipe", target: "drawer", amount: 0, end: "open" });
    expect(closed).toEqual([]);
    expect(drawer.style.transform).toBe("");
    expect(scrim.style.opacity).toBe("");
    expect(marks).toEqual(["drawer", null]);
  });

  it("keeps the Script off to the side while its column folds", () => {
    const { script, closed, pending, drive, flush } = rig();
    drive({ type: "swipe", target: "script", amount: 0.7 });
    drive({ type: "swipe", target: "script", amount: 1, end: "closed" });
    expect(closed).toEqual(["script"]);
    expect(script.style.transform).toBe("translateX(100%)");
    expect(pending.some((job) => job.ms === SCRIPT_FOLD_MS)).toBe(true);
    flush();
    expect(script.style.transform).toBe("");
  });

  it("closes outright on a three-finger swipe, which comes with no tracking", () => {
    const { drawer, marks, closed, drive } = rig();
    drive({ type: "swipe", target: "drawer", amount: 1, end: "closed" });
    expect(closed).toEqual(["drawer"]);
    expect(marks).toEqual([]);
    expect(drawer.style.transform).toBe("");
    drive({ type: "swipe", target: "script", amount: 0, end: "open" });
    expect(closed).toEqual(["drawer"]);
  });

  it("clears a closed Script at once when another swipe starts before it has folded", () => {
    const { script, drawer, marks, drive, flush } = rig();
    drive({ type: "swipe", target: "script", amount: 0.8 });
    drive({ type: "swipe", target: "script", amount: 1, end: "closed" });
    expect(script.style.transform).toBe("translateX(100%)");
    // A drawer swipe within the fold: the Script mustn't keep its offset for its next open.
    drive({ type: "swipe", target: "drawer", amount: 0.3 });
    expect(script.style.transform).toBe("");
    expect(drawer.style.transform).toBe("translateX(calc(-0.3 * (100% + 24px)))");
    flush();
    // The Script's late clean-up leaves the drawer's swipe alone.
    expect(marks.at(-1)).toBe("drawer");
    expect(drawer.style.transform).toBe("translateX(calc(-0.3 * (100% + 24px)))");
  });

  it("puts the panel back if the host goes quiet mid-swipe", () => {
    const { drawer, scrim, marks, closed, drive, watchdog } = rig();
    drive({ type: "swipe", target: "drawer", amount: 0.4 });
    watchdog();
    expect(drawer.style.transform).toBe("");
    expect(scrim.style.opacity).toBe("");
    expect(marks.at(-1)).toBeNull();
    expect(closed).toEqual([]);
    // A later message starts it over.
    drive({ type: "swipe", target: "drawer", amount: 0.5 });
    expect(marks.at(-1)).toBe("drawer");
  });

  it("keeps a swipe that's still talking", () => {
    const { drawer, pending, drive } = rig();
    drive({ type: "swipe", target: "drawer", amount: 0.2 });
    const first = pending.find((job) => job.ms === SWIPE_WATCHDOG_MS);
    drive({ type: "swipe", target: "drawer", amount: 0.3 });
    first?.run();
    expect(drawer.style.transform).toBe("translateX(calc(-0.3 * (100% + 24px)))");
  });
});
