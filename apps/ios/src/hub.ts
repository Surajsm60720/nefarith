import type { HubLink } from 'app-talk'
import { talk } from './talk'

/**
 * Talking to the paired hub from the screens. The phone tries each address the Mac gave it
 * (Tailscale first, then the home network), keeps the one that answered, and sends this
 * phone's token with every request. Voice turns go through the native engine instead.
 */

export type Connection =
  | { state: 'unpaired' }
  | { state: 'checking'; hub: HubLink }
  | { state: 'online'; hub: HubLink; url: string; ms: number; via: 'tailscale' | 'network' }
  | { state: 'offline'; hub: HubLink }
  | { state: 'unauthorized'; hub: HubLink }

export class HubError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly reason?: string,
    /** The rest of the hub's error body (`triesLeft`, `retryAfter`). */
    readonly data: Record<string, unknown> = {},
  ) {
    super(message)
  }

  /** The lock is on and this phone isn't unlocked (or a change needs the passcode again). */
  get locked(): boolean {
    return this.status === 423
  }
}

/** Told about every 423, so the lock's state (lock.ts) follows without a request of its own. */
let onLocked: ((reason: string) => void) | null = null

export function setLockedHandler(handler: (reason: string) => void) {
  onLocked = handler
}

type HubResponse = Awaited<ReturnType<typeof fetch>>
type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'

let base: { url: string; at: number } | null = null

function isTailscale(url: string): boolean {
  const host = url.replace(/^https?:\/\//, '').replace(/[:/].*$/, '')
  return host.endsWith('.ts.net') || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host)
}

/** The round trip to `url`, if the hub there is the one this phone paired with. */
async function probe(url: string, hub: HubLink, signal: AbortSignal): Promise<number> {
  const started = performance.now()
  const res = await fetch(`${url}/api/health`, { signal })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const ms = Math.round(performance.now() - started)
  // Another machine at a stored address (a home LAN address on someone else's Wi-Fi) never gets the token.
  const body = (await res.json()) as unknown as { hub?: { id?: string } }
  if (hub.id !== 'dev' && body.hub?.id !== hub.id) throw new Error('different hub')
  return ms
}

/** Every address at once; the first to answer wins. */
export async function checkConnection(hub: HubLink): Promise<Connection> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 3500)
  try {
    const winner = await Promise.any(hub.urls.map(async (url) => ({ url, ms: await probe(url, hub, controller.signal) })))
    controller.abort()
    base = { url: winner.url, at: Date.now() }
    talk.setPreferredUrl(winner.url)
    // The token itself is checked by asking who we are.
    const me = await fetch(`${winner.url}/api/devices/me`, { headers: { Authorization: `Bearer ${hub.token}` } })
    if (me.status === 401) return { state: 'unauthorized', hub }
    return { state: 'online', hub, url: winner.url, ms: winner.ms, via: isTailscale(winner.url) ? 'tailscale' : 'network' }
  } catch {
    base = null
    return { state: 'offline', hub }
  } finally {
    clearTimeout(timer)
  }
}

async function baseUrl(hub: HubLink): Promise<string> {
  if (base && Date.now() - base.at < 60_000 && hub.urls.includes(base.url)) return base.url
  const connection = await checkConnection(hub)
  if (connection.state === 'online') return connection.url
  throw new HubError(`Can't reach ${hub.name}`, 0, 'offline')
}

export function currentHub(): HubLink | undefined {
  return talk.getHub()
}

/** A request to the paired hub, as this phone. */
export async function hubFetch(path: string, init: { method?: Method; body?: unknown; signal?: AbortSignal } = {}): Promise<HubResponse> {
  const hub = currentHub()
  if (!hub) throw new HubError('Pair with your Mac first', 0, 'unpaired')
  const url = await baseUrl(hub)
  let res: HubResponse
  try {
    res = await fetch(`${url}${path}`, {
      method: init.method ?? 'GET',
      headers: {
        Authorization: `Bearer ${hub.token}`,
        ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      signal: init.signal,
    })
  } catch {
    // Cancelled here (a stream closed on purpose): the address is still good.
    if (init.signal?.aborted) throw new HubError('Cancelled', 0, 'aborted')
    base = null
    throw new HubError(`Can't reach ${hub.name}`, 0, 'offline')
  }
  if (!res.ok) {
    let message = ''
    let reason: string | undefined
    let data: Record<string, unknown> = {}
    try {
      const body = (await res.json()) as Record<string, unknown> | null
      data = body ?? {}
      message = typeof body?.error === 'string' ? body.error : ''
      reason = typeof body?.reason === 'string' ? body.reason : undefined
    } catch {
      // not JSON
    }
    if (res.status === 423) {
      onLocked?.(reason ?? 'locked')
      // The hub's 423 says "locked" as its error: put it in the owner's words.
      if (message === 'locked' || !message) message = reason === 'passcode-needed' ? 'Enter your passcode to do that.' : 'Locked. Unlock first.'
    }
    throw new HubError(message || `The hub said ${res.status}`, res.status, reason, data)
  }
  return res
}

export async function hubJson<T>(path: string, init: { method?: Method; body?: unknown } = {}): Promise<T> {
  const res = await hubFetch(path, init)
  return (await res.json()) as unknown as T
}

export function forgetBase() {
  base = null
}
