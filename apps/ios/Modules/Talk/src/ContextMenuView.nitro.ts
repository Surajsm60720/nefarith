import { iOS } from 'nitro-core'
import type { View } from 'nitro-ui-renderer/hybrids'
import type { ListenerSubscription } from './ListenerSubscription'

export * from '#nitro/ContextMenuView'

/** One action in a {@link ContextMenuView}. */
export interface ContextMenuItem {
  id: string
  title: string
  /** An SF Symbol name. */
  systemImage?: string
  /** Drawn in red, for delete and the like. */
  destructive?: boolean
}

/**
 * The system context menu: hold the wrapped views and a menu of SF Symbol actions opens over a
 * lifted preview of them (`UIContextMenuInteraction`). Nitro UI 0.4 has no menus.
 */
@iOS({ language: 'swift', implementation: { className: 'HybridContextMenuView' } })
export declare class ContextMenuView extends View {
  public constructor()
  items: ContextMenuItem[]
  /** Corner radius of the lifted preview. */
  previewCornerRadius: number
  /** False: holding does nothing. */
  enabled: boolean
  /** The chosen item's id. */
  addOnSelectListener(listener: (id: string) => void): ListenerSubscription
}
