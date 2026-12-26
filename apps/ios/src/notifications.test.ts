import { describe, expect, it } from 'vitest'
import { KIND_GROUPS, kindInfo, levelsFor, setupKey, statusLine, withPatch, type Kind, type Level, type NotificationsView } from './notifications'

// The hub's own list, read as it is now. By a variable, so the app's typecheck doesn't take the hub in.
const hubTypes = '../../hub/notify/types'
const { KINDS, LEVELS } = (await import(hubTypes)) as { KINDS: Record<Kind, Level>; LEVELS: Level[] }
const KIND_IDS = Object.keys(KINDS) as Kind[]

const view: NotificationsView = {
  on: true,
  topic: 'nefarith-1',
  server: 'https://ntfy.sh',
  kinds: { ...KINDS },
  quiet: { on: false, from: '23:00', to: '07:00', reminders: true },
  summaryAt: '07:30',
  quietNow: false,
  waiting: 0,
  lastError: null,
  recent: [],
}

describe('kinds', () => {
  it('lists every kind the hub has, once', () => {
    const listed = KIND_GROUPS.flatMap((group) => group.kinds.map((kind) => kind.id))
    expect([...listed].sort()).toEqual([...KIND_IDS].sort())
  })
  it('offers each kind the level it starts at', () => {
    for (const id of KIND_IDS) expect(levelsFor(id)).toContain(KINDS[id])
  })
  it('names the levels the hub takes', () => {
    expect(levelsFor('disk')).toEqual([...LEVELS])
  })
  it('keeps the summary out of itself, and out of what can’t wait', () => {
    for (const id of ['summary', 'reminder', 'approval', 'mac'] as Kind[]) expect(levelsFor(id)).toEqual(['ring', 'silent', 'off'])
    expect(kindInfo('mac')?.title).toBe('Your Mac')
  })
})

describe('withPatch', () => {
  it('changes only what it names', () => {
    const next = withPatch(withPatch(view, { quiet: { on: true } }), { kinds: { disk: 'off' }, quiet: { to: '08:00' } })
    expect(next.quiet).toEqual({ on: true, from: '23:00', to: '08:00', reminders: true })
    expect(next.kinds).toEqual({ ...view.kinds, disk: 'off' })
    expect(next.topic).toBe(view.topic)
  })
})

describe('statusLine', () => {
  it('puts what needs doing first', () => {
    expect(statusLine({ ...view, on: false }, false)).toBe('Off')
    expect(statusLine({ ...view, lastError: 'x' }, false)).toBe('Finish setting up ntfy')
    expect(statusLine({ ...view, lastError: 'x' }, true)).toBe('The last one didn’t go through')
    expect(statusLine({ ...view, quietNow: true }, true)).toBe('Quiet until 07:00')
    expect(statusLine(view, true)).toBe('On')
  })
  it('asks for setup again on a new topic or server', () => {
    expect(setupKey(view)).not.toBe(setupKey({ ...view, topic: 'nefarith-2' }))
    expect(setupKey(view)).not.toBe(setupKey({ ...view, server: 'https://ntfy.home' }))
  })
})
