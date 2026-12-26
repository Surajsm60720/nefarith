import { describe, expect, it } from 'vitest'
import { parseInvite, parseLink, planFor, routeFor, SHEETS } from './links'

describe('parseLink', () => {
  it('reads the plain places', () => {
    for (const place of ['stage', 'reminders', 'notifications', 'connections'] as const) {
      expect(parseLink(`nefarith://${place}`)).toEqual({ kind: 'open', to: place })
      expect(parseLink(` NEFARITH://${place}/?from=ntfy `)).toEqual({ kind: 'open', to: place })
    }
  })

  it('reads a chat and a connector', () => {
    expect(parseLink('nefarith://thread/3f2a-91')).toEqual({ kind: 'open', to: { thread: '3f2a-91' } })
    expect(parseLink('nefarith://connector/mcp%3Ahome')).toEqual({ kind: 'open', to: { connector: 'mcp:home' } })
    // Not a pairing link, though it ends the same way.
    expect(parseLink('nefarith://thread/repair')).toEqual({ kind: 'open', to: { thread: 'repair' } })
  })

  it('refuses ids that would change the path', () => {
    for (const id of ['', '..', '..%2Fsettings', 'a%2Fb', 'a/b', 'a%3Fx', '%', 'x'.repeat(200)]) {
      expect(parseLink(`nefarith://thread/${id}`)).toEqual({ kind: 'unknown' })
    }
  })

  it('knows a pairing link wherever parseInvite does', () => {
    for (const link of ['nefarith://pair?h=1&n=Studio&s=abc&u=http://studio:8787', 'nefarith://pair/?s=abc&u=studio', 'nefarith:///pair?s=a&u=studio']) {
      expect(parseInvite(link)).not.toBeNull()
      expect(parseLink(link)).toEqual({ kind: 'pair' })
    }
  })

  it('reads what a pairing link holds', () => {
    expect(parseInvite('nefarith://pair?h=1&n=Studio%20Mac&s=abc&u=http%3A%2F%2Fstudio.ts.net%3A8787&u=10.0.0.2')).toEqual({
      hubId: '1',
      name: 'Studio Mac',
      secret: 'abc',
      urls: ['http://studio.ts.net:8787', 'http://10.0.0.2:8787'],
    })
    expect(parseInvite('nefarith://pair?s=abc')).toBeNull()
    expect(parseInvite('nefarith://stage')).toBeNull()
  })

  it('leaves the rest alone', () => {
    for (const link of ['', 'nefarith://', 'nefarith://future/thing', 'nefarith://stage/extra', 'https://example.com/stage']) {
      expect(parseLink(link)).toEqual({ kind: 'unknown' })
    }
  })
})

describe('routeFor', () => {
  it('puts each place on its own tab', () => {
    expect(routeFor('stage')).toEqual({ tab: 'Stage' })
    expect(routeFor('connections')).toEqual({ tab: 'Connections' })
    expect(routeFor('reminders')).toEqual({ tab: 'Library', screen: 'Reminders' })
    expect(routeFor('notifications')).toEqual({ tab: 'Settings', screen: 'Notifications' })
    expect(routeFor({ thread: 'a' })).toMatchObject({ tab: 'Chats', screen: 'Chat', params: { threadId: 'a', orChats: true } })
    expect(routeFor({ connector: 'gmail' })).toMatchObject({ tab: 'Connections', screen: 'Connector', params: { id: 'gmail' } })
  })

})

describe('planFor', () => {
  const home = { name: 'Home' }
  const chat = (threadId: string) => ({ name: 'Chat', params: { threadId, title: '' } })

  it('opens over Home on its own tab', () => {
    expect(planFor(routeFor('reminders'), [home])).toEqual({ close: 0, tab: 'Library', open: true })
    expect(planFor(routeFor('stage'), [home])).toEqual({ close: 0, tab: 'Stage', open: false })
  })
  it('opens over a screen without closing it', () => {
    expect(planFor(routeFor({ thread: 'b' }), [home, { name: 'Notifications' }, chat('a')])).toEqual({ close: 0, tab: null, open: true })
  })
  it('closes sheets first', () => {
    expect(planFor(routeFor('reminders'), [home, { name: 'NoteEdit' }])).toEqual({ close: 1, tab: 'Library', open: true })
    expect(planFor(routeFor({ thread: 'b' }), [home, chat('a'), { name: 'ChatEdit' }])).toEqual({ close: 1, tab: null, open: true })
  })
  it('goes back to one already open, and stays on one in front', () => {
    expect(planFor(routeFor('reminders'), [home, { name: 'Reminders' }, { name: 'ReminderEdit' }])).toEqual({ close: 1, tab: null, open: false })
    expect(planFor(routeFor({ thread: 'a' }), [home, chat('a')])).toEqual({ close: 0, tab: null, open: false })
  })
  it('closes everything to show a tab', () => {
    expect(planFor(routeFor('connections'), [home, chat('a'), { name: 'ChatEdit' }])).toEqual({ close: 2, tab: 'Connections', open: false })
  })

  it('knows every sheet App.tsx has', async () => {
    const fs = 'node:fs'
    const { readFileSync } = (await import(fs)) as { readFileSync(path: URL, encoding: 'utf8'): string }
    const app = readFileSync(new URL('./App.tsx', (import.meta as unknown as { url: string }).url), 'utf8')
    const sheets = [...app.matchAll(/<Root\.Screen name="(\w+)".*presentation: 'modal'/g)].map((match) => match[1])
    expect(sheets.sort()).toEqual([...SHEETS].sort())
  })
})
