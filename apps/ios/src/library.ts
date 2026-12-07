import { useCallback, useEffect, useState } from 'react'
import { HubError, hubFetch, hubJson } from './hub'
import { useHubVersion, type HubEvent } from './sync'

/**
 * What the Library shows (memories, reminders, notes, logs), read from and changed through the
 * same hub routes the Mac's panels use (apps/web/src/MemoryPanel, RemindersPanel, NotesPanel,
 * LogsPanel), so a change anywhere shows everywhere.
 */

// MARK: Loading with live refresh

export type Load<T> = { kind: 'loading' } | { kind: 'ready'; value: T } | { kind: 'failed'; message: string }

/**
 * Loads `fetcher` now, again when one of `events` arrives (or the stream comes back), and on
 * `reload()`. A refetch keeps the last list on screen; a failure only replaces it if there was none.
 */
export function useLive<T>(fetcher: () => Promise<T>, events: string[], filter?: (event: HubEvent) => boolean): { load: Load<T>; reload: () => Promise<void>; set: (value: T) => void } {
  const [load, setLoad] = useState<Load<T>>({ kind: 'loading' })
  const version = useHubVersion(events, filter)
  const reload = useCallback(async () => {
    try {
      const value = await fetcher()
      setLoad({ kind: 'ready', value })
    } catch (error) {
      setLoad((current) => (current.kind === 'ready' ? current : { kind: 'failed', message: messageOf(error, 'Couldn’t load this.') }))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fetcher])
  useEffect(() => {
    void reload()
  }, [reload, version])
  const set = useCallback((value: T) => setLoad({ kind: 'ready', value }), [])
  return { load, reload, set }
}

export function messageOf(error: unknown, fallback: string): string {
  return error instanceof HubError && error.message ? error.message : fallback
}

// MARK: Memories

export type MemoryKind = 'preference' | 'fact' | 'task' | 'development'
export type MemoryStatus = 'active' | 'proposed' | 'completed' | 'archived'

export type Memory = {
  id: number
  content: string
  kind: MemoryKind
  status: MemoryStatus
  key: string | null
  agent_id: string | null
  thread_id: string | null
  created_at: string
  updated_at: string
  previous_content?: string | null
}

export type MemoryFilter = 'all' | 'preference' | 'task' | 'development' | 'proposed'

/** As on the Mac ("development" is the API's word; people read it as an update). */
export const MEMORY_FILTERS: { value: MemoryFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'preference', label: 'Preferences' },
  { value: 'task', label: 'Tasks' },
  { value: 'development', label: 'Updates' },
  { value: 'proposed', label: 'Needs OK' },
]

export const MEMORY_KINDS: { value: MemoryKind; label: string; symbol: string }[] = [
  { value: 'fact', label: 'Fact', symbol: 'info.circle.fill' },
  { value: 'preference', label: 'Preference', symbol: 'heart.fill' },
  { value: 'task', label: 'Task', symbol: 'checklist' },
  { value: 'development', label: 'Update', symbol: 'sparkles' },
]

export function kindLabel(kind: MemoryKind): string {
  return MEMORY_KINDS.find((entry) => entry.value === kind)?.label ?? 'Fact'
}

export function kindSymbol(kind: MemoryKind): string {
  return MEMORY_KINDS.find((entry) => entry.value === kind)?.symbol ?? 'info.circle.fill'
}

/** What a filter shows, as on the Mac: archived never; proposals only under Needs OK; done tasks last. */
export function filterMemories(memories: Memory[], filter: MemoryFilter): Memory[] {
  const live = memories.filter((memory) => memory.status !== 'archived')
  if (filter === 'proposed') return live.filter((memory) => memory.status === 'proposed')
  const settled = live.filter((memory) => memory.status !== 'proposed')
  const shown = filter === 'all' ? settled : settled.filter((memory) => memory.kind === filter)
  return [...shown.filter((memory) => memory.status !== 'completed'), ...shown.filter((memory) => memory.status === 'completed')]
}

export const loadMemories = async () => (await hubJson<{ memories: Memory[] }>('/api/memories')).memories

export const memories = {
  add: (content: string, kind: MemoryKind) => hubJson<{ memory: Memory }>('/api/memories', { method: 'POST', body: { content, kind } }),
  edit: (id: number, patch: { content?: string; kind?: MemoryKind; status?: 'active' | 'completed' }) =>
    hubJson<{ memory: Memory }>(`/api/memories/${id}`, { method: 'PATCH', body: patch }),
  decide: (id: number, verdict: 'accept' | 'reject') => hubJson<{ memory: Memory }>(`/api/memories/${id}/${verdict}`, { method: 'POST' }),
  undoCorrection: (id: number) => hubJson<{ memory: Memory }>(`/api/memories/${id}/undo-correction`, { method: 'POST' }),
  forget: (id: number) => hubFetch(`/api/memories/${id}`, { method: 'DELETE' }),
}

// MARK: Reminders

export type Reminder = {
  id: number
  text: string
  dueAt: string
  /** The hub's words for when ("today at 18:00", "tomorrow at 9:00"). */
  dueLocal: string
  status: 'pending' | 'fired' | 'done' | 'cancelled'
  late: boolean
  agentId: string | null
  threadId: string | null
  firedAt: string | null
  seenAt: string | null
  cancelledAt: string | null
  restoreBefore?: string
}

