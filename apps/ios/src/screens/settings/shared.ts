import { useCallback, useEffect, useState } from 'react'
import { HubError, hubJson } from '../../hub'
import { useApp } from '../../state'
import { useHubVersion } from '../../sync'

/**
 * What the Settings screens read from the hub, shared with the Mac and the web: the reply
 * language (`/api/settings`), what you call each companion (`name.<id>` memories, read back
 * through `/api/agents`), and connectors (`/api/connectors`). Each refetches when the hub says
 * it changed, wherever the change was made.
 */

export type ReplyLanguage = 'auto' | 'en' | 'jp'

export const LANGUAGES: { id: ReplyLanguage; title: string; detail: string }[] = [
  { id: 'auto', title: 'Follow my message', detail: 'English, or Japanese when you write in Japanese.' },
  { id: 'en', title: 'English', detail: 'English, even when you write in Japanese.' },
  { id: 'jp', title: 'Japanese', detail: 'New chats start in Japanese.' },
]

type Resolved<T> = { value: T; source: string }
export type SharedSettings = { replyLanguage: Resolved<ReplyLanguage>; connectors: Resolved<'on' | 'off'> }

export type CastMember = { id: string; displayName: string; shortName: string; defaultShortName: string }

export type ConnectorTier = 'read' | 'draft' | 'write'
export type ConnectorStatus = 'master_off' | 'off' | 'needs_secret' | 'needs_config' | 'error' | 'ready'
export type Connector = {
  id: string
  name: string
  blurb: string
  category: string
  icon: string
  auth: { kind: 'none' } | { kind: 'token' } | { kind: 'oauth'; multiAccount: boolean }
  enabled: boolean
  allowChanges: boolean
  askFirst: boolean
  status: ConnectorStatus
  statusText: string
  actions: { id: string; tier: ConnectorTier; description: string; summary?: string }[]
  secrets: { key: string; label: string; help: string; optional: boolean; set: boolean }[]
  accounts: { account: string; name: string; handle: string | null; email: string | null; status: 'ready' | 'needs_refresh' }[]
  config: { key: string; label: string; type: 'url' | 'text'; placeholder?: string; required: boolean; value: string; source: 'saved' | 'env' | null; macOnly?: boolean }[]
  lastUsedAt: string | null
  lastError: string | null
}
export type ConnectorList = { master: { enabled: boolean; source: string }; connectors: Connector[] }

export type Loaded<T> = { kind: 'loading' } | { kind: 'ready'; value: T } | { kind: 'failed'; message: string }

/** Reads `path` when the hub is reachable, and again when it pushes one of `events`. */
export function useHubResource<T>(path: string, events: readonly string[]) {
  const online = useApp((s) => s.connection.state === 'online')
  const [state, setState] = useState<Loaded<T>>({ kind: 'loading' })
  const reload = useCallback(async () => {
    try {
      const value = await hubJson<T>(path)
      setState({ kind: 'ready', value })
    } catch (error) {
      setState((was) => (was.kind === 'ready' ? was : { kind: 'failed', message: messageOf(error) }))
    }
  }, [path])
  // The app's one event stream (sync.ts): a change made anywhere, or a reconnect (`resync`).
  const version = useHubVersion([...events])
  useEffect(() => {
    if (online) void reload()
  }, [online, reload, version])
  return { state, reload, set: (value: T) => setState({ kind: 'ready', value }) }
}

export function messageOf(error: unknown): string {
  if (error instanceof HubError) {
    if (error.reason === 'offline') return 'Can’t reach your Mac right now.'
    return error.message
  }
  return 'Something went wrong. Try again.'
}

export const languageTitle = (id: ReplyLanguage | undefined) => LANGUAGES.find((l) => l.id === id)?.title ?? 'Follow my message'

/** A symbol for each connector, by id (the Mac uses its own logos). */
export function connectorSymbol(id: string): string {
  if (/calendar/.test(id)) return 'calendar'
  if (/weather/.test(id)) return 'cloud.sun.fill'
  if (/gmail|mail/.test(id)) return 'envelope.fill'
  if (/github/.test(id)) return 'chevron.left.forwardslash.chevron.right'
  if (/anime|anilist|myanimelist/.test(id)) return 'play.tv.fill'
  if (/grafana|prometheus|metrics/.test(id)) return 'chart.xyaxis.line'
  if (/uptime/.test(id)) return 'waveform.path.ecg'
  if (/system/.test(id)) return 'cpu'
  if (/http/.test(id)) return 'globe'
  if (/google/.test(id)) return 'g.circle.fill'
  return 'puzzlepiece.extension.fill'
}

/** The groups the Connectors list shows, in the Mac's order and names. */
export const CATEGORIES: { id: string; title: string }[] = [
  { id: 'system', title: 'System' },
  { id: 'media', title: 'Media' },
  { id: 'coding', title: 'Coding' },
  { id: 'homelab', title: 'Homelab' },
  { id: 'mail', title: 'Mail' },
  { id: 'calendar', title: 'Calendar' },
  { id: 'day', title: 'Day' },
]

export function grouped(connectors: Connector[]): { title: string; connectors: Connector[] }[] {
  const known = new Set(CATEGORIES.map((c) => c.id))
  const groups = CATEGORIES.map((c) => ({ title: c.title, connectors: connectors.filter((x) => x.category === c.id) }))
  groups.push({ title: 'Other', connectors: connectors.filter((x) => !known.has(x.category)) })
  return groups.filter((g) => g.connectors.length > 0)
}
