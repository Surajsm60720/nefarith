import { useEffect, useRef } from 'react'
import { registerView, viewPropsSetters, type SharedViewProps } from 'nitro-ui-renderer'
import { TimePickerView } from './TimePickerView.nitro'
import type { ListenerSubscription } from './ListenerSubscription'

/** Props for {@link TimePicker}. */
export interface TimePickerProps extends Omit<SharedViewProps, 'children'> {
  /** A clock time, "07:30". */
  value: string
  /** The owner settled on another time; pass it back as `value`. */
  onChange: (value: string) => void
  disabled?: boolean
}

type NativeProps = Omit<TimePickerProps, 'onChange' | 'disabled'> & { enabled?: boolean; changeListener?: (value: string) => void }

declare module 'nitro-ui-renderer' {
  interface ViewDefinitionMap {
    NefTimePickerView: { view: TimePickerView; props: NativeProps }
  }
}

const changes = new WeakMap<TimePickerView, ListenerSubscription>()

const TimePickerHost = registerView('NefTimePickerView', () => new TimePickerView(), {
  ...viewPropsSetters,
  value: (view, value) => {
    view.value = value ?? '00:00'
  },
  enabled: (view, value) => {
    view.enabled = value ?? true
  },
  changeListener: (view, listener) => {
    changes.get(view)?.remove()
    changes.delete(view)
    if (listener) changes.set(view, view.addOnChangeListener(listener))
  },
})

/** The wheel reports every stop: wait until it rests. */
const SETTLE_MS = 600

/** The system time picker (see {@link TimePickerView}), 92 x 36 unless given a layout; it keeps to the trailing edge. */
export function TimePicker({ value, onChange, disabled = false, layout, ...props }: TimePickerProps) {
  const latest = useRef(onChange)
  latest.current = onChange
  const waiting = useRef<{ value: string; timer: ReturnType<typeof setTimeout> } | null>(null)
  const settle = useRef(() => {
    const picked = waiting.current
    waiting.current = null
    if (!picked) return
    clearTimeout(picked.timer)
    latest.current(picked.value)
  }).current
  const changeListener = useRef((next: string) => {
    if (waiting.current) clearTimeout(waiting.current.timer)
    waiting.current = { value: next, timer: setTimeout(settle, SETTLE_MS) }
  }).current
  // Left before it rested: that time still counts.
  useEffect(() => settle, [settle])
  return <TimePickerHost {...props} layout={{ width: 92, height: 36, ...layout }} value={value} enabled={!disabled} changeListener={changeListener} />
}
