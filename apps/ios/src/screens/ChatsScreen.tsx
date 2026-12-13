import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigation, type StackNavigationProp } from 'nitro-ui-navigation'
import { Keyboard, Text, View } from 'nitro-ui-renderer'
import type { RootRoutes } from '../App'
import { Empty, SearchField } from '../components/library-ui'
import { Button, Callout, Card, controlTint, Dot, Emblem, Footnote, Header, Icon, Page, relativeTime, Row, useOnStage, usePalette } from '../components/ui'
import { HubError, hubJson } from '../hub'
import { chats as chatApi, messageOf, type DeletedChat } from '../library'
import { agentFor, newThread, useApp } from '../state'
import { useHubVersion } from '../sync'
import { hex, space, withAlpha } from '../theme'

/**
 * The chats on your Mac, newest first, kept current as they change anywhere. Search finds a chat
 * by its title or anything said in it; a hit opens the chat at that message.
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
}

type SearchResult = {
  thread: { id: string; title: string; active_agent_id: string | null; updated_at: string; last_active_at: string }
  titleMatch: boolean
  hits: number
  message: { id: string; role: 'user' | 'assistant'; agentId: string | null; createdAt: string; snippet: string } | null
}

type Load = { kind: 'loading' } | { kind: 'ready'; threads: ThreadRow[] } | { kind: 'failed'; message: string }
type Search = { kind: 'idle' } | { kind: 'searching'; query: string } | { kind: 'ready'; query: string; results: SearchResult[] } | { kind: 'failed'; query: string; message: string }

export function ChatsScreen() {
  const palette = usePalette()
  const her = useOnStage()
  const navigation = useNavigation<StackNavigationProp<RootRoutes>>()
  const currentThread = useApp((s) => s.threadId)
  const turns = useApp((s) => s.turns)
  const online = useApp((s) => s.connection.state === 'online')
  const hubName = useApp((s) => (s.connection.state === 'unpaired' ? '' : s.connection.hub.name))
  const live = useHubVersion(['threads', 'reminder'])
  const [load, setLoad] = useState<Load>({ kind: 'loading' })
  const [starting, setStarting] = useState(false)
  const [query, setQuery] = useState('')
  const [search, setSearch] = useState<Search>({ kind: 'idle' })
  const asked = useRef(0)
  const [deleted, setDeleted] = useState<{ chats: DeletedChat[]; skew: number }>({ chats: [], skew: 0 })
  const [undoing, setUndoing] = useState(false)
  const [undoError, setUndoError] = useState('')
  const [now, setNow] = useState(Date.now())

  const refresh = useCallback(async () => {
    try {
      const { threads } = await hubJson<{ threads: ThreadRow[] }>('/api/threads')
      setLoad({ kind: 'ready', threads: threads.slice(0, 100) })
    } catch (error) {
      setLoad((previous) => (previous.kind === 'ready' ? previous : { kind: 'failed', message: error instanceof HubError ? error.message : 'Couldn’t load your chats.' }))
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
      await Promise.all([refresh(), refreshDeleted()])
    } catch (error) {
      setUndoError(messageOf(error, 'Couldn’t bring them back.'))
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
        if (ask === asked.current) setSearch({ kind: 'failed', query: trimmed, message: error instanceof HubError ? error.message : 'Couldn’t search.' })
      }
    }, 250)
    return () => clearTimeout(timer)
  }, [trimmed, live])

  const open = (thread: { id: string; title: string }, messageId?: string) => {
    void Keyboard.dismiss()
    navigation.push('Chat', { threadId: thread.id, title: thread.title || 'Chat', ...(messageId ? { messageId } : {}) })
  }

  const start = async (roundtable = false) => {
    setStarting(true)
    const id = await newThread(roundtable)
    setStarting(false)
    if (id) navigation.push('Chat', { threadId: id, title: roundtable ? 'Roundtable' : 'New chat' })
  }

  const count = load.kind === 'ready' ? load.threads.length : 0

  return (
    <Page
      header={
        <Header
          symbol="bubble.left.and.bubble.right.fill"
          title="Chats"
          subtitle={hubName ? `On ${hubName}` : undefined}
          tint={controlTint(her)}
          trailing={
            <View layout={{ flexDirection: 'row', gap: space.s }}>
              <Button title="Invite everyone" symbol="person.3.fill" iconOnly small tint={controlTint(her)} disabled={starting} onPress={() => void start(true)} />
              <Button title="New" symbol="square.and.pencil" small prominent tint={controlTint(her)} disabled={starting} onPress={() => void start()} />
            </View>
          }
        />
      }
    >
      {load.kind === 'ready' && count > 0 ? <SearchField placeholder="Search chats" onChange={setQuery} /> : null}

      {restorable.length && !trimmed ? (
        <View layout={{ gap: space.s }}>
          <Card>
            <Row
              icon={<Icon name="trash" size={17} color={palette.secondary} />}
              title={restorable.length === 1 ? `Deleted “${restorable[0]!.title || 'New chat'}”` : `Deleted ${restorable.length} chats`}
              detail={`Undo for ${Math.max(1, Math.ceil((Math.min(...restorable.map((chat) => Date.parse(chat.purgeAt))) + deleted.skew - now) / 1000))} s`}
              right={<Button title="Undo" small disabled={undoing} onPress={() => void undo()} />}
              last
            />
          </Card>
          {undoError ? <Callout symbol="exclamationmark.triangle.fill" text={undoError} color={palette.warn} /> : null}
        </View>
      ) : null}

      {trimmed ? (
        <SearchResults search={search} onOpen={open} />
      ) : load.kind === 'loading' ? (
        <Card>
          <Row title="Loading your chats…" last />
        </Card>
      ) : load.kind === 'failed' ? (
        <View layout={{ gap: space.m }}>
          <Callout symbol="wifi.exclamationmark" text={load.message} color={palette.warn} />
          <Button title="Try Again" symbol="arrow.clockwise" onPress={() => void refresh()} />
        </View>
      ) : count === 0 ? (
        <Card padded>
          <Empty symbol="bubble.left.and.text.bubble.right" title="No chats yet" text="Say something on the Stage and it lands here." />
        </Card>
      ) : load.kind === 'ready' ? (
        <Card>
          {load.threads.map((thread, index) => {
            const agent = agentFor(thread.active_agent_id)
            const when = relativeTime(thread.last_active_at ?? thread.updated_at)
            const here = thread.id === currentThread
            return (
              <Row
                key={thread.id}
                icon={<Emblem agent={agent} size={36} />}
                title={thread.title || 'New chat'}
                detail={`${thread.roundtable ? 'Roundtable' : agent.displayName} · ${when}`}
                right={here ? <Badge text="Talking here" color={hex(palette.dark ? agent.glow : agent.accent)} /> : undefined}
                chevron
                onPress={() => open(thread)}
                onLongPress={() => navigation.push('ChatEdit', { threadId: thread.id, title: thread.title })}
                last={index === count - 1}
              />
            )
          })}
        </Card>
      ) : null}
      {load.kind === 'ready' && count > 0 && !trimmed ? (
        <View layout={{ gap: space.s, alignItems: 'center' }}>
          <Button title="Delete Old Chats" symbol="clock.arrow.circlepath" small onPress={() => navigation.push('ChatsCleanup')} />
          <Footnote>Hold a chat to rename or delete it.</Footnote>
        </View>
      ) : null}
    </Page>
  )
}

function SearchResults({ search, onOpen }: { search: Search; onOpen: (thread: { id: string; title: string }, messageId?: string) => void }) {
  const palette = usePalette()
  if (search.kind === 'idle' || search.kind === 'searching') {
    return (
      <Card>
        <Row title="Searching…" last />
      </Card>
    )
  }
  if (search.kind === 'failed') return <Callout symbol="exclamationmark.triangle.fill" text={search.message} color={palette.warn} />
  if (!search.results.length) {
    return (
      <Card padded>
        <Empty symbol="magnifyingglass" title={`Nothing for “${search.query}”`} text="Search looks through chat titles and everything said in them." />
      </Card>
    )
  }
  return (
    <View layout={{ gap: space.s }}>
      <Text fontSize={13} fontWeight="semibold" color={palette.secondary} numberOfLines={1} iosRenderer="core-text" layout={{ paddingHorizontal: space.xs }}>
        {search.results.length === 1 ? '1 chat' : `${search.results.length} chats`}
      </Text>
      <Card>
        {search.results.map((result, index) => {
          const agent = agentFor(result.thread.active_agent_id)
          const message = result.message
          const who = message ? (message.role === 'user' ? 'You' : agentFor(message.agentId).displayName) : null
          const more = result.hits > 1 ? ` · ${result.hits} matches` : ''
          return (
            <Row
              key={result.thread.id}
              icon={<Emblem agent={agent} size={36} />}
              title={result.thread.title || 'New chat'}
              detail={message ? `${who}: ${message.snippet}` : `Title matches · ${relativeTime(result.thread.last_active_at)}`}
              value={message ? `${relativeTime(message.createdAt)}${more}` : undefined}
              chevron
              onPress={() => onOpen(result.thread, message?.id)}
              last={index === search.results.length - 1}
            />
          )
        })}
      </Card>
    </View>
  )
}

function Badge({ text, color }: { text: string; color: number }) {
  const palette = usePalette()
  return (
    <View layout={{ paddingHorizontal: 8, height: 22, flexDirection: 'row', alignItems: 'center', gap: 5 }} style={{ background: withAlpha(color, 0.18), cornerRadius: 11 }}>
      <Dot color={color} size={6} />
      <Text fontSize={12} fontWeight="semibold" color={palette.label} numberOfLines={1} iosRenderer="core-text">
        {text}
      </Text>
    </View>
  )
}
