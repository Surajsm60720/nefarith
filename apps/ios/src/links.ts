/**
 * Links that open this app: `nefarith://pair?…` (the Mac's QR code, see pairing.ts) and the ones
 * notifications carry (`linkFor` in apps/hub/notify/ntfy.ts). Pure, so it's tested without the app;
 * openLink.ts goes there.
 */

/** Where a notification points: the hub's `Open` (apps/hub/notify/types.ts). */
export type Destination = 'stage' | 'reminders' | 'notifications' | 'connections' | { thread: string } | { connector: string }

export type Link = { kind: 'pair' } | { kind: 'open'; to: Destination } | { kind: 'unknown' }

export type TabName = 'Chats' | 'Library' | 'Stage' | 'Connections' | 'Settings'

const PLAIN: readonly string[] = ['stage', 'reminders', 'notifications', 'connections'] satisfies Destination[]
/** Ids go into hub paths, and any app or page can open a link: nothing that could change the path. */
const ID = /^[A-Za-z0-9][\w.:-]{0,127}$/

export function parseLink(input: string): Link {
  const scheme = /^nefarith:\/\//i.exec(input.trim())
  if (!scheme) return { kind: 'unknown' }
  const path = input.trim().slice(scheme[0].length).replace(/[?#].*$/s, '').replace(/^\/+|\/+$/g, '')
  const [head = '', ...rest] = path.split('/')
  const name = head.toLowerCase()
  if (!rest.length && PLAIN.includes(name)) return { kind: 'open', to: name as Destination }
  if ((name === 'thread' || name === 'connector') && rest.length === 1) {
    const id = decoded(rest[0]!)
    if (id && ID.test(id)) return { kind: 'open', to: name === 'thread' ? { thread: id } : { connector: id } }
    return { kind: 'unknown' }
  }
  // As loosely as parseInvite takes them, so every pairing link that worked still does.
  return path.endsWith('pair') ? { kind: 'pair' } : { kind: 'unknown' }
}

function decoded(text: string): string | null {
  try {
    return decodeURIComponent(text)
  } catch {
    return null
  }
}

// MARK: Pairing

export type PairInvite = {
  hubId?: string
  name?: string
  secret?: string
  code?: string
  urls: string[]
}

/** Accepts the link, a bare address ("studio.tail1234.ts.net:8787"), or an http URL. */
export function parseInvite(input: string): PairInvite | null {
  const text = input.trim()
  if (!text) return null
  if (text.startsWith('nefarith://')) {
    let url: URL
    try {
      url = new URL(text.replace('nefarith://', 'https://nefarith.invalid/'))
    } catch {
      return null
    }
    if (!url.pathname.replace(/\/+$/, '').endsWith('pair')) return null
    const urls = url.searchParams.getAll('u').map(normalizeAddress).filter((u): u is string => Boolean(u))
    if (!urls.length) return null
    return {
      hubId: url.searchParams.get('h') ?? undefined,
      name: url.searchParams.get('n') ?? undefined,
      secret: url.searchParams.get('s') ?? undefined,
      urls,
    }
  }
  const address = normalizeAddress(text)
  return address ? { urls: [address] } : null
}

/** "studio:8787" → "http://studio:8787"; no port means the hub's default, 8787. */
export function normalizeAddress(input: string): string | null {
  let text = input.trim().replace(/\/+$/, '')
  if (!text) return null
  if (!/^https?:\/\//.test(text)) text = `http://${text}`
  try {
    const url = new URL(text)
    if (!url.hostname) return null
    const port = url.port || (url.protocol === 'https:' ? '' : '8787')
    return `${url.protocol}//${url.hostname.includes(':') ? `[${url.hostname}]` : url.hostname}${port ? `:${port}` : ''}`
  } catch {
    return null
  }
}

// MARK: Going there

/** The tab a destination lives under, and the screen on top of it. */
export type Route =
  | { tab: TabName; screen?: undefined }
  | { tab: TabName; screen: 'Reminders' | 'Notifications' }
  | { tab: TabName; screen: 'Chat'; params: { threadId: string; title: string; orChats: true } }
  | { tab: TabName; screen: 'Connector'; params: { id: string; title: string } }

export function routeFor(to: Destination): Route {
  if (to === 'stage') return { tab: 'Stage' }
  if (to === 'connections') return { tab: 'Connections' }
  if (to === 'reminders') return { tab: 'Library', screen: 'Reminders' }
  if (to === 'notifications') return { tab: 'Settings', screen: 'Notifications' }
  if ('thread' in to) return { tab: 'Chats', screen: 'Chat', params: { threadId: to.thread, title: 'Chat', orChats: true } }
  return { tab: 'Connections', screen: 'Connector', params: { id: to.connector, title: 'Connection' } }
}

/** The screens App.tsx shows as sheets. */
export const SHEETS: readonly string[] = ['ChatEdit', 'ChatsCleanup', 'MemoryEdit', 'ReminderEdit', 'NoteEdit', 'AddConnector', 'McpServerEdit']

type Shown = { name: string; params?: object }

/**
 * How to get from the screens open now (`stack`, Home first) to `route`: close this many, show this
 * tab, open its screen. A screen already open is gone back to. Otherwise only sheets close and the
 * screen opens over the rest, so Back returns to what the owner was doing. A pushed screen is never
 * swapped for another in one go: the native stack (Nitro UI 0.4) takes that for a Back and drops both.
 */
export function planFor(route: Route, stack: readonly Shown[]): { close: number; tab: TabName | null; open: boolean } {
  if (!route.screen) return { close: stack.length - 1, tab: route.tab, open: false }
  const already = stack.findLastIndex((shown) => isSame(route, shown))
  if (already >= 0) return { close: stack.length - 1 - already, tab: null, open: false }
  const sheet = stack.findIndex((shown) => SHEETS.includes(shown.name))
  const left = sheet >= 0 ? sheet : stack.length
  return { close: stack.length - left, tab: left === 1 ? route.tab : null, open: true }
}

function isSame(route: Route, shown: Shown): boolean {
  if (shown.name !== route.screen) return false
  const params = (shown.params ?? {}) as { threadId?: string; id?: string }
  if (route.screen === 'Chat') return params.threadId === route.params.threadId
  if (route.screen === 'Connector') return params.id === route.params.id
  return true
}
