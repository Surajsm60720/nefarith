import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { currentHub, hubFetch } from './hub'

/**
 * The hub's live channel (`GET /api/events`, server-sent events) for the screens: chats,
 * memories, reminders and notes changed on the Mac, a page or this phone show up here without
 * reopening anything. One stream for the app; it reconnects with backoff when it drops and at
 * once when the app comes back to the front.
 *
 * Events the screens use (ARCHITECTURE.md › Events):
 * - `threads` `{changed, removed}`: chats made, renamed, written in, deleted.
 * - `memory` / `memories`: the memory list, and how many wait for an OK.
 * - `reminders` (list changed) and `reminder` (one went off).
 * - `notes` `{change, id}`.
 * - `resync` (this app's own): the stream was down or the app was away, so anything may have
 *   changed. Every screen refetches on it.
 */

export type SyncState = 'off' | 'connecting' | 'live' | 'waiting'
export type HubEvent = { name: string; data: unknown }

type Listener = (event: HubEvent) => void

const listeners = new Set<Listener>()
const stateListeners = new Set<() => void>()

let state: SyncState = 'off'
let running = false
/** In the background (the app said so): no stream, so the hub knows this phone isn't there to speak. */
let paused = false
let controller: AbortController | null = null
let retry: ReturnType<typeof setTimeout> | null = null
let attempt = 0
/** Set once the stream has opened; the next open after a drop says `resync`. */
let everOpen = false

function setState(next: SyncState) {
  if (next === state) return
  state = next
  for (const listener of stateListeners) listener()
}

export function getSyncState(): SyncState {
  return state
}

/** Called whenever the stream's state changes. Returns the unsubscribe. */
export function onSyncState(listener: () => void): () => void {
  stateListeners.add(listener)
  return () => {
    stateListeners.delete(listener)
  }
}

function emit(event: HubEvent) {
  for (const listener of listeners) {
    try {
      listener(event)
    } catch {
      // One screen's handler failing never stops the others.
    }
  }
}

/** 1 s, 2 s, 4 s … up to 30 s, with jitter so a phone and a page don't knock in step. */
function backoffMs(n: number): number {
  const base = Math.min(30_000, 1000 * 2 ** n)
  return Math.round(base * (0.8 + Math.random() * 0.4))
}

function parse(block: string): HubEvent | null {
  let name = 'message'
  const data: string[] = []
  for (const line of block.split('\n')) {
    if (!line || line.startsWith(':')) continue
    const colon = line.indexOf(':')
    const field = colon < 0 ? line : line.slice(0, colon)
    const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '')
    if (field === 'event') name = value
    else if (field === 'data') data.push(value)
  }
  if (!data.length) return null
  const text = data.join('\n')
  try {
    return { name, data: JSON.parse(text) as unknown }
  } catch {
    return { name, data: text }
  }
}

async function connect() {
  retry = null
  if (!running || paused || controller) return
  if (!currentHub()) {
    setState('off')
    return
  }
  const mine = new AbortController()
  controller = mine
  setState(state === 'live' ? 'live' : 'connecting')
  try {
    const res = await hubFetch('/api/events', { signal: mine.signal })
    const body = res.body
    if (!body) throw new Error('no body')
    const reader = body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    attempt = 0
    setState('live')
    if (everOpen) emit({ name: 'resync', data: null })
    everOpen = true
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n?/g, '\n')
      let end = buffer.indexOf('\n\n')
      while (end >= 0) {
        const event = parse(buffer.slice(0, end))
        buffer = buffer.slice(end + 2)
        if (event) emit(event)
        end = buffer.indexOf('\n\n')
      }
    }
  } catch {
    // Dropped, refused or cancelled: handled below.
  }
  if (controller !== mine) return
  controller = null
  if (!running) return
  // Ended without being asked to (the Mac slept, Wi‑Fi changed, the hub restarted): wait, then again.
  setState('waiting')
  retry = setTimeout(() => void connect(), backoffMs(attempt++))
}

function drop() {
  const current = controller
  controller = null
  current?.abort()
  if (retry) clearTimeout(retry)
  retry = null
}

/**
 * JS timers stop while iOS has the app suspended, so a long gap between two ticks means it was
 * away: the stream is likely dead without having said so. Reconnect now and refetch.
 */
let lastTick = Date.now()
let watchdog: ReturnType<typeof setInterval> | null = null
const TICK_MS = 2000
const AWAY_MS = 8000

function tick() {
  const now = Date.now()
  const gap = now - lastTick
  lastTick = now
  if (gap > AWAY_MS && running && !paused) reconnectNow()
}

/** Start the stream (after pairing, on launch). Safe to call again. */
export function startSync() {
  if (running) return
  running = true
  attempt = 0
  lastTick = Date.now()
  watchdog = setInterval(tick, TICK_MS)
  void connect()
}

/** Stop it (unpaired). */
export function stopSync() {
  running = false
  paused = false
  everOpen = false
  drop()
  if (watchdog) clearInterval(watchdog)
  watchdog = null
  setState('off')
}

/**
 * The app went to the background: close the stream. The hub then counts this phone as away, so
 * a reminder this phone hasn't scheduled itself is said on the Mac (speaker.ts).
 */
export function pauseSync() {
  if (!running || paused) return
  paused = true
  drop()
  setState('waiting')
}

/** Back in front: open the stream again (screens refetch on its `resync`). */
export function resumeSync() {
  if (!paused) return
  paused = false
  lastTick = Date.now()
  reconnectNow()
}

/** Skip the wait: the network is back, or the app came to the front. Screens refetch too. */
export function reconnectNow() {
  if (!running || paused) return
  drop()
  attempt = 0
  // The new stream says `resync` once it opens, so screens refetch what they missed.
  void connect()
}

/**
 * An event from this phone itself, to the same listeners (`lock`: unlocked or locked here, so
 * every screen refetches what it can now see).
 */
export function emitLocal(name: string, data: unknown = null) {
  emit({ name, data })
}

/** Called for each event the hub sends. Returns the unsubscribe. */
export function onHubEvent(listener: Listener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useSyncState(): SyncState {
  return useSyncExternalStore(
    (listener) => {
      stateListeners.add(listener)
      return () => stateListeners.delete(listener)
    },
    () => state,
  )
}

/**
 * A number that goes up whenever one of `names` (or `resync`) arrives: put it in a refetch
 * effect's dependencies. `filter` can skip events that aren't about this screen.
 */
export function useHubVersion(names: string[], filter?: (event: HubEvent) => boolean): number {
  const [version, setVersion] = useState(0)
  const key = names.join(',')
  const latest = useRef(filter)
  latest.current = filter
  useEffect(() => {
    const wanted = new Set(key.split(','))
    return onHubEvent((event) => {
      if (event.name === 'resync' || (wanted.has(event.name) && (latest.current?.(event) ?? true))) setVersion((v) => v + 1)
    })
  }, [key])
  return version
}
