/**
 * The pure parts of Settings › Your voice and the unlock sheet: the lines read to set up a voice
 * (the same as the Mac's `YourVoicePane.swift` and the web's `voiceId.ts`), the hub's headers for a
 * recording, and what each answer means to the owner. No native or network code, so it's tested
 * (lockWords.test.ts). Contract: docs/apps/ARCHITECTURE.md › Knowing your voice, the lock, and interrupting.
 */

export type LockView = { on: boolean; unlocked: boolean; until: string | null; hasPasscode: boolean; idleMinutes: number }

export type DeviceKind = 'mac' | 'iphone' | 'browser'
export type VoiceProfile = { id: number; name: string; role: 'owner' | 'guest'; samples: Record<DeviceKind, number>; updated: string }
export type VoiceStatus = {
  enabled: boolean
  model: { status: string; ready: boolean }
  profiles: VoiceProfile[]
  lock: LockView
  session: { kind: string; deviceKind: string }
}

/** Private things are hidden from this phone right now. */
export function isLocked(lock: LockView | null | undefined): boolean {
  return Boolean(lock?.on && !lock.unlocked)
}

// MARK: Reading lines

/** A line to read out loud; a Japanese one carries its romaji (`reading`), shown under it. */
export type Line = { text: string; reading?: string }

/**
 * The owner reads six, three in English and three in Japanese: the same voice scores lower across
 * languages, so she needs both. Anyone else, and "more lines", four (two of each).
 */
export const OWNER_LINES: Line[] = [
  { text: "Morning. Could you check what's on my calendar today?" },
  { text: '今日はちょっと疲れたけど、まあ大丈夫。', reading: 'Kyō wa chotto tsukareta kedo, mā daijōbu.' },
  { text: 'Remind me to call the bank at four this afternoon.' },
  { text: '明日の朝、七時に起こしてくれる？', reading: 'Ashita no asa, shichiji ni okoshite kureru?' },
  { text: "That's not what I meant. Let me say it another way." },
  { text: '静かな音楽をかけて。メールを書いてるから。', reading: 'Shizuka na ongaku o kakete. Mēru o kaiteru kara.' },
]

export const GUEST_LINES: Line[] = [
  { text: "Hi. Could you tell me what the weather's like today?" },
  { text: 'はじめまして。今日はちょっと遊びに来ました。', reading: 'Hajimemashite. Kyō wa chotto asobi ni kimashita.' },
  { text: "I'm just visiting. What were you two talking about?" },
  { text: 'お邪魔しています。何の話をしていたんですか？', reading: 'Ojama shite imasu. Nan no hanashi o shite itan desu ka?' },
]

/** More lines for a voice already set up: two English, two Japanese, not the first ones read. */
export const MORE_LINES: Line[] = [
  { text: 'Play something quiet while I finish this email.' },
  { text: '今夜は何を食べようかな。', reading: "Kon'ya wa nani o tabeyō ka na." },
  { text: "Can you turn it down a little? It's too loud." },
  { text: 'それ、あとでもう一回教えて。', reading: 'Sore, ato de mō ikkai oshiete.' },
]

/** How long one line may take; most finish sooner, when the reader stops. */
export const LINE_SECONDS = 7
/** The unlock words: two words, 8 s at most on the hub; the phone stops at 6. */
export const PHRASE_SECONDS = 6

export type EnrolWho = { kind: 'owner' } | { kind: 'guest'; name: string } | { kind: 'more'; profileId: number; name: string }

export function linesFor(who: EnrolWho): Line[] {
  return who.kind === 'owner' ? OWNER_LINES : who.kind === 'guest' ? GUEST_LINES : MORE_LINES
}

/** Who a recording is for, as `x-nef-profile`: once the first line is kept, the rest go to that voice. */
export function profileHeader(who: EnrolWho, keptProfileId: number | null): string {
  if (keptProfileId != null) return String(keptProfileId)
  if (who.kind === 'owner') return 'new-owner'
  if (who.kind === 'guest') return `new-guest:${encodeURIComponent(who.name.trim().slice(0, 64))}`
  return String(who.profileId)
}

export function enrolHeaders(who: EnrolWho, keptProfileId: number | null): Record<string, string> {
  return { 'x-nef-profile': profileHeader(who, keptProfileId), 'x-nef-device-kind': 'iphone' }
}

export type LineResult = { kind: 'kept'; profileId: number } | { kind: 'again'; note: string } | { kind: 'locked' } | { kind: 'failed'; message: string }

