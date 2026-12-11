import { useSyncExternalStore } from 'react'
import { HubError, hubJson, setLockedHandler } from './hub'
import { isLocked, PHRASE_SECONDS, unlockOutcome, type LockView, type UnlockOutcome, type VoiceStatus } from './lockWords'
import { emitLocal } from './sync'
import { talk } from './talk'

/**
 * The lock as this phone sees it (its device token is its session on the hub): whether it's on,
 * whether this phone is unlocked and until when, and the ways to unlock (passcode, Face ID with
 * the passcode kept behind it, the spoken phrase). Any 423 from the hub marks it locked here; an
 * unlock or a lock makes every screen refetch (a local `resync`), and tells the native side, so
 * the next message after talking over her and the reminder notifications follow.
 */

let lock: LockView | null = null
const listeners = new Set<() => void>()
let expiry: ReturnType<typeof setTimeout> | null = null

function publish(next: LockView | null) {
  const wasLocked = isLocked(lock)
  const changed = JSON.stringify(next) !== JSON.stringify(lock)
  lock = next
  if (next) talk.setLockState(next.on, next.unlocked)
  scheduleExpiry()
  if (changed) for (const listener of listeners) listener()
  // Unlocked or locked here: everything on screen may show more, or less.
  if (lock && wasLocked !== isLocked(lock)) emitLocal('resync')
}

/** When the idle time runs out, read the lock again (a request then doesn't keep it open). */
function scheduleExpiry() {
  if (expiry) clearTimeout(expiry)
  expiry = null
  if (!lock?.on || !lock.unlocked || !lock.until) return
  const wait = Date.parse(lock.until) - Date.now() + 1500
  if (Number.isNaN(wait)) return
  expiry = setTimeout(() => void refreshLock(), Math.max(1000, Math.min(wait, 2 ** 31 - 1)))
}

export function getLock(): LockView | null {
  return lock
}

export function useLock(): LockView | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => lock,
  )
}

export function useLocked(): boolean {
  return isLocked(useLock())
}

export async function refreshLock(): Promise<LockView | null> {
  try {
    const body = await hubJson<{ lock: LockView }>('/api/lock')
    publish(body.lock)
  } catch {
    // Unreachable: keep what we knew.
  }
  return lock
}

// Any 423: locked here (a 423 for a change that needs the passcode again says nothing new).
setLockedHandler((reason) => {
  if (reason === 'passcode-needed') return
  if (lock && !isLocked(lock)) publish({ ...lock, on: true, unlocked: false, until: null })
  else if (!lock) void refreshLock()
})

// MARK: Unlocking

/** A passcode typed on the sheet (or kept behind Face ID). */
export async function unlockWithPasscode(passcode: string): Promise<UnlockOutcome> {
  try {
    const body = await hubJson<{ lock: LockView }>('/api/lock/unlock', { method: 'POST', body: { passcode } })
    publish(body.lock)
    return { kind: 'unlocked', lock: body.lock }
  } catch (error) {
    return outcomeOf(error)
  }
}

export type FaceIdResult = UnlockOutcome | { kind: 'cancelled' }

/**
 * Face ID, then the passcode kept behind it. A kept passcode the hub calls wrong (changed on the
 * Mac since) is forgotten; the owner types the new one and it's kept again.
 */
export async function unlockWithFaceId(): Promise<FaceIdResult> {
  const passcode = await talk.biometricPasscode('Unlock your memories, reminders and chats')
  if (!passcode) return { kind: 'cancelled' }
  const outcome = await unlockWithPasscode(passcode)
  if (outcome.kind === 'wrong') talk.forgetBiometricPasscode()
  return outcome
}

export function biometryName(): string | null {
  const kind = talk.biometry()
  return kind === 'faceID' ? 'Face ID' : kind === 'touchID' ? 'Touch ID' : kind === 'opticID' ? 'Optic ID' : null
}

/** Face ID is set up for this hub: a passcode is kept behind it. */
export function faceIdReady(): boolean {
  return biometryName() !== null && talk.hasBiometricPasscode()
}

/** `reading`: the romaji under Japanese words (only when Japanese was asked for). */
export type Phrase = { phrase: string; lang: 'en' | 'jp'; reading?: string; expiresAt: string }

export async function askPhrase(lang?: 'en' | 'jp'): Promise<Phrase> {
  return hubJson<Phrase>(`/api/lock/phrase${lang ? `?lang=${lang}` : ''}`)
}

/** Records the owner saying the phrase (6 s at most) and sends it. */
export async function unlockWithPhrase(onLevel: (level: number) => void): Promise<UnlockOutcome | { kind: 'cancelled' } | { kind: 'silent' }> {
  let clip
  try {
    clip = await talk.recordClip(PHRASE_SECONDS, onLevel)
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    if (/cancel/i.test(message)) return { kind: 'cancelled' }
    return { kind: 'failed', message: message || 'The microphone didn’t start.' }
  }
  if (!clip.heard) {
    talk.discardClip(clip.path)
    return { kind: 'silent' }
  }
  const reply = await talk.postClip(clip.path, '/api/lock/unlock', 'POST', '{}')
  const outcome = unlockOutcome(reply.status, reply.body)
  if (outcome.kind === 'unlocked') publish(outcome.lock)
  return outcome
}

export async function lockNow(): Promise<void> {
  try {
    const body = await hubJson<{ lock: LockView }>('/api/lock/lock', { method: 'POST' })
    publish(body.lock)
  } catch {
    await refreshLock()
  }
}

// MARK: Settings

/** On or off. Off (and on, from a locked phone) needs the passcode: `passcode-needed` asks for it. */
export async function setLockOn(on: boolean, passcode?: string): Promise<LockView> {
  const body = await hubJson<{ lock: LockView }>('/api/lock/settings', { method: 'PATCH', body: passcode ? { on, passcode } : { on } })
  publish(body.lock)
  return body.lock
}

export async function setIdleMinutes(idleMinutes: number): Promise<LockView> {
  const body = await hubJson<{ lock: LockView }>('/api/lock/settings', { method: 'PATCH', body: { idleMinutes } })
  publish(body.lock)
  return body.lock
}

/** A new passcode, with the current one. The phone can't set the first one (the Mac does). */
export async function changePasscode(current: string, passcode: string): Promise<LockView> {
  const body = await hubJson<{ lock: LockView }>('/api/lock/passcode', { method: 'POST', body: { passcode, current } })
  publish(body.lock)
  // A passcode kept behind Face ID is the old one now.
  if (talk.hasBiometricPasscode()) talk.saveBiometricPasscode(passcode)
  return body.lock
}

export async function loadVoices(): Promise<VoiceStatus> {
  const status = await hubJson<VoiceStatus>('/api/voice-id')
  publish(status.lock)
  return status
}

/** A HubError from the unlock route, as an outcome. */
export function outcomeOf(error: unknown): UnlockOutcome {
  if (error instanceof HubError) return unlockOutcome(error.status, JSON.stringify({ ...error.data, error: error.message, reason: error.reason }))
  return { kind: 'failed', message: 'That didn’t work. Try again.' }
}
