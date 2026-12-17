import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ContextMenu, VoiceWave, type ContextMenuItem } from 'app-talk'
import { LiquidGlassView } from 'nitro-ui-glass'
import { useNavigation, type StackNavigationProp } from 'nitro-ui-navigation'
import { createListDataSource, Image, Keyboard, List, Text, TextInput, useKeyboardInset, useSafeAreaInsets, View, type ListRenderers, type TextInputRef } from 'nitro-ui-renderer'
import type { RootRoutes } from '../App'
import { Button, Callout, Face, GlassBacking, Icon, sfSymbol, useTap } from '../components/ui'
import { chatTheme, moodBubble, moodInfo, type ChatTheme } from '../companions'
import { HubError, hubJson } from '../hub'
import { loadMemories, loadNotes, loadReminders, memories as memoryApi, messageOf, notes as noteApi, reminders as reminderApi } from '../library'
import { canCopy, canReadAloud, copyText, haptic, hasNativeControls, readAloud } from '../native'
import { agentFor, getState, sendTyped, setThread, startTalking, stopTalking, useApp } from '../state'
import { useHubVersion } from '../sync'
import { talk } from '../talk'
import { hex, night, space } from '../theme'
import { bodyFor, font, isJapanese } from '../typeScale'
import { buildTimeline, clockTime, savedLabel, type ChatEvent, type Message, type TimelineItem } from './chatTimeline'

/**
 * One chat, in her theme: her colours behind it, her bubbles, her mood under her name, and cards
 * where she saved something (a reminder, a memory, a note) with Undo. Hold a message for Copy,
 * Read aloud, Save to memory and Save to notes. It opens at the newest message (or at the one a
 * search found) and follows new ones while you're at the bottom. Typing or talking here makes it
 * the chat the Stage and the Action button use.
 */

type ThreadDetail = { thread: { id: string; title: string; active_agent_id: string | null }; messages: Message[]; glosses?: Record<string, string> }

type Rows = {
  message: { message: Message; gloss: string | null; found: boolean; theme: ChatTheme; actions: Actions }
  mood: { mood: string; theme: ChatTheme }
  event: { event: ChatEvent; theme: ChatTheme; actions: Actions }
}

type Actions = {
  menu: (message: Message, id: string) => void
  undo: (event: ChatEvent) => void
}

type Load = { kind: 'loading' } | { kind: 'ready'; detail: ThreadDetail } | { kind: 'failed'; message: string; gone: boolean }

/** The newest this many messages are shown; older ones stay on the Mac. */
const SHOWN = 300
/** Within this many points of the bottom counts as "at the bottom". */
const NEAR_BOTTOM = 80
/** How long the list takes to settle after it's pinned to its end or gets shorter. */
const SETTLE_MS = 1500
/** Back, her face with her name and mood under it, and More. */
const HEADER = 92
const COMPOSER = 52
/** How far her sky fades past the header and the composer. */
const FADE = 22

function createRows() {
  return createListDataSource<Rows>({
    isContentEqualByType: {
      message: (a, b) =>
        a.data.message.content === b.data.message.content &&
        a.data.gloss === b.data.gloss &&
        a.data.found === b.data.found &&
        a.data.message.mood === b.data.message.mood &&
        a.data.theme === b.data.theme,
      mood: (a, b) => a.data.mood === b.data.mood && a.data.theme === b.data.theme,
      event: (a, b) => a.data.event.label === b.data.event.label && a.data.event.title === b.data.event.title && a.data.event.text === b.data.event.text && a.data.event.undone === b.data.event.undone && a.data.theme === b.data.theme,
    },
  })
}

/** Glosses asked for once per message while the app runs. */
const glossAsked = new Set<string>()

