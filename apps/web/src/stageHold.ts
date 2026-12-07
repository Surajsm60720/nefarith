/**
 * Who stands on the stage: the companion whose voice is sounding, never the one
 * whose turn is merely queued.
 *
 * When two companions answer one message (a handoff or a group reply), the hub
 * streams the second one's `agent`, `mood` and text while the first one's voice
 * is still playing. The stage, her mood and the caption must stay with the voice:
 * the next companion comes on when her first clip starts sounding. With no voice
 * coming this turn (typed, voice off), the stage follows the active companion as
 * soon as her text starts showing.
 *
 * The iPhone app keeps a copy of this rule in
 * `apps/ios/src/components/stage/stageHold.ts` (no shared package between the
 * two); `stageHold.test.ts` runs the same cases against both.
 */
export type StageHoldInput = {
  /** The thread's active companion: who the next turn goes to, set by `agent` and `done` events. */
  active: string;
  /** Who was on stage a moment ago. */
  held: string;
  /** Whose clip is sounding right now, if any. */
  speaking: string | null;
  /** Voice is playing, queued, or still expected from this turn. */
  voiceComing: boolean;
};

export function stageAgentFor({ active, held, speaking, voiceComing }: StageHoldInput): string {
  if (speaking) return speaking;
  return voiceComing ? held : active;
}
