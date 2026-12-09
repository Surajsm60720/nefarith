import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { audio, bucketTitle, bucketWords, rangeDays, duration, eventTime, eventTokens, money, percent, rangeQuery, rangeTimes, rangeWords, readChoice, tokens, type UsageEvent } from './logsFormat'

// Local days are the device's: run these in a zone with a half-hour offset and no DST.
// (Node's process, typed here because the app's types describe the phone's.)
const env = (globalThis as unknown as { process: { env: Record<string, string | undefined> } }).process.env
const zone = env.TZ
beforeAll(() => {
  env.TZ = 'Asia/Kolkata'
})
afterAll(() => {
  env.TZ = zone
})

// 9 Dec 2026, 10:00 in Kolkata (04:30 UTC).
const now = new Date('2026-12-09T04:30:00.000Z')

describe('rangeTimes', () => {
  it('24 hours runs back a day from now', () => {
    const { from, to } = rangeTimes({ preset: '24h' }, now)
    expect(from.toISOString()).toBe('2026-12-08T04:30:00.000Z')
    expect(to.toISOString()).toBe(now.toISOString())
  })

  it('7 days is today and the six days before it, from local midnight', () => {
    const { from, to } = rangeTimes({ preset: '7d' }, now)
    // 3 Dec 00:00 in Kolkata is 2 Dec 18:30 UTC.
    expect(from.toISOString()).toBe('2026-12-02T18:30:00.000Z')
    expect(to.toISOString()).toBe(now.toISOString())
  })

  it('30 and 90 days count whole local days the same way', () => {
    expect(rangeTimes({ preset: '30d' }, now).from.toISOString()).toBe('2026-11-09T18:30:00.000Z')
    expect(rangeTimes({ preset: '90d' }, now).from.toISOString()).toBe('2026-09-10T18:30:00.000Z')
  })

  it('custom days run from the first day’s midnight to the midnight after the last', () => {
    const { from, to } = rangeTimes({ preset: 'custom', start: '2026-11-01', end: '2026-11-30' }, now)
    expect(from.toISOString()).toBe('2026-10-31T18:30:00.000Z')
    expect(to.toISOString()).toBe('2026-11-30T18:30:00.000Z')
  })

  it('a custom range ending today runs to tonight’s midnight, and days picked backwards are put in order', () => {
    const { from, to } = rangeTimes({ preset: 'custom', start: '2026-12-09', end: '2026-12-07' }, now)
    expect(from.toISOString()).toBe('2026-12-06T18:30:00.000Z')
    expect(to.toISOString()).toBe('2026-12-09T18:30:00.000Z')
  })

  it('a custom range with no days yet is the last 7 days', () => {
    const { from, to } = rangeTimes({ preset: 'custom' }, now)
    expect(from.toISOString()).toBe('2026-12-02T18:30:00.000Z')
    expect(to.toISOString()).toBe('2026-12-09T18:30:00.000Z')
  })

  it('sends the range and the zone', () => {
    expect(rangeQuery({ preset: '24h' }, 'Asia/Kolkata', now)).toBe('from=2026-12-08T04%3A30%3A00.000Z&to=2026-12-09T04%3A30%3A00.000Z&tz=Asia%2FKolkata')
  })
})

describe('readChoice', () => {
  it('reads back what was saved, and falls back to 24 hours', () => {
    expect(readChoice(JSON.stringify({ preset: '90d' }))).toEqual({ preset: '90d' })
    expect(readChoice(JSON.stringify({ preset: 'custom', start: '2026-11-01', end: '2026-11-03' }))).toEqual({ preset: 'custom', start: '2026-11-01', end: '2026-11-03' })
    expect(readChoice(JSON.stringify({ preset: 'custom', start: 'soon' }))).toEqual({ preset: 'custom' })
    expect(readChoice(JSON.stringify({ preset: 'week' }))).toEqual({ preset: '24h' })
    expect(readChoice('not json')).toEqual({ preset: '24h' })
    expect(readChoice(undefined)).toEqual({ preset: '24h' })
  })
})

describe('words', () => {
  it('names ranges as the Mac does', () => {
    expect(rangeWords({ preset: '24h' }, null, now)).toBe('The last 24 hours')
    expect(rangeWords({ preset: '7d' }, null, now)).toBe('Today and the 6 days before')
    expect(rangeWords({ preset: 'custom', start: '2026-11-01', end: '2026-11-30' }, null, now)).toBe('1 Nov 2026 to 30 Nov 2026')
    expect(rangeWords({ preset: 'custom', start: '2026-12-01', end: '2026-12-01' }, null, now)).toBe('1 Dec 2026')
    expect(rangeWords({ preset: 'custom' }, null, now)).toBe('3 Dec 2026 to 9 Dec 2026')
  })

  it('says when the hub cut a custom range to 400 days', () => {
    const choice = { preset: 'custom' as const, start: '2024-01-01', end: '2026-11-30' }
    const to = rangeTimes(choice, now).to.toISOString()
    // The hub keeps the end and starts 400 days before it: 27 Oct 2025 00:00 local.
    const reported = { from: new Date(Date.parse(to) - 400 * 86_400_000).toISOString(), to }
    expect(rangeWords(choice, reported, now)).toBe('27 Oct 2025 to 30 Nov 2026 (400 days at most)')
    // A report that matches what was picked says the picked days.
    expect(rangeWords(choice, { from: rangeTimes(choice, now).from.toISOString(), to }, now)).toBe('1 Jan 2024 to 30 Nov 2026')
  })

  it('reads the days a reported range covers', () => {
    expect(rangeDays({ from: '2026-11-30T18:30:00.000Z', to: '2026-12-05T18:30:00.000Z' })).toEqual({ start: '2026-12-01', end: '2026-12-05' })
  })

  it('names buckets', () => {
    expect(bucketWords('2026-12-08T14')).toBe('14:00')
    expect(bucketWords('2026-12-08')).toBe('8 Dec')
    expect(bucketWords('2026-11')).toBe('Nov 2026')
    expect(bucketTitle('2026-12-08T23')).toBe('8 Dec, 23:00–00:00')
    expect(bucketTitle('2026-12-08')).toBe('8 Dec 2026')
  })

  it('times events', () => {
    expect(eventTime('2026-12-09T04:07:37.948Z', false)).toBe('09:37:37')
    expect(eventTime('2026-12-09T04:07:37.948Z', true)).toBe('9 Dec, 09:37')
  })
})

