/**
 * The Logs' pure helpers: the chosen range as from/to in the viewer's time zone, the hub's
 * usage report and events as types, and every number format the Logs show. The iPhone's
 * Logs screen follows the same spec (tmp/logs-work/LOGS-SPEC.md); keep the words in step.
 */

export type RangePreset = "24h" | "7d" | "30d" | "90d" | "custom";

/** The owner's choice; `start`/`end` are local days ("2026-12-01"), the end day included. */
export type RangeChoice = { preset: RangePreset; start?: string; end?: string };

export const RANGE_PRESETS: { value: RangePreset; label: string }[] = [
  { value: "24h", label: "24 hours" },
  { value: "7d", label: "7 days" },
  { value: "30d", label: "30 days" },
  { value: "90d", label: "90 days" },
  { value: "custom", label: "Custom" },
];

const DAY_MS = 86_400_000;
const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;

const partFormats = new Map<string, Intl.DateTimeFormat>();
function zoneParts(ms: number, timeZone: string) {
  let format = partFormats.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    partFormats.set(timeZone, format);
  }
  const got: Record<string, number> = {};
  for (const part of format.formatToParts(new Date(ms))) if (part.type !== "literal") got[part.type] = Number(part.value);
  return { year: got.year!, month: got.month!, day: got.day!, hour: got.hour === 24 ? 0 : got.hour!, minute: got.minute!, second: got.second! };
}

/** How far a zone's wall clock is ahead of UTC at this moment. */
function zoneOffset(ms: number, timeZone: string): number {
  const p = zoneParts(ms, timeZone);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - (ms - (((ms % 1000) + 1000) % 1000));
}

/** The local day ("2026-12-09") a moment falls on in a zone. */
export function dayKeyOf(ms: number, timeZone: string): string {
  const p = zoneParts(ms, timeZone);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

export function addDays(key: string, days: number): string {
  const [y, m, d] = key.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d) + days * DAY_MS).toISOString().slice(0, 10);
}

/** The moment a local day starts in a zone, in ms. */
export function startOfDay(key: string, timeZone: string): number {
  const [y, m, d] = key.split("-").map(Number) as [number, number, number];
  const wall = Date.UTC(y, m - 1, d);
  // Twice: the offset at the guess can differ from the one at the answer across a DST change.
  const guess = wall - zoneOffset(wall, timeZone);
  return wall - zoneOffset(guess, timeZone);
}

/** Whether a zone name is one this browser knows; UTC otherwise. */
export function viewerTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

/**
 * The range a choice stands for, as ISO times. 24 hours is the last 24 hours; 7, 30 and 90 days
 * are whole local days ending with today (so a chart has one bar per day); Custom is whole local
 * days from the start day to the end of the end day.
 */
export function rangeFor(choice: RangeChoice, now: number, timeZone: string): { from: string; to: string } {
  const iso = (ms: number) => new Date(ms).toISOString();
  if (choice.preset === "24h") return { from: iso(now - DAY_MS), to: iso(now) };
  if (choice.preset === "custom") {
    const { start, end } = customDays(choice, now, timeZone);
    return { from: iso(startOfDay(start, timeZone)), to: iso(startOfDay(addDays(end, 1), timeZone)) };
  }
  const days = choice.preset === "7d" ? 7 : choice.preset === "30d" ? 30 : 90;
  return { from: iso(startOfDay(addDays(dayKeyOf(now, timeZone), -(days - 1)), timeZone)), to: iso(now) };
}

/** A custom choice's days, in order; the last 7 days when it has none yet. */
export function customDays(choice: RangeChoice, now: number, timeZone: string): { start: string; end: string } {
  const today = dayKeyOf(now, timeZone);
  let start = choice.start && DAY_KEY.test(choice.start) ? choice.start : addDays(today, -6);
  let end = choice.end && DAY_KEY.test(choice.end) ? choice.end : today;
  if (start > end) [start, end] = [end, start];
  return { start, end };
}

/** The longest range the hub reports in one go; it cuts a longer one to this many days before its end. */
export const MAX_RANGE_DAYS = 400;

/** The local days a range the hub reports on covers, the end day included. */
export function rangeDays(range: { from: string; to: string }, timeZone: string): { start: string; end: string } {
  const from = Date.parse(range.from);
  const to = Date.parse(range.to);
  return { start: dayKeyOf(from, timeZone), end: dayKeyOf(Math.max(from, to - 1), timeZone) };
}

