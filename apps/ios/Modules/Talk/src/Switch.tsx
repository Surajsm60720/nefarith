import { useEffect, useRef } from 'react'
import { registerView, viewPropsSetters, type SharedViewProps } from 'nitro-ui-renderer'
import { SwitchView } from './SwitchView.nitro'
import type { ListenerSubscription } from './ListenerSubscription'

/** Props for {@link Switch}. */
export interface SwitchProps extends Omit<SharedViewProps, 'children'> {
  value: boolean
  /** The owner flipped it; pass the new value back as `value`. */
  onChange: (value: boolean) => void
  /** The on colour as `#RRGGBB`; the system green when left out. */
  tint?: string
  disabled?: boolean
}

type NativeProps = Omit<SwitchProps, 'onChange' | 'disabled'> & { enabled?: boolean; changeListener?: (value: boolean) => void }

declare module 'nitro-ui-renderer' {
  interface ViewDefinitionMap {
    NefSwitchView: { view: SwitchView; props: NativeProps }
  }
}

const changes = new WeakMap<SwitchView, ListenerSubscription>()

const SwitchHost = registerView('NefSwitchView', () => new SwitchView(), {
  ...viewPropsSetters,
  value: (view, value) => {
    view.value = value ?? false
  },
  tint: (view, value) => {
    view.tint = value ?? ''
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

/** Room for UISwitch on iOS 26 (63 x 28) and before (51 x 31); it sits at the trailing edge. */
const SIZE = { width: 63, height: 31 }

/** The system switch (see {@link SwitchView}). 63 x 31 unless given a layout; the switch keeps to the trailing edge. */
export function Switch({ value, onChange, tint, disabled = false, layout, ...props }: SwitchProps) {
  const latest = useRef(onChange)
  latest.current = onChange
  const changeListener = useRef((next: boolean) => latest.current?.(next)).current
  useEffect(
    () => () => {
      latest.current = () => {}
    },
    [],
  )
  return <SwitchHost {...props} layout={{ ...SIZE, ...layout }} value={value} tint={tint} enabled={!disabled} changeListener={changeListener} />
}
