import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useNavigation, type StackNavigationProp, type TabNavigationProp } from 'nitro-ui-navigation'
import { LiquidGlassView } from 'nitro-ui-glass'
import { createListDataSource, Image, Keyboard, List, Text, useSafeAreaInsets, View, type ListRenderers } from 'nitro-ui-renderer'
import type { RootRoutes } from '../App'
import { SearchField } from '../components/library-ui'
import { Button, Callout, Duo, Face, Header, sfSymbol, usePalette, useTap, useTapAndHold, type Palette } from '../components/ui'
import { familyColor, LEGEND, moodRuns, moodRunsLabel, type MoodRun } from '../companions'
import { HubError, hubJson } from '../hub'
import { chats as chatApi, messageOf, type DeletedChat } from '../library'
import { haptic } from '../native'
import { agentFor, newThread, startTalking, stopTalking, useApp } from '../state'
import { useHubVersion } from '../sync'
import { talk } from '../talk'
import { hex, space } from '../theme'
import { font } from '../typeScale'
import { chatTime } from './chatTimeline'

/**
 * The chats on your Mac, newest first, kept current as they change anywhere: her face, her last
 * line, when, and a strip of her moods through the chat. Search finds a chat by its title or
 * anything said in it; a hit opens the chat at that message. The mini player over the tab bar
 * is whoever is on stage, with the talk button.
 */

export type ThreadRow = {
  id: string
  title: string
  active_agent_id: string | null
  last_active_at: string | null
  updated_at: string
  message_count: number
  /** 1 for a roundtable: all five answer together. */
  roundtable?: number
  /** The newest message, shortened (hub, when it sends it). */
  preview?: string | null
  preview_role?: 'user' | 'assistant' | null
  preview_agent_id?: string | null
  /** Her moods through the chat, oldest first (hub, when it sends them). */
  moods?: (string | null)[] | null
}

type SearchResult = {
  thread: { id: string; title: string; active_agent_id: string | null; updated_at: string; last_active_at: string }
  titleMatch: boolean
  hits: number
  message: { id: string; role: 'user' | 'assistant'; agentId: string | null; createdAt: string; snippet: string } | null
}

type Load = { kind: 'loading' } | { kind: 'ready'; threads: ThreadRow[] } | { kind: 'failed'; message: string }
type Search = { kind: 'idle' } | { kind: 'searching'; query: string } | { kind: 'ready'; query: string; results: SearchResult[] } | { kind: 'failed'; query: string; message: string }

/** What the list's cells call back into; one object for the screen's life. */
type Actions = {
  open: (thread: { id: string; title: string }, messageId?: string) => void
  edit: (thread: { id: string; title: string }) => void
  start: (roundtable: boolean) => void
  search: (text: string) => void
  undo: () => void
  retry: () => void
  cleanup: () => void
  query: () => string
}

type Rows = {
  top: { actions: Actions; starting: boolean; mac: string }
  search: { actions: Actions }
  legend: null
  note: { kind: 'text' | 'problem'; text: string; retry?: Actions }
  undo: { title: string; detail: string; busy: boolean; actions: Actions }
  chat: { thread: ThreadRow; label: string; actions: Actions }
  hit: { result: SearchResult; actions: Actions }
  count: { text: string }
  cleanup: { actions: Actions }
}

function createRows() {
  return createListDataSource<Rows>({
    isContentEqualByType: {
      top: (a, b) => a.data.starting === b.data.starting && a.data.mac === b.data.mac,
      search: () => true,
      legend: () => true,
      note: (a, b) => a.data.text === b.data.text && a.data.kind === b.data.kind,
      undo: (a, b) => a.data.title === b.data.title && a.data.detail === b.data.detail && a.data.busy === b.data.busy,
      chat: (a, b) =>
        a.data.label === b.data.label &&
        a.data.thread.title === b.data.thread.title &&
        a.data.thread.preview === b.data.thread.preview &&
        a.data.thread.active_agent_id === b.data.thread.active_agent_id &&
        (a.data.thread.moods ?? []).join() === (b.data.thread.moods ?? []).join(),
      hit: (a, b) => a.data.result === b.data.result,
      count: (a, b) => a.data.text === b.data.text,
      cleanup: () => true,
    },
  })
}

