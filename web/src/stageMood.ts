/**
 * The latest mood per companion, shared between the chat stream and the 3D
 * stage without threading props through the page.
 *
 * The hub sends `mood` `{ agentId, mood, intensity }` right after the owner's
 * line is processed and before she speaks; stored replies carry `mood` and
 * `mood_intensity`. App calls {@link setStageMood} for both; the stage reads
 * {@link stageMoodFor} every frame, so the face reacts on the next frame.
 */

import { isMood, type Mood } from "./moods.ts";

export type StageMood = { mood: Mood; intensity: number; seq: number };

/** The SSE `mood` payload, or a stored message carrying `mood` / `mood_intensity`. */
export type StageMoodInput = {
  agentId?: string | null;
  agent_id?: string | null;
  mood?: string | null;
  intensity?: number | null;
  mood_intensity?: number | null;
};

const latest = new Map<string, StageMood>();
let seq = 0;

/**
 * Record a mood for a companion. Accepts the SSE payload or a stored message.
 * Returns false (and changes nothing) when it carries no usable mood.
 */
export function setStageMood(input: StageMoodInput | null | undefined): boolean {
  const agentId = input?.agentId ?? input?.agent_id;
  if (!agentId || !isMood(input?.mood)) return false;
  const raw = input.intensity ?? input.mood_intensity;
  const intensity = typeof raw === "number" && Number.isFinite(raw) ? Math.min(1, Math.max(0, raw)) : 0.7;
  seq += 1;
  latest.set(agentId, { mood: input.mood, intensity, seq });
  return true;
}

/** Forget a companion's mood, so the stage falls back to the sentence emotion. */
export function clearStageMood(agentId?: string | null) {
  if (!agentId) latest.clear();
  else latest.delete(agentId);
}

export function stageMoodFor(agentId: string): StageMood | null {
  return latest.get(agentId) ?? null;
}
