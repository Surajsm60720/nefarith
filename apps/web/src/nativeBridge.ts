/**
 * The bridge between this page and a native host (the macOS app today, iOS later).
 * In a plain browser every call here is a no-op, so the page behaves the same everywhere.
 *
 * Native → page: `window.dispatchEvent(new CustomEvent("nefarith:native", { detail }))`
 *   { type: "talk" }                 toggle hands-free talking, like tapping the mic
 *   { type: "stop" }                 stop listening, like Escape
 *   { type: "summon", agent: id }    bring a companion on stage
 *   { type: "refresh" }              a turn happened outside the page (native talk): reload the open chat
 *   { type: "roundtable" }           "Invite everyone" from the app's menus: open a roundtable with all five
 *   { type: "open", view }           a companion opened one of the page's panels during a native talk:
 *                                    memory | notes | reminders | logs | chats; or the menu bar's
 *                                    "memory waiting for your OK": memory.waiting (Memory, Needs OK)
 *   { type: "swipe", target, amount, end? }  a two-finger swipe closing the drawer or the Script (swipe.ts)
 *   { type: "cameraError", message }  the camera button's "keep the camera on" didn't go through: why (cameraMode.ts)
 *   { type: "stageModel", show, reason, why? }  show her 2D model, or her mark in its place (stageModel.ts)
 *   { type: "nowPlaying", playing, … }  music on the Mac: she sways to it (stageModel.ts)
 *   { type: "covered", on }          another app's window covers the whole theatre (its corners aside): the stage stops
 *                                        drawing until it's uncovered (stageCover.ts)
 *   { type: "talkOver", on }         "Talk over her to interrupt" in the app's Settings, sent on load and on each change:
 *                                        whether the page listens over her voice in conversation mode (bargeIn.ts)
 *   { type: "audioOutput", name, kind, headphones }  the Mac's sound moved to headphones or back (AudioOutputWatch.swift),
 *                                        only with "Notice headphones" on; kind: speakers | headphones | bluetooth | airpods | display | usb | other
 *   { type: "audioRoute", reason }   her voice's context can't be trusted: the Mac's sound output changed (output), the Mac
 *                                        woke (wake), or while she spoke her sound was on another output (elsewhere) or
 *                                        the app heard none from the page (silent); always sent (voiceOutput.ts)
 *
 * Page → native: `window.webkit.messageHandlers.nefarith.postMessage(message)`
 *   { type: "ready" }
 *   { type: "presence", phase, agent }   phase: idle | listening | thinking | speaking
 *   { type: "level", value }             mic level 0..1 while listening, at most 15 a second
 *   { type: "stage", agent }             who is on stage changed
 *   { type: "thread", id }               the chat open on the page (native talk uses it too)
 *   { type: "drag" }                     mouse down on empty top bar: move the window
 *   { type: "zoom" }                     double-click on empty top bar: zoom the window
 *   { type: "open", view }               a companion opened a native screen: settings[.section] | guide | setup
 *   { type: "openApp", name }            a companion opened an app on the Mac (open_app): its installed name
 *   { type: "window", op, target, app?, arrangement?, width?, height? }
 *                                        a window change on the Mac (control_window, or a command the hub read)
 *   { type: "system", op, level? }       sound, screen or music on the Mac (control_system, or a command the hub read:
 *                                        apps/hub/system-controls.ts): the Mac does it and reports back
 *   { type: "clipboard", text }          a draft she made (the hub's clipboard action): the Mac puts it on the clipboard
 *   { type: "turn" }                     the owner sent a message from the page: the Mac takes a screen or
 *                                        camera picture the hub asks for only soon after one (MacCapture.swift)
 *   { type: "swipes", drawer, script, hscroll }  what a swipe may close now, and whether the pointer is over
 *                                        something that scrolls sideways (swipe.ts)
 *   { type: "cameraMode", on }           the stage's camera button: the Mac app asks the hub to start (or end)
 *                                        camera mode, which only it may start (apps/hub/camera-mode.ts)
 *   { type: "stageModel", show: true }   the stage's Show: show her model anyway while the Mac is busy
 *   { type: "voiceProblem", reason, outcome }  her voice went wrong mid-line: started again on a fresh context
 *                                        (recovered) or still not playing (failed); the app logs it to talk.log
 *
 * Turn requests from inside the app carry `x-nef-client: macos` (clientHeaders), so the hub
 * knows which screens open_view can reach. A turn's `action` event ({ type: "open", view })
 * is routed by viewTarget: the page's own panels here, native screens to the host.
 *
 * The contract is documented in docs/apps/ARCHITECTURE.md; keep both in step.
 */

