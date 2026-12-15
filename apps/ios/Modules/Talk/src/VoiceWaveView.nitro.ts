import { iOS } from 'nitro-core'
import type { View } from 'nitro-ui-renderer/hybrids'

export * from '#nitro/VoiceWaveView'

/**
 * Your voice while she listens: the Mac's listening mark (three silk ribbons rising with the mic
 * level, `ListeningStyles` in the Mac app) drawn natively in her colour. It reads the level
 * straight from the voice engine, so JavaScript does no work per frame; it animates only while
 * `active` and on screen. With Reduce Motion on, the ribbons hold still and brighten with your
 * voice instead.
 */
@iOS({ language: 'swift', implementation: { className: 'HybridVoiceWaveView' } })
export declare class VoiceWaveView extends View {
  public constructor()
  /** Her colour as `#RRGGBB`. */
  color: string
  /** Animate (while listening). */
  active: boolean
  /**
   * `mark`: the Mac's three-ribbon listening mark, tapered at both ends (default). `line`: the
   * full-width talking wave on her colour line (Final 2 Stage talking), three sines of different
   * lengths with faded ends.
   */
  variant: string
}
