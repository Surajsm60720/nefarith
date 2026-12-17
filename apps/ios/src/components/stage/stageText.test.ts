import { describe, expect, it } from 'vitest'
import { capsuleParts, clock, isToolStep, liveWordParts, liveWordsView, stageCard, timeOfDay, workProgress } from './stageText'

describe('timeOfDay', () => {
  it('goes by the clock', () => {
    expect(timeOfDay(0).label).toBe('Late night')
    expect(timeOfDay(4).label).toBe('Late night')
    expect(timeOfDay(5)).toEqual({ label: 'Morning', symbol: 'sun.max' })
    expect(timeOfDay(11).label).toBe('Morning')
    expect(timeOfDay(12)).toEqual({ label: 'Afternoon', symbol: 'sun.haze' })
    expect(timeOfDay(17)).toEqual({ label: 'Evening', symbol: 'sunset' })
    expect(timeOfDay(20).label).toBe('Evening')
    expect(timeOfDay(21)).toEqual({ label: 'Night', symbol: 'moon' })
    expect(timeOfDay(23).label).toBe('Night')
  })
})

describe('clock', () => {
  it('reads m:ss', () => {
    expect(clock(0)).toBe('0:00')
    expect(clock(4.7)).toBe('0:04')
    expect(clock(75)).toBe('1:15')
    expect(clock(-3)).toBe('0:00')
  })
})

describe('liveWordParts', () => {
  it('keeps three words or fewer settled', () => {
    expect(liveWordParts('Am I free')).toEqual({ settled: ['Am', 'I', 'free'], settling: [] })
    expect(liveWordParts('  ')).toEqual({ settled: [], settling: [] })
  })
  it('dims the newest two after that', () => {
    expect(liveWordParts('Am I free Friday night')).toEqual({ settled: ['Am', 'I', 'free'], settling: ['Friday', 'night'] })
  })
})

describe('capsuleParts', () => {
  it('is empty before any step', () => {
    expect(capsuleParts(null)).toBeNull()
  })
  it('counts steps when the hub gives a total', () => {
    expect(capsuleParts({ label: 'Checking your calendar…', step: 1, total: 2 })).toEqual({ count: '1 of 2', label: 'Checking your calendar' })
  })
  it('is just the step otherwise', () => {
    expect(capsuleParts({ label: 'Looking it up...', step: 1, total: null })).toEqual({ count: null, label: 'Looking it up' })
    expect(capsuleParts({ label: '', step: 1, total: null })).toEqual({ count: null, label: 'Thinking' })
  })
})

describe('workProgress', () => {
  it('follows the steps when known', () => {
    expect(workProgress({ label: 'Checking your calendar', step: 1, total: 2 })).toBe(0.5)
    expect(workProgress({ label: 'x', step: 5, total: 2 })).toBe(1)
  })
  it('is a third while thinking and two thirds once a tool runs', () => {
    expect(workProgress(null)).toBeCloseTo(1 / 3)
    expect(workProgress({ label: 'Thinking…', step: 1, total: null })).toBeCloseTo(1 / 3)
    expect(workProgress({ label: 'Checking your calendar…', step: 1, total: null })).toBeCloseTo(2 / 3)
  })
})

describe('liveWordsView', () => {
  // As the recogniser hands them over while you talk, English and Japanese.
  const english = ['', 'Hey', 'Hey can', 'Hey can you', 'Hey can you check', 'Hey can you check what is on my calendar', '  ']
  const japanese = ['', 'こんにちは', 'こんにちは、明日の朝の予定を教えてください。', 'こんにちは 明日の 予定を 教えて']

  it('gives each shape its own key, and a key always the same renderer', () => {
    // The white-screen bug (17 Dec): the hint (core-text) was updated in place into your first
    // words (label), and a NitroUI Text can't change renderer after it mounts.
    const renderers = new Map<string, string>()
    for (const words of [...english, ...japanese]) {
      const view = liveWordsView(words)
      const seen = renderers.get(view.key)
      if (seen) expect(view.renderer).toBe(seen)
      renderers.set(view.key, view.renderer)
    }
    expect(renderers).toEqual(new Map([['hint', 'core-text'], ['said', 'label'], ['words', 'core-text']]))
  })

  it('never keeps a key when the renderer changes between updates', () => {
    for (const run of [english, japanese]) {
      for (let i = 1; i < run.length; i++) {
        const before = liveWordsView(run[i - 1]!)
        const after = liveWordsView(run[i]!)
        if (before.renderer !== after.renderer) expect(after.key).not.toBe(before.key)
      }
    }
  })

  it('shows the hint, then the words, then the newest two dimmer', () => {
    expect(liveWordsView('')).toEqual({ key: 'hint', renderer: 'core-text', text: 'Say something…' })
    expect(liveWordsView('Hey can you')).toEqual({ key: 'said', renderer: 'label', text: 'Hey can you' })
    expect(liveWordsView('こんにちは、明日の朝の予定を教えてください。')).toMatchObject({ key: 'said', renderer: 'label' })
    const view = liveWordsView('Hey can you check')
    expect(view.key).toBe('words')
    if (view.key === 'words') expect(view.words.map((word) => word.settling)).toEqual([false, false, true, true])
  })
})

describe('isToolStep', () => {
  it('counts connectors and looks at your screen', () => {
    expect(isToolStep('connector:googlecalendar')).toBe(true)
    expect(isToolStep('connector:lifeos')).toBe(true)
    expect(isToolStep('connector_invoke')).toBe(true)
    expect(isToolStep('connector_confirm')).toBe(true)
    expect(isToolStep('list_connectors')).toBe(true)
    expect(isToolStep('capture:screen')).toBe(true)
  })
  it('keeps her Thinking and her own quick tools quiet', () => {
    expect(isToolStep(undefined)).toBe(false)
    expect(isToolStep('')).toBe(false)
    expect(isToolStep('save_memory')).toBe(false)
    expect(isToolStep('set_reminder')).toBe(false)
    expect(isToolStep(42)).toBe(false)
  })
})

describe('stageCard', () => {
  it('waits quietly for a plain reply, and shows steps only with a connector step', () => {
    expect(stageCard('listening', false, false)).toBe('talking')
    expect(stageCard('sending', false, false)).toBe('waiting')
    expect(stageCard('thinking', false, false)).toBe('waiting')
    expect(stageCard('thinking', false, true)).toBe('working')
    expect(stageCard('idle', false, false)).toBe('reply')
  })
  it('never flips back to waiting once her reply has started', () => {
    // Her sentences: speaking, then thinking while the next clip is made, then speaking again.
    const turn = ['speaking', 'thinking', 'sending', 'speaking', 'thinking', 'idle'].map((phase) => stageCard(phase, true, false))
    expect(turn.every((card) => card === 'reply')).toBe(true)
  })
  it('shows a connector step that comes after her first words, until her next words', () => {
    // "Checking your calendar now." then the calendar read: the step arrives while she speaks.
    expect(stageCard('speaking', true, true)).toBe('working')
    expect(stageCard('thinking', true, true)).toBe('working')
    // Her answer streams in and clears the step.
    expect(stageCard('speaking', true, false)).toBe('reply')
    expect(stageCard('idle', true, true)).toBe('reply')
  })
})