/** The hub's answer to one line (`POST /api/voice-id/samples`). */
export function lineResult(status: number, body: string): LineResult {
  const json = parse(body)
  if (status === 200 && typeof json.profileId === 'number') return { kind: 'kept', profileId: json.profileId }
  if (status === 422) {
    const quality = json.quality as { note?: unknown } | undefined
    return { kind: 'again', note: typeof quality?.note === 'string' ? quality.note : 'That was too short. Read the whole line.' }
  }
  if (status === 423) return { kind: 'locked' }
  if (status === 409 && json.reason === 'owner-exists') return { kind: 'failed', message: 'Your voice is set up already. Use “Read more lines” instead.' }
  if (status === 503)
    return {
      kind: 'failed',
      message: json.reason === 'loading' ? 'The voice model is still loading on your Mac. Try again in a minute.' : 'The voice model isn’t running on your Mac.',
    }
  if (status === 0) return { kind: 'failed', message: 'Can’t reach your Mac right now.' }
  return { kind: 'failed', message: typeof json.error === 'string' && json.error ? json.error : 'That didn’t work. Try again.' }
}

/** "Mac 5 · iPhone 3", leaving out kinds with none; "No recordings yet" when empty. */
export function samplesText(samples: Partial<Record<DeviceKind, number>>): string {
  const names: [DeviceKind, string][] = [
    ['mac', 'Mac'],
    ['iphone', 'iPhone'],
    ['browser', 'Browser'],
  ]
  const parts = names.filter(([kind]) => (samples[kind] ?? 0) > 0).map(([kind, name]) => `${name} ${samples[kind]}`)
  return parts.length ? `Recordings: ${parts.join(' · ')}` : 'No recordings yet'
}

// MARK: The lock

export const IDLE_CHOICES = [1, 5, 10, 15, 30, 60, 120, 240]

export function minutesText(minutes: number): string {
  if (minutes % 60 === 0) return minutes === 60 ? '1 hour' : `${minutes / 60} hours`
  return minutes === 1 ? '1 minute' : `${minutes} minutes`
}

/** "Too many tries. Try again in 5 minutes." */
export function waitText(seconds: number): string {
  if (seconds < 60) return `Too many tries. Try again in ${Math.max(1, Math.ceil(seconds))} seconds.`
  const minutes = Math.ceil(seconds / 60)
  return `Too many tries. Try again in ${minutes === 1 ? '1 minute' : `${minutes} minutes`}.`
}

export type UnlockOutcome =
  | { kind: 'unlocked'; lock: LockView }
  | { kind: 'wrong'; triesLeft: number }
  | { kind: 'wait'; retryAfter: number }
  | { kind: 'voice'; message: string }
  | { kind: 'failed'; message: string }

/** The hub's answer to `POST /api/lock/unlock` (a passcode or the phrase), in the owner's words. */
export function unlockOutcome(status: number, body: string): UnlockOutcome {
  const json = parse(body)
  if (status === 200 && json.lock && typeof json.lock === 'object') return { kind: 'unlocked', lock: json.lock as LockView }
  if (status === 429) return { kind: 'wait', retryAfter: typeof json.retryAfter === 'number' ? json.retryAfter : 60 }
  if (status === 401 && json.reason === 'wrong') return { kind: 'wrong', triesLeft: typeof json.triesLeft === 'number' ? json.triesLeft : 0 }
  if (status === 401 && (json.reason === 'not-owner' || json.reason === 'unsure')) return { kind: 'voice', message: 'That didn’t sound like you. Use your passcode.' }
  if (status === 401 && json.reason === 'not-heard') return { kind: 'voice', message: 'That didn’t match the words. Try new ones, or use your passcode.' }
  if (status === 400 && json.reason === 'too-long') return { kind: 'voice', message: 'Say just the two words.' }
  if (status === 409 && json.reason === 'no-phrase') return { kind: 'voice', message: 'Those words ran out. Try new ones.' }
  if (status === 409 && json.reason === 'no-passcode') return { kind: 'failed', message: 'Set your passcode in the Nefarith app on your Mac.' }
  if (status === 0) return { kind: 'failed', message: 'Can’t reach your Mac right now.' }
  return { kind: 'failed', message: typeof json.error === 'string' && json.error ? json.error : 'That didn’t work. Try again.' }
}

/** "Wrong passcode. 3 tries left." */
export function wrongText(triesLeft: number): string {
  if (triesLeft <= 0) return 'Wrong passcode.'
  return `Wrong passcode. ${triesLeft === 1 ? '1 try' : `${triesLeft} tries`} left before a wait.`
}

export function validPasscode(digits: string): boolean {
  return /^\d{4,8}$/.test(digits)
}

/** Locks again at 18:40 if you're away (the hub's `until`, in this phone's time). */
export function untilText(lock: LockView, now = Date.now()): string | null {
  if (!lock.on || !lock.unlocked || !lock.until) return null
  const at = Date.parse(lock.until)
  if (Number.isNaN(at) || at <= now) return null
  const date = new Date(at)
  const time = `${date.getHours()}:${String(date.getMinutes()).padStart(2, '0')}`
  return `Locks again at ${time} if you’re away`
}

function parse(body: string): Record<string, unknown> {
  try {
    const value = JSON.parse(body) as unknown
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}
