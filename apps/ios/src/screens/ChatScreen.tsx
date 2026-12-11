import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigation, type StackNavigationProp } from 'nitro-ui-navigation'
import { LiquidGlassView } from 'nitro-ui-glass'
import { createListDataSource, List, Text, useSafeAreaInsets, View, type ListRenderers } from 'nitro-ui-renderer'
import type { RootRoutes } from '../App'
import { LockedCard } from '../components/Locked'
import { Backdrop, Button, Callout, controlTint, Dot, Emblem, Icon, usePalette, useTap } from '../components/ui'
import { HubError, hubJson } from '../hub'
import { agentFor, setThread, useApp } from '../state'
import { useHubVersion } from '../sync'
import { hex, radius, space } from '../theme'

/**
 * One chat, read on the phone. It opens at the newest message (or at the one a search found)
 * and follows new ones while you're at the bottom, like the Mac. Changes made elsewhere arrive
 * over the hub's live channel. "Talk here" makes it the chat the Stage and the Action button use.
 */

type Message = {
  id: string
  role: 'user' | 'assistant'
  content: string
  agent_id: string | null
  source: string | null
  created_at: string
}

type ThreadDetail = { thread: { id: string; title: string; active_agent_id: string | null }; messages: Message[] }

type Rows = { message: { message: Message; showName: boolean; found: boolean } }

type Load = { kind: 'loading' } | { kind: 'ready'; detail: ThreadDetail } | { kind: 'failed'; message: string; gone: boolean; locked?: boolean }

/** The newest this many messages are shown; older ones stay on the Mac. */
const SHOWN = 300
/** Within this many points of the bottom counts as "at the bottom". */
const NEAR_BOTTOM = 80

function createMessages() {
  return createListDataSource<Rows>({
    isContentEqualByType: {
      message: (before, after) =>
        before.data.message.content === after.data.message.content &&
        before.data.showName === after.data.showName &&
        before.data.found === after.data.found &&
        before.data.message.agent_id === after.data.message.agent_id,
    },
  })
}

