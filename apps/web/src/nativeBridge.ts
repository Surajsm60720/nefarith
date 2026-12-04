/**
 * The bridge between this page and a native host (the macOS app today, iOS later).
 * In a plain browser every call here is a no-op, so the page behaves the same everywhere.
 *
 * Native → page: `window.dispatchEvent(new CustomEvent("nefarith:native", { detail }))`
 *   { type: "talk" }                 toggle hands-free talking, like tapping the mic
 *   { type: "stop" }                 stop listening, like Escape
 *   { type: "summon", agent: id }    bring a companion on stage
 *   { type: "refresh" }              a turn happened outside the page (native talk): reload the open chat
 *   { type: "open", view }           a companion opened one of the page's panels during a native talk:
 *                                    memory | reminders | logs | chats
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
 *
 * Turn requests from inside the app carry `x-nef-client: macos` (clientHeaders), so the hub
 * knows which screens open_view can reach. A turn's `action` event ({ type: "open", view })
 * is routed by viewTarget: the page's own panels here, native screens to the host.
 *
 * The contract is documented in docs/apps/ARCHITECTURE.md; keep both in step.
 */

export type PresencePhase = "idle" | "listening" | "thinking" | "speaking";

export type NativeCommand =
  | { type: "talk" }
  | { type: "stop" }
  | { type: "summon"; agent: string }
  | { type: "refresh" }
  | { type: "open"; view: "memory" | "reminders" | "logs" | "chats" };

export type NativeMessage =
  | { type: "ready" }
  | { type: "presence"; phase: PresencePhase; agent: string }
  | { type: "level"; value: number }
  | { type: "stage"; agent: string }
  | { type: "thread"; id: string }
  | { type: "drag" }
  | { type: "zoom" }
  | { type: "open"; view: string }
  | { type: "openApp"; name: string };

type Handler = { postMessage(message: unknown): void };

declare global {
  interface Window {
    __NEFARITH_NATIVE__?: { platform: string; version: string };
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

/** Parse an event's detail into a command, or null if it isn't one. */
export function parseCommand(detail: unknown): NativeCommand | null {
  if (!detail || typeof detail !== "object") return null;
  const d = detail as Record<string, unknown>;
  if (d.type === "talk" || d.type === "stop" || d.type === "refresh") return { type: d.type };
  if (d.type === "summon" && typeof d.agent === "string" && d.agent) return { type: "summon", agent: d.agent };
  if (d.type === "open" && (d.view === "memory" || d.view === "reminders" || d.view === "logs" || d.view === "chats")) {
    return { type: "open", view: d.view };
  }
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
  return platform ? { "x-nef-client": platform } : {};
}

/** Where a view from a turn's `action` event opens: one of the page's panels, or the native host. */
export type ViewTarget =
  | { kind: "rail"; tab: "memory" | "reminders" | "logs" | "settings" }
  | { kind: "script"; view: "chats" }
  | { kind: "native"; view: string };

export function viewTarget(view: unknown): ViewTarget | null {
  if (view === "memory" || view === "reminders" || view === "logs") return { kind: "rail", tab: view };
  if (view === "chats") return { kind: "script", view: "chats" };
  if (typeof view === "string" && (/^settings(?:\.[a-z]+)?$/.test(view) || view === "guide" || view === "setup")) {
    if (nativePlatform()) return { kind: "native", view };
    // In a browser, the page's own Settings holds what every surface shares (the voices).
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
