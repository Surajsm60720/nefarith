/**
 * The Logs' pure parts: the range the owner picked as from/to times, and the money, token and
 * time formats the spec fixes (tmp/logs-work/LOGS-SPEC.md, shared with the Mac's Logs). No
 * native imports, so vitest can run it.
 */

// MARK: Ranges

export type RangePreset = '24h' | '7d' | '30d' | '90d' | 'custom'

/** A custom range: whole local days, end day included ("2026-12-01"). */
export type RangeChoice = { preset: RangePreset; start?: string; end?: string }

export const RANGE_PRESETS: { value: RangePreset; label: string }[] = [
  { value: '24h', label: '24 hours' },
  { value: '7d', label: '7 days' },
  { value: '30d', label: '30 days' },
  { value: '90d', label: '90 days' },
  { value: 'custom', label: 'Custom' },
]

const DAY_MS = 86_400_000
const PRESET_DAYS: Record<Exclude<RangePreset, '24h' | 'custom'>, number> = { '7d': 7, '30d': 30, '90d': 90 }

/** "2026-12-09" for a local date. */
export function dayString(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** Local midnight of "2026-12-09"; null if it isn't a day. */
export function parseDay(day: string | undefined): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day ?? '')
  if (!match) return null
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  return Number.isNaN(date.getTime()) || dayString(date) !== day ? null : date
}

/** Local midnight `days` after `date` (DST-safe: by calendar, not by 24-hour steps). */
export function addDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days)
}

export function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate())
}

/**
 * The times a choice covers, in this device's time zone (as the Mac's Logs, apps/web/src/logs.ts).
 * 24 hours: the last 24 hours. 7/30/90 days: that many whole local days, today included (up to
 * now), so each day in the chart and under Breakdown › Day is a whole day. Custom: the start
 * day's midnight to the midnight after the end day.
 */
export function rangeTimes(choice: RangeChoice, now = new Date()): { from: Date; to: Date } {
  if (choice.preset === '24h') return { from: new Date(now.getTime() - DAY_MS), to: now }
  if (choice.preset === 'custom') {
    const { start, end } = customDays(choice, now)
    return { from: parseDay(start)!, to: addDays(parseDay(end)!, 1) }
  }
  return { from: addDays(startOfDay(now), -(PRESET_DAYS[choice.preset] - 1)), to: now }
}

/** A custom choice's days, in order; the last 7 days when it has none yet. */
export function customDays(choice: RangeChoice, now = new Date()): { start: string; end: string } {
  const today = startOfDay(now)
  let start = parseDay(choice.start) ? choice.start! : dayString(addDays(today, -6))
  let end = parseDay(choice.end) ? choice.end! : dayString(today)
  if (start > end) [start, end] = [end, start]
  return { start, end }
}

/** The longest range the hub reports in one go; it cuts a longer one to this many days before its end. */
export const MAX_RANGE_DAYS = 400

/** The local days a range the hub reported on covers, the end day included. */
export function rangeDays(range: { from: string; to: string }): { start: string; end: string } {
  const from = Date.parse(range.from)
  const to = Date.parse(range.to)
  return { start: dayString(new Date(from)), end: dayString(new Date(Math.max(from, to - 1))) }
}

/** "1 Dec 2026", or "1 Dec 2026 to 5 Dec 2026". */
export function daysWords({ start, end }: { start: string; end: string }): string {
  return start === end ? longDay(start) : `${longDay(start)} to ${longDay(end)}`
}

/** Whether new events can still land in the range (it reaches the present). */
export function rangeIsLive(choice: RangeChoice, now = new Date()): boolean {
  return rangeTimes(choice, now).to.getTime() >= now.getTime() - 60_000
}

