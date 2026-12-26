import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ContextMenu, VoiceWave, type ContextMenuItem } from 'app-talk'
import { LiquidGlassView } from 'nitro-ui-glass'
import { useNavigation, type StackNavigationProp } from 'nitro-ui-navigation'
import { createListDataSource, Image, Keyboard, List, MaskedView, type ListItem, Text, TextInput, useKeyboardInset, useSafeAreaInsets, View, type ListRenderers, type TextInputRef } from 'nitro-ui-renderer'
import type { RootRoutes } from '../App'
import { Button, Callout, Face, GlassBacking, Icon, sfSymbol, useTap } from '../components/ui'
import { chatTheme, moodBubble, moodInfo, type ChatTheme } from '../companions'
import { HubError, hubJson } from '../hub'
import { loadMemories, loadNotes, loadReminders, memories as memoryApi, messageOf, notes as noteApi, reminders as reminderApi } from '../library'
import { canCopy, canReadAloud, copyText, haptic, hasNativeControls, readAloud } from '../native'
import { agentFor, getState, sendTyped, setThread, startTalking, stopTalking, useApp } from '../state'
import { useHubVersion } from '../sync'
import { talk } from '../talk'
import { hex, night, space, withAlpha } from '../theme'
import { bodyFor, font, isJapanese, type TextStyle } from '../typeScale'
import { buildTimeline, clockTime, estimateItemSize, MOOD_ROW, savedLabel, type ChatEvent, type Message, type TimelineItem } from './chatTimeline'

/**
 * One chat, in her theme: her colours behind it, her bubbles, her mood under her name, and cards
 * where she saved something (a reminder, a memory, a note) with Undo. Hold a message for Copy,
 * Read aloud, Save to memory and Save to notes. It opens at the newest message (or at the one a
 * search found) and follows new ones while you're at the bottom. Typing or talking here makes it
 * the chat the Stage and the Action button use.
 */

type ThreadDetail = { thread: { id: string; title: string; active_agent_id: string | null }; messages: Message[]; glosses?: Record<string, string> }

/**
 * Yours and hers are separate row types, so a recycled cell keeps the same views (hers has a gloss
 * line, yours doesn't) and only its text and colours change. What a row draws is worked out once
 * per change here, not on every bind while scrolling.
 */
type Said = { message: Message; style: TextStyle; found: boolean; actions: Actions }
type Rows = {
  mine: Said
  hers: Said & { bubble: number; ink: number; gloss: string | null; glossInk: number }
  mood: { mood: string }
  event: { event: ChatEvent; accent: number; actions: Actions }
}

type Actions = {
  menu: (message: Message, id: string) => void
  undo: (event: ChatEvent) => void
}

type Load = { kind: 'loading' } | { kind: 'ready'; detail: ThreadDetail } | { kind: 'failed'; message: string; gone: boolean }

/** The newest this many messages are shown; older ones stay on the Mac. */
const SHOWN = 300
/** How long a row scrolled to stays pinned while the rows around it are measured. */
const PIN_MS = 600
/** Within this many points of the bottom counts as "at the bottom". */
const NEAR_BOTTOM = 80
/** Back, her face with her name and mood under it, and More. */
const HEADER = 104
const COMPOSER = 52
/** Messages fade out over this many points as they scroll down to the composer. */
const COMPOSER_FADE = 24
/** Messages fade out over this many points as they scroll up under her name and mood. */
const HEADER_FADE = 32
/** The width rows are estimated against before the list measures them (an iPhone's 393 pt). */
const ESTIMATE_WIDTH = 393

/** The list is drawn upside down so it grows from the bottom; each row turns back the right way up. */
const FLIP = { scaleY: -1 }

function rowKey(item: TimelineItem): string {
  return item.kind === 'message' ? item.message.id : item.kind === 'mood' ? item.key : item.event.key
}