describe('money', () => {
  it('shows up to four significant digits under a cent and never rounds a cost to $0.00', () => {
    expect(money(0.004213)).toBe('$0.004213')
    expect(money(0.00065628)).toBe('$0.0006563')
    expect(money(0.0000533)).toBe('$0.0000533')
    expect(money(4e-7)).toBe('$0.0000004')
    expect(money(0.0099999)).toBe('$0.01')
    expect(money(0)).toBe('$0.00')
  })

  it('shows two decimals from a cent up, whole dollars from $100', () => {
    expect(money(1.3599293)).toBe('$1.36')
    expect(money(0.01)).toBe('$0.01')
    expect(money(99.994)).toBe('$99.99')
    expect(money(99.996)).toBe('$100')
    expect(money(0.019)).toBe('$0.02')
    expect(money(1234.5)).toBe('$1,235')
    expect(money(null)).toBe('–')
  })
})

describe('tokens, durations, audio', () => {
  it('tokens', () => {
    expect(tokens(1234)).toBe('1,234')
    expect(tokens(12_345)).toBe('12.3K')
    expect(tokens(85_213)).toBe('85.2K')
    expect(tokens(895_400)).toBe('895K')
    expect(tokens(999_960)).toBe('1M')
    expect(tokens(1_200_000)).toBe('1.2M')
    expect(tokens(4_437_824)).toBe('4.4M')
  })

  it('durations', () => {
    expect(duration(850)).toBe('850 ms')
    expect(duration(1400)).toBe('1.4 s')
    expect(duration(12_400)).toBe('12 s')
    expect(duration(125_000)).toBe('2 min 5 s')
    expect(duration(6_934_098)).toBe('1 h 56 min')
    expect(duration(null)).toBe('–')
  })

  it('audio turns to minutes past 90 seconds, hours past 90 minutes', () => {
    expect(audio(6_100)).toBe('6.1 s')
    expect(audio(16_100)).toBe('16 s')
    expect(audio(90_000)).toBe('90 s')
    expect(audio(300_000)).toBe('5 min')
    expect(audio(2_850_800)).toBe('48 min')
    expect(audio(6_000_000)).toBe('1.7 h')
  })

  it('percent', () => {
    expect(percent(1.176, 1.36)).toBe('86%')
    expect(percent(0.001, 1.36)).toBe('<1%')
    expect(percent(0, 1.36)).toBe('0%')
  })
})

describe('eventTokens', () => {
  const base = { input_tokens: 4, output_tokens: 63, cache_read_tokens: null, cache_write_tokens: null, cache_write_1h_tokens: null } as unknown as UsageEvent

  it('reads cache tokens from meta for older replies (written ones kept for an hour)', () => {
    const parts = eventTokens({ ...base, meta: JSON.stringify({ cacheReadTokens: 13918, cacheWriteTokens: 2426 }) })
    expect(parts).toEqual({ input: 4, output: 63, cacheRead: 13918, cacheWrite5m: 0, cacheWrite1h: 2426 })
  })

  it('uses the parts the hub sends', () => {
    const tokens = { input: 1, output: 2, cacheRead: 3, cacheWrite5m: 4, cacheWrite1h: 5 }
    expect(eventTokens({ ...base, tokens, meta: JSON.stringify({ cacheReadTokens: 99 }) })).toEqual(tokens)
  })

  it('sums every request when the reply logged them', () => {
    const meta = JSON.stringify({ requests: [[10, 20, 30, 40, 50], [1, 2, 3, 4, 5]] })
    expect(eventTokens({ ...base, meta })).toEqual({ input: 11, output: 22, cacheRead: 33, cacheWrite5m: 44, cacheWrite1h: 55 })
  })

  it('splits columns into 5-minute and 1-hour writes', () => {
    const parts = eventTokens({ ...base, cache_read_tokens: 100, cache_write_tokens: 500, cache_write_1h_tokens: 200, meta: null })
    expect(parts).toEqual({ input: 4, output: 63, cacheRead: 100, cacheWrite5m: 300, cacheWrite1h: 200 })
  })

  it('has nothing for an event without tokens', () => {
    expect(eventTokens({ ...base, input_tokens: null, output_tokens: null, meta: null })).toBeNull()
  })
})
