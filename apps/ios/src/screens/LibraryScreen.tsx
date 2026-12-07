import { useCallback } from 'react'
import { useNavigation, type StackNavigationProp } from 'nitro-ui-navigation'
import type { RootRoutes } from '../App'
import { Callout, controlTint, Header, Page, Row, Section, SymbolTile, useOnStage, usePalette } from '../components/ui'
import { hubJson } from '../hub'
import { filterMemories, loadMemories, loadReminders, usd, useLive, type DailySummary, type Note } from '../library'
import { useApp } from '../state'
import { hex } from '../theme'

/**
 * What your companions keep for you, synced with the Mac: memories, reminders, notes, and the
 * logs of what each reply cost. Each opens its own list.
 */

export const LIBRARY_TILES = {
  memories: hex('#FF375F'),
  reminders: hex('#FF9F0A'),
  notes: hex('#FFCC00'),
  logs: hex('#8E8E93'),
}

type Overview = {
  memories: { kept: number; waiting: number }
  reminders: { next: { text: string; dueLocal: string } | null; due: number; wentOff: number }
  notes: number
  today: DailySummary
}

async function loadOverview(): Promise<Overview> {
  const [memories, reminders, notes, daily] = await Promise.all([
    loadMemories(),
    loadReminders(),
    hubJson<{ notes: Note[]; total: number }>('/api/notes?limit=1'),
    hubJson<{ summary: DailySummary }>('/api/usage/daily'),
  ])
  const next = reminders.pending[0] ?? null
  return {
    memories: { kept: filterMemories(memories, 'all').length, waiting: memories.filter((memory) => memory.status === 'proposed').length },
    reminders: {
      next: next ? { text: next.text, dueLocal: next.dueLocal } : null,
      due: reminders.pending.length,
      wentOff: reminders.recent.filter((reminder) => reminder.status === 'fired').length,
    },
    notes: notes.total,
    today: daily.summary,
  }
}

export function LibraryScreen() {
  const palette = usePalette()
  const her = useOnStage()
  const navigation = useNavigation<StackNavigationProp<RootRoutes>>()
  const online = useApp((s) => s.connection.state === 'online')
  const fetcher = useCallback(loadOverview, [online])
  const { load } = useLive(fetcher, ['memory', 'memories', 'reminders', 'reminder', 'notes', 'threads'])
  const overview = load.kind === 'ready' ? load.value : null

  const memoriesDetail = overview
    ? [plural(overview.memories.kept, 'memory', 'memories'), overview.memories.waiting ? `${overview.memories.waiting} need your OK` : null].filter(Boolean).join(' · ')
    : 'What they remember about you'
  const remindersDetail = overview
    ? overview.reminders.wentOff
      ? `${plural(overview.reminders.wentOff, 'went off', 'went off')}, not done yet`
      : overview.reminders.next
        ? `Next: ${overview.reminders.next.text}, ${overview.reminders.next.dueLocal}`
        : 'Nothing coming up'
    : 'What they’ll remind you of'
  const today = overview?.today
  const logsDetail = today
    ? [plural(today.llmTurns, 'reply', 'replies'), usd(today.estimatedLlmUsd), today.errors ? plural(today.errors, 'error', 'errors') : null].filter(Boolean).join(' · ') + ' today'
    : 'Model, cost and reason for each reply'

  return (
    <Page header={<Header symbol="books.vertical.fill" title="Library" subtitle="Kept on your Mac" tint={controlTint(her)} />}>
      {load.kind === 'failed' ? <Callout symbol="wifi.exclamationmark" text={load.message} color={palette.warn} /> : null}
      <Section footer="Changes here show on your Mac at once, and the other way round.">
        <Row
          icon={<SymbolTile name="brain.head.profile.fill" color={LIBRARY_TILES.memories} />}
          title="Memories"
          detail={memoriesDetail}
          chevron
          onPress={() => navigation.push('Memories', overview?.memories.waiting ? { filter: 'proposed' } : {})}
        />
        <Row icon={<SymbolTile name="bell.fill" color={LIBRARY_TILES.reminders} />} title="Reminders" detail={remindersDetail} chevron onPress={() => navigation.push('Reminders')} />
        <Row
          icon={<SymbolTile name="note.text" color={LIBRARY_TILES.notes} />}
          title="Notes"
          detail={overview ? plural(overview.notes, 'note', 'notes') : 'What they wrote down for you'}
          chevron
          onPress={() => navigation.push('Notes')}
        />
        <Row icon={<SymbolTile name="list.bullet.rectangle.portrait.fill" color={LIBRARY_TILES.logs} />} title="Logs" detail={logsDetail} chevron onPress={() => navigation.push('Logs')} last />
      </Section>
    </Page>
  )
}

export function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`
}
