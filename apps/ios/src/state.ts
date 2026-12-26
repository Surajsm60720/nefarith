import { useSyncExternalStore } from 'react'
import { MMKV } from 'nitro-mmkv'
import { checkConnection, currentHub, hubJson, type Connection } from './hub'
import { stageAgentFor } from './components/stage/stageHold'
import { isToolStep } from './components/stage/stageText'
import { onHubEvent } from './sync'
import { talk } from './talk'
import { isJapanese } from './typeScale'
import { haptic, setLiveWordsLanguage } from './native'

/**
 * The app's state, in one small store the screens read with `useApp`. The voice comes from
 * the native engine's events; everything else from the hub.
 */

export type Agent = {
  id: string
  displayName: string
  shortName: string
  accent: string
  /** Her colour on the night stage (DESIGN-SYSTEM.md). */
  glow: string
}

export type Phase = 'idle' | 'listening' | 'sending' | 'thinking' | 'speaking'

export type Notice = { kind: string; text: string; at: number }

export type Timing = { heard?: number; firstSentence?: number; firstAudio?: number; done?: number }

/** Her whole reply, as it streams in and once it's done (`messageId` then), with its English under Japanese. */
export type Reply = { text: string; messageId: string | null; agentId: string | null; gloss: string | null }

/**
 * A connector step before her reply starts: the hub's `status` event for a tool ("Checking your
 * calendar…", `tool` "connector:googlecalendar"). Her plain "Thinking…" is never kept here.
 */
export type WorkStatus = { agentId: string | null; label: string; labelJa: string | null; step: number; total: number | null; tool: string }

export type Voice = {
  phase: Phase
  /** Who is talking or about to. */
  agentId: string | null
  /** Her line as it is heard (the clip playing), or the reply streaming in when she isn't speaking. */
  caption: string
  emotion: string
  /**
   * A conversation is under way, from the mic opening until the engine ends it, including the
   * pause between hands-free turns. One press on the talk button ends it.
   */
  conversing: boolean
  /** What the hub heard you say. */
  heard: string
  /** Her voice now is a touch line (she was touched on stage), not a reply. */
  touch: boolean
  notice: Notice | null
  timing: Timing | null
  /** Her latest reply (this turn's as it streams, else the last one in the chat). */
  reply: Reply | null
  /** Her connector step (see isToolStep) while it runs, until her next words; null for a plain reply. */
  status: WorkStatus | null
  /**
   * Her reply has started this turn (words streaming, or her voice). Stays on through the pauses
   * between her sentences, when the phase goes back to thinking while the next clip is made, so
   * the Stage never flips back to waiting. Cleared when you next talk or send.
   */
  replied: boolean
  /** What you're saying, recognised on the phone while it listens (a preview; `heard` is the real one). */
  liveWords: string
}

export type AppState = {
  connection: Connection
  agents: Agent[]
  activeAgentId: string
  /**
   * Who is on stage: whose voice is playing, and while more of this turn's voice is still to
   * come, whoever was there; otherwise the active companion. The stage, her name, mood and
   * caption follow this, so a second companion comes on when her first clip starts.
   */
  stageAgentId: string
  threadId: string | null
  voice: Voice
  /** Typed messages are read out loud too. */
  speakReplies: boolean
  /** Bumped when a turn finishes, so lists refetch. */
  turns: number
}

const GLOW: Record<string, string> = {
  nef: '#6FC7C1',
  yuri: '#B9A6E3',
  capella: '#F0899B',
  amethyst: '#9C8CF0',
  sonora: '#FFC163',
}

const FALLBACK_AGENTS: Agent[] = [
  { id: 'nef', displayName: 'Nefarith', shortName: 'Nef', accent: '#0A5C5C', glow: GLOW.nef },
  { id: 'yuri', displayName: 'Yuri', shortName: 'Yuri', accent: '#5A4A7A', glow: GLOW.yuri },
  { id: 'capella', displayName: 'Capella', shortName: 'Ellie', accent: '#8A3A4A', glow: GLOW.capella },
  { id: 'amethyst', displayName: 'Amethyst', shortName: 'Amy', accent: '#4A3A8A', glow: GLOW.amethyst },
  { id: 'sonora', displayName: 'Sonora', shortName: 'Sunny', accent: '#C47820', glow: GLOW.sonora },
]

