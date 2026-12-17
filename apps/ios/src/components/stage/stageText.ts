/**
 * The Stage overlays' words and numbers, worked out apart from the views: the time-of-day chip,
 * the listening timer, your live words, and the working card's capsule, steps and bar. Pure,
 * tested in stageText.test.ts.
 */

import { statusWords } from './replyText'

export type TimeOfDay = { label: string; symbol: string }

/** What the chip says by the phone's clock (hour 0–23). */
export function timeOfDay(hour: number): TimeOfDay {
  if (hour >= 5 && hour < 12) return { label: 'Morning', symbol: 'sun.max' }
  if (hour >= 12 && hour < 17) return { label: 'Afternoon', symbol: 'sun.haze' }
  if (hour >= 17 && hour < 21) return { label: 'Evening', symbol: 'sunset' }
  if (hour >= 21) return { label: 'Night', symbol: 'moon' }
  return { label: 'Late night', symbol: 'moon.stars' }
}

/** Seconds as m:ss ("0:04", "12:30"). */
export function clock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds))
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`
}

/**
 * Your live words split into the settled part and the newest two, which the recogniser may still
 * change and show dimmer. Three words or fewer all count as settled.
 */
export function liveWordParts(text: string): { settled: string[]; settling: string[] } {
  const words = text.trim().split(/\s+/).filter(Boolean)
  if (words.length <= 3) return { settled: words, settling: [] }
  return { settled: words.slice(0, -2), settling: words.slice(-2) }
}

type Status = { label: string; step: number; total: number | null }

/**
 * The capsule on top of the working card: "1 of 2 · Checking your calendar" when the hub said how
 * many steps, else just the step; null before any step (the capsule then says Thinking).
 */
export function capsuleParts(status: Status | null): { count: string | null; label: string } | null {
  if (!status) return null
  const label = statusWords(status.label) || 'Thinking'
  if (typeof status.total === 'number' && status.total > 0) return { count: `${Math.min(status.step, status.total)} of ${status.total}`, label }
  return { count: null, label }
}

/** The thin bar: step/total when known; otherwise a third while thinking, two thirds once a tool runs. */
export function workProgress(status: Status | null): number {
  if (status && typeof status.total === 'number' && status.total > 0) return Math.min(1, Math.max(0, status.step / status.total))
  const name = status ? statusWords(status.label) : ''
  return name && !/^thinking$/i.test(name) ? 2 / 3 : 1 / 3
}
