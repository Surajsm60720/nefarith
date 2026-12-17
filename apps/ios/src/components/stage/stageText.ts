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

/**
 * What the listening card shows for your live words, and how: the hint before any words, the
 * words as one wrapping label while all are settled, or word by word once the newest two dim.
 *
 * Each shape has its own `key`, and a key always comes with the same renderer. A NitroUI Text
 * picks its iOS renderer when it is created and can't change it: the same Text updated in place
 * from the one-line hint (core-text) to the wrapping words (label, no line limit) throws in the
 * commit, React drops the whole tree and the screen goes white (owner bug, 17 Dec).
 */
export type LiveWordsView =
  | { key: 'hint'; renderer: 'core-text'; text: string }
  | { key: 'said'; renderer: 'label'; text: string }
  | { key: 'words'; renderer: 'core-text'; words: { text: string; settling: boolean }[] }

export function liveWordsView(text: string): LiveWordsView {
  const { settled, settling } = liveWordParts(text)
  if (!settled.length) return { key: 'hint', renderer: 'core-text', text: 'Say something…' }
  if (!settling.length) return { key: 'said', renderer: 'label', text: settled.join(' ') }
  return {
    key: 'words',
    renderer: 'core-text',
    words: [...settled.map((word) => ({ text: word, settling: false })), ...settling.map((word) => ({ text: word, settling: true }))],
  }
}

type Status = { label: string; step: number; total: number | null }

/**
 * Whether a hub `status` event is a step worth showing: a connector (Google Calendar, LifeOS,
 * Grafana, Prometheus…) or a look at your screen or camera. The hub also sends "Thinking…" at the
 * start of every turn (no `tool`) and a status before her own quick tools (save_memory,
 * set_reminder…); those stay quiet, so a plain reply shows no steps. The `tool` tags come from
 * `toolTag` in apps/hub/status-labels.ts: "connector:<id>", "capture:screen", or the tool's name.
 */
export function isToolStep(tool: unknown): boolean {
  if (typeof tool !== 'string') return false
  return tool.startsWith('connector') || tool.startsWith('capture:') || tool === 'list_connectors'
}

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

export type StageCard = 'talking' | 'working' | 'waiting' | 'reply'

/**
 * Which card the bottom of the Stage shows: Talking while you talk; `working` (the step card) while
 * a connector step runs, also when she said a few words first ("Checking your calendar now.");
 * otherwise, once you stop, `waiting` (her pill with your words and the dots) until her reply
 * starts, then `reply`, kept through the thinking pauses between her sentences so it never flips
 * back.
 */
export function stageCard(phase: string, replied: boolean, hasStep: boolean): StageCard {
  if (phase === 'listening') return 'talking'
  if (hasStep && phase !== 'idle') return 'working'
  if ((phase === 'sending' || phase === 'thinking') && !replied) return 'waiting'
  return 'reply'
}

/** The thin bar: step/total when known; otherwise a third while thinking, two thirds once a tool runs. */
export function workProgress(status: Status | null): number {
  if (status && typeof status.total === 'number' && status.total > 0) return Math.min(1, Math.max(0, status.step / status.total))
  const name = status ? statusWords(status.label) : ''
  return name && !/^thinking$/i.test(name) ? 2 / 3 : 1 / 3
}
