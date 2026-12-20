/**
 * Her voice going quiet on its own (apps/hub/voice-watch.ts `voice_status` on /api/events): the stage
 * says so in her words, in the dialogue box, as it says other notices, since she can't say it aloud.
 * "Down" stays until her voice answers again; "back" is said only after a "down" this page saw, and
 * for a few seconds.
 */

export type VoiceStatus = "up" | "down";

/** `voice_status`: `{state, since}`. The state, or null when it isn't one. */
export function parseVoiceStatusEvent(data: string): VoiceStatus | null {
  try {
    const value = JSON.parse(data) as { state?: unknown };
    return value.state === "up" || value.state === "down" ? value.state : null;
  } catch {
    return null;
  }
}

export const VOICE_BACK_MS = 6000;

/** What she says on stage for a change: null when there's nothing to say (her voice was up all along). */
export function voiceStatusLine(next: VoiceStatus, sawDown: boolean): string | null {
  if (next === "down") return "My voice dropped out for a moment. I'll answer in writing until it's back.";
  return sawDown ? "There, my voice is back." : null;
}
