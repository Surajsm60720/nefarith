import { describe, expect, it } from 'vitest'
import {
  enrolHeaders,
  GUEST_LINES,
  isLocked,
  lineResult,
  linesFor,
  minutesText,
  MORE_LINES,
  OWNER_LINES,
  samplesText,
  unlockOutcome,
  untilText,
  validPasscode,
  waitText,
  wrongText,
  type Line,
} from './lockWords'

describe('reading lines', () => {
  it('uses the Mac’s and the web’s lines', () => {
    expect(OWNER_LINES[0]).toEqual({ text: "Morning. Could you check what's on my calendar today?" })
    expect(GUEST_LINES[3]).toEqual({ text: 'お邪魔しています。何の話をしていたんですか？', reading: 'Ojama shite imasu. Nan no hanashi o shite itan desu ka?' })
    expect(MORE_LINES[2]).toEqual({ text: "Can you turn it down a little? It's too loud." })
  })

  it('has the owner read three English and three Japanese lines, others two and two', () => {
    const japanese = (line: Line) => /[぀-ヿ一-龯]/.test(line.text)
    expect(OWNER_LINES.filter(japanese)).toHaveLength(3)
    expect(OWNER_LINES.filter((line) => !japanese(line))).toHaveLength(3)
    expect(GUEST_LINES.filter(japanese)).toHaveLength(2)
    expect(MORE_LINES.filter(japanese)).toHaveLength(2)
    expect(linesFor({ kind: 'guest', name: 'Aki' })).toBe(GUEST_LINES)
  })

  it('gives every Japanese line its romaji, and no English one', () => {
    for (const line of [...OWNER_LINES, ...GUEST_LINES, ...MORE_LINES]) {
      if (/[぀-ヿ一-龯]/.test(line.text)) expect(line.reading).toMatch(/^[\x20-\x7e\u00c0-\u017f]+$/)
      else expect(line.reading).toBeUndefined()
    }
  })

  it('names the voice for the hub: new, then the one the first line made', () => {
    expect(enrolHeaders({ kind: 'owner' }, null)).toEqual({ 'x-nef-profile': 'new-owner', 'x-nef-device-kind': 'iphone' })
    expect(enrolHeaders({ kind: 'owner' }, 7)['x-nef-profile']).toBe('7')
    expect(enrolHeaders({ kind: 'guest', name: ' Aki Sato ' }, null)['x-nef-profile']).toBe('new-guest:Aki%20Sato')
    expect(enrolHeaders({ kind: 'guest', name: 'ゆき' }, null)['x-nef-profile']).toBe(`new-guest:${encodeURIComponent('ゆき')}`)
    expect(enrolHeaders({ kind: 'more', profileId: 3, name: 'Suraj' }, null)['x-nef-profile']).toBe('3')
  })

  it('reads the hub’s answer to a line', () => {
    expect(lineResult(200, JSON.stringify({ profileId: 4, samples: { iphone: 1 }, quality: { ok: true } }))).toEqual({ kind: 'kept', profileId: 4 })
    expect(lineResult(422, JSON.stringify({ reason: 'too-short', quality: { note: 'That was too short.' } }))).toEqual({ kind: 'again', note: 'That was too short.' })
    expect(lineResult(423, '{"error":"locked","reason":"unlock-needed"}')).toEqual({ kind: 'locked' })
    expect(lineResult(503, '{"reason":"loading"}').kind).toBe('failed')
    expect(lineResult(0, '').kind).toBe('failed')
  })

  it('counts recordings per kind of device', () => {
    expect(samplesText({ mac: 5, iphone: 3, browser: 0 })).toBe('Recordings: Mac 5 · iPhone 3')
    expect(samplesText({})).toBe('No recordings yet')
  })
})

describe('the lock', () => {
  const lock = { on: true, unlocked: false, until: null, hasPasscode: true, idleMinutes: 10 }

  it('is locked only when on and not unlocked here', () => {
    expect(isLocked(lock)).toBe(true)
    expect(isLocked({ ...lock, unlocked: true })).toBe(false)
    expect(isLocked({ ...lock, on: false })).toBe(false)
    expect(isLocked(null)).toBe(false)
  })

  it('reads the unlock answers', () => {
    expect(unlockOutcome(200, JSON.stringify({ lock: { ...lock, unlocked: true } }))).toEqual({ kind: 'unlocked', lock: { ...lock, unlocked: true } })
    expect(unlockOutcome(401, '{"reason":"wrong","triesLeft":2}')).toEqual({ kind: 'wrong', triesLeft: 2 })
    expect(unlockOutcome(429, '{"reason":"wait","retryAfter":300}')).toEqual({ kind: 'wait', retryAfter: 300 })
    expect(unlockOutcome(401, '{"reason":"not-owner"}')).toEqual({ kind: 'voice', message: 'That didn’t sound like you. Use your passcode.' })
    expect(unlockOutcome(401, '{"reason":"unsure"}').kind).toBe('voice')
    expect(unlockOutcome(401, '{"reason":"not-heard"}').kind).toBe('voice')
    expect(unlockOutcome(409, '{"reason":"no-passcode"}')).toEqual({ kind: 'failed', message: 'Set your passcode in the Nefarith app on your Mac.' })
  })

  it('words waits, tries and times', () => {
    expect(waitText(60)).toBe('Too many tries. Try again in 1 minute.')
    expect(waitText(300)).toBe('Too many tries. Try again in 5 minutes.')
    expect(waitText(30)).toBe('Too many tries. Try again in 30 seconds.')
    expect(wrongText(1)).toBe('Wrong passcode. 1 try left before a wait.')
    expect(wrongText(0)).toBe('Wrong passcode.')
    expect(minutesText(1)).toBe('1 minute')
    expect(minutesText(120)).toBe('2 hours')
    expect(validPasscode('1234')).toBe(true)
    expect(validPasscode('123')).toBe(false)
    expect(validPasscode('123456789')).toBe(false)
    const until = new Date(Date.UTC(2026, 11, 11, 12, 5)).toISOString()
    const text = untilText({ ...lock, unlocked: true, until }, Date.parse(until) - 60_000)
    // In whatever zone the tests run: the phone's own clock time.
    const local = new Date(until)
    expect(text).toBe(`Locks again at ${local.getHours()}:${String(local.getMinutes()).padStart(2, '0')} if you’re away`)
    expect(untilText({ ...lock, unlocked: true, until }, Date.parse(until) + 1)).toBeNull()
  })
})
