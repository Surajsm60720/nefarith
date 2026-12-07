import { iOS } from 'nitro-core'
import type { View } from 'nitro-ui-renderer/hybrids'
import type { ListenerSubscription } from './ListenerSubscription'

export * from '#nitro/StageView'

/**
 * The companion on stage: the hub's stage-only page (`/stage.html`, the web client's Live2D
 * stage) in a web view. Its files come from the paired hub through a `nef://` scheme with the
 * phone's token and are kept on disk, so she appears at once next time and even offline.
 * While she speaks, what the player plays is fed to the page for lip sync.
 */
@iOS({ language: 'swift', implementation: { className: 'HybridStageView' } })
export declare class StageView extends View {
  public constructor()
  /** Who is on stage (nef, yuri, capella, amethyst, sonora). */
  agentId: string
  /** The sentence emotion: bright, quiet, concerned or default. */
  emotion: string
  /** idle, listening, thinking or speaking. Her mouth follows her voice while speaking. */
  activity: string
  /** The hub's mood for this turn, as JSON `{agentId, mood, intensity, seq}`; a new `seq` replays it. */
  mood: string | undefined
  /** Frames per second for the stage (30 on the phone). */
  fps: number
  /** loading, ready, missing, error or unreachable, with a detail for logs. */
  addOnStatusListener(listener: (status: string, detail: string) => void): ListenerSubscription
}
