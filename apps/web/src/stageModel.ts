/**
 * Whether her 2D model is drawn, and whether music is playing on the Mac. Mac app only: the
 * host decides both and tells the page over the bridge; in a plain browser (or on the iPhone)
 * the model always shows and nothing here changes.
 *
 * Host → page, as `nefarith:native` events:
 *   { type: "stageModel", show, reason, why? }  show her model or her mark in its place.
 *       reason "owner": Settings › Appearance › Show her model is off.
 *       reason "load":  hidden by itself while the Mac is busy (why: busy | hot | lowPower);
 *                       the stage says so quietly, with Show.
 *   { type: "nowPlaying", playing, title?, artist?, app? }  music on the Mac (sent by the system
 *       controls side): she sways to it while the window is in front.
 * The host also puts the current `stageModel` on `window.__NEFARITH_NATIVE__.stageModel` before
 * the page loads, so a reload never flashes the model it's about to take away.
 *
 * Page → host: `{ type: "stageModel", show: true }` from the stage's Show button: show it anyway
 * until the Mac calms down.
 */

import { useSyncExternalStore } from "react";

export type StageModelReason = "owner" | "load";
export type BusyWhy = "busy" | "hot" | "lowPower";

export type StageModelState = {
  show: boolean;
  reason: StageModelReason | null;
  why: BusyWhy | null;
  /** Music is playing on the Mac (the host's nowPlaying). */
  music: boolean;
};

const SHOWN: StageModelState = { show: true, reason: null, why: null, music: false };

/** A `stageModel` message's fields, checked, or null if it isn't one. */
export function parseStageModel(detail: unknown): Pick<StageModelState, "show" | "reason" | "why"> | null {
  if (!detail || typeof detail !== "object") return null;
  const d = detail as Record<string, unknown>;
  if (d.type !== undefined && d.type !== "stageModel") return null;
  if (typeof d.show !== "boolean") return null;
  if (d.show) return { show: true, reason: null, why: null };
  const reason: StageModelReason = d.reason === "load" ? "load" : "owner";
  const why: BusyWhy | null = reason === "load" ? (d.why === "hot" || d.why === "lowPower" ? d.why : "busy") : null;
  return { show: false, reason, why };
}

/** A `nowPlaying` message: whether music is playing, or null if it isn't one. */
export function parseNowPlaying(detail: unknown): boolean | null {
  if (!detail || typeof detail !== "object") return null;
  const d = detail as Record<string, unknown>;
  if (d.type !== "nowPlaying" || typeof d.playing !== "boolean") return null;
  return d.playing;
}

/** What the stage says when her model was hidden by itself. Empty when the owner turned it off. */
export function hiddenNote(state: Pick<StageModelState, "show" | "reason" | "why">): string {
  if (state.show || state.reason !== "load") return "";
  if (state.why === "lowPower") return "Hidden in Low Power Mode";
  if (state.why === "hot") return "Hidden while your Mac cools down";
  return "Hidden while your Mac is busy";
}

function inMacApp(): boolean {
  return typeof window !== "undefined" && window.__NEFARITH_NATIVE__?.platform === "macos";
}

function initial(): StageModelState {
  if (!inMacApp()) return SHOWN;
  const seeded = parseStageModel(window.__NEFARITH_NATIVE__?.stageModel);
  return seeded ? { ...SHOWN, ...seeded } : SHOWN;
}

let state: StageModelState | null = null;
const listeners = new Set<() => void>();
let listening = false;

function current(): StageModelState {
  state ??= initial();
  return state;
}

function set(next: StageModelState) {
  const now = current();
  if (now.show === next.show && now.reason === next.reason && now.why === next.why && now.music === next.music) return;
  state = next;
  for (const listener of listeners) listener();
}

function listen() {
  if (listening || typeof window === "undefined") return;
  listening = true;
  window.addEventListener("nefarith:native", (event) => {
    if (!inMacApp()) return;
    const detail = (event as CustomEvent).detail as { type?: unknown } | undefined;
    if (detail?.type === "stageModel") {
      const parsed = parseStageModel(detail);
      if (parsed) set({ ...current(), ...parsed });
    } else if (detail?.type === "nowPlaying") {
      const playing = parseNowPlaying(detail);
      if (playing !== null) set({ ...current(), music: playing });
    }
  });
}

function subscribe(listener: () => void) {
  listen();
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The stage's model state, re-rendering only when it changes. */
export function useStageModel(): StageModelState {
  return useSyncExternalStore(subscribe, current, () => SHOWN);
}

/** Music is playing on the Mac: read by the stage's frame loop, never through a re-render. */
export function musicPlaying(): boolean {
  listen();
  return current().music;
}

/** Tests only: forget what the host said. */
export function resetStageModel() {
  state = null;
}
