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
/** What LifeOS answered about one change sent to it. */
export type SyncReceipt = { intentId: string; status: 'applied' | 'rejected'; reason: string; at: string | null; change: string | null }

/** LifeOS: its sync folder (picked in the Mac app), its last snapshot, and the changes sent to it. Never the data. */
export type ConnectorSync = {
  state: 'no_folder' | 'folder_problem' | 'waiting' | 'ready' | 'newer' | 'unreadable'
  folderName: string | null
  problem: string | null
  exportedAt: string | null
  stale: boolean
  pending: number
  lastRejection: SyncReceipt | null
  receipts: SyncReceipt[]
}

export type Connector = {
  id: string
  name: string
  /** 'plugin' when added from a file, 'mcp' for an MCP server: neither borrows a built-in's logo. */
  kind?: 'builtin' | 'plugin' | 'mcp'
  blurb: string
  category: string
  icon: string
  auth: { kind: 'none' } | { kind: 'token' } | { kind: 'oauth'; multiAccount: boolean }
  enabled: boolean
  allowChanges: boolean
  askFirst: boolean
  status: ConnectorStatus
  statusText: string
  actions: { id: string; tier: ConnectorTier; description: string; summary?: string; alwaysAsk?: boolean }[]
  secrets: { key: string; label: string; help: string; optional: boolean; set: boolean }[]
  accounts: { account: string; name: string; handle: string | null; email: string | null; status: 'ready' | 'needs_refresh' }[]
  config: { key: string; label: string; type: 'url' | 'text' | 'folder'; placeholder?: string; required: boolean; value: string; source: 'saved' | 'env' | null; macOnly?: boolean }[]
  lastUsedAt: string | null
  lastError: string | null
  /** LifeOS: its sync folder and snapshot; absent for every other connector. */
  sync?: ConnectorSync | null
  /** Set when it was added from a manifest file (it can be removed). */
  plugin?: unknown | null
  /** An MCP server; null for every other connector. */
  mcp?: ConnectorMcp | null
}

export type McpTool = {
  name: string
  title: string
  description: string
  kind: 'read' | 'change'
  enabled: boolean
  /** "auto": by its kind; "always": waits for a yes; "never": set only in the Mac app. */
  ask: 'auto' | 'always' | 'never'
}

/** An MCP server (docs/apps/mcp.md). Never a secret value. */
export type ConnectorMcp = {
  transport: 'stdio' | 'http'
  /** The command it runs on the Mac ("" for a server at an address). */
  commandLine: string
  url: string
  /** Names of the headers it sends; their values are set on the Mac. */
  headers?: string[]
  tools: McpTool[]
  resources: string[]
  prompts: string[]
  server: { name: string; version: string } | null
  testedAt: string | null
}

/** What a manifest file adds, before it's added: where it goes and what it reads. */
export type ManifestPreview = {
  id: string
  name: string
  description: string
  host: string | null
  address: string | null
  ownerTyped: boolean
  addressLabel: string | null
  secrets: { key: string; label: string; optional: boolean }[]
  actions: { id: string; description: string; request: string; sends: string[] }[]
}

/**
 * Why the phone can't save this address for an MCP server, or null. The hub checks the same
 * (`phoneServerProblem`): https, on another machine. Servers that run a command stay on the Mac.
 */
export function phoneAddressProblem(raw: string): string | null {
  const text = raw.trim()
  if (!text) return 'Type the server’s address.'
  if (!/^https:\/\//i.test(text)) return 'The address must start with https://.'
  const host = text.replace(/^https:\/\//i, '').replace(/[/?#].*$/, '').replace(/:\d+$/, '').replace(/^\[|\]$/g, '').toLowerCase()
  if (!host) return 'Type the server’s address.'
  if (host === 'localhost' || host.endsWith('.localhost') || host === '::1' || host === '0.0.0.0' || /^127\./.test(host)) return 'A server on the Mac itself is added in the Mac app.'
  return null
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

/** A symbol for each connector without its own art (see ConnectorIcon), by id. */
export function connectorSymbol(id: string): string {
  if (id === 'lifeos') return 'calendar.badge.clock'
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

/** One line on the LifeOS page: `warn` when something needs doing. */
export type SyncLine = { text: string; warn: boolean }

/**
 * What the LifeOS page says, from the hub's sync status, in the web's and the Mac's words. `when` words a
 * time ("2 h ago"). The folder is picked in the Mac app, so this page only says which one it is.
 */
export function syncWords(sync: ConnectorSync, when: (iso: string) => string) {
  const folder: SyncLine =
    sync.state === 'no_folder'
      ? { text: 'Pick the folder LifeOS syncs to in the Mac app.', warn: true }
      : sync.state === 'folder_problem'
        ? { text: sync.problem ?? 'Its folder can’t be read. Pick it again in the Mac app.', warn: true }
        : { text: 'Folder chosen in the Mac app', warn: false }
  let snapshot: (SyncLine & { badge: string }) | null = null
  if (sync.state === 'waiting') snapshot = { text: 'Waiting for the first snapshot. Open LifeOS with sync on.', warn: false, badge: 'Waiting' }
  else if (sync.state === 'newer') snapshot = { text: 'LifeOS’s snapshot is a newer format than this Nefarith. Update Nefarith to read it.', warn: true, badge: 'Newer format' }
  else if (sync.state === 'unreadable') snapshot = { text: sync.problem ?? 'Its snapshot couldn’t be read.', warn: true, badge: 'Can’t read' }
  else if (sync.state === 'ready') {
    const at = sync.exportedAt ? when(sync.exportedAt) : ''
    snapshot = sync.stale
      ? { text: `From ${at || 'a while ago'}: over a week old. Open LifeOS to send a fresh one.`, warn: true, badge: 'Old' }
      : { text: `From ${at || 'earlier'}.`, warn: false, badge: 'Read' }
  }
  const pending = sync.pending === 0 ? 'None waiting for LifeOS.' : `${sync.pending} ${sync.pending === 1 ? 'change' : 'changes'} waiting for LifeOS to open.`
  const reason = sync.lastRejection?.reason.trim() ?? ''
  const rejection = sync.lastRejection ? (reason ? `LifeOS rejected the last change: ${reason}` : 'LifeOS rejected the last change.') : null
  return {
    folderName: sync.folderName ?? (sync.state === 'no_folder' ? 'No folder yet' : 'LifeOS folder'),
    folder,
    snapshot,
    pending,
    rejection,
    /** Whether there's anything to say about changes sent. */
    changes: sync.pending > 0 || sync.lastRejection != null || sync.receipts.length > 0,
    receipts: sync.receipts.slice(0, 3).map((receipt) => ({ ...receipt, title: receipt.change ?? 'A change from Nefarith', line: receiptLine(receipt, when) })),
  }
}

/** "LifeOS made it. 2 h ago", or why it turned it down. */
function receiptLine(receipt: SyncReceipt, when: (iso: string) => string): string {
  const reason = receipt.reason.trim()
  const what = receipt.status === 'applied' ? 'LifeOS made it' : reason ? `LifeOS turned it down: ${reason}` : 'LifeOS turned it down'
  const said = what.endsWith('.') ? what : `${what}.`
  const at = receipt.at ? when(receipt.at) : ''
  return at ? `${said} ${at}` : said
}