export function ChatScreen({ route }: { route: { params: RootRoutes['Chat'] } }) {
  const { threadId, messageId } = route.params
  const insets = useSafeAreaInsets()
  const keyboard = useKeyboardInset()
  const navigation = useNavigation<StackNavigationProp<RootRoutes>>()
  const turns = useApp((s) => s.turns)
  const live = useHubVersion(['threads'], (event) => {
    const data = event.data as { changed?: string[]; removed?: string[] } | null
    return Boolean(data?.changed?.includes(threadId) || data?.removed?.includes(threadId))
  })
  const savedChanged = useHubVersion(['memory', 'memories', 'reminders', 'notes'])
  const [load, setLoad] = useState<Load>({ kind: 'loading' })
  const [events, setEvents] = useState<ChatEvent[]>([])
  const [glosses, setGlosses] = useState<Record<string, string>>({})
  const [source] = useState(createRows)
  const [anchor, setAnchor] = useState<{ type: keyof Rows; key: string; alignment: number } | undefined>(undefined)
  const [unseen, setUnseen] = useState(false)
  const [problem, setProblem] = useState('')

  /**
   * Where the list is, and its bottom, learned from scrolling (the list doesn't report its height):
   * the furthest offset seen, except for a moment after the list is pinned to its end or gets
   * shorter (an Undo), when it overshoots and settles; then the bottom is wherever it settles.
   */
  const scroll = useRef({ y: 0, bottom: 0, known: false, settleUntil: 0 })
  const lastKey = useRef<{ type: keyof Rows; key: string } | null>(null)
  const rowCount = useRef(0)
  const settle = () => {
    scroll.current.settleUntil = Date.now() + SETTLE_MS
  }
  const title = useRef(route.params.title)

  const atBottom = () => scroll.current.known && scroll.current.y >= scroll.current.bottom - NEAR_BOTTOM

  /** Pin the newest row to the bottom. Alternating 1 and 0.9999 re-pins the same row after a drag. */
  const toBottom = useCallback(() => {
    if (!lastKey.current) return
    const { type, key } = lastKey.current
    scroll.current.known = true
    settle()
    setAnchor((previous) => ({ type, key, alignment: previous?.key === key && previous.alignment === 1 ? 0.9999 : 1 }))
    setUnseen(false)
  }, [])

  const refresh = useCallback(async () => {
    try {
      const detail = await hubJson<ThreadDetail>(`/api/threads/${threadId}`)
      if (detail.thread.title && detail.thread.title !== title.current) title.current = detail.thread.title
      setGlosses((current) => ({ ...detail.glosses, ...current }))
      setLoad({ kind: 'ready', detail })
    } catch (error) {
      const gone = error instanceof HubError && error.status === 404
      setLoad((previous) =>
        previous.kind === 'ready' && !gone ? previous : { kind: 'failed', gone, message: gone ? 'This chat was deleted.' : error instanceof HubError ? error.message : 'Couldn’t open this chat. Check your Mac is reachable.' },
      )
    }
  }, [threadId])

  useEffect(() => {
    void refresh()
  }, [refresh, turns, live])

  /** What she saved from this chat: memories, reminders and notes, placed where they happened. */
  const refreshEvents = useCallback(async () => {
    try {
      const [memories, reminders, notes] = await Promise.all([loadMemories(), loadReminders(), loadNotes()])
      const next: ChatEvent[] = []
      for (const memory of memories) {
        if (memory.thread_id !== threadId || memory.status === 'archived') continue
        next.push({ key: `memory-${memory.id}`, kind: 'memory', id: memory.id, label: savedLabel('Memory', memory.created_at), title: memory.status === 'proposed' ? 'Wants to keep this' : 'Saved to memory', text: memory.content, at: memory.created_at, agentId: memory.agent_id, messageId: memory.message_id ?? null })
      }
      for (const reminder of [...reminders.pending, ...reminders.recent]) {
        const at = reminder.createdAt
        if (reminder.threadId !== threadId || !at) continue
        const time = clockTime(reminder.dueAt) || reminder.dueLocal
        next.push({ key: `reminder-${reminder.id}`, kind: 'reminder', id: reminder.id, label: `Reminder for ${time}`, title: reminder.text, text: '', at, agentId: reminder.agentId, messageId: reminder.messageId ?? null })
      }
      for (const note of notes.notes) {
        if (note.threadId !== threadId) continue
        next.push({ key: `note-${note.id}`, kind: 'note', id: note.id, label: savedLabel('Notes', note.createdAt), title: 'Saved to notes', text: note.text.split('\n')[0] ?? note.text, at: note.createdAt, agentId: note.agentId })
      }
      setEvents(next)
    } catch {
      // The chat still reads without its cards.
    }
  }, [threadId])

  useEffect(() => {
    void refreshEvents()
  }, [refreshEvents, savedChanged, turns])

  const detail = load.kind === 'ready' ? load.detail : null
  const agentId = detail?.thread.active_agent_id ?? null
  const agent = agentFor(agentId)
  const theme = chatTheme(agent.id)

  // English under her newest Japanese lines, asked for once each.
  useEffect(() => {
    if (!detail) return
    const wanting = detail.messages
      .filter((message) => message.role === 'assistant' && !glosses[message.id] && !glossAsked.has(message.id) && isJapanese(message.content))
      .slice(-3)
    for (const message of wanting) {
      glossAsked.add(message.id)
      hubJson<{ gloss?: string | null }>(`/api/messages/${message.id}/gloss`, { method: 'POST', body: {} })
        .then((body) => {
          if (body.gloss) setGlosses((current) => ({ ...current, [message.id]: body.gloss! }))
        })
        .catch(() => glossAsked.delete(message.id))
    }
  }, [detail, glosses])

  const save = useCallback(
    async (message: Message, where: 'memory' | 'notes') => {
      setProblem('')
      try {
        if (where === 'memory') {
          await hubJson('/api/memories', { method: 'POST', body: { content: message.content, kind: 'fact', agentId: message.agent_id ?? undefined, threadId, messageId: message.id } })
        } else {
          // With the chat and who said it, so the card lands here and the note says whose it is.
          await hubJson('/api/notes', { method: 'POST', body: { text: message.content, agentId: message.agent_id ?? undefined, threadId } })
        }
        haptic('success')
        void refreshEvents()
      } catch (error) {
        setProblem(messageOf(error, where === 'memory' ? 'Couldn’t save that to memory. Check your Mac is reachable.' : 'Couldn’t save that to notes. Check your Mac is reachable.'))
      }
    },
    [threadId, refreshEvents],
  )

  const latest = useRef({ save, refreshEvents })
  latest.current = { save, refreshEvents }
  const actions = useMemo<Actions>(
    () => ({
      menu: (message, id) => {
        if (id === 'copy') {
          copyText(message.content)
          haptic('success')
        } else if (id === 'read') readAloud(threadId, message.id)
        else if (id === 'memory') void latest.current.save(message, 'memory')
        else if (id === 'notes') void latest.current.save(message, 'notes')
      },
      undo: (event) => {
        const run = async () => {
          try {
            if (event.kind === 'memory') await memoryApi.forget(event.id)
            else if (event.kind === 'reminder') await reminderApi.remove(event.id)
            else await noteApi.remove(event.id)
            haptic('success')
            setEvents((current) => current.filter((one) => one.key !== event.key))
            void latest.current.refreshEvents()
          } catch (error) {
            setProblem(messageOf(error, 'Couldn’t undo that. Check your Mac is reachable.'))
          }
        }
        void run()
      },
    }),
    [threadId],
  )

  // The rows: messages, her mood when it turns, and the cards, in time order.
  useEffect(() => {
    if (!detail) return
    const messages = detail.messages.slice(-SHOWN)
    const timeline = buildTimeline(messages, events)
    const items = timeline.map((item: TimelineItem) => {
      if (item.kind === 'message') return { type: 'message' as const, key: item.message.id, data: { message: item.message, gloss: glosses[item.message.id] ?? null, found: item.message.id === messageId, theme, actions } }
      if (item.kind === 'mood') return { type: 'mood' as const, key: item.key, data: { mood: item.mood, theme } }
      return { type: 'event' as const, key: item.event.key, data: { event: item.event, theme, actions } }
    })
    source.replaceData(items, lastKey.current !== null)
    const last = items[items.length - 1]
    const newest = last ? { type: last.type, key: last.key } : null
    const first = lastKey.current === null && newest !== null
    const grew = newest !== null && newest.key !== lastKey.current?.key
    const wasAtBottom = atBottom()
    // Rows went (an Undo) while you were at the end: the list is shorter, so its bottom is learned
    // again where it settles; otherwise the next card or message would wait behind "New messages".
    if (items.length < rowCount.current && wasAtBottom) settle()
    rowCount.current = items.length
    lastKey.current = newest
    if (first) {
      // Opens at the latest, or at what the search found, a little above the middle.
      const found = messageId && messages.some((message) => message.id === messageId)
      scroll.current.known = !found
      if (!found) settle()
      setAnchor(found ? { type: 'message', key: messageId, alignment: 0.35 } : { ...newest, alignment: 1 })
    } else if (grew && newest) {
      if (wasAtBottom) {
        settle()
        setAnchor({ ...newest, alignment: 1 })
      } else setUnseen(true)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail, events, glosses, theme, actions, source, messageId])

  // Her mood now: her newest reply's.
  const mood = useMemo(() => {
    const last = detail ? [...detail.messages].reverse().find((message) => message.role === 'assistant' && message.mood) : undefined
    return last?.mood ?? null
  }, [detail])

  const top = insets.top + HEADER
  const bottom = Math.max(insets.bottom, keyboard) + COMPOSER + space.l
  // Where the composer's top edge sits. Below it the sky only softens what passes under the
  // composer's glass (iOS's scroll edge), so the glass has something to bend; the header keeps a
  // solid band, since her name and mood aren't on glass.
  const dock = Math.max(insets.bottom, keyboard) + space.s + COMPOSER

  return (
    <View layout={{ flex: 1 }} style={{ background: { type: 'linear-gradient', colors: theme.sky.map((color) => hex(color)), start: { x: 0.5, y: 0 }, end: { x: 0.5, y: 1 } } }}>
      <List
        dataSource={source}
        renderers={renderers}
        anchorItem={anchor}
        estimatedItemSize={64}
        contentPadding={{ top: top + space.s, bottom: bottom + space.s, left: 14, right: 14 }}
        onScroll={(event) => {
          const y = event.contentOffset.y
          scroll.current.y = y
          if (Date.now() < scroll.current.settleUntil || y > scroll.current.bottom) scroll.current.bottom = y
          if (unseen && atBottom()) setUnseen(false)
        }}
        layout={{ flex: 1 }}
      />

      {load.kind !== 'ready' || load.detail.messages.length === 0 ? (
        <View layout={{ position: 'absolute', left: 16, right: 16, top: top + space.l }}>
          {load.kind === 'loading' ? (
            <Text {...font.subtitle} color={night.moonDim} textAlign="center" iosRenderer="label">
              Loading…
            </Text>
          ) : load.kind === 'failed' ? (
            <View layout={{ gap: space.m }}>
              <Callout symbol={load.gone ? 'trash' : 'wifi.exclamationmark'} text={load.message} color={load.gone ? night.moonDim : 0xffb340ff} />
              {load.gone ? null : <Button title="Try Again" onPress={() => void refresh()} />}
            </View>
          ) : (
            <Text {...font.subtitle} color={night.moonDim} textAlign="center" iosRenderer="label">
              {`Nothing here yet. Say hello to ${agent.displayName}.`}
            </Text>
          )}
        </View>
      ) : null}

      {/* Her sky fades in under the header (solid) and the composer (soft), so words stay clear of both. */}
      <View
        isUserInteractionEnabled={false}
        layout={{ position: 'absolute', left: 0, right: 0, top: 0, height: top + FADE }}
        style={{ background: { type: 'linear-gradient', colors: [hex(theme.sky[0]), hex(theme.sky[0]), hex(theme.sky[0], 0)], locations: [0, top / (top + FADE), 1], start: { x: 0.5, y: 0 }, end: { x: 0.5, y: 1 } } }}
      />
      <View
        isUserInteractionEnabled={false}
        layout={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: dock + FADE }}
        style={{ background: { type: 'linear-gradient', colors: [hex(theme.sky[2], 0), hex(theme.sky[2], 0.6), hex(theme.sky[2], 0.92)], locations: [0, FADE / (dock + FADE), 1], start: { x: 0.5, y: 0 }, end: { x: 0.5, y: 1 } } }}
      />
      <ChatHeader
        top={insets.top}
        name={detail?.thread.active_agent_id ? agent.displayName : title.current}
        agentId={agent.id}
        mood={mood}
        onBack={() => navigation.goBack()}
        onMore={load.kind === 'failed' && load.gone ? undefined : () => navigation.push('ChatEdit', { threadId, title: detail?.thread.title ?? title.current })}
      />

      <View layout={{ position: 'absolute', left: 14, right: 14, bottom: Math.max(insets.bottom, keyboard) + space.s, gap: space.s }}>
        {problem ? <Callout symbol="exclamationmark.triangle.fill" text={problem} color={0xffb340ff} /> : null}
        {unseen ? (
          <View layout={{ alignItems: 'center' }}>
            <NewMessages onPress={toBottom} />
          </View>
        ) : null}
        {load.kind === 'failed' && load.gone ? null : <Composer threadId={threadId} agentId={agentId} name={agent.displayName} theme={theme} />}
      </View>
    </View>
  )
}

