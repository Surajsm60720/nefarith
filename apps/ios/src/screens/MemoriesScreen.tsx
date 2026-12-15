import { useCallback, useState } from 'react'
import { useNavigation, type StackNavigationProp } from 'nitro-ui-navigation'
import { Text, View } from 'nitro-ui-renderer'
import type { RootRoutes } from '../App'
import { Chip, Chips, Empty, Field, Label, SheetPage, StackPage } from '../components/library-ui'
import { Button, Callout, Card, controlTint, Divider, Footnote, relativeTime, useOnStage, usePalette, useConfirm, useTap } from '../components/ui'
import { font } from '../typeScale'
import { filterMemories, friendshipFill, kindLabel, loadFriendship, loadMemories, MEMORY_FILTERS, MEMORY_KINDS, memories as api, messageOf, resetFriendship, useLive, type Friendship, type Memory, type MemoryFilter, type MemoryKind } from '../library'
import { agentFor, useApp } from '../state'
import { hex, space, withAlpha } from '../theme'

/**
 * Memories, as on the Mac's Memory panel: filter by kind, OK or turn down what a companion
 * asked to keep, add your own, edit, tick off tasks, forget. Changes anywhere show here live.
 */

const KIND_COLOR: Record<MemoryKind, number> = {
  fact: hex('#0A84FF'),
  preference: hex('#FF375F'),
  task: hex('#30D158'),
  development: hex('#BF5AF2'),
}

const EMPTY: Record<MemoryFilter, { title: string; text: string }> = {
  all: { title: 'Nothing kept yet', text: 'Tell a companion something worth remembering, or add it here.' },
  preference: { title: 'No preferences yet', text: 'Likes, dislikes and how you like things done.' },
  task: { title: 'No tasks', text: 'Things to do that a companion keeps track of.' },
  development: { title: 'No updates', text: 'What changed in your life lately.' },
  proposed: { title: 'Nothing waiting', text: 'When a companion asks to remember something, it waits here for your OK.' },
}

export function MemoriesScreen({ route }: { route: { params?: RootRoutes['Memories'] } }) {
  const palette = usePalette()
  const her = useOnStage()
  const navigation = useNavigation<StackNavigationProp<RootRoutes>>()
  const [filter, setFilter] = useState<MemoryFilter>(route.params?.filter ?? 'all')
  const [busy, setBusy] = useState<number | null>(null)
  const [error, setError] = useState('')
  const { load, reload } = useLive(loadMemories, ['memory', 'memories'])

  // Opened from Settings › Nicknames: only what she keeps.
  const agentId = route.params?.agentId
  const all = load.kind === 'ready' ? load.value.filter((memory) => !agentId || memory.agent_id === agentId) : []
  const shown = filterMemories(all, filter)
  const waiting = all.filter((memory) => memory.status === 'proposed').length

  const act = async (memory: Memory, work: () => Promise<unknown>) => {
    setBusy(memory.id)
    setError('')
    try {
      await work()
      await reload()
    } catch (failure) {
      setError(messageOf(failure, 'That didn’t go through. Try again.'))
    } finally {
      setBusy(null)
    }
  }

  return (
    <StackPage>
      <Chips options={MEMORY_FILTERS} value={filter} onChange={setFilter} tint={controlTint(her)} badge={{ value: 'proposed', count: waiting }} />
      {filter === 'proposed' ? null : (
        <Button title="Add a Memory" symbol="plus" onPress={() => navigation.push('MemoryEdit', { kind: filter === 'all' ? 'fact' : filter })} />
      )}
      {error ? <Callout symbol="exclamationmark.triangle.fill" text={error} color={palette.warn} /> : null}
      {load.kind === 'loading' ? (
        <Card padded>
          <Text {...font.subtitle} color={palette.secondary} iosRenderer="label">
            Loading…
          </Text>
        </Card>
      ) : load.kind === 'failed' ? (
        <View layout={{ gap: space.m }}>
          <Callout symbol="wifi.exclamationmark" text={load.message} color={palette.warn} />
          <Button title="Try Again" symbol="arrow.clockwise" onPress={() => void reload()} />
        </View>
      ) : shown.length === 0 ? (
        <Card padded>
          <Empty symbol="brain.head.profile" title={EMPTY[filter].title} text={EMPTY[filter].text} />
        </Card>
      ) : (
        <Card>
          {shown.map((memory, index) => (
            <MemoryRow
              key={memory.id}
              memory={memory}
              showKind={filter === 'all' || filter === 'proposed'}
              busy={busy === memory.id}
              last={index === shown.length - 1}
              onOpen={() => navigation.push('MemoryEdit', { id: memory.id })}
              onDecide={(verdict) => void act(memory, () => api.decide(memory.id, verdict))}
              onToggleDone={() => void act(memory, () => api.edit(memory.id, { status: memory.status === 'completed' ? 'active' : 'completed' }))}
            />
          ))}
        </Card>
      )}
      {filter === 'proposed' && shown.length ? <Footnote>Nothing a companion asks to keep is used until you OK it.</Footnote> : null}
      {!agentId || agentId === 'capella' ? <FriendshipCard /> : null}
    </StackPage>
  )
}

