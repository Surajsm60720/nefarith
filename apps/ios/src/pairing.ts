import type { HubLink } from 'app-talk'
import { talk } from './talk'

/**
 * Pairing with a Mac or home server. The Mac's Settings › iPhone shows a QR code holding a
 * link like `nefarith://pair?h=<hub id>&n=<name>&s=<secret>&u=<address>&u=<address>`; the
 * same link can be shared as text. Without it, the owner types the address and the 6-digit
 * code instead.
 */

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

export type PairResult = { ok: true; hub: HubLink } | { ok: false; message: string }

type PairResponse = { token: string; deviceId: string; hub: { id: string; name: string } }

/** Swaps the invite's secret (or the typed code) for this phone's own token, at the first address that answers. */
export async function pair(invite: PairInvite, deviceName: string): Promise<PairResult> {
  const body = JSON.stringify({
    ...(invite.secret ? { secret: invite.secret } : { code: invite.code }),
    name: deviceName,
    platform: 'ios',
  })
  let lastMessage = ''
  for (const url of invite.urls) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 6000)
    try {
      if (invite.hubId) {
        // The secret goes only to the hub the link names.
        const health = await fetch(`${url}/api/health`, { signal: controller.signal })
        const body = (await health.json()) as unknown as { hub?: { id?: string } }
        if (body.hub?.id !== invite.hubId) throw new Error('different hub')
      }
      const res = await fetch(`${url}/api/pair`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        signal: controller.signal,
      })
      const json = (await res.json()) as unknown as Partial<PairResponse> & { error?: string }
      if (!res.ok || !json.token || !json.hub || !json.deviceId) {
        // The hub answered: a wrong or expired code won't get better at another address.
        return { ok: false, message: json.error ?? 'That code didn’t work. Make a new one on your Mac.' }
      }
      if ((invite.hubId && json.hub.id !== invite.hubId) || json.hub.id === 'dev') {
        // Something else answered at that address; try the next one.
        lastMessage = 'Couldn’t reach your Mac at any of its addresses.'
        continue
      }
      const hub: HubLink = {
        id: json.hub.id,
        name: json.hub.name,
        // The address that worked goes first.
        urls: [url, ...invite.urls.filter((u) => u !== url)],
        token: json.token,
        deviceId: json.deviceId,
      }
      talk.setHub(hub)
      talk.setPreferredUrl(url)
      return { ok: true, hub }
    } catch {
      lastMessage = invite.urls.length > 1 ? 'Couldn’t reach your Mac at any of its addresses.' : 'Couldn’t reach that address.'
    } finally {
      clearTimeout(timer)
    }
  }
  return { ok: false, message: `${lastMessage} Check that phone access is on in Settings › iPhone and that this phone is on Tailscale or the same Wi‑Fi.` }
}
