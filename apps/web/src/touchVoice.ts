/**
 * Her line for a touch (stageTouch.ts), from the hub's fixed table
 * (apps/hub/stage-touch.ts), and her voice for it. Shared by the full page
 * (App.tsx) and the iPhone's stage page (stage-main.tsx).
 *
 * The hub routes are GETs with everything in the path: the iPhone's stage page
 * reaches the hub through a file handler that forwards only that.
 */

import { clientHeaders } from "./nativeBridge.ts";
import type { StageTouch } from "./stageTouch.ts";
import { StreamPlayer } from "./streamPlayer.ts";
import type { VoiceFrame } from "./Stage.tsx";

export type TouchSaid = {
  line: string;
  /** The English under a Japanese line. */
  gloss: string | null;
  /** Her voice for it, or null. */
  clip: string | null;
};

/** Parse the hub's answer; anything without a line is nothing. */
export function parseTouchSaid(body: unknown): TouchSaid | null {
  const b = body as { line?: unknown; gloss?: unknown; clip?: unknown } | null;
  if (!b || typeof b.line !== "string" || !b.line.trim()) return null;
  return {
    line: b.line.trim(),
    gloss: typeof b.gloss === "string" && b.gloss.trim() ? b.gloss.trim() : null,
    clip: typeof b.clip === "string" && b.clip.startsWith("/api/stage/touch-clip/") ? b.clip : null,
  };
}

export function touchUrl(touch: StageTouch, locale: "en" | "jp" | "auto"): string {
  return `/api/stage/touch/${encodeURIComponent(touch.agentId)}/${encodeURIComponent(touch.kind)}/${Math.max(1, Math.round(touch.level))}/${locale}`;
}

/** Ask the hub for her line. Null when it can't answer (an older hub, offline): her face already reacted. */
export async function fetchTouchLine(touch: StageTouch, locale: "en" | "jp" | "auto", signal?: AbortSignal): Promise<TouchSaid | null> {
  try {
    const res = await fetch(touchUrl(touch, locale), { cache: "no-store", signal });
    if (!res.ok) return null;
    return parseTouchSaid(await res.json());
  } catch {
    return null;
  }
}

/** What became of a touch line here: the hub logs it (`POST /api/stage/touch-result`). */
export type TouchResultReport = {
  clip?: string | null;
  outcome: "played" | "skipped" | "failed";
  reason?: string;
  /** Who decided: this page, or the app's own player. */
  via?: "page" | "app";
  /** From the touch to the result. */
  ms?: number;
};

/** Tell the hub what became of a touch line. Best effort: a report that can't be sent is dropped. */
export function reportTouchResult(report: TouchResultReport): void {
  const body = { ...report, clip: report.clip ?? undefined, ms: report.ms === undefined ? undefined : Math.max(0, Math.round(report.ms)) };
  try {
    void fetch("/api/stage/touch-result", {
      method: "POST",
      headers: { "content-type": "application/json", ...clientHeaders() },
      body: JSON.stringify(body),
      keepalive: true,
    }).catch(() => undefined);
  } catch {
    // No fetch (a test page): nothing to tell.
  }
}

/** How long a line stays up with no voice: long enough to read. */
export function readingMs(line: string): number {
  return Math.min(5000, Math.max(1800, line.length * 70));
}

/**
 * The voice gets this long to start; after that she just shows the line. Long
 * enough for a clip the hub is still rendering (a line not yet on disk).
 */
export const TOUCH_VOICE_WAIT_MS = 30_000;

/** A touch that waited for the line before it is said only this soon after it: later, her face answered it. */
export const TOUCH_WAIT_MAX_MS = 8_000;

/**
 * Play her line's clip through a plain audio element: the fallback when the
 * page's Web Audio won't start (a browser that wants a tap first, a context
 * stuck suspended). No lip sync. Resolves true once it has played through.
 * `onStop` gets a function that stops it.
 */
export function playTouchMedia(url: string, onStop?: (stop: () => void) => void): Promise<boolean> {
  return new Promise((resolve) => {
    let started = false;
    let settled = false;
    const el = new Audio();
    const finish = (played: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      el.onended = el.onerror = el.onplaying = null;
      if (!played) {
        el.pause();
        el.removeAttribute("src");
      }
      resolve(played);
    };
    const timer = setTimeout(() => {
      if (!started) finish(false);
    }, TOUCH_VOICE_WAIT_MS);
    onStop?.(() => finish(false));
    el.onplaying = () => {
      started = true;
    };
    el.onended = () => finish(started);
    el.onerror = () => finish(false);
    el.src = url;
    try {
      void el.play().catch(() => finish(false));
    } catch {
      finish(false);
    }
  });
}

/**
 * Play her line's clip, calling `onFrame` every animation frame with her
 * voice level and mouth (for lip sync) while it sounds. Resolves true once
 * it has played, false if it never started (voice down, too slow, stopped).
 * `player` is handed out as soon as it exists, so the caller can stop it.
 */
export async function playTouchClip(
  ctx: AudioContext,
  url: string,
  onFrame: (frame: VoiceFrame) => void,
  onPlayer?: (player: StreamPlayer) => void,
  reduced = false,
): Promise<boolean> {
  const player = new StreamPlayer(ctx);
  onPlayer?.(player);
  let started = false;
  let frame = 0;
  const tick = () => {
    if (player.sounding) {
      onFrame(reduced ? { amp: 0 } : { amp: player.level(), mouth: player.mouth() });
    }
    frame = requestAnimationFrame(tick);
  };
  const timer = setTimeout(() => {
    if (!started) player.stop();
  }, TOUCH_VOICE_WAIT_MS);
  try {
    frame = requestAnimationFrame(tick);
    const outcome = await player.playClip(url, () => {
      started = true;
    });
    if (outcome !== "played") return false;
    await player.finished();
    return started;
  } finally {
    clearTimeout(timer);
    cancelAnimationFrame(frame);
    onFrame({ amp: 0 });
  }
}
