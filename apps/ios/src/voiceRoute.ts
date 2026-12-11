import { talk } from './talk'
import { getState, subscribe } from './state'
import { getSyncState, onHubEvent, onSyncState, pauseSync, resumeSync } from './sync'

/**
 * One speaker at a time, and reminders on this phone (docs/apps/IOS.md › One speaker, reminders).
 *
 * - The hub's `speaker` event says whether this phone plays her voice (the device the owner used
 *   last). The native engine stops her voice here when another device is used, and reminder
 *   notifications ring only while this phone has it.
 * - A `reminder` going off with `speakHere` is said out loud here (app open, Speak replies on);
 *   the native side then holds back the banner.
 * - Reminder changes anywhere bring the phone's own notifications up to date.
 * - In the background the event stream closes, so the hub knows the phone isn't there to speak.
 */

/** A reminder sent again on connect is said only this soon after it went off (as on the Mac). */
const FRESH_REPLAY_MS = 120_000

let here = true
let speakerName = ''
let speakerSeq = 0
let appState: 'active' | 'background' = 'active'
let started = false
let lastRoute = ''

function pushRoute() {
  const live = getSyncState() === 'live'
  const speak = getState().speakReplies
  const key = `${here}|${live}|${speak}|${speakerName}|${speakerSeq}`
  if (key === lastRoute) return
  lastRoute = key
  talk.setVoiceRoute(here, live, speak, speakerName, speakerSeq)
}

type ReminderPayload = {
  id?: unknown
  dueAt?: unknown
  threadId?: unknown
  messageId?: unknown
  agentId?: unknown
  line?: unknown
  firedAt?: unknown
  replay?: unknown
  speakHere?: unknown
}

function onReminder(data: ReminderPayload) {
  talk.syncReminders()
  // Locked: the event's line is only that there is one ("You have a reminder."), and the hub's
  // audio for it says just that, so it's said the same way.
  if (data.speakHere === false || !getState().speakReplies) return
  const fired = typeof data.firedAt === 'string' ? Date.parse(data.firedAt) : Date.now()
  if (data.replay === true && !(Date.now() - fired < FRESH_REPLAY_MS)) return
  if (typeof data.threadId !== 'string' || typeof data.messageId !== 'string') return
  if (typeof data.id !== 'number' || typeof data.dueAt !== 'string') return
  // Native skips one already said here, or (a replay) whose notification already rang here.
  talk.sayReminder(
    data.threadId,
    data.messageId,
    typeof data.agentId === 'string' ? data.agentId : 'nef',
    typeof data.line === 'string' ? data.line : '',
    data.id,
    data.dueAt,
    data.replay === true,
  )
}

/** Once, at launch while paired. */
export function startVoiceRoute() {
  if (started) return
  started = true
  onHubEvent((event) => {
    const data = (event.data ?? {}) as Record<string, unknown>
    switch (event.name) {
      case 'speaker': {
        if (typeof data.here !== 'boolean') return
        here = data.here
        speakerSeq = typeof data.seq === 'number' && Number.isFinite(data.seq) ? data.seq : 0
        const speaker = data.speaker as { name?: unknown } | undefined
        speakerName = typeof speaker?.name === 'string' ? speaker.name : ''
        pushRoute()
        return
      }
      case 'reminder':
        onReminder(data as ReminderPayload)
        return
      case 'reminders':
      case 'resync':
        talk.syncReminders()
        return
    }
  })
  onSyncState(pushRoute)
  subscribe(pushRoute)
  talk.addOnEventListener((name, raw) => {
    // A conversation that kept the stream open in the background ended: close it now.
    if (name === 'ended') {
      if (appState === 'background') pauseSync()
      return
    }
    if (name !== 'app') return
    let state = ''
    try {
      state = String((JSON.parse(raw) as { state?: unknown }).state ?? '')
    } catch {
      return
    }
    if (state === 'active') {
      appState = 'active'
      resumeSync()
    } else if (state === 'background') {
      appState = 'background'
      // A conversation from the Action button keeps going in the background with the stream open.
      if (talk.phase === 'idle') pauseSync()
    }
  })
  pushRoute()
  talk.syncReminders()
}