import { parseSwipe, type SwipeCommand, type SwipeState } from "./swipe.ts";

export type PresencePhase = "idle" | "listening" | "thinking" | "speaking";

export type NativeCommand =
  | { type: "talk" }
  | { type: "stop" }
  | { type: "summon"; agent: string }
  | { type: "refresh" }
  | { type: "roundtable" }
  | { type: "open"; view: "memory" | "memory.waiting" | "notes" | "reminders" | "logs" | "chats" }
  | { type: "cameraError"; message: string }
  | { type: "talkOver"; on: boolean }
  | SwipeCommand;

type NativeMessage =
  | { type: "ready" }
  | { type: "presence"; phase: PresencePhase; agent: string }
  | { type: "level"; value: number }
  | { type: "stage"; agent: string }
  | { type: "thread"; id: string }
  | { type: "drag" }
  | { type: "zoom" }
  | { type: "open"; view: string }
  | { type: "openApp"; name: string; id?: string }
  | { type: "clipboard"; text: string }
  | { type: "turn" }
  | { type: "cameraMode"; on: boolean }
  | { type: "stageModel"; show: true }
  | { type: "voiceProblem"; reason: string; outcome: "recovered" | "failed" }
  | ({ type: "swipes" } & SwipeState)
  | ArrangeMessage
  | WindowMessage
  | SystemMessage;

/** Sound, screen or music on the Mac (apps/hub/system-controls.ts). `level`: 0–100, for the *_set ops. */
type SystemMessage = { type: "system"; op: string; level?: number; id?: string };

const SYSTEM_OPS = ["now_playing", "play", "pause", "next", "previous", "volume_set", "volume_up", "volume_down", "mute", "unmute", "brightness_set", "brightness_up", "brightness_down", "keyboard_set", "keyboard_up", "keyboard_down", "focus_on", "focus_off"];

/** Several apps' windows tiled on the Mac's screen (no apps: the windows on screen now). */
type ArrangeMessage = { type: "arrange"; apps: string[]; layout?: string; id?: string };

/** A window change for the Mac app to carry out. */
type WindowMessage = {
  type: "window";
  op: string;
  target: "app" | "front" | "self" | "recent";
  app?: string;
  arrangement?: "left" | "right" | "center";
  width?: number;
  height?: number;
  /** The hub's action id: the Mac reports what came of it (apps/hub/mac-results.ts). */
  id?: string;
};

type Handler = { postMessage(message: unknown): void };

declare global {
  interface Window {
    /** Set by the host; `ax` is whether it may control other apps' windows (Accessibility), kept fresh by the host. */
    __NEFARITH_NATIVE__?: {
      platform: string;
      version: string;
      ax?: boolean;
      results?: boolean;
      /** The stage can't be seen (window closed, hidden, covered, screen locked): the host says reminders itself. */
      remindersOffStage?: boolean;
      /** Reminders the host has said or shown itself, as `${id}@${firedAt}`. */
      saidReminders?: string[];
      /** Whether her 2D model is shown, as the host last said (stageModel.ts). */
      stageModel?: { show: boolean; reason?: string; why?: string };
    };
    webkit?: { messageHandlers?: { nefarith?: Handler } };
  }
}

function handler(): Handler | null {
  if (typeof window === "undefined") return null;
  return window.webkit?.messageHandlers?.nefarith ?? null;
}

/** "macos" inside the Mac app, null in a browser. */
export function nativePlatform(): string | null {
  if (typeof window === "undefined") return null;
  return window.__NEFARITH_NATIVE__?.platform ?? null;
}

export function postNative(message: NativeMessage): void {
  try {
    handler()?.postMessage(message);
  } catch {
    // The host went away mid-call; the page carries on.
  }
}

/**
 * The Mac app says this reminder itself (its window can't be seen, so the page can't be heard):
 * the page shows it but stays quiet, so she never says it twice.
 */
export function hostSaysReminder(event: { id: number; firedAt: string }): boolean {
  if (typeof window === "undefined") return false;
  const native = window.__NEFARITH_NATIVE__;
  if (!native) return false;
  return native.remindersOffStage === true || (native.saidReminders ?? []).includes(`${event.id}@${event.firedAt}`);
}