const storage = new MMKV({ id: 'nefarith' })

const idleVoice: Voice = {
  phase: 'idle',
  agentId: null,
  caption: '',
  emotion: 'default',
  conversing: false,
  heard: '',
  touch: false,
  notice: null,
  timing: null,
  reply: null,
  status: null,
  replied: false,
  liveWords: '',
}

const initialHub = currentHub()

let state: AppState = {
  connection: initialHub ? { state: 'checking', hub: initialHub } : { state: 'unpaired' },
  agents: FALLBACK_AGENTS,
  activeAgentId: storage.getString('activeAgentId') ?? 'nef',
  stageAgentId: storage.getString('activeAgentId') ?? 'nef',
  threadId: storage.getString('threadId') ?? null,
  voice: idleVoice,
  speakReplies: storage.getBoolean('speakReplies') ?? true,
  turns: 0,
}

const listeners = new Set<() => void>()

/** Whose clip is sounding (the engine's `clip` event), until her voice ends. */
let speakingAgent: string | null = null
/** This turn has voice playing or coming: a reply with a speech id, or a clip that started. */
let voiceComing = false

function set(patch: Partial<AppState>) {
  const next = { ...state, ...patch }
  next.stageAgentId = stageAgentFor({ active: next.activeAgentId, held: state.stageAgentId, speaking: speakingAgent, voiceComing })
  state = next
  for (const listener of listeners) listener()
}

/** Her voice is over (the turn ended, or the mic opened again): the stage follows the active companion. */
function voiceOver() {
  speakingAgent = null
  voiceComing = false
}

/** An event belongs to the companion on stage, or to no one in particular (nothing is playing). */
function onStageNow(agentId: string | null | undefined): boolean {
  return !voiceComing || !agentId || agentId === state.stageAgentId
}

function setVoice(patch: Partial<Voice>) {
  set({ voice: { ...state.voice, ...patch } })
}

/** Called after every change. Returns the unsubscribe. */
export function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getState(): AppState {
  return state
}

export function useApp<T>(select: (s: AppState) => T): T {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => select(state),
  )
}

export function agentFor(id: string | null | undefined): Agent {
  return state.agents.find((agent) => agent.id === id) ?? state.agents[0] ?? FALLBACK_AGENTS[0]
}

// MARK: Voice events from the native engine

function parse(data: string): Record<string, unknown> {
  try {
    return JSON.parse(data) as Record<string, unknown>
  } catch {
    return {}
  }
}

let streaming = ''
/** Whose reply is streaming in (the last `agent` event). */
let writing: string | null = null
const linkHandlers = new Set<() => void>()