function createRows() {
  const said = (a: Said, b: Said) => a.message.content === b.message.content && a.style === b.style && a.found === b.found && a.actions === b.actions
  return createListDataSource<Rows>({
    isContentEqualByType: {
      mine: (a, b) => said(a.data, b.data),
      hers: (a, b) => said(a.data, b.data) && a.data.bubble === b.data.bubble && a.data.ink === b.data.ink && a.data.gloss === b.data.gloss && a.data.glossInk === b.data.glossInk,
      mood: (a, b) => a.data.mood === b.data.mood,
      event: (a, b) =>
        a.data.event.label === b.data.event.label &&
        a.data.event.title === b.data.event.title &&
        a.data.event.text === b.data.event.text &&
        a.data.event.undone === b.data.event.undone &&
        a.data.accent === b.data.accent &&
        a.data.actions === b.data.actions,
    },
  })
}



/** Glosses asked for once per message while the app runs. */
const glossAsked = new Set<string>()

export function ChatScreen({ route }: { route: { params: RootRoutes['Chat'] } }) {
  const { threadId, messageId, orChats } = route.params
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
  /**
   * While you read back, rows newer than this one wait under "New messages": the list is upside
   * down, so a new row would otherwise push what you're reading up the screen.
   */
  const [hold, setHold] = useState<string | null>(null)
  const [problem, setProblem] = useState('')

  /** How far you've scrolled back from the newest message (0 is the newest; the list is upside down). */
  const scroll = useRef(0)
  /** The newest row shown. */
  const lastKey = useRef<{ type: keyof Rows; key: string } | null>(null)
  /** "New messages" was tapped: once the held rows are in, go to the newest. */
  const jump = useRef(false)
  const title = useRef(route.params.title)
  const estimate = useRef<number | null>(null)

  const atBottom = () => scroll.current <= NEAR_BOTTOM

  /**
   * Scroll to a row, then let go of it: a row left pinned would hold its place as new ones arrive
   * (and keep a new message under the composer). Alternating alignments re-pins the same row.
   */
  const unpin = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pin = useCallback((target: { type: keyof Rows; key: string; alignment: number }) => {
    setAnchor((previous) => ({ ...target, alignment: previous?.key === target.key && previous.alignment === target.alignment ? target.alignment + 0.0001 : target.alignment }))
    if (unpin.current) clearTimeout(unpin.current)
    unpin.current = setTimeout(() => setAnchor(undefined), PIN_MS)
  }, [])
  useEffect(() => () => {
    if (unpin.current) clearTimeout(unpin.current)
  }, [])

  const toBottom = useCallback(() => {
    jump.current = true
    if (hold === null && lastKey.current) {
      // Nothing held (the newest is already in): go now.
      jump.current = false
      pin({ ...lastKey.current, alignment: 0 })
    }
    setHold(null)
  }, [hold, pin])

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

  // Opened from a notification, and the chat is already gone: Chats, not a dead end.
  const seen = useRef(false)
  if (load.kind === 'ready') seen.current = true
  const lost = orChats === true && !seen.current && load.kind === 'failed' && load.gone
  useEffect(() => {
    if (!lost) return
    navigation.popToTop()
    navigation.navigate('Home', { screen: 'Chats' })
  }, [lost, navigation])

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

  // The rows: messages, her mood when it turns, and the cards, newest first. The list is drawn
  // upside down (and each row the right way up again), so it opens at the newest with nothing to
  // pin, and the rows you scroll back into are measured past the far edge of the list, where their
  // real height can't shift the ones you're looking at.
  useEffect(() => {
    if (!detail) return
    const messages = detail.messages.slice(-SHOWN)
    const all = buildTimeline(messages, events)
    // Newer rows arrived while you were reading back: show up to the newest you had, hold the rest.
    const grewFrom = lastKey.current && !jump.current && !atBottom() && all.length && rowKey(all[all.length - 1]!) !== lastKey.current.key ? lastKey.current.key : null
    const cut = hold ?? grewFrom
    const cutAt = cut ? all.findIndex((item) => rowKey(item) === cut) : -1
    const timeline = cutAt >= 0 ? all.slice(0, cutAt + 1) : all
    if (cutAt >= 0 && cutAt < all.length - 1 && hold === null) setHold(cut)
    const ink = hex(theme.ink)
    const glossInk = hex(theme.glossInk)
    const accent = hex(theme.accent)
    const items = timeline.map((item: TimelineItem): ListItem<Rows> => {
      if (item.kind === 'message') {
        const { message } = item
        const said = { message, style: bodyFor(message.content), found: message.id === messageId, actions }
        if (message.role === 'user') return { type: 'mine', key: message.id, data: said }
        return { type: 'hers', key: message.id, data: { ...said, bubble: hex(moodBubble(theme, message.mood)), ink, gloss: glosses[message.id] ?? null, glossInk } }
      }
      if (item.kind === 'mood') return { type: 'mood', key: item.key, height: MOOD_ROW, data: { mood: item.mood } }
      return { type: 'event', key: item.event.key, data: { event: item.event, accent, actions } }
    })
    // About how tall the rows not yet measured are, so the scroll bar and the far end of the list
    // are near where they'll settle. Set once, from the first rows.
    if (estimate.current === null) estimate.current = estimateItemSize(timeline, ESTIMATE_WIDTH)
    items.reverse()
    source.replaceData(items, lastKey.current !== null)
    const last = items[0]
    const newest: { type: keyof Rows; key: string } | null = last ? { type: last.type, key: last.key } : null
    const first = lastKey.current === null && newest !== null
    lastKey.current = newest
    if (first && messageId) {
      // Opened from a search: at what it found, a little above the middle (0.65 from the list's
      // start, which is the bottom of the screen).
      const found = messages.find((message) => message.id === messageId)
      if (found) pin({ type: found.role === 'user' ? 'mine' : 'hers', key: found.id, alignment: 0.65 })
    } else if (newest && cutAt < 0 && jump.current) {
      // "New messages": to the newest, now the held rows are in.
      jump.current = false
      pin({ ...newest, alignment: 0 })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail, events, glosses, theme, actions, source, messageId, hold])

  // Her mood now: her newest reply's.
  const mood = useMemo(() => {
    const last = detail ? [...detail.messages].reverse().find((message) => message.role === 'assistant' && message.mood) : undefined
    return last?.mood ?? null
  }, [detail])

  const top = insets.top + HEADER
  // Where the composer's top edge sits (it rides the keyboard), plus a little air. Messages fade
  // out over COMPOSER_FADE above it and are gone below it, so nothing readable sits behind the
  // field's placeholder or what you type; at rest the newest message ends just above the fade.
  // The keyboard inset is what it covers above the safe area, so the two add (useKeyboardInset).
  const floor = insets.bottom + keyboard
  const dock = floor + space.s + COMPOSER + space.xs
  // Messages scroll on under her face and the glass name capsule (as in Messages), fading as they
  // go: faint behind her face, gone under the status bar. At rest the oldest one sits below the
  // capsule (the list's own padding).
  const clear = Math.max(0, insets.top - HEADER_FADE / 2)

  return (
    <View layout={{ flex: 1 }} style={{ background: { type: 'linear-gradient', colors: theme.sky.map((color) => hex(color)), start: { x: 0.5, y: 0 }, end: { x: 0.5, y: 1 } } }}>
      <MaskedView
        layout={{ flex: 1 }}
        maskElement={
          <View layout={{ flex: 1 }}>
            <View layout={{ height: clear }} />
            {/* Faint behind her face, half there behind the capsule, whole just below it. */}
            <View layout={{ height: top - clear + space.s }} style={{ background: { type: 'linear-gradient', colors: [0x00000000, 0x00000026, 0x00000066, 0x000000ff], locations: [0, 0.45, 0.75, 1], start: { x: 0.5, y: 0 }, end: { x: 0.5, y: 1 } } }} />
            <View layout={{ flex: 1 }} style={{ background: 0x000000ff }} />
            <View layout={{ height: COMPOSER_FADE }} style={{ background: { type: 'linear-gradient', colors: [0x000000ff, 0x0000004d, 0x00000000], locations: [0, 0.5, 1], start: { x: 0.5, y: 0 }, end: { x: 0.5, y: 1 } } }} />
            <View layout={{ height: dock }} />
          </View>
        }
      >
      <List
        dataSource={source}
        renderers={renderers}
        anchorItem={anchor}
        estimatedItemSize={estimate.current ?? 64}
        // Upside down: its top padding sits over the composer, its bottom under her name.
        contentPadding={{ top: dock + COMPOSER_FADE + space.xs, bottom: top + space.s, left: 14, right: 14 }}
        onScroll={(event) => {
          scroll.current = event.contentOffset.y
          // Back at the newest: let in what was held.
          if (hold !== null && atBottom()) setHold(null)
        }}
        style={FLIP}
        layout={{ flex: 1 }}
      />
      </MaskedView>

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

      <ChatHeader
        top={insets.top}
        name={detail?.thread.active_agent_id ? agent.displayName : title.current}
        agentId={agent.id}
        mood={mood}
        onBack={() => navigation.goBack()}
        onMore={load.kind === 'failed' && load.gone ? undefined : () => navigation.push('ChatEdit', { threadId, title: detail?.thread.title ?? title.current })}
      />

      <View layout={{ position: 'absolute', left: 14, right: 14, bottom: floor + space.s, gap: space.s }}>
        {problem ? <Callout symbol="exclamationmark.triangle.fill" text={problem} color={0xffb340ff} /> : null}
        {hold !== null ? (
          <View layout={{ alignItems: 'center' }}>
            <NewMessages onPress={toBottom} />
          </View>
        ) : null}
        {load.kind === 'failed' && load.gone ? null : <Composer threadId={threadId} agentId={agentId} name={agent.displayName} theme={theme} />}
      </View>
    </View>
  )
}

/**
 * Back at the left, More (rename or delete) at the right; in the middle her face on its own, and
 * under it, overlapping its edge, her name and her mood now in a glass capsule (as in Messages).
 * No band behind any of it: messages scroll underneath.
 */
function ChatHeader({ top, name, agentId, mood, onBack, onMore }: { top: number; name: string; agentId: string; mood: string | null; onBack: () => void; onMore?: () => void }) {
  const agent = agentFor(agentId)
  const info = moodInfo(mood)
  return (
    <View layout={{ position: 'absolute', left: 14, right: 14, top, height: HEADER, flexDirection: 'row', alignItems: 'flex-start', paddingTop: 2, gap: space.s }}>
      <Button title="Back" symbol="chevron.left" iconOnly glass onPress={onBack} />
      <View layout={{ flex: 1, alignItems: 'center' }}>
        <Face agent={agent} size={56} />
        <LiquidGlassView
          colorScheme="dark"
          // A dark tint so her name reads over a light bubble scrolling behind it.
          tintColor={0x0e1014b8}
          style={{ cornerRadius: 20 }}
          layout={{ marginTop: -10, minHeight: 40, maxWidth: '100%', paddingHorizontal: 16, paddingVertical: 5, alignItems: 'center', justifyContent: 'center' }}
        >
          <Text {...font.navTitle} color={night.moon} numberOfLines={1} textAlign="center" iosRenderer="core-text">
            {name}
          </Text>
          {mood ? (
            <Text {...font.captionStrong} color={hex(info.caption)} numberOfLines={1} textAlign="center" iosRenderer="core-text">
              {info.en}
            </Text>
          ) : null}
        </LiquidGlassView>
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
          {/* Its own placeholder: the field's draws in the system's grey, too dark to read on her night glass. */}
          {text ? null : (
            <Text {...font.row} color={night.moonDim} numberOfLines={1} iosRenderer="core-text" isUserInteractionEnabled={false} layout={{ position: 'absolute', left: 0, right: 0, top: 11 }}>
              {`Message ${name}`}
            </Text>
          )}
          <TextInput ref={input} onTextChanged={(change) => setText(change.text)} layout={{ height: 44 }} />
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
  mine: ({ item }) => <Mine {...item.data} />,
  hers: ({ item }) => <Hers {...item.data} />,
  mood: ({ item }) => <MoodCaption mood={item.data.mood} />,
  event: ({ item }) => <EventCard event={item.data.event} accent={item.data.accent} actions={item.data.actions} />,
}

const HER_MENU: ContextMenuItem[] = [
  ...(canCopy ? [{ id: 'copy', title: 'Copy', systemImage: 'doc.on.doc' }] : []),
  ...(canReadAloud ? [{ id: 'read', title: 'Read aloud', systemImage: 'speaker.wave.2' }] : []),
  { id: 'memory', title: 'Save to memory', systemImage: 'brain.head.profile' },
  { id: 'notes', title: 'Save to notes', systemImage: 'note.text.badge.plus' },
]
const MY_MENU: ContextMenuItem[] = HER_MENU.filter((item) => item.id !== 'read')
const FOUND_RING = 0xffc163ff

/** Hold for the menu; the menu itself is built by the system only when it opens. */
function Held({ items, message, actions, children }: { items: ContextMenuItem[]; message: Message; actions: Actions; children: ReactNode }) {
  const onSelect = useCallback((id: string) => actions.menu(message, id), [actions, message])
  if (!hasNativeControls) return <>{children}</>
  return (
    <ContextMenu items={items} onSelect={onSelect} previewCornerRadius={21}>
      {children}
    </ContextMenu>
  )
}

// Fixed margins, not a percentage width: a list cell measures its text against them.
const Mine = memo(function Mine({ message, style, found, actions }: Said) {
  return (
    <View layout={{ alignItems: 'flex-end', paddingVertical: 3, paddingLeft: 64 }} style={FLIP}>
      <Held items={MY_MENU} message={message} actions={actions}>
        <View layout={{ paddingHorizontal: 15, paddingVertical: 10, borderWidth: found ? 2 : 0 }} style={{ background: 0xffffff29, cornerRadius: 21, cornerCurve: 'continuous', borderColor: FOUND_RING }}>
          <Text {...style} color={0xffffffff} iosRenderer="label">
            {message.content}
          </Text>
        </View>
      </Held>
    </View>
  )
})

const Hers = memo(function Hers({ message, style, found, actions, bubble, ink, gloss, glossInk }: Rows['hers']) {
  return (
    <View layout={{ alignItems: 'flex-start', paddingVertical: 3, paddingRight: 48 }} style={FLIP}>
      <Held items={HER_MENU} message={message} actions={actions}>
        <View layout={{ paddingHorizontal: 15, paddingVertical: 10, gap: 3, borderWidth: found ? 2 : 0 }} style={{ background: bubble, cornerRadius: 21, cornerCurve: 'continuous', borderColor: FOUND_RING }}>
          <Text {...style} color={ink} iosRenderer="label">
            {message.content}
          </Text>
          {gloss ? (
            <Text {...font.gloss} color={glossInk} iosRenderer="label">
              {gloss}
            </Text>
          ) : null}
        </View>
      </Held>
    </View>
  )
})

/** Exactly MOOD_ROW tall, the height its row is given. */
function MoodCaption({ mood }: { mood: string }) {
  const info = moodInfo(mood)
  return (
    <View layout={{ height: MOOD_ROW, alignItems: 'center', justifyContent: 'flex-end', paddingBottom: 2 }} style={FLIP}>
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
const EventCard = memo(function EventCard({ event, accent, actions }: { event: ChatEvent; accent: number; actions: Actions }) {
  const undo = useTap(() => actions.undo(event))
  return (
    <View layout={{ paddingVertical: 3 }} style={FLIP}>
      <View
        layout={{ flexDirection: 'row', alignItems: 'center', gap: space.m, paddingLeft: 10, paddingRight: 12, paddingVertical: 10, borderWidth: 0.5 }}
        style={{ background: 0x0e0a1085, borderColor: 0xffffff1f, cornerRadius: 20, cornerCurve: 'continuous' }}
      >
        <View layout={{ width: 36, height: 36, justifyContent: 'center', alignItems: 'center' }} style={{ background: withAlpha(accent, 0.24), cornerRadius: 18 }}>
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