/** Whether new events can still land in the range (it reaches the present). */
export function rangeIsLive(range: { to: string }, now: number): boolean {
  return Date.parse(range.to) >= now - 60_000;
}

export const RANGE_STORAGE_KEY = "nefarith.logs.range";

export function readRangeChoice(raw: string | null): RangeChoice {
  if (!raw) return { preset: "24h" };
  try {
    const parsed = JSON.parse(raw) as Partial<RangeChoice>;
    if (!RANGE_PRESETS.some((option) => option.value === parsed.preset)) return { preset: "24h" };
    const choice: RangeChoice = { preset: parsed.preset! };
    if (typeof parsed.start === "string" && DAY_KEY.test(parsed.start)) choice.start = parsed.start;
    if (typeof parsed.end === "string" && DAY_KEY.test(parsed.end)) choice.end = parsed.end;
    return choice;
  } catch {
    return { preset: "24h" };
  }
}

export function usageQuery(range: { from: string; to: string }, timeZone: string, extra: Record<string, string | number | null | undefined> = {}): string {
  const params = new URLSearchParams({ from: range.from, to: range.to, tz: timeZone });
  for (const [key, value] of Object.entries(extra)) if (value != null && value !== "") params.set(key, String(value));
  return params.toString();
}

/* ---------- The hub's shapes (apps/hub/usage-report.ts) ---------- */

export type TokenParts = { input: number; output: number; cacheRead: number; cacheWrite5m: number; cacheWrite1h: number };
/** `cacheWrite5m`/`cacheWrite1h` split `cacheWrite` by lifetime (hubs from 9 Dec on). */
export type CostParts = { input: number; output: number; cacheRead: number; cacheWrite: number; cacheWrite5m?: number; cacheWrite1h?: number; total: number };
export type Spread = { avg: number | null; p50: number | null; p90: number | null };

export type Bucket = {
  key: string;
  label: string;
  calls: number;
  replies: number;
  charsIn: number;
  charsOut: number;
  tokens: TokenParts;
  cost: CostParts;
  voiceClips: number;
  voiceChars: number;
  voiceAudioMs: number;
};

export type PriceModel = {
  id: string;
  name: string;
  standard: { input: number; output: number; cacheRead: number };
  long?: { above: number; card: { input: number; output: number; cacheRead: number } };
  confirmed: boolean;
};

export type UsageReport = {
  range: { from: string; to: string; timeZone: string };
  granularity: "hour" | "day";
  prices: { asOf: string; source: string; cacheWrite5m: number; cacheWrite1h: number; batch: number; models: PriceModel[] };
  totals: {
    calls: number;
    replies: number;
    errors: number;
    unpriced: number;
    charsIn: number;
    charsOut: number;
    tokens: TokenParts;
    cost: CostParts;
    requests: number;
    requestsByTier: { standard: number; long: number };
    batchRequests: number;
    ttftMs: Spread;
    totalMs: Spread;
    toolCalls: number;
    connectorCalls: number;
    pictures: { camera: number; screen: number };
    handoffs: number;
    voice: {
      clips: number;
      chars: number;
      audioMs: number;
      renderMs: number;
      plays: number;
      byEngine: Record<string, { clips: number; chars: number; audioMs: number; renderMs: number }>;
    };
    hearing: { clips: number; chars: number; audioMs: number; renderMs: number; failed: number };
  };
  series: Bucket[];
  byDay: Bucket[];
  byMonth: Bucket[];
  byCompanion: Bucket[];
  byChat: Bucket[];
  chats: number;
  byModel: Bucket[];
  byPurpose: Bucket[];
};

export type UsageEvent = {
  id: string;
  created_at: string;
  kind: string;
  ok: number;
  agent_id: string | null;
  thread_id: string | null;
  provider: string | null;
  model: string | null;
  latency_ms: number | null;
  ttft_ms: number | null;
  input_tokens: number | null;
  output_tokens: number | null;
  cache_read_tokens: number | null;
  cache_write_tokens: number | null;
  cache_write_1h_tokens: number | null;
  chars: number | null;
  chars_in: number | null;
  audio_ms: number | null;
  detail: string | null;
  meta: string | null;
  purpose: "reply" | "gloss" | "reminder" | null;
  cost: CostParts | null;
  priceTier: "standard" | "long" | "mixed" | null;
  cacheTtl: "5m" | "1h" | "both" | null;
  cacheWrite5m: number | null;
  cacheWrite1h: number | null;
  requests: number | null;
  toolCalls: number | null;
  connectorCalls: number | null;
  picture: "camera" | "screen" | null;
  thinking: string | null;
  analysis: string | null;
  tools: string | null;
};