/**
 * Capella and you, as under the Mac's Memory panel: her level, the points, a meter to the next
 * level, and Reset (tap twice). Read again on memory changes and after each turn.
 */
function FriendshipCard() {
  const palette = usePalette()
  const turns = useApp((s) => s.turns)
  const capella = useApp((s) => s.agents.find((agent) => agent.id === 'capella'))
  const fetcher = useCallback(() => loadFriendship(), [turns])
  const { load, set } = useLive<Friendship>(fetcher, ['memory', 'memories', 'names'])
  const [confirm, setConfirm] = useConfirm()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const friendship = load.kind === 'ready' ? load.value : null
  if (!friendship) return null
  const glow = hex(capella?.glow ?? '#F0899B')
  const name = capella?.displayName ?? 'Capella'
  const fill = friendshipFill(friendship)
  const points = `${friendship.points} ${friendship.points === 1 ? 'point' : 'points'}`

  const reset = async () => {
    setBusy(true)
    setError('')
    try {
      set(await resetFriendship())
      setConfirm(false)
    } catch (failure) {
      setError(messageOf(failure, 'That didn’t reset. Try again.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <View layout={{ gap: space.s, marginTop: space.s }}>
      <Card padded>
        <View layout={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.m }}>
          <View layout={{ flexShrink: 1, gap: 2 }}>
            <Text {...font.navTitle} color={palette.label} numberOfLines={1} iosRenderer="core-text">
              {`${name} and you`}
            </Text>
            <Text {...font.subtitle} color={palette.secondary} numberOfLines={1} iosRenderer="core-text">
              {`${friendship.level.charAt(0).toUpperCase()}${friendship.level.slice(1)}, ${points}${friendship.next != null ? `, next level at ${friendship.next}` : ''}`}
            </Text>
          </View>
          <Button
            title={confirm ? 'Reset to 0?' : 'Reset'}
            small
            destructive={confirm}
            disabled={busy || friendship.points === 0}
            onPress={() => (confirm ? void reset() : setConfirm(true))}
          />
        </View>
        <View layout={{ height: 8, overflow: 'hidden' }} style={{ background: withAlpha(glow, 0.2), cornerRadius: 4 }}>
          <View layout={{ width: `${Math.round(fill * 100)}%`, height: 8 }} style={{ background: glow, cornerRadius: 4 }} />
        </View>
        <Text {...font.gloss} color={palette.secondary} iosRenderer="label">
          {`Grows when you talk to her or give her a job, up to ${friendship.dailyCap} a day.`}
        </Text>
      </Card>
      {error ? <Callout symbol="exclamationmark.triangle.fill" text={error} color={palette.warn} /> : null}
    </View>
  )
}

function MemoryRow({
  memory,
  showKind,
  busy,
  last,
  onOpen,
  onDecide,
  onToggleDone,
}: {
  memory: Memory
  showKind: boolean
  busy: boolean
  last: boolean
  onOpen: () => void
  onDecide: (verdict: 'accept' | 'reject') => void
  onToggleDone: () => void
}) {
  const palette = usePalette()
  const proposed = memory.status === 'proposed'
  const done = memory.status === 'completed'
  const tap = useTap(proposed ? undefined : onOpen)
  const meta = memoryMeta(memory, showKind)
  return (
    <View gestureRecognizers={tap} layout={{ paddingLeft: 16 }}>
      <View layout={{ paddingVertical: 12, paddingRight: 16, gap: space.s }}>
        <View layout={{ gap: 2 }}>
          <Text {...font.body} color={done ? palette.secondary : palette.label} iosRenderer="label">
            {memory.content}
          </Text>
          <Text {...font.subtitle} color={palette.secondary} numberOfLines={1} iosRenderer="core-text">
            {meta}
          </Text>
        </View>
        {proposed ? (
          <View layout={{ flexDirection: 'row', gap: space.s }}>
            <Button title="Keep" small prominent disabled={busy} onPress={() => onDecide('accept')} />
            <Button title="Don’t keep" small disabled={busy} onPress={() => onDecide('reject')} />
          </View>
        ) : memory.kind === 'task' ? (
          <View layout={{ flexDirection: 'row' }}>
            <Button title={done ? 'Reopen' : 'Done'} symbol={done ? 'arrow.uturn.backward' : 'checkmark'} small disabled={busy} onPress={onToggleDone} />
          </View>
        ) : null}
        {last ? null : <Divider inset={0} />}
      </View>
    </View>
  )
}

/** Who and when in words: "Nefarith, 2 Dec", "Yuri wants to keep this", "Task, you, done". */
export function memoryMeta(memory: Memory, showKind = false): string {
  const who = memory.agent_id ? agentFor(memory.agent_id).displayName : 'You'
  if (memory.status === 'proposed') return `${who} wants to keep this`
  const when = shortDate(memory.updated_at || memory.created_at)
  const kind = showKind && memory.kind !== 'fact' ? `${kindLabel(memory.kind)}, ` : ''
  const lead = kind ? `${kind}${who === 'You' ? 'you' : who}` : who
  return memory.status === 'completed' ? `${lead}, done` : when ? `${lead}, ${when}` : lead
}

/** "2 Dec", or "today" and "yesterday". */
export function shortDate(iso: string | null | undefined, now = new Date()): string {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const days = Math.round((day(now) - day(date)) / 86_400_000)
  if (days === 0) return 'today'
  if (days === 1) return 'yesterday'
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
  return `${date.getDate()} ${months[date.getMonth()]}`
}

/** Adding or editing one memory, in a sheet. */
export function MemoryEditScreen({ route }: { route: { params: RootRoutes['MemoryEdit'] } }) {
  const palette = usePalette()
  const her = useOnStage()
  const navigation = useNavigation<StackNavigationProp<RootRoutes>>()
  const id = route.params?.id
  const fetcher = useCallback(async () => (id == null ? null : ((await loadMemories()).find((memory) => memory.id === id) ?? null)), [id])
  const { load } = useLive(fetcher, ['memory'])
  const memory = load.kind === 'ready' ? load.value : null
  const [kind, setKind] = useState<MemoryKind | null>(null)
  const [text, setText] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [confirmForget, setConfirmForget] = useState(false)
  const [error, setError] = useState('')

  if (id != null && load.kind === 'loading') {
    return (
      <SheetPage>
        <Text {...font.subtitle} color={palette.secondary} iosRenderer="label">
          Loading…
        </Text>
      </SheetPage>
    )
  }
  if (id != null && !memory) {
    return (
      <SheetPage>
        <Callout symbol="trash" text={load.kind === 'failed' ? load.message : 'This memory is gone. It may have been forgotten on another device.'} color={palette.secondary} />
        <Button title="Close" onPress={() => navigation.goBack()} />
      </SheetPage>
    )
  }

  const chosenKind = kind ?? memory?.kind ?? route.params?.kind ?? 'fact'
  const content = (text ?? memory?.content ?? '').trim()
  const changed = memory ? content !== memory.content || chosenKind !== memory.kind : content.length > 0
  const proposed = memory?.status === 'proposed'

  const run = async (work: () => Promise<unknown>) => {
    setSaving(true)
    setError('')
    try {
      await work()
      navigation.goBack()
    } catch (failure) {
      setError(messageOf(failure, 'That didn’t save. Try again.'))
      setSaving(false)
    }
  }

  const write = () =>
    memory ? api.edit(memory.id, { ...(content !== memory.content ? { content } : {}), ...(chosenKind !== memory.kind ? { kind: chosenKind } : {}) }) : api.add(content, chosenKind)
  // A proposal: your wording first, then the OK.
  const save = () =>
    run(async () => {
      if (changed) await write()
      if (proposed) await api.decide(memory!.id, 'accept')
    })

  return (
    <SheetPage>
      <View layout={{ gap: space.s }}>
        <Label>Kind</Label>
        <View layout={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.s }}>
          {MEMORY_KINDS.map((entry) => (
            <Chip key={entry.value} label={entry.label} symbol={entry.symbol} on={entry.value === chosenKind} tint={KIND_COLOR[entry.value]} onPress={() => setKind(entry.value)} />
          ))}
        </View>
      </View>
      <View layout={{ gap: space.s }}>
        <Label>{memory ? 'Memory' : 'What should they remember?'}</Label>
        <Field multiline minHeight={120} placeholder="Likes oolong tea, no sugar" defaultValue={memory?.content} onChange={setText} />
        {content.length > 500 ? <Footnote>{`Keep it under 500 characters (${content.length} now).`}</Footnote> : null}
      </View>
      {memory?.previous_content ? (
        <View layout={{ gap: space.s }}>
          <Callout symbol="arrow.triangle.2.circlepath" text={`${memory.agent_id ? agentFor(memory.agent_id).displayName : 'A companion'} changed this from “${memory.previous_content}”.`} color={palette.accent} />
          <Button title="Change It Back" symbol="arrow.uturn.backward" small onPress={() => void run(() => api.undoCorrection(memory.id))} />
        </View>
      ) : null}
      {error ? <Callout symbol="exclamationmark.triangle.fill" text={error} color={palette.warn} /> : null}
      <Button
        title={proposed ? 'Save and Keep It' : memory ? 'Save' : 'Remember This'}
        prominent
        large
        tint={controlTint(her)}
        disabled={saving || !content || content.length > 500 || (!changed && !proposed)}
        onPress={() => void save()}
      />
      {memory ? (
        <View layout={{ gap: space.s }}>
          {proposed ? <Button title="Turn Down" disabled={saving} onPress={() => void run(() => api.decide(memory.id, 'reject'))} /> : null}
          {proposed ? null : (
            <Button
              title={confirmForget ? 'Tap Again to Forget' : 'Forget This'}
              symbol="trash"
              destructive
              prominent={confirmForget}
              tint={confirmForget ? palette.danger : undefined}
              disabled={saving}
              onPress={() => (confirmForget ? void run(() => api.forget(memory.id)) : setConfirmForget(true))}
            />
          )}
          <Footnote>{`Kept ${relativeTime(memory.created_at)}${memory.agent_id ? ` by ${agentFor(memory.agent_id).displayName}` : ''}.`}</Footnote>
        </View>
      ) : null}
    </SheetPage>
  )
}
