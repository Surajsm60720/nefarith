import { iOS } from 'nitro-core'
import type { View } from 'nitro-ui-renderer/hybrids'
import type { ListenerSubscription } from './ListenerSubscription'

export * from '#nitro/SwitchView'

/** The system switch (`UISwitch`). Nitro UI 0.4 has none. */
@iOS({ language: 'swift', implementation: { className: 'HybridSwitchView' } })
export declare class SwitchView extends View {
  public constructor()
  value: boolean
  /** The on colour as `#RRGGBB`; empty for the system green. */
  tint: string
  enabled: boolean
  /** The owner flipped it. */
  addOnChangeListener(listener: (value: boolean) => void): ListenerSubscription
}