export type EventFilter = "all" | "llm" | "tts" | "stt" | "handoff" | "error";

export const EVENT_FILTERS: { value: EventFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "llm", label: "Replies" },
  { value: "tts", label: "Voice" },
  { value: "stt", label: "Hearing" },
  { value: "handoff", label: "Handoffs" },
  { value: "error", label: "Errors" },
];

export type BreakdownKey = "byDay" | "byMonth" | "byCompanion" | "byChat" | "byModel" | "byPurpose";

export const BREAKDOWNS: { value: BreakdownKey; label: string }[] = [
  { value: "byDay", label: "Day" },
  { value: "byMonth", label: "Month" },
  { value: "byCompanion", label: "Companion" },
  { value: "byChat", label: "Chat" },
  { value: "byModel", label: "Model" },
  { value: "byPurpose", label: "Purpose" },
];

function parseMeta(meta: string | null | undefined): Record<string, unknown> {
  if (!meta) return {};
  try {
    const parsed = JSON.parse(meta) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

const num = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : 0);

/**
 * A reply's tokens part by part, read the way the hub prices them (usage.ts eventRequests):
 * per request from `meta.requests` when there are several, otherwise the columns, with the
 * cache counts from meta on older rows. Null when the event carries no tokens.
 */
export function eventTokens(
  event: Pick<UsageEvent, "meta" | "input_tokens" | "output_tokens" | "cache_read_tokens" | "cache_write_tokens" | "cache_write_1h_tokens"> & { tokens?: TokenParts | null },
): TokenParts | null {
  // The hub sends the parts itself; reading meta is for an older hub.
  if (event.tokens && (event.input_tokens != null || event.output_tokens != null || Object.values(event.tokens).some(Boolean))) return event.tokens;
  const meta = parseMeta(event.meta);
  if (Array.isArray(meta.requests) && meta.requests.length) {
    const sum: TokenParts = { input: 0, output: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 };
    for (const row of meta.requests as unknown[]) {
      if (!Array.isArray(row)) continue;
      sum.input += num(row[0]);
      sum.output += num(row[1]);
      sum.cacheRead += num(row[2]);
      sum.cacheWrite5m += num(row[3]);
      sum.cacheWrite1h += num(row[4]);
    }
    return sum;
  }
  const cacheRead = event.cache_read_tokens ?? (typeof meta.cacheReadTokens === "number" ? meta.cacheReadTokens : null);
  const written = event.cache_write_tokens ?? (typeof meta.cacheWriteTokens === "number" ? meta.cacheWriteTokens : null);
  if (event.input_tokens == null && event.output_tokens == null && cacheRead == null && written == null) return null;
  const write1h = event.cache_write_1h_tokens ?? (event.cache_write_tokens == null ? (written ?? 0) : 0);
  return {
    input: event.input_tokens ?? 0,
    output: event.output_tokens ?? 0,
    cacheRead: cacheRead ?? 0,
    cacheWrite5m: Math.max(0, (written ?? 0) - write1h),
    cacheWrite1h: write1h,
  };
}

/** Tokens in (new input, cache read and cache write) and out. */
export function tokensIn(tokens: TokenParts): number {
  return tokens.input + tokens.cacheRead + tokens.cacheWrite5m + tokens.cacheWrite1h;
}

/** A voice clip's seconds of audio and a hearing clip's seconds heard (older rows keep them in meta). */
export function eventAudioMs(event: Pick<UsageEvent, "audio_ms" | "meta">): number | null {
  if (event.audio_ms != null) return event.audio_ms;
  const seconds = parseMeta(event.meta).seconds;
  return typeof seconds === "number" ? Math.round(seconds * 1000) : null;
}

/* ---------- Words and numbers ---------- */

const grouped = new Intl.NumberFormat("en-US");
const fourSig = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 4 });

/** `$1.36`, `$0.004213` (never `$0.00` for something), `$1,234` from $100 up. */
export function formatUsd(usd: number | null | undefined): string {
  if (usd == null || !Number.isFinite(usd)) return "–";
  if (usd === 0) return "$0.00";
  const abs = Math.abs(usd);
  const sign = usd < 0 ? "-" : "";
  if (abs < 0.01) return `${sign}$${fourSig.format(abs)}`;
  // Rounded to the cent first, so $99.996 reads "$100" like every amount from $100 up.
  const cents = Math.round(abs * 100) / 100;
  if (cents < 100) return `${sign}$${cents.toFixed(2)}`;
  return `${sign}$${grouped.format(Math.round(abs))}`;
}