/**
 * The page doesn't say this reminder: the Mac app does, or it's an old one re-sent on connect
 * into a page nobody can see (it's said, if at all, when it's shown).
 */
export function pageStaysQuiet(event: { id: number; firedAt: string; replay?: boolean }, hidden: boolean): boolean {
  return hostSaysReminder(event) || (Boolean(event.replay) && hidden);
}

/** Parse an event's detail into a command, or null if it isn't one. */
export function parseCommand(detail: unknown): NativeCommand | null {
  if (!detail || typeof detail !== "object") return null;
  const d = detail as Record<string, unknown>;
  if (d.type === "talk" || d.type === "stop" || d.type === "refresh" || d.type === "roundtable") return { type: d.type };
  if (d.type === "summon" && typeof d.agent === "string" && d.agent) return { type: "summon", agent: d.agent };
  if (d.type === "open" && (d.view === "memory" || d.view === "memory.waiting" || d.view === "notes" || d.view === "reminders" || d.view === "logs" || d.view === "chats")) {
    return { type: "open", view: d.view };
  }
  if (d.type === "cameraError" && typeof d.message === "string" && d.message) return { type: "cameraError", message: d.message.slice(0, 300) };
  if (d.type === "talkOver" && typeof d.on === "boolean") return { type: "talkOver", on: d.on };
  if (d.type === "swipe") return parseSwipe(d);
  return null;
}

export function onNativeCommand(listener: (command: NativeCommand) => void): () => void {
  if (typeof window === "undefined") return () => undefined;
  const wrapped = (event: Event) => {
    const command = parseCommand((event as CustomEvent).detail);
    if (command) listener(command);
  };
  window.addEventListener("nefarith:native", wrapped);
  return () => window.removeEventListener("nefarith:native", wrapped);
}

/** What the companion is doing, from the page's own state. Listening wins over the rest. */
export function presenceFrom(state: {
  micPhase: string;
  transcribing: boolean;
  streaming: boolean;
  speaking: boolean;
}): PresencePhase {
  if (state.micPhase === "listening" || state.micPhase === "opening") return "listening";
  if (state.speaking) return "speaking";
  if (state.streaming || state.micPhase === "sending" || state.transcribing) return "thinking";
  return "idle";
}

/** Sends mic levels at most `perSecond` times a second. */
export function levelThrottle(send: (value: number) => void, perSecond = 15, now: () => number = () => performance.now()) {
  let last = -Infinity;
  return (value: number) => {
    const t = now();
    if (t - last < 1000 / perSecond) return;
    last = t;
    send(Math.round(Math.min(1, Math.max(0, value)) * 1000) / 1000);
  };
}

const INTERACTIVE = "button, a, input, select, textarea, label, summary, [role], [contenteditable]";

/**
 * In the Mac app the top bar is the window's title bar: a press on its empty space moves the
 * window and a double-click zooms it, as in any Mac app. No-op in a browser.
 */
export function windowDragFor(bar: HTMLElement | null): () => void {
  if (!bar || !nativePlatform()) return () => undefined;
  const empty = (event: MouseEvent) =>
    event.button === 0 && event.target instanceof Element && !event.target.closest(INTERACTIVE);
  const down = (event: MouseEvent) => {
    if (empty(event) && event.detail === 1) postNative({ type: "drag" });
  };
  const double = (event: MouseEvent) => {
    if (empty(event)) postNative({ type: "zoom" });
  };
  bar.addEventListener("mousedown", down);
  bar.addEventListener("dblclick", double);
  return () => {
    bar.removeEventListener("mousedown", down);
    bar.removeEventListener("dblclick", double);
  };
}

/** Headers for a turn request: tells the hub when the page is inside a native app. */
export function clientHeaders(): Record<string, string> {
  const platform = nativePlatform();
  if (!platform) return {};
  const native = typeof window === "undefined" ? undefined : window.__NEFARITH_NATIVE__;
  const ax = native?.ax;
  return {
    "x-nef-client": platform,
    ...(typeof ax === "boolean" ? { "x-nef-ax": ax ? "1" : "0" } : {}),
    // A host that reports each Mac action's result back to the hub: the turn waits for them.
    ...(native?.results ? { "x-nef-results": "1" } : {}),
  };
}