/** Back at the left, More (rename or delete) at the right; in the middle her face, her name, and her mood now in its colour. */
function ChatHeader({ top, name, agentId, mood, onBack, onMore }: { top: number; name: string; agentId: string; mood: string | null; onBack: () => void; onMore?: () => void }) {
  const agent = agentFor(agentId)
  const info = moodInfo(mood)
  return (
    <View layout={{ position: 'absolute', left: 14, right: 14, top, height: HEADER, flexDirection: 'row', alignItems: 'flex-start', paddingTop: 2, gap: space.s }}>
      <Button title="Back" symbol="chevron.left" iconOnly glass onPress={onBack} />
      <View layout={{ flex: 1, alignItems: 'center', gap: 0 }}>
        <View layout={{ marginBottom: 4 }}>
          <Face agent={agent} size={44} />
        </View>
        <Text {...font.navTitle} color={night.moon} numberOfLines={1} textAlign="center" iosRenderer="core-text">
          {name}
        </Text>
        {mood ? (
          <Text {...font.captionStrong} color={hex(info.caption)} numberOfLines={1} textAlign="center" iosRenderer="core-text">
            {info.en}
          </Text>
        ) : null}
      </View>
      {/* Keeps her centred when there's no More. */}
      {onMore ? <Button title="Rename or delete" symbol="ellipsis" iconOnly glass onPress={onMore} /> : <View layout={{ width: 44, height: 44 }} />}
    </View>
  )
}

