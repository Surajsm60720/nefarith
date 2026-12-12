import { useEffect, useRef } from 'react'
import { registerView, viewPropsSetters, type SharedViewProps } from 'nitro-ui-renderer'
import { StageView } from './StageView.nitro'
import type { ListenerSubscription } from './ListenerSubscription'

export type StageActivity = 'idle' | 'listening' | 'thinking' | 'speaking'

export type StageMood = { agentId: string; mood: string; intensity: number; seq: number }

export type StageStatus = 'loading' | 'ready' | 'missing' | 'error' | 'unreachable' | 'unauthorized'

/** What she says when she's touched on stage (the page picks it and plays her voice itself). */
export type StageTouchLine = { agentId: string; line: string; gloss: string | null }

/** The page's `touchLine` status detail: her line as JSON, or empty once it's over. */
export function parseTouchLine(detail: string): StageTouchLine | null {
  if (!detail) return null
  try {
    const value = JSON.parse(detail) as Partial<StageTouchLine>
    if (typeof value.line !== 'string' || !value.line.trim() || typeof value.agentId !== 'string') return null
    return { agentId: value.agentId, line: value.line.trim(), gloss: typeof value.gloss === 'string' && value.gloss ? value.gloss : null }
  } catch {
    return null
  }
}

/** Props for {@link Stage}. */
export interface StageProps extends Omit<SharedViewProps, 'children'> {
  agentId: string
  emotion?: string
  activity?: StageActivity
  mood?: StageMood | null
  /** Defaults to 30. */
  fps?: number
  onStatus?: (status: StageStatus, detail: string) => void
  /** She was touched and is saying this (null once it's over). Arrives on the status channel, never as a status. */
  onTouchLine?: (line: StageTouchLine | null) => void
}

type NativeProps = Omit<StageProps, 'onStatus' | 'onTouchLine'> & { statusListener?: (status: string, detail: string) => void }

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
export function Stage({ onStatus, onTouchLine, ...props }: StageProps) {
  const latest = useRef(onStatus)
  latest.current = onStatus
  const latestLine = useRef(onTouchLine)
  latestLine.current = onTouchLine
  // One stable listener for the view's lifetime; the latest callback is read when it fires.
  const listener = useRef((status: string, detail: string) => {
    if (status === 'touchLine') latestLine.current?.(parseTouchLine(detail))
    else latest.current?.(status as StageStatus, detail)
  }).current
  useEffect(
    () => () => {
      latest.current = undefined
      latestLine.current = undefined
    },
    [],
  )
  return <StageHost fps={30} {...props} statusListener={listener} />
}
