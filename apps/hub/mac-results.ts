import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { MacAction } from "./app-actions.ts";

/**
 * What the Mac reports back for each app or window action, before she says anything about it.
 *
 * On 5 Dec she said "Left one for Discord, Spotify and Octave stacked on the right. I'll set that up
 * now." and nothing ran; on 4 Dec "Calculator's on the right half now." when the Mac had found no
 * Calculator. The hub sends each action with an `id`; the Mac app (native talk, or the page through
 * its host) carries it out and POSTs `{id, status, detail}` to /api/mac/results. The turn waits for
 * those (a few seconds at most) and tells her what really happened.
 *
 * Only a client that says it reports (`x-nef-results: 1`, the Mac app) is waited for.
 */

export const MAC_RESULT_STATUSES = [
  "done",
  /** Some of an arrange worked, some didn't (`detail` says which). */
  "partial",
  /** No such app installed. */
  "not_installed",
  /** Not running, or no window to change. */
  "not_found",
  "needs_accessibility",
  /** Asked to quit, still running a few seconds later. */
  "still_running",
  /** "Let her control apps and windows" (or "Sound, screen and music") is off in the Mac's Settings. */
  "off",
  /** macOS hasn't allowed it: Automation for Music or Spotify (`detail` says which). */
  "needs_permission",
  /** This Mac can't: no built-in display, no keyboard backlight, no such shortcut made yet (`detail` says). */
  "unsupported",
  "failed",
] as const;
export type MacResultStatus = (typeof MAC_RESULT_STATUSES)[number];

export const macResultBody = z
  .object({
    id: z.string().uuid(),
    status: z.enum(MAC_RESULT_STATUSES),
    detail: z.string().max(400).optional(),
  })
  .strict();
export type MacResult = z.infer<typeof macResultBody>;

/** An action and what came of it; `result` null when the Mac didn't answer in time. */
export type MacOutcome = { action: MacAction; result: MacResult | null };

/** Long enough for an app to launch and a window to appear (the Mac waits up to 5 s for one), short enough to talk. */
export const MAC_RESULT_TIMEOUT_MS = 8_000;

/**
 * The Mac carries out actions one at a time, and an app's launch can take seconds: an arrange queued
 * behind three opens may start ~15 s after it was sent. Each open queued ahead adds this much.
 */
export const MAC_RESULT_PER_OPEN_MS = 5_000;

export function createMacResults(defaultTimeoutMs = MAC_RESULT_TIMEOUT_MS, perOpenMs = Math.round((defaultTimeoutMs * MAC_RESULT_PER_OPEN_MS) / MAC_RESULT_TIMEOUT_MS)) {
  const waiting = new Map<string, (result: MacResult | null) => void>();
  /** Recent reports by id, so a turn can look back at what worked. */
  const seen = new Map<string, MacResult>();

  return {
    /**
     * A new action id, and the promise of its result: null when the Mac hasn't answered by the
     * deadline (the usual wait, plus a launch's worth for each open still queued ahead of it).
     */
    track(opensAhead = 0): { id: string; result: Promise<MacResult | null> } {
      const id = randomUUID();
      const timeoutMs = defaultTimeoutMs + perOpenMs * Math.max(0, Math.min(opensAhead, 6));
      const result = new Promise<MacResult | null>((resolve) => {
        const timer = setTimeout(() => {
          waiting.delete(id);
          resolve(null);
        }, timeoutMs);
        waiting.set(id, (value) => {
          clearTimeout(timer);
          waiting.delete(id);
          resolve(value);
        });
      });
      return { id, result };
    },
    /** What the Mac reported for an id, if it did. */
    resultOf(id: string): MacResult | undefined {
      return seen.get(id);
    },
    /** The Mac's report. False when nothing was waiting for that id. */
    report(result: MacResult): boolean {
      if (seen.size > 200) seen.delete(seen.keys().next().value!);
      seen.set(result.id, result);
      const resolve = waiting.get(result.id);
      if (!resolve) return false;
      resolve(result);
      return true;
    },
  };
}

export type MacResults = ReturnType<typeof createMacResults>;

/** The hub's one registry: the route writes to it, turns wait on it. */
export const macResults = createMacResults();

/** `x-nef-results: 1`: this client reports each Mac action's result (the Mac app). */
export function reportsResultsFrom(header: unknown): boolean {
  return header === "1" || header === "true";
}
