import { useEffect, useRef } from 'react'
import { registerView, viewPropsSetters, type SharedViewProps } from 'nitro-ui-renderer'
import { StageView } from './StageView.nitro'
import type { ListenerSubscription } from './ListenerSubscription'

export type StageActivity = 'idle' | 'listening' | 'thinking' | 'speaking'

export type StageMood = { agentId: string; mood: string; intensity: number; seq: number }

export type StageStatus = 'loading' | 'ready' | 'missing' | 'error' | 'unreachable' | 'unauthorized'

/** Props for {@link Stage}. */
export interface StageProps extends Omit<SharedViewProps, 'children'> {
  agentId: string
  emotion?: string
  activity?: StageActivity
  mood?: StageMood | null
  /** Defaults to 30. */
  fps?: number
  onStatus?: (status: StageStatus, detail: string) => void
}

type NativeProps = Omit<StageProps, 'onStatus'> & { statusListener?: (status: string, detail: string) => void }

declare module 'nitro-ui-renderer' {
  interface ViewDefinitionMap {
    NefStageView: { view: StageView; props: NativeProps }
  }
}

const subscriptions = new WeakMap<StageView, ListenerSubscription>()

const StageHost = registerView('NefStageView', () => new StageView(), {
  ...viewPropsSetters,
  agentId: (view, value) => {
    view.agentId = value
  },
  emotion: (view, value) => {
    view.emotion = value ?? 'default'
  },
  activity: (view, value) => {
    view.activity = value ?? 'idle'
  },
  mood: (view, value) => {
    view.mood = value ? JSON.stringify(value) : undefined
  },
  fps: (view, value) => {
    view.fps = value ?? 30
  },
  statusListener: (view, listener) => {
    subscriptions.get(view)?.remove()
    subscriptions.delete(view)
    if (listener) subscriptions.set(view, view.addOnStatusListener(listener))
  },
})

/** The companion on stage (see {@link StageView}). Fills its frame; give it a layout. */
export function Stage({ onStatus, ...props }: StageProps) {
  const latest = useRef(onStatus)
  latest.current = onStatus
  // One stable listener for the view's lifetime; the latest callback is read when it fires.
  const listener = useRef((status: string, detail: string) => latest.current?.(status as StageStatus, detail)).current
  useEffect(() => () => latest.current = undefined, [])
  return <StageHost fps={30} {...props} statusListener={listener} />
}