/** Where a view from a turn's `action` event opens: one of the page's panels, or the native host. */
type ViewTarget =
  | { kind: "rail"; tab: "memory" | "notes" | "reminders" | "logs" | "settings"; section?: "connections" }
  | { kind: "script"; view: "chats" }
  | { kind: "native"; view: string };

export function viewTarget(view: unknown): ViewTarget | null {
  if (view === "memory" || view === "notes" || view === "reminders" || view === "logs") return { kind: "rail", tab: view };
  if (view === "chats") return { kind: "script", view: "chats" };
  if (typeof view === "string" && (/^settings(?:\.[a-zA-Z]+)?$/.test(view) || view === "guide" || view === "setup")) {
    if (nativePlatform()) return { kind: "native", view };
    // In a browser, the page's own Settings holds what every surface shares (the voices, the connections).
    if (view === "settings.connectors") return { kind: "rail", tab: "settings", section: "connections" };
    return view === "settings" || view === "settings.voice" ? { kind: "rail", tab: "settings" } : null;
  }
  return null;
}

/**
 * The app a turn's `action` event asks the Mac to open ({ type: "open_app", name }), or null.
 * Only a name goes to the host; it finds the app itself and launches nothing but an app.
 */
export function appToOpen(action: unknown): string | null {
  if (!action || typeof action !== "object") return null;
  const a = action as Record<string, unknown>;
  if (a.type !== "open_app" || typeof a.name !== "string") return null;
  const name = a.name.trim();
  return name && name.length <= 80 && !/[/\\:~]/.test(name) ? name : null;
}

const WINDOW_OPS = ["focus", "close", "quit", "force_quit", "minimize", "maximize", "fullscreen", "hide", "move", "resize"];

const ARRANGE_LAYOUTS = ["columns", "rows", "main_left", "main_right", "grid"];
const actionId = (value: unknown) => (typeof value === "string" && /^[0-9a-f-]{36}$/i.test(value) ? { id: value } : {});

/** What the Mac host gets for a turn's app or window `action` event (open an app, change a window, arrange several), or null. */
export function macMessage(action: unknown): NativeMessage | null {
  if (!action || typeof action !== "object") return null;
  const a = action as Record<string, unknown>;
  const name = appToOpen(action);
  if (name) return { type: "openApp", name, ...actionId(a.id) };
  if (a.type === "arrange" && Array.isArray(a.apps)) {
    const apps = a.apps.map((app) => appToOpen({ type: "open_app", name: app })).filter((app): app is string => Boolean(app)).slice(0, 6);
    if (apps.length !== a.apps.length) return null;
    return { type: "arrange", apps, ...(typeof a.layout === "string" && ARRANGE_LAYOUTS.includes(a.layout) ? { layout: a.layout } : {}), ...actionId(a.id) };
  }
  if (a.type === "system") {
    if (typeof a.op !== "string" || !SYSTEM_OPS.includes(a.op)) return null;
    const level = typeof a.level === "number" && Number.isInteger(a.level) && a.level >= 0 && a.level <= 100 ? { level: a.level } : {};
    if (a.op.endsWith("_set") && !("level" in level)) return null;
    return { type: "system", op: a.op, ...level, ...actionId(a.id) };
  }
  const change = windowToChange(action);
  return change ? { ...change, ...actionId(a.id) } : null;
}

/** The window change a turn's `action` event asks the Mac for ({ type: "window", … }), checked, or null. */
export function windowToChange(action: unknown): WindowMessage | null {
  if (!action || typeof action !== "object") return null;
  const a = action as Record<string, unknown>;
  if (a.type !== "window" || typeof a.op !== "string" || !WINDOW_OPS.includes(a.op)) return null;
  if (a.target !== "app" && a.target !== "front" && a.target !== "self" && a.target !== "recent") return null;
  const message: WindowMessage = { type: "window", op: a.op, target: a.target };
  if (a.target === "app") {
    const app = appToOpen({ type: "open_app", name: a.app });
    if (!app) return null;
    message.app = app;
  }
  if (a.arrangement === "left" || a.arrangement === "right" || a.arrangement === "center") message.arrangement = a.arrangement;
  if (typeof a.width === "number" && typeof a.height === "number") {
    message.width = a.width;
    message.height = a.height;
  }
  return message;
}
