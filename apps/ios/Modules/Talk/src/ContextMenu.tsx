import { useEffect, useRef } from 'react'
import { registerView, viewPropsSetters, type SharedViewProps } from 'nitro-ui-renderer'
import { ContextMenuView, type ContextMenuItem } from './ContextMenuView.nitro'
import type { ListenerSubscription } from './ListenerSubscription'

/** Props for {@link ContextMenu}. */
export interface ContextMenuProps extends SharedViewProps {
  items: ContextMenuItem[]
  onSelect: (id: string) => void
  /** Corner radius of the lifted preview. Defaults to 12. */
  previewCornerRadius?: number
  /** Defaults to true. */
  enabled?: boolean
}

type NativeProps = Omit<ContextMenuProps, 'onSelect'> & { selectListener?: (id: string) => void }

declare module 'nitro-ui-renderer' {
  interface ViewDefinitionMap {
    NefContextMenuView: { view: ContextMenuView; props: NativeProps }
  }
}

const selects = new WeakMap<ContextMenuView, ListenerSubscription>()

const MenuHost = registerView('NefContextMenuView', () => new ContextMenuView(), {
  ...viewPropsSetters,
  items: (view, value) => {
    view.items = value ?? []
  },
  previewCornerRadius: (view, value) => {
    view.previewCornerRadius = value ?? 12
  },
  enabled: (view, value) => {
    view.enabled = value ?? true
  },
  selectListener: (view, listener) => {
    selects.get(view)?.remove()
    selects.delete(view)
    if (listener) selects.set(view, view.addOnSelectListener(listener))
  },
})

/** Hold the children for a system context menu of `items` (see {@link ContextMenuView}). */
export function ContextMenu({ onSelect, enabled = true, previewCornerRadius = 12, ...props }: ContextMenuProps) {
  const latest = useRef(onSelect)
  latest.current = onSelect
  // One listener for the view's lifetime; the latest callback is read when it fires.
  const selectListener = useRef((id: string) => latest.current?.(id)).current
  useEffect(
    () => () => {
      latest.current = () => {}
    },
    [],
  )
  return <MenuHost {...props} enabled={enabled} previewCornerRadius={previewCornerRadius} selectListener={selectListener} />
}