/** A saved choice read back; the last 24 hours if there's none (as on the Mac). */
export function readChoice(saved: string | undefined): RangeChoice {
  try {
    const value = saved ? (JSON.parse(saved) as Partial<RangeChoice>) : null
    if (value && RANGE_PRESETS.some((preset) => preset.value === value.preset)) {
      const choice: RangeChoice = { preset: value.preset! }
      if (parseDay(value.start)) choice.start = value.start
      if (parseDay(value.end)) choice.end = value.end
      return choice
    }
  } catch {
    // Not ours: fall through to the default.
  }
  return { preset: '24h' }
}

/** The query every Logs request sends: the range as ISO UTC and the viewer's zone. */
export function rangeQuery(choice: RangeChoice, timeZone: string | undefined, now = new Date()): string {
  const { from, to } = rangeTimes(choice, now)
  const parts = [`from=${encodeURIComponent(from.toISOString())}`, `to=${encodeURIComponent(to.toISOString())}`]
  if (timeZone) parts.push(`tz=${encodeURIComponent(timeZone)}`)
  return parts.join('&')
}

/** This device's IANA zone, if the JS engine knows it (the hub uses its own otherwise). */
export function deviceTimeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined
  } catch {
    return undefined
  }
}

// MARK: Dates in words

export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
export const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

/** "3 Nov 2026" for "2026-11-03" ("3 Nov" without the year). */
export function longDay(day: string, withYear = true): string {
  const date = parseDay(day.slice(0, 10))
  if (!date) return day
  return withYear ? `${date.getDate()} ${MONTHS[date.getMonth()]} ${date.getFullYear()}` : `${date.getDate()} ${MONTHS[date.getMonth()]}`
}

/** "9 Dec" for a date. */
function shortDay(date: Date): string {
  return `${date.getDate()} ${MONTHS[date.getMonth()]}`
}

/** The range in words, as on the Mac: "The last 24 hours", "Today and the 6 days before", "1 Dec 2026 to 5 Dec 2026". */
export function rangeWords(choice: RangeChoice, reported?: { from: string; to: string } | null, now = new Date()): string {
  if (choice.preset === 'custom') {
    // The hub cut a longer range short: say which days it reported on.
    const wanted = rangeTimes(choice, now)
    if (reported && Date.parse(reported.from) > wanted.from.getTime() && Date.parse(reported.to) === wanted.to.getTime()) {
      return `${daysWords(rangeDays(reported))} (${MAX_RANGE_DAYS} days at most)`
    }
    return daysWords(customDays(choice, now))
  }
  if (choice.preset === '24h') return 'The last 24 hours'
  return `Today and the ${PRESET_DAYS[choice.preset] - 1} days before`
}

/** A series or breakdown key as the chart's axis and Breakdown say it: "14:00", "3 Dec", "Nov 2026". */
export function bucketWords(key: string): string {
  const hour = /^(\d{4}-\d{2}-\d{2})T(\d{2})$/.exec(key)
  if (hour) return `${hour[2]}:00`
  if (parseDay(key)) return longDay(key, false)
  const month = /^(\d{4})-(\d{2})$/.exec(key)
  if (month) return `${MONTHS[Number(month[2]) - 1] ?? month[2]} ${month[1]}`
  return key
}

/** A bucket as the chart's readout says it: "3 Dec, 14:00–15:00", "3 Dec 2026". */
export function bucketTitle(key: string): string {
  const hour = /^(\d{4}-\d{2}-\d{2})T(\d{2})$/.exec(key)
  if (hour) return `${longDay(hour[1]!, false)}, ${hour[2]}:00–${String((Number(hour[2]) + 1) % 24).padStart(2, '0')}:00`
  if (parseDay(key)) return longDay(key)
  return bucketWords(key)
}