talk.addOnEventListener((name, data) => {
  // The mic level goes straight from the engine to the wave (VoiceWave), never through React.
  if (name === 'level') return
  const payload = parse(data)
  switch (name) {
    case 'phase': {
      const phase = payload.phase as Phase
      if (phase === 'idle' || phase === 'listening') voiceOver()
      if (phase === 'listening') {
        streaming = ''
        setVoice({ phase, heard: '', caption: '', conversing: true, touch: false, status: null, replied: false, liveWords: '' })
      } else {
        // `touch` only lives while a touch line is speaking; any other phase ends it, so it can't
        // linger into a reply.
        setVoice({ phase, ...(phase === 'speaking' ? {} : { touch: false }), ...(payload.agentId ? { agentId: String(payload.agentId) } : {}) })
      }
      break
    }
    case 'heard':
      // A new turn: what streams next is her answer to this.
      streaming = ''
      setVoice({ heard: String(payload.text ?? ''), status: null, replied: false })
      break
    case 'liveWords':
      if (state.voice.phase === 'listening' || payload.final) setVoice({ liveWords: String(payload.text ?? '') })
      break
    case 'status': {
      const agentId = payload.agentId ? String(payload.agentId) : null
      // Only connector steps, never her "Thinking…", and only hers while someone else is still on
      // stage. A step can come after her first words ("Checking your calendar now."): it shows
      // until her next words stream in (delta clears it).
      if (!isToolStep(payload.tool) || !onStageNow(agentId)) break
      setVoice({
        status: {
          agentId,
          label: String(payload.label ?? ''),
          labelJa: typeof payload.labelJa === 'string' ? payload.labelJa : null,
          step: typeof payload.step === 'number' ? payload.step : 1,
          total: typeof payload.total === 'number' ? payload.total : null,
          tool: String(payload.tool),
        },
      })
      break
    }
    case 'user':
      streaming = ''
      if (typeof payload.content === 'string') setVoice({ heard: payload.content, status: null, replied: false })
      break
    case 'agent': {
      const id = String(payload.id ?? '')
      streaming = ''
      writing = id || null
      // Her voice is on its way: she waits for it before taking the stage.
      if (payload.speechId) voiceComing = true
      if (id) {
        setVoice({ agentId: id, ...(onStageNow(id) ? { reply: { text: '', messageId: null, agentId: id, gloss: null } } : {}) })
        if (id !== state.activeAgentId) setActiveAgent(id)
      }
      break
    }
    case 'mood':
      // Another companion's mood waits for her voice; her clips carry it.
      if (!payload.provisional && onStageNow(payload.agentId ? String(payload.agentId) : null)) {
        setVoice({ emotion: String(payload.mood ?? 'default') })
      }
      break
    case 'delta':
      // The reply as it is written, shown until her voice catches up (or when she isn't speaking),
      // and never under someone else still on stage.
      streaming += String(payload.text ?? '')
      if (onStageNow(writing)) {
        setVoice({ reply: { text: streaming, messageId: null, agentId: writing, gloss: null }, status: null, replied: true, ...(state.voice.phase !== 'speaking' ? { caption: streaming } : {}) })
      }
      break
    case 'clip': {
      // The moment her clip starts sounding: she is on stage, with this line and face.
      const id = payload.agentId ? String(payload.agentId) : ''
      if (id) speakingAgent = id
      voiceComing = true
      if (payload.touch) {
        // A touch line: the stage page sent its words (touchLine); it leaves no caption behind.
        setVoice({ caption: '', touch: true, emotion: 'default', ...(id ? { agentId: id } : {}) })
        break
      }
      setVoice({ caption: String(payload.text ?? ''), emotion: String(payload.emotion ?? 'default'), touch: false, replied: true, ...(id ? { agentId: id } : {}) })
      break
    }
    case 'done': {
      const active = payload.activeAgentId ? String(payload.activeAgentId) : null
      if (active && active !== state.activeAgentId) setActiveAgent(active)
      const author = typeof payload.agent_id === 'string' ? payload.agent_id : writing
      if (onStageNow(author) && typeof payload.content === 'string') {
        const messageId = typeof payload.id === 'string' ? payload.id : null
        setVoice({ reply: { text: payload.content, messageId, agentId: author, gloss: null }, status: null, replied: true, ...(state.voice.phase !== 'speaking' ? { caption: payload.content } : {}) })
        if (messageId) void glossFor(messageId, payload.content)
      }
      // She set a reminder this turn: a light confirmation, as when you save something.
      if (Array.isArray((payload.reminders as { set?: unknown[] } | undefined)?.set) && (payload.reminders as { set: unknown[] }).set.length) haptic('success')
      set({ turns: state.turns + 1 })
      break
    }
    case 'notice':
      setVoice({ notice: { kind: String(payload.kind ?? ''), text: String(payload.text ?? ''), at: Date.now() } })
      if (payload.kind === 'unauthorized' && state.connection.state !== 'unpaired') {
        set({ connection: { state: 'unauthorized', hub: state.connection.hub } })
      }
      if (payload.kind === 'hubDown') void refreshConnection()
      break
    case 'timing':
      setVoice({ timing: payload as Timing })
      break
    case 'ended':
      voiceOver()
      setVoice({ phase: 'idle', conversing: false, touch: false, status: null })
      break
    case 'link':
      if (linkHandlers.size) {
        for (const handler of linkHandlers) handler()
      }
      break
  }
})