export type ReminderLists = { now: string; undoMs: number; pending: Reminder[]; recent: Reminder[]; cancelled: Reminder[] }

export const loadReminders = () => hubJson<ReminderLists>('/api/reminders')

export const reminders = {
  add: (text: string, at: string) => hubJson<{ reminder: Reminder }>('/api/reminders', { method: 'POST', body: { text, at } }),
  edit: (id: number, patch: { text?: string; at?: string }) => hubJson<{ reminder: Reminder }>(`/api/reminders/${id}`, { method: 'PATCH', body: patch }),
  done: (id: number) => hubJson<{ reminder: Reminder }>(`/api/reminders/${id}/done`, { method: 'POST', body: {} }),
  snooze: (id: number, minutes: number) => hubJson<{ reminder: Reminder }>(`/api/reminders/${id}/snooze`, { method: 'POST', body: { minutes } }),
  remove: (id: number) => hubJson<{ restoreBefore: string }>(`/api/reminders/${id}`, { method: 'DELETE' }),
  restore: (id: number) => hubJson<{ reminder: Reminder }>(`/api/reminders/${id}/restore`, { method: 'POST' }),
}

/** "2026-12-07T18:00": the owner's local time, as the hub reads it. */
export function localInput(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

// MARK: Notes

export type Note = { id: number; text: string; agentId: string | null; threadId: string | null; createdAt: string; updatedAt: string }

export const loadNotes = async (q = '') => {
  const body = await hubJson<{ notes: Note[]; total: number }>(`/api/notes${q ? `?q=${encodeURIComponent(q)}` : ''}`)
  return body
}

export const notes = {
  add: (text: string) => hubJson<{ note: Note }>('/api/notes', { method: 'POST', body: { text } }),
  edit: (id: number, text: string) => hubJson<{ note: Note }>(`/api/notes/${id}`, { method: 'PATCH', body: { text } }),
  remove: (id: number) => hubFetch(`/api/notes/${id}`, { method: 'DELETE' }),
}

/** A note's first line as its title, the rest as a preview. */
export function noteParts(text: string): { title: string; rest: string } {
  const lines = text.split('\n')
  const title = (lines[0] ?? '').replace(/^#+\s*/, '').trim() || 'Note'
  const rest = lines.slice(1).join(' ').replace(/\s+/g, ' ').trim()
  return { title, rest }
}

// MARK: Logs

export type UsageEvent = {
  id: string
  created_at: string
  kind: string
  thread_id: string | null
  agent_id: string | null
  provider: string | null
  model: string | null
  ok: number
  latency_ms: number | null
  ttft_ms: number | null
  input_tokens: number | null
  output_tokens: number | null
  chars: number | null
  detail: string | null
  meta?: string | null
  estimatedUsd?: number | null
}

export type DailySummary = {
  llmTurns: number
  ttsCalls: number
  handoffs: number
  errors: number
  inputTokens: number
  outputTokens: number
  ttsChars: number
  llmMsTotal: number
  ttsMsTotal: number
  estimatedLlmUsd: number
}

export type LogFilter = 'all' | 'llm' | 'tts' | 'handoff' | 'error'

export const LOG_FILTERS: { value: LogFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'llm', label: 'Replies' },
  { value: 'tts', label: 'Voice' },
  { value: 'handoff', label: 'Handoffs' },
  { value: 'error', label: 'Errors' },
]

export async function loadLogs(filter: LogFilter) {
  const query = filter === 'all' ? '?limit=120' : `?kind=${filter}&limit=120`
  const [daily, list] = await Promise.all([
    hubJson<{ day: string; summary: DailySummary }>('/api/usage/daily'),
    hubJson<{ events: UsageEvent[] }>(`/api/usage/events${query}`),
  ])
  return { day: daily.day, summary: daily.summary, events: list.events }
}

/** Why the reply went to that model ("deep: task: data +2"), as the Mac's Logs show it. */
export function tierNote(meta: string | null | undefined): string | null {
  if (!meta) return null
  try {
    const tier = (JSON.parse(meta) as { tier?: { tier?: string; reason?: string } }).tier
    return tier?.tier ? `${tier.tier}: ${tier.reason ?? ''}`.trim().replace(/:$/, '') : null
  } catch {
    return null
  }
}

/** What each memory or reminder call came to ("save_memory saved"). */
export function toolsNote(meta: string | null | undefined): string | null {
  if (!meta) return null
  try {
    const tools = (JSON.parse(meta) as { tools?: { name?: string; status?: string; why?: string }[] | null }).tools
    if (!Array.isArray(tools) || !tools.length) return null
    return tools.map((tool) => `${tool.name ?? '?'} ${tool.status ?? '?'}${tool.why ? ` (${tool.why})` : ''}`).join(', ')
  } catch {
    return null
  }
}

export function usd(value: number | null | undefined, digits = 4): string | null {
  if (value == null) return null
  return value > 0 && value < 0.0001 ? '<$0.0001' : `$${value.toFixed(digits)}`
}