/**
 * Type to her, or tap the mic to talk here. While you talk the field becomes your voice; the button
 * stops it. Sending makes this the chat the Stage uses.
 */
function Composer({ threadId, agentId, name, theme }: { threadId: string; agentId: string | null; name: string; theme: ChatTheme }) {
  const input = useRef<TextInputRef>(null)
  const [text, setText] = useState('')
  const here = useApp((s) => s.threadId === threadId)
  const phase = useApp((s) => s.voice.phase)
  const conversing = useApp((s) => s.voice.conversing)
  const listening = here && phase === 'listening'
  const busy = here && (phase !== 'idle' || conversing)
  const typed = text.trim().length > 0

  const press = async () => {
    if (typed) {
      if (getState().threadId !== threadId) setThread(threadId, agentId)
      sendTyped(text)
      input.current?.setText('')
      setText('')
      return
    }
    if (listening) return talk.finishListening()
    if (busy) return stopTalking()
    void Keyboard.dismiss()
    if (getState().threadId !== threadId) setThread(threadId, agentId)
    if (talk.micPermission() === 'undetermined' && !(await talk.requestMic())) return
    startTalking(true)
  }
  const tap = useTap(() => void press())
  const icon = sfSymbol(typed ? 'arrow.up' : listening || busy ? 'stop.fill' : 'mic.fill')

  return (
    <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 10, height: COMPOSER }}>
      {/* The field floats on glass over her sky, as iOS's message bar does; the button stays her colour. */}
      <View layout={{ flex: 1, height: 46, paddingHorizontal: 18, justifyContent: 'center' }}>
        <GlassBacking radius={23} scheme="dark" />
        <View isUserInteractionEnabled={!listening} style={{ opacity: listening ? 0 : 1 }}>
          <TextInput ref={input} placeholder={`Message ${name}`} onTextChanged={(change) => setText(change.text)} layout={{ height: 44 }} />
        </View>
        {listening ? <VoiceWave color={theme.accent} layout={{ position: 'absolute', left: 18, right: 18, top: 8, bottom: 8 }} /> : null}
      </View>
      <View gestureRecognizers={tap} layout={{ width: 48, height: 48, justifyContent: 'center', alignItems: 'center' }} style={{ background: hex(theme.accent), cornerRadius: 24 }}>
        {icon ? <Image image={icon} resizeMode="contain" layout={{ width: 18, height: 18 }} style={{ tintColor: hex(theme.accentInk) }} /> : null}
        <Text fontSize={1} color={0x00000000} numberOfLines={1} iosRenderer="label" layout={{ position: 'absolute', left: 0, top: 0, width: 1, height: 1 }}>
          {typed ? 'Send' : listening || busy ? 'Stop' : `Talk to ${name}`}
        </Text>
      </View>
    </View>
  )
}

