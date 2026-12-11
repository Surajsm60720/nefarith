import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigation, type StackNavigationProp } from 'nitro-ui-navigation'
import { Keyboard, Text, View } from 'nitro-ui-renderer'
import type { RootRoutes } from '../App'
import { Empty, SearchField } from '../components/library-ui'
import { Button, Callout, Card, controlTint, Dot, Emblem, Header, Icon, Page, relativeTime, Row, useOnStage, usePalette } from '../components/ui'
import { HubError, hubJson } from '../hub'
import { agentFor, newThread, useApp } from '../state'
import { LockedMark } from '../components/Locked'
import { useLocked } from '../lock'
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
  /** The lock is on and it has private things in it: listed as "Locked chat", opening it needs an unlock. */
  locked?: boolean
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
  const locked = useLocked()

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

  const open = (thread: { id: string; title: string; locked?: boolean }, messageId?: string) => {
    void Keyboard.dismiss()
    if (thread.locked) return navigation.push('Unlock', { mode: 'unlock', note: 'Unlock to open this chat.' })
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
      {/* Search reads what was said: not while the lock is on. */}
      {load.kind === 'ready' && count > 0 && !locked ? <SearchField placeholder="Search chats" onChange={setQuery} /> : null}

      {trimmed && !locked ? (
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
                icon={thread.locked ? <LockedEmblem /> : <Emblem agent={agent} size={36} />}
                title={thread.locked ? 'Locked chat' : thread.title || 'New chat'}
                detail={thread.locked ? when || undefined : `${thread.roundtable ? 'Roundtable' : agent.displayName} · ${when}`}
                right={here ? <Badge text="Talking here" color={hex(palette.dark ? agent.glow : agent.accent)} /> : thread.locked ? <LockedMark /> : undefined}
                chevron
                onPress={() => open(thread)}
                last={index === count - 1}
              />
            )
          })}
        </Card>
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

/** A locked chat's sign in place of whoever it was with. */
function LockedEmblem() {
  const palette = usePalette()
  return (
    <View layout={{ width: 36, height: 36, justifyContent: 'center', alignItems: 'center' }} style={{ cornerRadius: 18, background: withAlpha(palette.secondary, 0.18) }}>
      <Icon name="lock.fill" size={15} color={palette.secondary} />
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