/** Already paired: a pairing link is dropped, never kept for later. */
export function refusePairLink() {
  talk.takePendingLink()
  const name = currentHub()?.name ?? 'your Mac'
  setVoice({ notice: { kind: 'link', text: `Already paired with ${name}. Unpair in Settings first.`, at: Date.now() } })
}

/** Called when the app is opened with a link: a pairing QR code scanned by the Camera, or a notification. */
export function onLink(handler: () => void): () => void {
  linkHandlers.add(handler)
  return () => {
    linkHandlers.delete(handler)
  }
}

// MARK: Her last reply, and its English

const glossAsked = new Set<string>()

/** English under a Japanese reply: the hub translates once and keeps it (`POST /api/messages/:id/gloss`). */
async function glossFor(messageId: string, text: string) {
  if (!isJapanese(text) || glossAsked.has(messageId)) return
  glossAsked.add(messageId)
  try {
    const body = await hubJson<{ gloss?: string | null }>(`/api/messages/${messageId}/gloss`, { method: 'POST', body: {} })
    if (body.gloss && state.voice.reply?.messageId === messageId) setVoice({ reply: { ...state.voice.reply, gloss: body.gloss } })
  } catch {
    // No English this time; a later look may try again.
    glossAsked.delete(messageId)
  }
}

type ThreadMessages = { messages: { id: string; role: string; content: string; agent_id: string | null }[]; glosses?: Record<string, string> }

/** The pill shows her last reply in this chat until she says something new. */
async function loadLastReply(threadId: string) {
  try {
    const body = await hubJson<ThreadMessages>(`/api/threads/${threadId}`)
    if (state.threadId !== threadId || state.voice.phase !== 'idle' || state.voice.reply?.text) return
    const last = [...body.messages].reverse().find((message) => message.role === 'assistant')
    if (!last) return
    const gloss = body.glosses?.[last.id] ?? null
    setVoice({ reply: { text: last.content, messageId: last.id, agentId: last.agent_id, gloss } })
    if (!gloss) void glossFor(last.id, last.content)
  } catch {
    // The pill stays empty until she speaks.
  }
}

// MARK: Actions

/**
 * Asks the hub whether it answers. `periodic` (the 30 s check in connectionCheck.ts) only loads
 * the cast and the chat when the hub has just come back; while it stays online the live channel
 * says when they change (`names`, `threads`, `resync` below), so the check costs one round trip.
 */
export async function refreshConnection(options: { periodic?: boolean } = {}): Promise<Connection> {
  const hub = currentHub()
  if (!hub) {
    set({ connection: { state: 'unpaired' } })
    return state.connection
  }
  const wasOnline = state.connection.state === 'online'
  // Offline stays offline while it checks again (every few seconds), so the pill doesn't flicker.
  if (state.connection.state !== 'online' && state.connection.state !== 'offline') set({ connection: { state: 'checking', hub } })
  const connection = await checkConnection(hub)
  // Unpaired (or paired elsewhere) while this check was out: its answer is about the old hub.
  if (currentHub()?.token !== hub.token) return state.connection
  set({ connection })
  if (connection.state === 'online' && (!options.periodic || !wasOnline)) {
    void loadAgents()
    void ensureThread()
    void loadReplyLanguage()
  }
  return connection
}

// The cast and the chat follow the hub's live channel while it's online: nicknames changed, this
// chat changed (someone was called in on the Mac) or went away, or the stream was down a while.
onHubEvent((event) => {
  if (state.connection.state !== 'online') return
  if (event.name === 'names' || event.name === 'resync') void loadAgents()
  if (event.name === 'settings' || event.name === 'resync') void loadReplyLanguage()
  if (event.name === 'resync') {
    void ensureThread()
  } else if (event.name === 'threads') {
    const data = event.data as { changed?: string[]; removed?: string[] } | null
    const id = state.threadId
    if (id && (data?.changed?.includes(id) || data?.removed?.includes(id))) void ensureThread()
  }
})

