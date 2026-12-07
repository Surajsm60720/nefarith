import { useEffect, useMemo, useRef, useState } from 'react'
import { TapGestureRecognizer } from 'nitro-ui-renderer'
import { ImageFactory, type Image } from 'nitro-ui-renderer/hybrids'
import type { StageActivity, StageMood } from 'app-talk'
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
