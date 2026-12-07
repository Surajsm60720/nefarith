/**
 * Who stands on the stage: the companion whose voice is sounding, never the one whose turn is
 * merely queued. A copy of `apps/web/src/stageHold.ts` (no shared package between the apps);
 * `apps/web/src/stageHold.test.ts` runs the same cases against both, so keep them identical.
 *
 * Two companions answering one message: the hub streams the second one's `agent`, `mood` and
 * text while the first one's voice still plays. She comes on stage when her first clip starts
 * sounding (the engine's `clip` event). With no voice coming this turn (typed, voice off), the
 * stage follows the active companion as soon as her text starts showing.
 */
export type StageHoldInput = {
  /** The thread's active companion: who the next turn goes to, set by `agent` and `done` events. */
  active: string
  /** Who was on stage a moment ago. */
  held: string
  /** Whose clip is sounding right now, if any. */
  speaking: string | null
  /** Voice is playing, queued, or still expected from this turn. */
  voiceComing: boolean
}

export function stageAgentFor({ active, held, speaking, voiceComing }: StageHoldInput): string {
  if (speaking) return speaking
  return voiceComing ? held : active
}
