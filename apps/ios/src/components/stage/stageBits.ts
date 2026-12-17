import { useEffect, useMemo, useRef, useState } from 'react'
import { TapGestureRecognizer } from 'nitro-ui-renderer'
import { ImageFactory, type Image } from 'nitro-ui-renderer/hybrids'
import type { AudioRoute, StageActivity, StageMood } from 'app-talk'
import type { Phase } from '../../state'
import { talk } from '../../talk'

/** SF Symbols, loaded once each. */
const symbols = new Map<string, Image>()

export function symbol(name: string): Image | undefined {
  let image = symbols.get(name)
  if (!image) {
    try {
      image = ImageFactory.loadFromSymbol(name)
      symbols.set(name, image)
    } catch {
      return undefined
    }
  }
  return image
}

/** A tap recognizer for `gestureRecognizers` that always calls the latest handler. */
export function useTap(onTap: (() => void) | undefined) {
  const latest = useRef(onTap)
  latest.current = onTap
  return useMemo(() => {
    const recognizer = new TapGestureRecognizer()
    recognizer.onTap = () => latest.current?.()
    return [recognizer]
  }, [])
}

/** What the stage shows for the voice phase. */
export function activityFor(phase: Phase): StageActivity {
  switch (phase) {
    case 'listening':
      return 'listening'
    case 'sending':
    case 'thinking':
      return 'thinking'
    case 'speaking':
      return 'speaking'
    default:
      return 'idle'
  }
}

/**
 * The hub's mood for each reply ({agentId, mood, intensity}), straight from the voice engine's
 * events, so her face reacts as the hub decided, not only to each sentence's emotion.
 */
export function useStageMood(): StageMood | null {
  const [mood, setMood] = useState<StageMood | null>(null)
  useEffect(() => {
    let seq = 0
    const subscription = talk.addOnEventListener((name, data) => {
      if (name !== 'mood') return
      try {
        const payload = JSON.parse(data) as { agentId?: string; mood?: string; intensity?: number; provisional?: boolean }
        if (payload.provisional || !payload.mood || !payload.agentId) return
        seq += 1
        setMood({ agentId: payload.agentId, mood: payload.mood, intensity: typeof payload.intensity === 'number' ? payload.intensity : 0.7, seq })
      } catch {
        // Not JSON: ignore.
      }
    })
    return () => subscription.remove()
  }, [])
  return mood
}

/**
 * Where the phone's sound goes (AirPods, other headphones, or neither), kept current: read on
 * mount and each time the app comes back to the front, and followed on every route change.
 */
export function useAudioRoute(): AudioRoute {
  const [route, setRoute] = useState<AudioRoute>(() => readRoute())
  useEffect(() => {
    const same = (next: AudioRoute) => setRoute((now) => (now.kind === next.kind && now.name === next.name ? now : next))
    same(readRoute())
    const routes = talk.addOnAudioRouteListener(same)
    const app = talk.addOnEventListener((name, data) => {
      if (name === 'app' && data.includes('"active"')) same(readRoute())
    })
    return () => {
      routes.remove()
      app.remove()
    }
  }, [])
  return route
}

function readRoute(): AudioRoute {
  try {
    return talk.audioRoute()
  } catch {
    return { kind: 'none', name: '' }
  }
}

/**
 * The time-of-day chip's few seconds: true for `ms` after the Stage mounts and each time the app
 * comes back to the front, then false. The hour is read when it starts.
 */
export function useOpeningMoment(ready: boolean, ms = 4000): { showing: boolean; hour: number } {
  const [moment, setMoment] = useState(() => ({ showing: true, hour: new Date().getHours() }))
  useEffect(() => {
    // The few seconds start once she's reachable, so the chip isn't spent while still connecting.
    if (!ready) return
    let timer = setTimeout(() => setMoment((now) => ({ ...now, showing: false })), ms)
    const app = talk.addOnEventListener((name, data) => {
      if (name !== 'app' || !data.includes('"active"')) return
      clearTimeout(timer)
      setMoment({ showing: true, hour: new Date().getHours() })
      timer = setTimeout(() => setMoment((now) => ({ ...now, showing: false })), ms)
    })
    return () => {
      clearTimeout(timer)
      app.remove()
    }
  }, [ready, ms])
  return moment
}

/** Whole seconds since listening began, ticking once a second; 0 and no timer when not listening. */
export function useListenSeconds(listening: boolean): number {
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    setSeconds(0)
    if (!listening) return
    const start = Date.now()
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - start) / 1000)), 1000)
    return () => clearInterval(timer)
  }, [listening])
  return seconds
}