type AgentsResponse = { agents: { id: string; displayName: string; shortName: string; accent: string }[] }

async function loadAgents() {
  try {
    const body = await hubJson<AgentsResponse>('/api/agents')
    if (body.agents?.length) {
      set({
        agents: body.agents.map((agent) => ({
          id: agent.id,
          displayName: agent.displayName,
          shortName: agent.shortName,
          accent: agent.accent,
          glow: GLOW[agent.id] ?? agent.accent,
        })),
      })
    }
  } catch {
    // Keep the built-in cast.
  }
}

/** Live words listen for the reply language (Settings › Language), kept natively for the Action button too. */
async function loadReplyLanguage() {
  try {
    const body = await hubJson<{ replyLanguage?: { value?: string } }>('/api/settings')
    const value = body.replyLanguage?.value
    if (value === 'auto' || value === 'en' || value === 'jp') setLiveWordsLanguage(value)
  } catch {
    // The engine keeps the last one.
  }
}

type ThreadSummary = { id: string; active_agent_id?: string | null }

/** The chat voice turns go to: the last one used here, else the newest on the hub, else a new one. */
export async function ensureThread(): Promise<string | null> {
  try {
    const { threads } = await hubJson<{ threads: ThreadSummary[] }>('/api/threads')
    const kept = threads.find((thread) => thread.id === state.threadId)
    const thread = kept ?? threads[0]
    if (thread) {
      setThread(thread.id)
      if (thread.active_agent_id) setActiveAgent(thread.active_agent_id)
      return thread.id
    }
    return await newThread()
  } catch {
    return state.threadId
  }
}

/** `roundtable`: "Invite everyone", a chat where all five answer together. */
export async function newThread(roundtable = false): Promise<string | null> {
  try {
    const { thread } = await hubJson<{ thread: ThreadSummary }>('/api/threads', { method: 'POST', body: roundtable ? { roundtable: true } : {} })
    setThread(thread.id)
    return thread.id
  } catch {
    return null
  }
}

export function setThread(threadId: string, agentId?: string | null) {
  const changed = threadId !== state.threadId
  storage.set('threadId', threadId)
  talk.setThread(threadId)
  set({ threadId, ...(changed ? { voice: { ...state.voice, reply: null } } : {}) })
  if (agentId) setActiveAgent(agentId)
  if (changed || !state.voice.reply) void loadLastReply(threadId)
}

function setActiveAgent(agentId: string) {
  storage.set('activeAgentId', agentId)
  set({ activeAgentId: agentId })
}

/** Call someone in: she takes over this chat (and the stage). */
export async function summon(agentId: string) {
  if (agentId === state.activeAgentId) return
  // The owner called her: she's on stage now, whoever is still talking.
  speakingAgent = null
  state = { ...state, stageAgentId: agentId }
  const previous = state.activeAgentId
  setActiveAgent(agentId)
  const threadId = state.threadId ?? (await ensureThread())
  if (!threadId) return
  try {
    await hubJson(`/api/threads/${threadId}/handoff`, { method: 'POST', body: { agentId } })
  } catch {
    state = { ...state, stageAgentId: previous }
    setActiveAgent(previous)
  }
}

export function setSpeakReplies(on: boolean) {
  storage.set('speakReplies', on)
  set({ speakReplies: on })
}

export function startTalking(handsFree = true) {
  const threadId = state.threadId
  if (!threadId) return
  talk.listen(threadId, handsFree)
}

export function sendTyped(text: string) {
  const threadId = state.threadId
  const content = text.trim()
  if (!threadId || !content) return
  talk.send(threadId, content, state.speakReplies)
}

export function stopTalking() {
  talk.stop()
}

export function dismissNotice() {
  setVoice({ notice: null })
}

/** After pairing. */
export function linked() {
  storage.remove('threadId')
  set({ threadId: null })
  void refreshConnection()
}

export function unlink() {
  talk.stop()
  talk.setHub(undefined)
  // The old hub's reminders stop ringing here.
  talk.syncReminders()
  storage.remove('threadId')
  set({ connection: { state: 'unpaired' }, threadId: null, voice: idleVoice })
}