export function ChatsScreen() {
  const palette = usePalette()
  const insets = useSafeAreaInsets()
  const navigation = useNavigation<StackNavigationProp<RootRoutes>>()
  const turns = useApp((s) => s.turns)
  const online = useApp((s) => s.connection.state === 'online')
  const agents = useApp((s) => s.agents)
  const mac = useApp((s) => (s.connection.state === 'unpaired' ? '' : s.connection.hub.name))
  const live = useHubVersion(['threads', 'reminder'])
  const [load, setLoad] = useState<Load>({ kind: 'loading' })
  const [starting, setStarting] = useState(false)
  const [query, setQuery] = useState('')
  const [search, setSearch] = useState<Search>({ kind: 'idle' })
  const [refreshing, setRefreshing] = useState(false)
  const asked = useRef(0)
  const [deleted, setDeleted] = useState<{ chats: DeletedChat[]; skew: number }>({ chats: [], skew: 0 })
  const [undoing, setUndoing] = useState(false)
  const [undoError, setUndoError] = useState('')
  const [now, setNow] = useState(Date.now())
  const [source] = useState(createRows)

  const refresh = useCallback(async () => {
    try {
      const { threads } = await hubJson<{ threads: ThreadRow[] }>('/api/threads')
      setLoad({ kind: 'ready', threads: threads.slice(0, 100) })
    } catch (error) {
      setLoad((previous) => (previous.kind === 'ready' ? previous : { kind: 'failed', message: error instanceof HubError ? error.message : 'Couldn’t load your chats. Pull down to try again.' }))
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh, turns, online, live])

  // Chats deleted a moment ago (here or on the Mac) can come back until the hub lets them go.
  const refreshDeleted = useCallback(async () => {
    try {
      const body = await chatApi.deleted()
      setDeleted({ chats: body.deleted, skew: Date.now() - Date.parse(body.now) })
    } catch {
      // Keep what's shown.
    }
  }, [])
  useEffect(() => {
    void refreshDeleted()
  }, [refreshDeleted, online, live])
  const restorable = deleted.chats.filter((chat) => Date.parse(chat.purgeAt) + deleted.skew > now)
  // A one-second clock only while an Undo is on screen.
  useEffect(() => {
    if (!restorable.length) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [restorable.length])

  const undo = async () => {
    setUndoing(true)
    setUndoError('')
    try {
      await chatApi.restore(restorable.map((chat) => chat.id))
      haptic('success')
      await Promise.all([refresh(), refreshDeleted()])
    } catch (error) {
      setUndoError(messageOf(error, 'Couldn’t bring them back. Try again while Undo shows.'))
    } finally {
      setUndoing(false)
    }
  }

  // Searches as you type, a moment after you stop; again when chats change underneath.
  const trimmed = query.trim()
  useEffect(() => {
    if (!trimmed) {
      setSearch({ kind: 'idle' })
      return
    }
    const ask = ++asked.current
    setSearch((previous) => (previous.kind === 'ready' ? previous : { kind: 'searching', query: trimmed }))
    const timer = setTimeout(async () => {
      try {
        const body = await hubJson<{ results: SearchResult[] }>(`/api/search?q=${encodeURIComponent(trimmed)}`)
        if (ask === asked.current) setSearch({ kind: 'ready', query: trimmed, results: body.results })
      } catch (error) {
        if (ask === asked.current) setSearch({ kind: 'failed', query: trimmed, message: error instanceof HubError ? error.message : 'Couldn’t search. Check your Mac is reachable.' })
      }
    }, 250)
    return () => clearTimeout(timer)
  }, [trimmed, live])

  // The cells call the latest handlers through one stable object.
  const latest = useRef({ undo, refresh, query })
  latest.current = { undo, refresh, query }
  const actions = useMemo<Actions>(
    () => ({
      open: (thread, messageId) => {
        void Keyboard.dismiss()
        navigation.push('Chat', { threadId: thread.id, title: thread.title || 'Chat', ...(messageId ? { messageId } : {}) })
      },
      edit: (thread) => navigation.push('ChatEdit', { threadId: thread.id, title: thread.title }),
      start: async (roundtable) => {
        setStarting(true)
        const id = await newThread(roundtable)
        setStarting(false)
        if (id) navigation.push('Chat', { threadId: id, title: roundtable ? 'Roundtable' : 'New chat' })
      },
      search: setQuery,
      undo: () => void latest.current.undo(),
      retry: () => void latest.current.refresh(),
      cleanup: () => navigation.push('ChatsCleanup'),
      query: () => latest.current.query,
    }),
    [navigation],
  )

  const pull = useCallback(async () => {
    haptic('soft')
    setRefreshing(true)
    await Promise.all([refresh(), refreshDeleted()])
    setRefreshing(false)
  }, [refresh, refreshDeleted])

  // The rows, rebuilt when anything they show changes.
  const count = load.kind === 'ready' ? load.threads.length : 0
  const undoLeft = restorable.length ? Math.max(1, Math.ceil((Math.min(...restorable.map((chat) => Date.parse(chat.purgeAt))) + deleted.skew - now) / 1000)) : 0
  useEffect(() => {
    type Item = Parameters<typeof source.replaceData>[0][number]
    const items: Item[] = [{ type: 'top', key: 'top', data: { actions, starting, mac } }]
    if (load.kind === 'ready' && count > 0) {
      items.push({ type: 'search', key: 'search', data: { actions } })
      if (!trimmed) items.push({ type: 'legend', key: 'legend', data: null })
    }
    if (restorable.length && !trimmed) {
      items.push({
        type: 'undo',
        key: 'undo',
        data: {
          title: restorable.length === 1 ? `Deleted “${restorable[0]!.title || 'New chat'}”` : `Deleted ${restorable.length} chats`,
          detail: undoError || `Undo for ${undoLeft} s`,
          busy: undoing,
          actions,
        },
      })
    }
    if (trimmed) {
      if (search.kind === 'ready') {
        if (search.results.length) {
          items.push({ type: 'count', key: 'count', data: { text: search.results.length === 1 ? '1 chat' : `${search.results.length} chats` } })
          for (const result of search.results) items.push({ type: 'hit', key: `hit-${result.thread.id}`, data: { result, actions } })
        } else {
          items.push({ type: 'note', key: 'note', data: { kind: 'text', text: `Nothing for “${search.query}”. Search looks through chat titles and everything said in them.` } })
        }
      } else if (search.kind === 'failed') {
        items.push({ type: 'note', key: 'note', data: { kind: 'problem', text: search.message } })
      } else {
        items.push({ type: 'note', key: 'note', data: { kind: 'text', text: 'Searching…' } })
      }
    } else if (load.kind === 'loading') {
      items.push({ type: 'note', key: 'note', data: { kind: 'text', text: 'Loading your chats…' } })
    } else if (load.kind === 'failed') {
      items.push({ type: 'note', key: 'note', data: { kind: 'problem', text: load.message, retry: actions } })
    } else if (count === 0) {
      items.push({ type: 'note', key: 'note', data: { kind: 'text', text: 'No chats yet. Say something on the Stage and it lands here.' } })
    } else {
      const clock = new Date()
      for (const thread of load.threads) items.push({ type: 'chat', key: thread.id, data: { thread, label: chatTime(thread.last_active_at ?? thread.updated_at, clock), actions } })
      items.push({ type: 'cleanup', key: 'cleanup', data: { actions } })
    }
    source.replaceData(items, true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, actions, load, starting, mac, trimmed, search, restorable.length, undoLeft, undoing, undoError, agents])

  return (
    <View layout={{ flex: 1 }} style={{ background: palette.background }}>
      <List
        dataSource={source}
        renderers={renderers}
        estimatedItemSize={78}
        contentPadding={{ top: insets.top + space.s, bottom: insets.bottom + 168 }}
        refreshControl={{ onRefresh: () => void pull(), refreshing, tintColor: palette.secondary }}
        layout={{ flex: 1 }}
      />
      <MiniPlayer />
    </View>
  )
}

const renderers: ListRenderers<Rows> = {
  top: ({ item }) => <Top actions={item.data.actions} starting={item.data.starting} mac={item.data.mac} />,
  search: ({ item }) => (
    <View layout={{ paddingHorizontal: 16, paddingTop: space.m, paddingBottom: space.m }}>
      <SearchField plain placeholder="Search chats" onChange={item.data.actions.search} />
    </View>
  ),
  legend: () => <Legend />,
  note: ({ item }) => <Note kind={item.data.kind} text={item.data.text} retry={item.data.retry} />,
  undo: ({ item }) => <UndoRow title={item.data.title} detail={item.data.detail} busy={item.data.busy} actions={item.data.actions} />,
  chat: ({ item }) => <ChatRow thread={item.data.thread} label={item.data.label} actions={item.data.actions} />,
  hit: ({ item }) => <HitRow result={item.data.result} actions={item.data.actions} />,
  count: ({ item }) => <CountLine text={item.data.text} />,
  cleanup: ({ item }) => (
    <View layout={{ alignItems: 'center', paddingTop: space.xl }}>
      <Button title="Delete Old Chats" small onPress={item.data.actions.cleanup} />
    </View>
  ),
}

/** Edit (delete old chats) at the left, new roundtable and new chat at the right; under the title, which Mac. */
function Top({ actions, starting, mac }: { actions: Actions; starting: boolean; mac: string }) {
  return (
    <View layout={{ paddingHorizontal: 16 }}>
      <Header
        title="Chats"
        subtitle={mac ? `On ${mac}` : undefined}
        leading={<Button title="Edit" glass onPress={actions.cleanup} />}
        trailing={
          <>
            <Button title="Invite everyone" symbol="person.3" iconOnly glass disabled={starting} onPress={() => actions.start(true)} />
            <Button title="New chat" symbol="square.and.pencil" iconOnly glass disabled={starting} onPress={() => actions.start(false)} />
          </>
        }
      />
    </View>
  )
}

/** One line under search: what the strip's colours mean. */
function Legend() {
  const palette = usePalette()
  return (
    <View layout={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 11, rowGap: 4, paddingHorizontal: 20, paddingBottom: space.s }}>
      {LEGEND.map((entry) => (
        <View key={entry.family} layout={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <View layout={{ width: 12, height: 3 }} style={{ background: familyColor(entry.family, palette.dark), cornerRadius: 1.5 }} />
          <Text {...font.caption} color={palette.secondary} numberOfLines={1} iosRenderer="core-text">
            {entry.label}
          </Text>
        </View>
      ))}
    </View>
  )
}

function Note({ kind, text, retry }: { kind: 'text' | 'problem'; text: string; retry?: Actions }) {
  const palette = usePalette()
  return (
    <View layout={{ paddingHorizontal: 16, paddingVertical: space.l, gap: space.m }}>
      {kind === 'problem' ? (
        <Callout symbol="wifi.exclamationmark" text={text} color={palette.warn} />
      ) : (
        <Text {...font.subtitle} color={palette.secondary} textAlign="center" iosRenderer="label">
          {text}
        </Text>
      )}
      {retry ? <Button title="Try Again" onPress={retry.retry} /> : null}
    </View>
  )
}

function UndoRow({ title, detail, busy, actions }: { title: string; detail: string; busy: boolean; actions: Actions }) {
  const palette = usePalette()
  return (
    <View layout={{ marginHorizontal: 14, marginBottom: space.s, flexDirection: 'row', alignItems: 'center', gap: space.m, paddingLeft: 16, paddingRight: 10, paddingVertical: 10 }} style={{ background: palette.cell, cornerRadius: 22, cornerCurve: 'continuous' }}>
      <View layout={{ flex: 1, gap: 1 }}>
        <Text {...font.row} color={palette.label} numberOfLines={1} iosRenderer="core-text">
          {title}
        </Text>
        <Text {...font.subtitle} color={palette.secondary} numberOfLines={1} iosRenderer="core-text">
          {detail}
        </Text>
      </View>
      <Button title="Undo" small disabled={busy} onPress={actions.undo} />
    </View>
  )
}

/** The second line: her last line when the hub sends it, else the chat's title. */
export function chatPreview(thread: ThreadRow): string {
  const preview = thread.preview?.replace(/\s+/g, ' ').trim()
  if (!preview) return thread.title || 'New chat'
  if (thread.roundtable && thread.preview_role === 'assistant' && thread.preview_agent_id) return `${agentFor(thread.preview_agent_id).displayName}: ${preview}`
  if (thread.preview_role === 'user') return `You: ${preview}`
  return preview
}

const ChatRow = memo(function ChatRow({ thread, label, actions }: { thread: ThreadRow; label: string; actions: Actions }) {
  const palette = usePalette()
  const agent = agentFor(thread.active_agent_id)
  const roundtable = Boolean(thread.roundtable)
  const cast = useApp((s) => s.agents)
  const others = cast.filter((one) => one.id !== agent.id)
  const name = roundtable ? 'Roundtable' : agent.displayName
  const runs = thread.moods?.length ? moodRuns(thread.moods.slice(-12)) : []
  // Tap to open; hold to rename or delete.
  const gestures = useTapAndHold(
    () => actions.open(thread),
    () => actions.edit(thread),
  )
  return (
    <RowCard gestures={gestures}>
      {roundtable && others[0] ? <Duo first={agent} second={others[0]} size={FACE} /> : <Face agent={agent} size={FACE} />}
      <View layout={{ flex: 1, gap: 1 }}>
        <View layout={{ flexDirection: 'row', alignItems: 'center', gap: space.s }}>
          <Text {...font.row} color={palette.label} numberOfLines={1} iosRenderer="core-text" layout={{ flex: 1 }}>
            {name}
          </Text>
          <Text {...font.subtitle} color={palette.secondary} numberOfLines={1} iosRenderer="core-text">
            {label}
          </Text>
        </View>
        <Text {...font.subtitle} color={palette.secondary} numberOfLines={1} iosRenderer="core-text">
          {chatPreview(thread)}
        </Text>
        {runs.length ? <MoodStrip runs={runs} palette={palette} /> : null}
      </View>
    </RowCard>
  )
})

const FACE = 52

/** A chat as a plain rounded card on the page, with space between cards. */
function RowCard({ gestures, children }: { gestures: ReturnType<typeof useTapAndHold>; children: ReactNode }) {
  const palette = usePalette()
  return (
    <View layout={{ paddingHorizontal: 14, paddingBottom: space.s }}>
      <View gestureRecognizers={gestures} layout={{ flexDirection: 'row', alignItems: 'center', gap: space.m, paddingLeft: 12, paddingRight: 14, paddingVertical: 12 }} style={{ background: palette.cell, cornerRadius: 22, cornerCurve: 'continuous' }}>
        {children}
      </View>
    </View>
  )
}

/** Her moods through the chat, as a thin bar of runs. */
function MoodStrip({ runs, palette }: { runs: MoodRun[]; palette: Palette }) {
  return (
    <View layout={{ flexDirection: 'row', gap: 2, height: 3, marginTop: 8, maxWidth: '70%' }}>
      {runs.map((run, index) => (
        <View key={index} layout={{ flex: run.weight, height: 3 }} style={{ background: familyColor(run.family, palette.dark), cornerRadius: 1.5 }} />
      ))}
      <Text fontSize={1} color={0x00000000} numberOfLines={1} iosRenderer="label" layout={{ position: 'absolute', left: 0, top: 0, width: 1, height: 1 }}>
        {moodRunsLabel(runs)}
      </Text>
    </View>
  )
}

const HitRow = memo(function HitRow({ result, actions }: { result: SearchResult; actions: Actions }) {
  const palette = usePalette()
  const agent = agentFor(result.thread.active_agent_id)
  const message = result.message
  const who = message ? (message.role === 'user' ? 'You' : agentFor(message.agentId).displayName) : null
  const tap = useTap(() => actions.open(result.thread, message?.id))
  const more = result.hits > 1 ? `, ${result.hits} matches` : ''
  return (
    <RowCard gestures={tap}>
      <Face agent={agent} size={FACE} />
      <View layout={{ flex: 1, gap: 1 }}>
        <View layout={{ flexDirection: 'row', alignItems: 'center', gap: space.s }}>
          <Text {...font.row} color={palette.label} numberOfLines={1} iosRenderer="core-text" layout={{ flex: 1 }}>
            {result.thread.title || 'New chat'}
          </Text>
          <Text {...font.subtitle} color={palette.secondary} numberOfLines={1} iosRenderer="core-text">
            {`${chatTime(message?.createdAt ?? result.thread.last_active_at)}${more}`}
          </Text>
        </View>
        <Text {...font.subtitle} color={palette.secondary} numberOfLines={2} iosRenderer="label">
          {message ? `${who}: ${message.snippet}` : 'The title matches'}
        </Text>
      </View>
    </RowCard>
  )
})

function CountLine({ text }: { text: string }) {
  const palette = usePalette()
  return (
    <Text {...font.gloss} color={palette.secondary} numberOfLines={1} iosRenderer="core-text" layout={{ paddingHorizontal: 20, paddingVertical: space.s }}>
      {text}
    </Text>
  )
}

/**
 * Whoever is on stage, over the tab bar, like Music's mini player: her last line, who and what
 * she's doing, and the talk button. Tap it for the Stage.
 */
function MiniPlayer() {
  const palette = usePalette()
  const insets = useSafeAreaInsets()
  const navigation = useNavigation<TabNavigationProp<Record<string, undefined>>>()
  const agent = agentFor(useApp((s) => s.stageAgentId))
  const voice = useApp((s) => s.voice)
  const ready = useApp((s) => Boolean(s.threadId))
  const line = (voice.reply && voice.reply.agentId === agent.id ? voice.reply.text : voice.caption).replace(/\s+/g, ' ').trim()
  const busy = voice.phase !== 'idle' || voice.conversing
  const doing =
    voice.phase === 'listening'
      ? 'Listening'
      : voice.phase === 'speaking'
        ? `${agent.displayName}, talking now`
        : voice.phase === 'thinking' || voice.phase === 'sending'
          ? (voice.status?.label ?? 'Thinking…')
          : agent.displayName
  const toStage = useTap(() => navigation.navigate('Stage'))
  const mic = useTap(async () => {
    if (busy) return stopTalking()
    if (!ready) return
    if (talk.micPermission() === 'undetermined' && !(await talk.requestMic())) return
    startTalking(true)
  })
  const micIcon = sfSymbol(busy ? 'stop.fill' : 'mic.fill')
  return (
    <LiquidGlassView
      colorScheme={palette.glass}
      style={{ cornerRadius: 28 }}
      layout={{ position: 'absolute', left: 20, right: 20, bottom: insets.bottom + 10, height: 56, flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: 10, paddingRight: 8 }}
    >
      <View gestureRecognizers={toStage} layout={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, height: 56 }}>
        <Face agent={agent} size={36} />
        <View layout={{ flex: 1, gap: 0 }}>
          <Text {...font.row} color={palette.label} numberOfLines={1} iosRenderer="core-text">
            {line || agent.displayName}
          </Text>
          {line ? (
            <Text {...font.caption} color={palette.secondary} numberOfLines={1} iosRenderer="core-text">
              {doing}
            </Text>
          ) : null}
        </View>
      </View>
      <View gestureRecognizers={mic} layout={{ width: 40, height: 40, justifyContent: 'center', alignItems: 'center' }} style={{ background: hex(agent.glow), cornerRadius: 20, opacity: ready || busy ? 1 : 0.5 }}>
        {micIcon ? <Image image={micIcon} resizeMode="contain" layout={{ width: 16, height: 16 }} style={{ tintColor: 0x0b2423ff }} /> : null}
        <Text fontSize={1} color={0x00000000} numberOfLines={1} iosRenderer="label" layout={{ position: 'absolute', left: 0, top: 0, width: 1, height: 1 }}>
          {busy ? 'Stop' : `Talk to ${agent.displayName}`}
        </Text>
      </View>
    </LiquidGlassView>
  )
}
