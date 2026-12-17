/**
 * The latest mood per companion, shared between the chat stream and the
 * stage without threading props through the page.
 *
 * The hub sends `mood` `{ agentId, mood, intensity }` right after the owner's
 * line is processed and before she speaks; stored replies carry `mood` and
 * `mood_intensity`. App calls {@link setStageMood} for both; the stage reads
 * {@link stageMoodFor} every frame, so the face reacts on the next frame.
 */

import { isMood, type Mood } from "./moods.ts";

export type StageMood = {
  mood: Mood;
  intensity: number;
  seq: number;
  /** When the mood began (epoch ms): a remounted stage resumes it at its settled level. */
  at: number;
};

/** The SSE `mood` payload, or a stored message carrying `mood` / `mood_intensity`. */
export type StageMoodInput = {
  agentId?: string | null;
  agent_id?: string | null;
  mood?: string | null;
  intensity?: number | null;
  mood_intensity?: number | null;
  /** Stored messages: when the reply was made. */
  created_at?: string | null;
};

const latest = new Map<string, StageMood>();
const now = () => Date.now();
let seq = 0;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());

/** Called after any mood changes (for words that show her mood, like the name chip). Returns unsubscribe. */
export function onStageMood(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Record a mood for a companion. Accepts the SSE payload or a stored message.
 * Returns false (and changes nothing) when it carries no usable mood.
 */
export function setStageMood(input: StageMoodInput | null | undefined): boolean {
  const agentId = input?.agentId ?? input?.agent_id;
  if (!agentId || !isMood(input?.mood)) return false;
  const raw = input.intensity ?? input.mood_intensity;
  const intensity = typeof raw === "number" && Number.isFinite(raw) ? Math.min(1, Math.max(0, raw)) : 0.7;
  const created = input.created_at ? Date.parse(input.created_at) : Number.NaN;
  const at = Number.isFinite(created) ? Math.min(created, now()) : now();
  seq += 1;
  latest.set(agentId, { mood: input.mood, intensity, seq, at });
  changed();
  return true;
}

/** Forget a companion's mood, so the stage falls back to the sentence emotion. */
export function clearStageMood(agentId?: string | null) {
  if (!agentId) latest.clear();
  else latest.delete(agentId);
  changed();
}

export function stageMoodFor(agentId: string): StageMood | null {
  return latest.get(agentId) ?? null;
}

/** Seconds since a stored mood began. */
export function stageMoodAge(mood: StageMood): number {
  return Math.max(0, (now() - mood.at) / 1000);
}

/**
 * A thread was opened: forget every companion's mood, then take each one's
 * newest stored reply (oldest first, so the newest wins).
 */
export function resetStageMoods(messages: readonly (StageMoodInput & { role?: string })[]) {
  latest.clear();
  const seen = new Set<string>();
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i]!;
    const agentId = message.agentId ?? message.agent_id;
    if (message.role !== "assistant" || !agentId || seen.has(agentId)) continue;
    seen.add(agentId);
    setStageMood(message);
  }
  changed();
}