/** An event's time: "14:05:09", or with its day in a range of several days ("8 Dec, 14:05"). */
export function eventTime(iso: string, withDay: boolean): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  const pad = (n: number) => String(n).padStart(2, '0')
  return withDay ? `${shortDay(date)}, ${pad(date.getHours())}:${pad(date.getMinutes())}` : `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

// MARK: Numbers

/**
 * Dollars as the spec fixes them (same as the Mac): under $0.01 up to four significant digits
 * ("$0.004213", "$0.0000512"), otherwise two decimals ("$1.36"), whole dollars with commas from
 * $100; a non-zero cost never shows as "$0.00".
 */
export function money(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '–'
  if (value === 0) return '$0.00'
  const sign = value < 0 ? '-' : ''
  const abs = Math.abs(value)
  if (abs < 0.01) return `${sign}$${fourSignificant(abs)}`
  // Rounded to the cent first, so $99.996 reads "$100" like every amount from $100 up.
  const cents = Math.round(abs * 100) / 100
  if (cents < 100) return `${sign}$${cents.toFixed(2)}`
  return `${sign}$${grouped(Math.round(abs))}`
}

/** 0.0000512 → "0.0000512", 0.0099999 → "0.01": four significant digits, no trailing zeros. */
function fourSignificant(abs: number): string {
  const digits = Math.max(0, 3 - Math.floor(Math.log10(abs)))
  const text = abs.toFixed(digits)
  return text.includes('.') ? text.replace(/0+$/, '').replace(/\.$/, '') : text
}

function grouped(value: number): string {
  const sign = value < 0 ? '-' : ''
  return sign + String(Math.abs(Math.round(value))).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

function compact(value: number, unit: number, suffix: string): string {
  const scaled = value / unit
  const text = Math.abs(scaled) >= 100 ? String(Math.round(scaled)) : trimZero(scaled.toFixed(1))
  return `${text}${suffix}`
}

/** Tokens and other counts: "1,234", "12.3K", "895K", "1.2M". */
export function tokens(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '–'
  const abs = Math.abs(value)
  if (abs < 10_000) return grouped(value)
  if (abs < 999_950) return compact(value, 1_000, 'K')
  if (abs < 999_950_000) return compact(value, 1_000_000, 'M')
  return compact(value, 1_000_000_000, 'B')
}

/** Counts in full: "1,209" (token counts under an opened row, so they match the Console). */
export function count(value: number | null | undefined): string {
  return value == null || !Number.isFinite(value) ? '–' : grouped(value)
}

function trimZero(text: string): string {
  return text.endsWith('.0') ? text.slice(0, -2) : text
}

/** Durations: "850 ms", "1.4 s", "12 s", "2 min 5 s", "1 h 4 min". */
export function duration(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return '–'
  if (ms < 1000) return `${Math.round(ms)} ms`
  if (ms < 10_000) return `${trimZero((ms / 1000).toFixed(1))} s`
  const seconds = Math.round(ms / 1000)
  if (seconds < 60) return `${seconds} s`
  if (seconds < 3600) {
    const rest = seconds % 60
    return rest ? `${Math.floor(seconds / 60)} min ${rest} s` : `${seconds / 60} min`
  }
  const minutes = Math.round(seconds / 60)
  const rest = minutes % 60
  return rest ? `${Math.floor(minutes / 60)} h ${rest} min` : `${minutes / 60} h`
}

/** Seconds of audio: "45 s" up to 90 s, then minutes ("12.5 min", "47 min"), then hours past 90 minutes ("1.6 h"). */
export function audio(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return '–'
  const seconds = ms / 1000
  if (seconds <= 90) return `${seconds < 10 ? trimZero(seconds.toFixed(1)) : Math.round(seconds)} s`
  const minutes = seconds / 60
  if (minutes <= 90) return `${minutes < 10 ? trimZero(minutes.toFixed(1)) : grouped(Math.round(minutes))} min`
  return `${trimZero((minutes / 60).toFixed(1))} h`
}

/** A share of a total: "86%", "<1%". */
export function percent(part: number, total: number): string {
  if (!total || !part) return '0%'
  const value = (part / total) * 100
  return value < 1 ? '<1%' : `${Math.round(value)}%`
}

/** "1 reply", "3 replies". */
export function plural(n: number, one: string, many: string): string {
  return `${count(n)} ${n === 1 ? one : many}`
}

// MARK: What the hub sends

export type TokenParts = { input: number; output: number; cacheRead: number; cacheWrite5m: number; cacheWrite1h: number }
/** `cacheWrite5m`/`cacheWrite1h`: the cache write's dollars by lifetime (hub 454c6b8 on). */
export type CostParts = { input: number; output: number; cacheRead: number; cacheWrite: number; cacheWrite5m?: number; cacheWrite1h?: number; total: number }

export type Bucket = {
  key: string
  label: string
  calls: number
  replies: number
  charsIn: number
  charsOut: number
  tokens: TokenParts
  cost: CostParts
  voiceClips: number
  voiceChars: number
  voiceAudioMs: number
}

type Spread = { avg: number | null; p50: number | null; p90: number | null }
type Clips = { clips: number; chars: number; audioMs: number; renderMs: number }

export type PriceModel = { id: string; name: string; confirmed: boolean; long?: { above: number } }

export type UsageReport = {
  range: { from: string; to: string; timeZone: string }
  granularity: 'hour' | 'day'
  prices: { asOf: string; source: string; models: PriceModel[] }
  totals: {
    calls: number
    replies: number
    errors: number
    unpriced: number
    charsIn: number
    charsOut: number
    tokens: TokenParts
    cost: CostParts
    requests: number
    requestsByTier: { standard: number; long: number }
    batchRequests: number
    ttftMs: Spread
    totalMs: Spread
    toolCalls: number
    connectorCalls: number
    pictures: { camera: number; screen: number }
    handoffs: number
    voice: Clips & { plays: number; byEngine: Record<string, Clips> }
    hearing: Clips & { failed: number }
  }
  series: Bucket[]
  byDay: Bucket[]
  byMonth: Bucket[]
  byCompanion: Bucket[]
  byChat: Bucket[]
  chats: number
  byModel: Bucket[]
  byPurpose: Bucket[]
}

export type UsageEvent = {
  id: string
  created_at: string
  kind: string
  ok: number
  agent_id: string | null
  thread_id: string | null
  provider: string | null
  model: string | null
  latency_ms: number | null
  ttft_ms: number | null
  input_tokens: number | null
  output_tokens: number | null
  cache_read_tokens?: number | null
  cache_write_tokens?: number | null
  cache_write_1h_tokens?: number | null
  chars: number | null
  chars_in?: number | null
  audio_ms?: number | null
  detail: string | null
  meta?: string | null
  purpose: 'reply' | 'gloss' | 'reminder' | null
  /** Its tokens part by part, summed over its requests (hub 454c6b8 on). */
  tokens?: TokenParts | null
  cost: CostParts | null
  estimatedUsd: number | null
  priceTier: 'standard' | 'long' | 'mixed' | null
  cacheTtl: '5m' | '1h' | 'both' | null
  cacheWrite5m: number | null
  cacheWrite1h: number | null
  requests: number | null
  toolCalls: number | null
  connectorCalls: number | null
  picture: 'camera' | 'screen' | null
  thinking: string | null
  analysis: string | null
  tools: string | null
}

/** Tokens in: everything sent (new input, cache read, cache writes). */
export function tokensIn(parts: TokenParts): number {
  return parts.input + parts.cacheRead + parts.cacheWrite5m + parts.cacheWrite1h
}

function meta(event: Pick<UsageEvent, 'meta'>): Record<string, unknown> {
  try {
    const value = event.meta ? (JSON.parse(event.meta) as unknown) : null
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0)

/**
 * One reply's tokens part by part, summed over its requests, read as the hub prices them
 * (apps/hub/usage.ts `eventRequests`) when the hub doesn't send `tokens`.
 */
export function eventTokens(event: UsageEvent): TokenParts | null {
  // The hub sends the parts itself; reading meta is for an older hub.
  if (event.tokens && (event.input_tokens != null || event.output_tokens != null || Object.values(event.tokens).some(Boolean))) return event.tokens
  const data = meta(event)
  if (Array.isArray(data.requests) && data.requests.length) {
    const sum: TokenParts = { input: 0, output: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 }
    for (const row of data.requests as unknown[]) {
      if (!Array.isArray(row)) continue
      sum.input += num(row[0])
      sum.output += num(row[1])
      sum.cacheRead += num(row[2])
      sum.cacheWrite5m += num(row[3])
      sum.cacheWrite1h += num(row[4])
    }
    return sum
  }
  const cacheRead = event.cache_read_tokens ?? (typeof data.cacheReadTokens === 'number' ? data.cacheReadTokens : null)
  const written = event.cache_write_tokens ?? (typeof data.cacheWriteTokens === 'number' ? data.cacheWriteTokens : null)
  if (event.input_tokens == null && event.output_tokens == null && cacheRead == null && written == null) return null
  const write1h = event.cache_write_1h_tokens ?? (event.cache_write_tokens == null ? (written ?? 0) : 0)
  return {
    input: event.input_tokens ?? 0,
    output: event.output_tokens ?? 0,
    cacheRead: cacheRead ?? 0,
    cacheWrite5m: Math.max(0, (written ?? 0) - write1h),
    cacheWrite1h: write1h,
  }
}

/** The speech engine behind a voice clip, as the hub groups them (older clips kept the voice name). */
export function speechEngine(event: Pick<UsageEvent, 'model' | 'provider'>): string {
  const model = event.model ?? ''
  if (model.startsWith('qwen')) return 'qwen3-tts'
  if (model === 'kokoro' || /^[a-z]{2}_[a-z]+$/.test(model)) return 'kokoro'
  return model || event.provider || 'unknown'
}

/** An engine's name in words. */
export function engineName(engine: string): string {
  if (engine === 'qwen3-tts') return 'Qwen3 TTS'
  if (engine === 'irodori') return 'Irodori TTS'
  // Clips from before 10 Dec 2026, when Kokoro was one of the voices.
  if (engine === 'kokoro') return 'Kokoro'
  return engine
}

/** Seconds heard for a hearing clip: its audio, or what its meta says. */
export function heardMs(event: Pick<UsageEvent, 'audio_ms' | 'meta'>): number | null {
  if (event.audio_ms != null) return event.audio_ms
  const seconds = meta(event).seconds
  return typeof seconds === 'number' ? Math.round(seconds * 1000) : null
}

/** A model id as its name from the price table ("Claude Haiku 5.5"), or as given. */
export function modelName(id: string | null | undefined, models: PriceModel[]): string {
  if (!id) return 'Unknown model'
  return models.find((model) => model.id === id)?.name ?? id
}

/** The short name a row shows: "Haiku 5.5". */
export function modelShort(id: string | null | undefined, models: PriceModel[]): string {
  return modelName(id, models).replace(/^Claude /, '')
}

/** What a call was for, in words. */
export const PURPOSE_WORDS: Record<string, string> = { reply: 'Replies', gloss: 'English glosses', reminder: 'Reminder lines' }

/** Which rate card a reply was priced on, in words ("Up to 100K tokens"). */
export function rateCardWords(tier: UsageEvent['priceTier'], above: number | undefined): string | null {
  const limit = above ? tokens(above) : '100K'
  if (tier === 'standard') return `Up to ${limit} tokens`
  if (tier === 'long') return `Over ${limit} tokens`
  if (tier === 'mixed') return `Both (up to and over ${limit} tokens)`
  return null
}

/** Who passed the conversation to whom, from a handoff's meta. */
export function handoffOf(event: Pick<UsageEvent, 'meta'>): { from: string; to: string } | null {
  const data = meta(event)
  return typeof data.from === 'string' && typeof data.to === 'string' ? { from: data.from, to: data.to } : null
}

/** Nothing at all happened in the range: no calls, clips, handoffs or errors. */
export function reportIsEmpty(report: UsageReport): boolean {
  const t = report.totals
  return !t.calls && !t.errors && !t.handoffs && !t.voice.clips && !t.voice.plays && !t.hearing.clips
}