function NewMessages({ onPress }: { onPress: () => void }) {
  const tap = useTap(onPress)
  return (
    <LiquidGlassView interactive colorScheme="dark" gestureRecognizers={tap} style={{ cornerRadius: 17 }} layout={{ height: 34, paddingHorizontal: 14, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
      <Icon name="arrow.down" size={13} color={night.moon} />
      <Text {...font.button} color={night.moon} numberOfLines={1} iosRenderer="core-text">
        New messages
      </Text>
    </LiquidGlassView>
  )
}

const renderers: ListRenderers<Rows> = {
  message: ({ item }) => <Bubble message={item.data.message} gloss={item.data.gloss} found={item.data.found} theme={item.data.theme} actions={item.data.actions} />,
  mood: ({ item }) => <MoodCaption mood={item.data.mood} />,
  event: ({ item }) => <EventCard event={item.data.event} theme={item.data.theme} actions={item.data.actions} />,
}

const HER_MENU: ContextMenuItem[] = [
  ...(canCopy ? [{ id: 'copy', title: 'Copy', systemImage: 'doc.on.doc' }] : []),
  ...(canReadAloud ? [{ id: 'read', title: 'Read aloud', systemImage: 'speaker.wave.2' }] : []),
  { id: 'memory', title: 'Save to memory', systemImage: 'brain.head.profile' },
  { id: 'notes', title: 'Save to notes', systemImage: 'note.text.badge.plus' },
]
const MY_MENU: ContextMenuItem[] = HER_MENU.filter((item) => item.id !== 'read')

const Bubble = memo(function Bubble({ message, gloss, found, theme, actions }: { message: Message; gloss: string | null; found: boolean; theme: ChatTheme; actions: Actions }) {
  const mine = message.role === 'user'
  const ring = found ? { borderWidth: 2 } : null
  const onSelect = useCallback((id: string) => actions.menu(message, id), [actions, message])
  const bubble = mine ? (
    <View layout={{ paddingHorizontal: 15, paddingVertical: 10, ...ring }} style={{ background: 0xffffff29, cornerRadius: 21, cornerCurve: 'continuous', borderColor: 0xffc163ff }}>
      <Text {...bodyFor(message.content)} color={0xffffffff} iosRenderer="label">
        {message.content}
      </Text>
    </View>
  ) : (
    <View layout={{ paddingHorizontal: 15, paddingVertical: 10, gap: 3, ...ring }} style={{ background: hex(moodBubble(theme, message.mood)), cornerRadius: 21, cornerCurve: 'continuous', borderColor: 0xffc163ff }}>
      <Text {...bodyFor(message.content)} color={hex(theme.ink)} iosRenderer="label">
        {message.content}
      </Text>
      {gloss ? (
        <Text {...font.gloss} color={hex(theme.glossInk)} iosRenderer="label">
          {gloss}
        </Text>
      ) : null}
    </View>
  )
  return (
    // Fixed margins, not a percentage width: a list cell measures its text against them.
    <View layout={{ alignItems: mine ? 'flex-end' : 'flex-start', paddingVertical: 3, ...(mine ? { paddingLeft: 64 } : { paddingRight: 48 }) }}>
      {hasNativeControls ? (
        <ContextMenu items={mine ? MY_MENU : HER_MENU} onSelect={onSelect} previewCornerRadius={21}>
          {bubble}
        </ContextMenu>
      ) : (
        bubble
      )}
    </View>
  )
})

function MoodCaption({ mood }: { mood: string }) {
  const info = moodInfo(mood)
  return (
    <View layout={{ alignItems: 'center', paddingTop: 6, paddingBottom: 2 }}>
      <Text {...font.caption} fontWeight="semibold" color={hex(info.caption)} numberOfLines={1} iosRenderer="core-text">
        {info.en}
      </Text>
    </View>
  )
}

const EVENT_SYMBOL: Record<ChatEvent['kind'], string> = { memory: 'brain.head.profile', reminder: 'bell.fill', note: 'bookmark.fill' }

/**
 * What she saved, on a dark card that stands apart from the bubbles: a round node with its symbol
 * in her colour, a tiny line saying what and when, the thing itself, and Undo. Content, so no glass.
 */
const EventCard = memo(function EventCard({ event, theme, actions }: { event: ChatEvent; theme: ChatTheme; actions: Actions }) {
  const accent = hex(theme.accent)
  const undo = useTap(() => actions.undo(event))
  return (
    <View layout={{ paddingVertical: 3 }}>
      <View
        layout={{ flexDirection: 'row', alignItems: 'center', gap: space.m, paddingLeft: 10, paddingRight: 12, paddingVertical: 10, borderWidth: 0.5 }}
        style={{ background: 0x0e0a1085, borderColor: 0xffffff1f, cornerRadius: 20, cornerCurve: 'continuous' }}
      >
        <View layout={{ width: 36, height: 36, justifyContent: 'center', alignItems: 'center' }} style={{ background: hex(theme.accent, 0.24), cornerRadius: 18 }}>
          <Icon name={EVENT_SYMBOL[event.kind]} size={17} color={accent} />
        </View>
        <View layout={{ flex: 1, gap: 0 }}>
          {event.label ? (
            <Text {...font.caption} color={0xffffff99} numberOfLines={1} iosRenderer="core-text">
              {event.label}
            </Text>
          ) : null}
          <Text {...font.cardTitle} color={0xffffffff} iosRenderer="label">
            {event.title}
          </Text>
          {event.text ? (
            <Text {...font.subtitle} color={0xffffffc7} iosRenderer="label">
              {event.text}
            </Text>
          ) : null}
        </View>
        <View gestureRecognizers={undo} layout={{ height: 32, paddingHorizontal: 14, justifyContent: 'center' }} style={{ background: 0xffffff24, cornerRadius: 16 }}>
          <Text {...font.button} color={0xffffffff} numberOfLines={1} iosRenderer="core-text">
            Undo
          </Text>
        </View>
      </View>
    </View>
  )
})
