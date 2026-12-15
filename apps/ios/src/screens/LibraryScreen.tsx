import { memo, useCallback, useState } from 'react'
import { LiquidGlassView } from 'nitro-ui-glass'
import { useNavigation, type StackNavigationProp } from 'nitro-ui-navigation'
import { Text, View } from 'nitro-ui-renderer'
import type { RootRoutes } from '../App'
import { Button, Callout, Card, Divider, Header, Icon, Page, SectionTitle, usePalette, useTap } from '../components/ui'
import { filterMemories, loadMemories, loadReminders, loadUsageReport, memories as memoryApi, messageOf, noteParts, useLive, type Memory, type Note, type Reminder } from '../library'
import { addDays, dayString, deviceTimeZone, money, rangeQuery, startOfDay, type Bucket } from '../logsFormat'
import { haptic } from '../native'
import { hubJson } from '../hub'
import { agentFor, useApp } from '../state'
import { hex, space } from '../theme'
import { font } from '../typeScale'
import { memoryMeta, shortDate } from './MemoriesScreen'

/**
 * What your companions keep for you, synced with the Mac, as one page: what waits for your OK,
 * the next reminder, the newest memory and note, and a week of replies. Each section opens its
 * full list.
 */

type Overview = {
  memories: Memory[]
  reminders: { pending: Reminder[]; fired: number }
  notes: { latest: Note | null; total: number }
  week: { day: Date; replies: number }[]
  today: { replies: number; cost: number }
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

async function loadOverview(): Promise<Overview> {
  const [memories, reminders, notes, report] = await Promise.all([
    loadMemories(),
    loadReminders(),
    hubJson<{ notes: Note[]; total: number }>('/api/notes?limit=1'),
    // The last seven whole days in this phone's time zone, today included.
    loadUsageReport(rangeQuery({ preset: '7d' }, deviceTimeZone())),
  ])
  const byDay = new Map<string, Bucket>(report.byDay.map((bucket) => [bucket.key, bucket]))
  const today = startOfDay(new Date())
  const week = Array.from({ length: 7 }, (_, index) => {
    const day = addDays(today, index - 6)
    return { day, replies: byDay.get(dayString(day))?.replies ?? 0 }
  })
  const todayBucket = byDay.get(dayString(today))
  return {
    memories,
    reminders: { pending: reminders.pending, fired: reminders.recent.filter((reminder) => reminder.status === 'fired').length },
    notes: { latest: notes.notes[0] ?? null, total: notes.total },
    week,
    today: { replies: todayBucket?.replies ?? 0, cost: todayBucket?.cost.total ?? 0 },
  }
}

export function LibraryScreen() {
  const palette = usePalette()
  const navigation = useNavigation<StackNavigationProp<RootRoutes>>()
  const online = useApp((s) => s.connection.state === 'online')
  const fetcher = useCallback(loadOverview, [online])
  const { load, reload } = useLive(fetcher, ['memory', 'memories', 'reminders', 'reminder', 'notes', 'threads'])
  const [adding, setAdding] = useState(false)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const overview = load.kind === 'ready' ? load.value : null

  const waiting = overview ? overview.memories.filter((memory) => memory.status === 'proposed') : []
  const kept = overview ? filterMemories(overview.memories, 'all') : []
  const next = overview?.reminders.pending[0] ?? null

  const decide = async (memory: Memory, verdict: 'accept' | 'reject') => {
    setBusy(true)
    setProblem('')
    try {
      await memoryApi.decide(memory.id, verdict)
      if (verdict === 'accept') haptic('success')
      await reload()
    } catch (error) {
      setProblem(messageOf(error, 'That didn’t reach your Mac. Try again.'))
    } finally {
      setBusy(false)
    }
  }

  const add = (route: 'MemoryEdit' | 'ReminderEdit' | 'NoteEdit') => {
    setAdding(false)
    navigation.push(route, {})
  }

  return (
    <View layout={{ flex: 1 }}>
      <Page header={<Header title="Library" trailing={<Button title="Add" symbol="plus" iconOnly glass onPress={() => setAdding((was) => !was)} />} />}>
        {load.kind === 'failed' ? <Callout symbol="wifi.exclamationmark" text={load.message} color={palette.warn} /> : null}
        {problem ? <Callout symbol="exclamationmark.triangle.fill" text={problem} color={palette.warn} /> : null}

        {waiting.length ? (
          <View layout={{ gap: space.s }}>
            <SectionTitle trailing={waiting.length > 1 ? <Link title={`All ${waiting.length}`} onPress={() => navigation.push('Memories', { filter: 'proposed' })} /> : undefined}>
              {`Waiting for your OK`}
            </SectionTitle>
            <Card>
              <MemoryItem memory={waiting[0]!} last>
                <View layout={{ flexDirection: 'row', gap: space.s, marginTop: space.s }}>
                  <Button title="Keep" small prominent disabled={busy} onPress={() => void decide(waiting[0]!, 'accept')} />
                  <Button title="Don’t keep" small disabled={busy} onPress={() => void decide(waiting[0]!, 'reject')} />
                </View>
              </MemoryItem>
            </Card>
          </View>
        ) : null}

        <View layout={{ gap: space.s }}>
          <SectionTitle trailing={overview?.reminders.pending.length ? <Link title={`All ${overview.reminders.pending.length}`} onPress={() => navigation.push('Reminders')} /> : <Link title="Open" onPress={() => navigation.push('Reminders')} />}>
            Reminders
          </SectionTitle>
          <Card>
            {next ? (
              <ReminderItem reminder={next} onPress={() => navigation.push('ReminderEdit', { id: next.id })} />
            ) : (
              <Quiet text={overview ? (overview.reminders.fired ? `${overview.reminders.fired} went off and aren’t done yet` : 'Nothing coming up') : 'Loading…'} />
            )}
          </Card>
        </View>

        <View layout={{ gap: space.s }}>
          <SectionTitle trailing={<Link title={kept.length ? `All ${kept.length}` : 'Open'} onPress={() => navigation.push('Memories', {})} />}>What they remember</SectionTitle>
          <Card>{kept[0] ? <MemoryItem memory={kept[0]} last onPress={() => navigation.push('MemoryEdit', { id: kept[0]!.id })} /> : <Quiet text={overview ? 'Nothing kept yet' : 'Loading…'} />}</Card>
        </View>

        <View layout={{ gap: space.s }}>
          <SectionTitle trailing={<Link title={overview?.notes.total ? `All ${overview.notes.total}` : 'Open'} onPress={() => navigation.push('Notes')} />}>Notes</SectionTitle>
          <Card>{overview?.notes.latest ? <NoteItem note={overview.notes.latest} onPress={() => navigation.push('NoteEdit', { id: overview.notes.latest!.id })} /> : <Quiet text={overview ? 'No notes yet' : 'Loading…'} />}</Card>
        </View>

        <View layout={{ gap: space.s }}>
          <SectionTitle trailing={<Link title="All logs" onPress={() => navigation.push('Logs')} />}>Logs</SectionTitle>
          <Card>{overview ? <Week overview={overview} /> : <Quiet text="Loading…" />}</Card>
        </View>
      </Page>
      {adding ? <AddMenu onPick={add} onClose={() => setAdding(false)} /> : null}
    </View>
  )
}

/** "All 3" at a section's right: opens the full list. */
function Link({ title, onPress }: { title: string; onPress: () => void }) {
  const palette = usePalette()
  const tap = useTap(onPress)
  return (
    <View gestureRecognizers={tap} layout={{ minHeight: 44, minWidth: 44, justifyContent: 'center', alignItems: 'flex-end' }}>
      <Text {...font.subtitle} color={palette.accent} numberOfLines={1} iosRenderer="core-text">
        {title}
      </Text>
    </View>
  )
}

function Quiet({ text }: { text: string }) {
  const palette = usePalette()
  return (
    <View layout={{ paddingHorizontal: 16, paddingVertical: 13 }}>
      <Text {...font.row} color={palette.secondary} iosRenderer="label">
        {text}
      </Text>
    </View>
  )
}

const MemoryItem = memo(function MemoryItem({ memory, last, onPress, children }: { memory: Memory; last?: boolean; onPress?: () => void; children?: React.ReactNode }) {
  const palette = usePalette()
  const tap = useTap(onPress)
  return (
    <View gestureRecognizers={onPress ? tap : undefined} layout={{ paddingHorizontal: 16, paddingTop: 11, paddingBottom: 12, gap: 2 }}>
      <Text {...font.body} color={palette.label} iosRenderer="label">
        {memory.content}
      </Text>
      <Who memory={memory} />
      {children}
      {last ? null : <Divider />}
    </View>
  )
})

/** "Nefarith, 2 Dec", her name in her colour. */
function Who({ memory }: { memory: Memory }) {
  const palette = usePalette()
  const agent = memory.agent_id ? agentFor(memory.agent_id) : null
  const meta = memoryMeta(memory)
  if (!agent) {
    return (
      <Text {...font.subtitle} color={palette.secondary} numberOfLines={1} iosRenderer="core-text">
        {meta}
      </Text>
    )
  }
  const rest = meta.slice(agent.displayName.length)
  return (
    <View layout={{ flexDirection: 'row' }}>
      <Text {...font.subtitle} fontWeight="semibold" color={hex(palette.dark ? agent.glow : agent.accent)} numberOfLines={1} iosRenderer="core-text">
        {agent.displayName}
      </Text>
      <Text {...font.subtitle} color={palette.secondary} numberOfLines={1} iosRenderer="core-text" layout={{ flexShrink: 1 }}>
        {rest}
      </Text>
    </View>
  )
}

/** The time on the left, what and who on the right. */
function ReminderItem({ reminder, onPress }: { reminder: Reminder; onPress: () => void }) {
  const palette = usePalette()
  const tap = useTap(onPress)
  const due = new Date(reminder.dueAt)
  const time = Number.isNaN(due.getTime()) ? '' : `${String(due.getHours()).padStart(2, '0')}:${String(due.getMinutes()).padStart(2, '0')}`
  const day = shortDate(reminder.dueAt)
  const when = day ? day.charAt(0).toUpperCase() + day.slice(1) : reminder.dueLocal
  const by = reminder.agentId ? `, set by ${agentFor(reminder.agentId).displayName}` : ''
  return (
    <View gestureRecognizers={tap} layout={{ flexDirection: 'row', alignItems: 'flex-start', gap: space.m, paddingHorizontal: 16, paddingVertical: 11 }}>
      <Text {...font.row} fontWeight="semibold" color={palette.label} numberOfLines={1} iosRenderer="core-text" layout={{ width: 56 }}>
        {time}
      </Text>
      <View layout={{ flex: 1, gap: 1 }}>
        <Text {...font.row} color={palette.label} iosRenderer="label">
          {reminder.text}
        </Text>
        <Text {...font.subtitle} color={palette.secondary} numberOfLines={1} iosRenderer="core-text">
          {`${when}${by}`}
        </Text>
      </View>
    </View>
  )
}

function NoteItem({ note, onPress }: { note: Note; onPress: () => void }) {
  const palette = usePalette()
  const tap = useTap(onPress)
  const { title, rest } = noteParts(note.text)
  return (
    <View gestureRecognizers={tap} layout={{ paddingHorizontal: 16, paddingVertical: 11, gap: 1 }}>
      <Text {...font.row} color={palette.label} numberOfLines={1} iosRenderer="core-text">
        {title}
      </Text>
      <Text {...font.subtitle} color={palette.secondary} numberOfLines={1} iosRenderer="core-text">
        {rest || shortDate(note.updatedAt)}
      </Text>
    </View>
  )
}

const BARS_HEIGHT = 52

/** One sentence and a week of bars: replies a day, today in the tint with its count over it. */
function Week({ overview }: { overview: Overview }) {
  const palette = usePalette()
  const top = Math.max(1, ...overview.week.map((day) => day.replies))
  const { replies, cost } = overview.today
  const sentence = `${replies === 1 ? '1 reply' : `${replies} replies`} today, ${money(cost)}.`
  return (
    <View layout={{ paddingHorizontal: 16, paddingTop: 12, paddingBottom: 12 }}>
      <Text {...font.body} color={palette.label} iosRenderer="label" layout={{ marginBottom: 22 }}>
        {sentence}
      </Text>
      <View layout={{ flexDirection: 'row', alignItems: 'flex-end', gap: space.s, height: BARS_HEIGHT }}>
        {overview.week.map((day, index) => {
          const today = index === overview.week.length - 1
          const height = Math.max(3, Math.round((day.replies / top) * BARS_HEIGHT))
          return (
            <View key={dayString(day.day)} layout={{ flex: 1, height, alignItems: 'center' }} style={{ background: today ? palette.tint : palette.fill2, cornerRadius: 3 }}>
              {today ? (
                <Text {...font.captionStrong} color={palette.label} numberOfLines={1} iosRenderer="core-text" layout={{ position: 'absolute', top: -18 }}>
                  {String(day.replies)}
                </Text>
              ) : null}
            </View>
          )
        })}
      </View>
      <View layout={{ flexDirection: 'row', gap: space.s, marginTop: 6 }}>
        {overview.week.map((day, index) => {
          const today = index === overview.week.length - 1
          return (
            <Text key={dayString(day.day)} {...(today ? font.captionStrong : font.caption)} color={today ? palette.label : palette.secondary} textAlign="center" numberOfLines={1} iosRenderer="core-text" layout={{ flex: 1 }}>
              {WEEKDAYS[day.day.getDay()]!}
            </Text>
          )
        })}
      </View>
      {/* The chart is pictures to VoiceOver: one line carries the numbers. */}
      <Text fontSize={1} color={0x00000000} numberOfLines={1} iosRenderer="label" layout={{ position: 'absolute', left: 0, top: 0, width: 1, height: 1 }}>
        {`Replies a day this week: ${overview.week.map((day) => `${WEEKDAYS[day.day.getDay()]} ${day.replies}`).join(', ')}`}
      </Text>
    </View>
  )
}

/** The + button's choices, floating under it. */
function AddMenu({ onPick, onClose }: { onPick: (route: 'MemoryEdit' | 'ReminderEdit' | 'NoteEdit') => void; onClose: () => void }) {
  const palette = usePalette()
  const close = useTap(onClose)
  const items: { title: string; symbol: string; route: 'MemoryEdit' | 'ReminderEdit' | 'NoteEdit' }[] = [
    { title: 'New Memory', symbol: 'brain.head.profile', route: 'MemoryEdit' },
    { title: 'New Reminder', symbol: 'bell', route: 'ReminderEdit' },
    { title: 'New Note', symbol: 'note.text', route: 'NoteEdit' },
  ]
  return (
    <View layout={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 }}>
      <View gestureRecognizers={close} layout={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 }} />
      <LiquidGlassView colorScheme={palette.glass} style={{ cornerRadius: 22 }} layout={{ position: 'absolute', right: 20, top: 112, width: 230, paddingVertical: 6 }}>
        {items.map((item) => (
          <MenuItem key={item.route} title={item.title} symbol={item.symbol} onPress={() => onPick(item.route)} />
        ))}
      </LiquidGlassView>
    </View>
  )
}

function MenuItem({ title, symbol, onPress }: { title: string; symbol: string; onPress: () => void }) {
  const palette = usePalette()
  const tap = useTap(onPress)
  return (
    <View gestureRecognizers={tap} layout={{ height: 44, paddingHorizontal: 18, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
      <Text {...font.row} color={palette.label} numberOfLines={1} iosRenderer="core-text">
        {title}
      </Text>
      <Icon name={symbol} size={19} color={palette.label} />
    </View>
  )
}

export function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`
}
