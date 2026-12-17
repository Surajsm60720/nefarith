import { describe, expect, it } from 'vitest'
import { buildTimeline, chatTime, clockTime, savedLabel, type ChatEvent, type Message } from './chatTimeline'
import { moodRuns, moodRunsLabel } from '../companions'

const message = (id: string, at: string, role: 'user' | 'assistant' = 'assistant', mood: string | null = null): Message => ({
  id,
  role,
  content: id,
  agent_id: role === 'assistant' ? 'sonora' : null,
  source: null,
  created_at: at,
  mood,
})

const event = (key: string, at: string): ChatEvent => ({ key, kind: 'memory', id: 1, title: 'Saved to memory', text: key, at, agentId: 'sonora' })

const kinds = (items: ReturnType<typeof buildTimeline>) =>
  items.map((item) => (item.kind === 'message' ? item.message.id : item.kind === 'mood' ? `mood:${item.mood}` : `card:${item.event.key}`))

describe('buildTimeline', () => {
  it('puts a card after the message written before it was saved', () => {
    const messages = [message('a', '2026-12-15T10:00:00Z', 'user'), message('b', '2026-12-15T10:00:05Z'), message('c', '2026-12-15T10:01:00Z', 'user')]
    expect(kinds(buildTimeline(messages, [event('m1', '2026-12-15T10:00:06Z')]))).toEqual(['a', 'b', 'card:m1', 'c'])
  })

  it('puts cards from before the shown messages first, and later ones last, in time order', () => {
    const messages = [message('a', '2026-12-15T10:00:00Z', 'user')]
    const items = buildTimeline(messages, [event('late', '2026-12-15T11:00:00Z'), event('early', '2026-12-15T09:00:00Z')])
    expect(kinds(items)).toEqual(['card:early', 'a', 'card:late'])
  })

  it('names her mood when it turns, not on every reply', () => {
    const messages = [
      message('a', '2026-12-15T10:00:00Z', 'assistant', 'neutral'),
      message('b', '2026-12-15T10:01:00Z', 'assistant', 'laughing'),
      message('c', '2026-12-15T10:02:00Z', 'assistant', 'laughing'),
      message('d', '2026-12-15T10:03:00Z', 'user'),
      message('e', '2026-12-15T10:04:00Z', 'assistant', null),
      message('f', '2026-12-15T10:05:00Z', 'assistant', 'flustered'),
    ]
    expect(kinds(buildTimeline(messages, []))).toEqual(['a', 'mood:laughing', 'b', 'c', 'd', 'e', 'mood:flustered', 'f'])
  })

  it('names a first mood only when it is not calm', () => {
    expect(kinds(buildTimeline([message('a', '2026-12-15T10:00:00Z', 'assistant', 'whisper')], []))).toEqual(['mood:whisper', 'a'])
  })
})

describe('chatTime', () => {
  const now = new Date(2026, 11, 14, 21, 45)
  it('says the time today, then Yesterday, a weekday, a date', () => {
    expect(chatTime(new Date(2026, 11, 14, 21, 40).toISOString(), now)).toBe('21:40')
    expect(chatTime(new Date(2026, 11, 13, 9, 0).toISOString(), now)).toBe('Yesterday')
    expect(chatTime(new Date(2026, 11, 10, 9, 0).toISOString(), now)).toBe('Thu')
    expect(chatTime(new Date(2026, 11, 2, 9, 0).toISOString(), now)).toBe('2 Dec')
    expect(chatTime(null, now)).toBe('')
  })
})

describe('moodRuns', () => {
  it('merges replies of one family and counts older ones as calm', () => {
    const runs = moodRuns(['neutral', null, 'happy', 'laughing', 'tsundere'])
    expect(runs).toEqual([
      { family: 'calm', weight: 2 },
      { family: 'happy', weight: 2 },
      { family: 'flustered', weight: 1 },
    ])
    expect(moodRunsLabel(runs)).toBe('Calm, then happy, then flustered')
  })
})

describe('buildTimeline with a known message', () => {
  it('puts the card right after the reply that saved it, whatever its time', () => {
    const messages = [message('a', '2026-12-15T10:00:00Z', 'user'), message('b', '2026-12-15T10:00:05Z'), message('c', '2026-12-15T10:01:00Z', 'user')]
    const card = { ...event('m1', '2026-12-15T10:05:00Z'), messageId: 'b' }
    expect(kinds(buildTimeline(messages, [card]))).toEqual(['a', 'b', 'card:m1', 'c'])
  })
})

describe('event card labels', () => {
  it('reads the clock time of a moment, padded', () => {
    expect(clockTime(new Date(2026, 11, 15, 8, 5).toISOString())).toBe('08:05')
    expect(clockTime('not a date')).toBe('')
    expect(clockTime(null)).toBe('')
  })

  it('says what was saved and when, or just what when the time is unknown', () => {
    expect(savedLabel('Memory', new Date(2026, 11, 15, 18, 21).toISOString())).toBe('Memory, 18:21')
    expect(savedLabel('Notes', '')).toBe('Notes')
  })
})