export function ChatScreen({ route }: { route: { params: RootRoutes['Chat'] } }) {
  const { threadId, messageId } = route.params
  const palette = usePalette()
  const insets = useSafeAreaInsets()
  const navigation = useNavigation<StackNavigationProp<RootRoutes>>()
  const current = useApp((s) => s.threadId === threadId)
  const turns = useApp((s) => s.turns)
  const live = useHubVersion(['threads'], (event) => {
    const data = event.data as { changed?: string[]; removed?: string[] } | null
    return Boolean(data?.changed?.includes(threadId) || data?.removed?.includes(threadId))
  })
  const [load, setLoad] = useState<Load>({ kind: 'loading' })
  const [source] = useState(createMessages)
  const [anchor, setAnchor] = useState<{ key: string; alignment: number } | undefined>(undefined)
  const [unseen, setUnseen] = useState(false)

  /**
   * Where the view is: the furthest offset seen is the bottom (content only grows here), once it
   * has been there: a chat opened at a search hit doesn't know where its bottom is yet.
   */
  const scroll = useRef({ y: 0, bottom: 0, known: false })
  const lastKey = useRef<string | null>(null)
  const title = useRef(route.params.title)

  const atBottom = () => scroll.current.known && scroll.current.y >= scroll.current.bottom - NEAR_BOTTOM

  /** Pin the newest message to the bottom. Alternating 1 and 0.9999 re-pins the same row after a drag. */
  const toBottom = useCallback(() => {
    if (!lastKey.current) return
    const key = lastKey.current
    scroll.current.known = true
    setAnchor((previous) => ({ key, alignment: previous?.key === key && previous.alignment === 1 ? 0.9999 : 1 }))
    setUnseen(false)
  }, [])

  const refresh = useCallback(async () => {
    try {
      const detail = await hubJson<ThreadDetail>(`/api/threads/${threadId}`)
      const messages = detail.messages.slice(-SHOWN)
      source.replaceData(
        messages.map((message, index) => ({
          type: 'message' as const,
          key: message.id,
          data: { message, showName: message.role === 'assistant' && messages[index - 1]?.agent_id !== message.agent_id, found: message.id === messageId },
        })),
        lastKey.current !== null,
      )
      const newest = messages[messages.length - 1]?.id ?? null
      const first = lastKey.current === null && newest !== null
      const grew = newest !== null && newest !== lastKey.current
      const wasAtBottom = atBottom()
      lastKey.current = newest
      if (first) {
        // Opens at the latest, or at what the search found, a little above the middle.
        const found = messageId && messages.some((message) => message.id === messageId)
        scroll.current.known = !found
        setAnchor(found ? { key: messageId, alignment: 0.35 } : { key: newest, alignment: 1 })
      } else if (grew) {
        if (wasAtBottom) setAnchor({ key: newest, alignment: 1 })
        else setUnseen(true)
      }
      if (detail.thread.title && detail.thread.title !== title.current) {
        title.current = detail.thread.title
        navigation.setOptions({ title: detail.thread.title })
      }
      setLoad({ kind: 'ready', detail })
    } catch (error) {
      // Locked: nothing of it stays on screen.
      if (error instanceof HubError && error.locked) {
        lastKey.current = null
        return setLoad({ kind: 'failed', gone: false, locked: true, message: error.message })
      }
      const gone = error instanceof HubError && error.status === 404
      setLoad((previous) =>
        previous.kind === 'ready' && !gone
          ? previous
          : { kind: 'failed', gone, message: gone ? 'This chat was deleted.' : error instanceof HubError ? error.message : 'Couldn’t open this chat.' },
      )
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threadId, messageId, source, navigation])

  useEffect(() => {
    void refresh()
  }, [refresh, turns, live])

  const agent = agentFor(load.kind === 'ready' ? load.detail.thread.active_agent_id : null)

  const talkHere = () => {
    const agentId = load.kind === 'ready' ? load.detail.thread.active_agent_id : null
    setThread(threadId, agentId)
    navigation.goBack()
  }

  const count = load.kind === 'ready' ? load.detail.messages.length : 0
  // The safe area of a pushed screen already reaches below its navigation bar.
  const top = insets.top + space.m

  return (
    <View layout={{ flex: 1 }}>
      <Backdrop glow={agent.glow} />
      <List
        dataSource={source}
        renderers={renderers}
        anchorItem={anchor ? { type: 'message', key: anchor.key, alignment: anchor.alignment } : undefined}
        estimatedItemSize={64}
        contentPadding={{ top, bottom: insets.bottom + 96, left: 16, right: 16 }}
        onScroll={(event) => {
          const y = event.contentOffset.y
          scroll.current.y = y
          if (y > scroll.current.bottom) scroll.current.bottom = y
          if (unseen && atBottom()) setUnseen(false)
        }}
        layout={{ flex: 1 }}
      />
      {load.kind !== 'ready' || count === 0 ? (
        <View layout={{ position: 'absolute', left: 16, right: 16, top: top + space.m }}>
          {load.kind === 'loading' ? (
            <Text fontSize={15} color={palette.secondary} textAlign="center" iosRenderer="label">
              Loading…
            </Text>
          ) : load.kind === 'failed' && load.locked ? (
            <LockedCard text="This chat has your private things in it. She can still talk with anyone here, in a new chat." />
          ) : load.kind === 'failed' ? (
            <View layout={{ gap: space.m }}>
              <Callout symbol={load.gone ? 'trash' : 'wifi.exclamationmark'} text={load.message} color={load.gone ? palette.secondary : palette.warn} />
              {load.gone ? null : <Button title="Try Again" symbol="arrow.clockwise" onPress={() => void refresh()} />}
            </View>
          ) : (
            <View layout={{ alignItems: 'center', gap: space.s, paddingVertical: space.xxl }}>
              <Icon name="bubble.left.and.text.bubble.right" size={40} color={palette.tertiary} />
              <Text fontSize={15} color={palette.secondary} textAlign="center" lineHeight={20} iosRenderer="label">
                Nothing here yet. Tap Talk Here, then say hello on the Stage.
              </Text>
            </View>
          )}
        </View>
      ) : null}
      {/* The action floats on glass over the messages, like iOS's bottom bars. */}
      <View layout={{ position: 'absolute', left: 16, right: 16, bottom: insets.bottom + space.s, gap: space.s, alignItems: 'center' }}>
        {unseen ? <NewMessages onPress={toBottom} /> : null}
        <View layout={{ alignSelf: 'stretch' }}>
          {load.kind === 'failed' && load.gone ? null : current ? (
            <LiquidGlassView
              colorScheme={palette.glass}
              style={{ cornerRadius: 26 }}
              layout={{ height: 52, flexDirection: 'row', gap: space.s, justifyContent: 'center', alignItems: 'center' }}
            >
              <Dot color={palette.good} />
              <Text fontSize={15} fontWeight="semibold" color={palette.label} numberOfLines={1} iosRenderer="core-text">
                You’re talking in this chat
              </Text>
            </LiquidGlassView>
          ) : (
            <Button title="Talk Here" symbol="waveform" prominent tint={controlTint(agent)} large onPress={talkHere} />
          )}
        </View>
      </View>
    </View>
  )
}

function NewMessages({ onPress }: { onPress: () => void }) {
  const palette = usePalette()
  const tap = useTap(onPress)
  return (
    <LiquidGlassView
      interactive
      colorScheme={palette.glass}
      gestureRecognizers={tap}
      style={{ cornerRadius: 17 }}
      layout={{ height: 34, paddingHorizontal: 14, flexDirection: 'row', alignItems: 'center', gap: 6 }}
    >
      <Icon name="arrow.down" size={13} color={palette.label} />
      <Text fontSize={15} fontWeight="semibold" color={palette.label} numberOfLines={1} iosRenderer="core-text">
        New messages
      </Text>
    </LiquidGlassView>
  )
}

const renderers: ListRenderers<Rows> = {
  message: ({ item }) => <Bubble message={item.data.message} showName={item.data.showName} found={item.data.found} />,
}

function Bubble({ message, showName, found }: { message: Message; showName: boolean; found: boolean }) {
  const palette = usePalette()
  const mine = message.role === 'user'
  const agent = agentFor(message.agent_id)
  const ring = found ? { borderWidth: 2 } : null
  const ringColor = found ? palette.warn : undefined
  if (mine) {
    return (
      // Fixed margins, not a percentage width: a list cell measures its text against them.
      <View layout={{ alignItems: 'flex-end', paddingVertical: space.xs + 2, paddingLeft: 56 }}>
        <View
          layout={{ paddingHorizontal: 14, paddingVertical: 9, ...ring }}
          style={{ background: palette.tint, cornerRadius: radius.panel, cornerCurve: 'continuous', borderColor: ringColor }}
        >
          <Text fontSize={16} lineHeight={21} color={0xffffffff} iosRenderer="label">
            {message.content}
          </Text>
        </View>
      </View>
    )
  }
  return (
    <View layout={{ flexDirection: 'row', alignItems: 'flex-start', gap: space.s, paddingVertical: space.xs + 2 }}>
      <View layout={{ width: 28 }}>{showName ? <Emblem agent={agent} size={28} /> : null}</View>
      <View layout={{ flex: 1, alignItems: 'flex-start', gap: 4 }}>
        {showName ? (
          <Text fontSize={12} fontWeight="semibold" color={hex(palette.dark ? agent.glow : agent.accent)} numberOfLines={1} iosRenderer="core-text" layout={{ paddingHorizontal: space.xs }}>
            {agent.displayName}
          </Text>
        ) : null}
        <View
          layout={{ marginRight: 16, paddingHorizontal: 14, paddingVertical: 9, borderWidth: found ? 2 : 0.5 }}
          style={{ background: palette.surface, borderColor: ringColor ?? palette.surfaceLine, cornerRadius: radius.panel, cornerCurve: 'continuous' }}
        >
          <Text fontSize={16} lineHeight={21} color={palette.label} iosRenderer="label">
            {message.content}
          </Text>
        </View>
      </View>
    </View>
  )
}
