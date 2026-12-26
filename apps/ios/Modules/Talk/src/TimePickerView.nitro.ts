import { iOS } from 'nitro-core'
import type { View } from 'nitro-ui-renderer/hybrids'
import type { ListenerSubscription } from './ListenerSubscription'

export * from '#nitro/TimePickerView'

/** The system time picker (`UIDatePicker`, compact, 24-hour). Nitro UI 0.4 has none. */
@iOS({ language: 'swift', implementation: { className: 'HybridTimePickerView' } })
export declare class TimePickerView extends View {
  public constructor()
  /** A clock time, "07:30". */
  value: string
  enabled: boolean
  /** The owner picked another time; comes for each stop of the wheel. */
  addOnChangeListener(listener: (value: string) => void): ListenerSubscription
}