/** Every token, with commas and no K or M: `1,234,567`, to match the Anthropic Console. */
export function formatTokens(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "–";
  return grouped.format(Math.round(value));
}

function compact(value: number, unit: number, suffix: string): string {
  const scaled = value / unit;
  const text = scaled >= 100 ? Math.round(scaled).toString() : scaled.toFixed(1).replace(/\.0$/, "");
  return `${text}${suffix}`;
}

/** `1,234`, `12.3K`, `1.2M`. */
export function formatCount(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "–";
  const abs = Math.abs(value);
  if (abs < 10_000) return grouped.format(Math.round(value));
  if (abs < 999_950) return compact(value, 1_000, "K");
  if (abs < 999_950_000) return compact(value, 1_000_000, "M");
  return compact(value, 1_000_000_000, "B");
}

/** `850 ms`, `1.4 s`, `12 s`, `2 min 5 s`, `1 h 4 min`. */
export function formatDuration(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return "–";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 10_000) return `${(ms / 1000).toFixed(1).replace(/\.0$/, "")} s`;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds} s`;
  if (seconds < 3600) {
    const s = seconds % 60;
    return s ? `${Math.floor(seconds / 60)} min ${s} s` : `${seconds / 60} min`;
  }
  const minutes = Math.round(seconds / 60);
  const m = minutes % 60;
  return m ? `${Math.floor(minutes / 60)} h ${m} min` : `${minutes / 60} h`;
}

/** Seconds of audio: `45 s` up to 90 s, then minutes (`12.5 min`), then hours past 90 minutes. */
export function formatAudio(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return "–";
  const seconds = ms / 1000;
  if (seconds <= 90) return `${seconds < 10 ? seconds.toFixed(1).replace(/\.0$/, "") : Math.round(seconds)} s`;
  const minutes = seconds / 60;
  if (minutes <= 90) return `${minutes < 10 ? minutes.toFixed(1).replace(/\.0$/, "") : grouped.format(Math.round(minutes))} min`;
  return `${(minutes / 60).toFixed(1).replace(/\.0$/, "")} h`;
}

/** A share of a total: `86%`, `<1%`, `0%`. */
export function formatShare(part: number, total: number): string {
  if (!total || !part) return "0%";
  const share = (part / total) * 100;
  if (share < 1) return "<1%";
  return `${Math.round(share)}%`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-11-03" → "3 Nov 2026". */
export function formatDay(key: string, withYear = true): string {
  const [y, m, d] = key.split("-").map(Number) as [number, number, number];
  if (!y || !m || !d) return key;
  return withYear ? `${d} ${MONTHS[m - 1]} ${y}` : `${d} ${MONTHS[m - 1]}`;
}

/** A report bucket's key as the chart and Breakdown say it: "14:00", "3 Dec", "Nov 2026". */
export function bucketLabel(key: string): string {
  const hour = /^(\d{4}-\d{2}-\d{2})T(\d{2})$/.exec(key);
  if (hour) return `${hour[2]}:00`;
  if (DAY_KEY.test(key)) return formatDay(key, false);
  const month = /^(\d{4})-(\d{2})$/.exec(key);
  if (month) return `${MONTHS[Number(month[2]) - 1]} ${month[1]}`;
  return key;
}

/** An hour bucket with its day, for the chart's readout: "3 Dec, 14:00". */
export function bucketTitle(key: string): string {
  const hour = /^(\d{4}-\d{2}-\d{2})T(\d{2})$/.exec(key);
  if (hour) return `${formatDay(hour[1]!, false)}, ${hour[2]}:00–${String((Number(hour[2]) + 1) % 24).padStart(2, "0")}:00`;
  if (DAY_KEY.test(key)) return formatDay(key);
  return bucketLabel(key);
}

/** "claude-haiku-5-5" → "Claude Haiku 5.5" from the price table; the id when it isn't there. */
export function modelName(id: string | null | undefined, models: readonly PriceModel[]): string {
  if (!id) return "Unknown model";
  return models.find((model) => model.id === id)?.name ?? id;
}

/** The model's short name for a list row: "Haiku 5.5". */
export function modelShortName(id: string | null | undefined, models: readonly PriceModel[]): string {
  return modelName(id, models).replace(/^Claude\s+/, "");
}

export function purposeLabel(key: string): string {
  return key === "gloss" ? "English glosses" : key === "reminder" ? "Reminder lines" : key === "reply" ? "Replies" : key;
}

/** A speech engine as the owner knows it. */
export function engineName(key: string): string {
  if (key === "qwen3-tts") return "Qwen3 TTS";
  if (key === "irodori") return "Irodori TTS";
  // Clips from before 10 Dec 2026, when Kokoro was one of the voices.
  if (key === "kokoro") return "Kokoro";
  return key;
}

/** Which rate card a reply was priced on, in words. */
export function rateCardLabel(tier: UsageEvent["priceTier"], above: number | undefined): string | null {
  const limit = above ? formatCount(above) : "100K";
  if (tier === "standard") return `Up to ${limit} tokens`;
  if (tier === "long") return `Over ${limit} tokens`;
  if (tier === "mixed") return `Both (up to and over ${limit} tokens)`;
  return null;
}

export function cacheLifetimeLabel(ttl: UsageEvent["cacheTtl"]): string | null {
  if (ttl === "5m") return "5 minutes";
  if (ttl === "1h") return "1 hour";
  if (ttl === "both") return "5 minutes and 1 hour";
  return null;
}

/** One line of the part-by-part cost: what the Anthropic Console lists, in its order. */
export type CostPartRow = {
  key: "input" | "cacheRead" | "cacheWrite" | "cacheWrite5m" | "cacheWrite1h" | "output";
  name: string;
  tokens: number;
  /** Null when the call has no price. */
  usd: number | null;
  /** Both lifetimes inside one cache-write line, when their dollars aren't known apart. */
  split?: { fiveMin: number; oneHour: number };
};

/**
 * Tokens and dollars part by part. Cache writes of both lifetimes get a line each when the hub
 * prices them apart (hubs from 9 Dec on); otherwise one line holds both, so no token is listed twice.
 */
export function costPartRows(tokens: TokenParts, cost: CostParts | null): CostPartRow[] {
  const both = tokens.cacheWrite5m > 0 && tokens.cacheWrite1h > 0;
  const apart = cost == null || (cost.cacheWrite5m != null && cost.cacheWrite1h != null);
  const writes: CostPartRow[] =
    both && apart
      ? [
          { key: "cacheWrite5m", name: "Cache write (5 min)", tokens: tokens.cacheWrite5m, usd: cost?.cacheWrite5m ?? null },
          { key: "cacheWrite1h", name: "Cache write (1 h)", tokens: tokens.cacheWrite1h, usd: cost?.cacheWrite1h ?? null },
        ]
      : [
          {
            key: "cacheWrite",
            name: both ? "Cache write" : tokens.cacheWrite1h ? "Cache write (1 h)" : tokens.cacheWrite5m ? "Cache write (5 min)" : "Cache write",
            tokens: tokens.cacheWrite5m + tokens.cacheWrite1h,
            usd: cost?.cacheWrite ?? null,
            ...(both ? { split: { fiveMin: tokens.cacheWrite5m, oneHour: tokens.cacheWrite1h } } : {}),
          },
        ];
  return [
    { key: "input", name: "New input", tokens: tokens.input, usd: cost?.input ?? null },
    { key: "cacheRead", name: "Cache read", tokens: tokens.cacheRead, usd: cost?.cacheRead ?? null },
    ...writes,
    { key: "output", name: "Output", tokens: tokens.output, usd: cost?.output ?? null },
  ];
}

/** Nothing at all happened in the range: no calls, clips, handoffs or errors. */
export function reportIsEmpty(report: UsageReport): boolean {
  const t = report.totals;
  return !t.calls && !t.errors && !t.handoffs && !t.voice.clips && !t.voice.plays && !t.hearing.clips;
}

/** A bucket with anything in it, for Breakdown (quiet days are left out). */
export function bucketHasActivity(bucket: Bucket): boolean {
  return bucket.calls > 0 || bucket.voiceClips > 0;
}

/** The event list's merge after a poll: new events on top, nothing twice, newest first. */
export function mergeNewEvents(current: readonly UsageEvent[], fresh: readonly UsageEvent[]): { events: UsageEvent[]; added: number } {
  const known = new Set(current.map((event) => event.id));
  const added = fresh.filter((event) => !known.has(event.id));
  if (!added.length) return { events: current as UsageEvent[], added: 0 };
  const events = [...added, ...current].sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0));
  return { events, added: added.length };
}
