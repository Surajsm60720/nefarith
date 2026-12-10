import { addParts, priceFor, priceTable, promptTokens, ZERO_PARTS, type CostParts, type PriceTier } from "./pricing.ts";
import { eventCost, eventRequests, ttsBillable, type UsageEventInput } from "./usage.ts";

/**
 * The Logs' numbers for a time range: totals, the breakdowns (day, month, companion, chat, model,
 * purpose) and a chart series, every one over the same events. Costs come from pricing.ts; times
 * are grouped in the viewer's time zone.
 */

export type UsageRange = { from: string; to: string; timeZone: string };

/** What a reply was for: a companion's reply, an English gloss, or a reminder said in her words. */
export type Purpose = "reply" | "gloss" | "reminder";

export type TokenTotals = { input: number; output: number; cacheRead: number; cacheWrite5m: number; cacheWrite1h: number };

export type Bucket = {
  key: string;
  label: string;
  /** Claude calls that were billed (replies, glosses, reminder lines, and failed ones with tokens). */
  calls: number;
  replies: number;
  charsIn: number;
  charsOut: number;
  tokens: TokenTotals;
  cost: CostParts;
  voiceClips: number;
  voiceChars: number;
  voiceAudioMs: number;
};

export type EventDetail = {
  purpose: Purpose | null;
  cost: CostParts | null;
  priceTier: PriceTier | "mixed" | null;
  /** How the reply's cache writes were kept: "5m", "1h", "both", or null when nothing was written. */
  cacheTtl: "5m" | "1h" | "both" | null;
  cacheWrite5m: number | null;
  cacheWrite1h: number | null;
  /** Requests the reply took (1 plus tool rounds and follow-ups, plus a retry). */
  requests: number | null;
  toolCalls: number | null;
  connectorCalls: number | null;
  picture: "camera" | "screen" | null;
  thinking: string | null;
  /** The task analyzer's call, when the companion has one (older replies: their model tier). */
  analysis: string | null;
  tools: string | null;
};

type Event = UsageEventInput;

function parseMeta(meta: string | null | undefined): Record<string, unknown> {
  if (!meta) return {};
  try {
    const parsed = JSON.parse(meta) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

const count = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);

/**
 * The speech model behind a voice clip. Clips logged before 9 Dec 2026 kept the voice in `model`
 * ("qwen-design", Kokoro's "af_heart"): read back as the engine that has those voices. Kokoro
 * was removed on 10 Dec 2026; its old clips still read as "kokoro".
 */
export function speechEngine(event: Pick<Event, "model" | "provider">): string {
  const model = event.model ?? "";
  if (model === "qwen3-tts" || model === "qwen-design" || model.startsWith("qwen")) return "qwen3-tts";
  if (model === "kokoro" || /^[a-z]{2}_[a-z]+$/.test(model)) return "kokoro";
  return model || event.provider || "unknown";
}

export function purposeOf(event: Pick<Event, "kind" | "meta">): Purpose | null {
  if (event.kind !== "llm" && event.kind !== "error") return null;
  const meta = parseMeta(event.meta);
  if (meta.gloss === true || meta.purpose === "gloss") return "gloss";
  if (meta.purpose === "reminder line") return "reminder";
  return "reply";
}

/** Everything the Logs show for one event beyond its columns, worked out once on the hub. */
export function eventDetail(event: Event): EventDetail {
  const meta = parseMeta(event.meta);
  const cost = eventCost(event);
  const requests = eventRequests(event);
  const w5 = requests.reduce((sum, r) => sum + r.cacheWrite5m, 0);
  const w1 = requests.reduce((sum, r) => sum + r.cacheWrite1h, 0);
  const analysis = (meta.analysis ?? meta.tier) as { tier?: string; think?: string; reason?: string } | null | undefined;
  const tools = Array.isArray(meta.tools)
    ? (meta.tools as { name?: string; status?: string; why?: string }[])
        .map((tool) => `${tool.name ?? "?"} ${tool.status ?? "?"}${tool.why ? ` (${tool.why})` : ""}`)
        .join(", ")
    : null;
  const picture = meta.picture === "camera" || meta.picture === "screen" ? meta.picture : null;
  return {
    purpose: purposeOf(event),
    cost: cost ? { input: cost.input, output: cost.output, cacheRead: cost.cacheRead, cacheWrite: cost.cacheWrite, cacheWrite5m: cost.cacheWrite5m, cacheWrite1h: cost.cacheWrite1h, total: cost.total } : null,
    priceTier: cost?.tier ?? null,
    cacheTtl: w5 && w1 ? "both" : w1 ? "1h" : w5 ? "5m" : null,
    cacheWrite5m: requests.length ? w5 : null,
    cacheWrite1h: requests.length ? w1 : null,
    requests: count(meta.rounds) ?? (requests.length || null),
    toolCalls: count(meta.toolCalls),
    connectorCalls: count(meta.connectorCalls),
    picture,
    thinking: typeof meta.thinking === "string" ? meta.thinking : null,
    analysis: analysis?.reason
      ? `${analysis.think ? `${analysis.think} thinking` : analysis.tier ?? "no thinking"}: ${analysis.reason}`
      : null,
    tools: tools || null,
  };
}

function emptyBucket(key: string, label: string): Bucket {
  return {
    key,
    label,
    calls: 0,
    replies: 0,
    charsIn: 0,
    charsOut: 0,
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 },
    cost: { ...ZERO_PARTS },
    voiceClips: 0,
    voiceChars: 0,
    voiceAudioMs: 0,
  };
}

const formatters = new Map<string, Intl.DateTimeFormat>();
function parts(iso: string, timeZone: string) {
  let format = formatters.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" });
    formatters.set(timeZone, format);
  }
  const got: Record<string, string> = {};
  for (const part of format.formatToParts(new Date(iso))) got[part.type] = part.value;
  return { year: got.year!, month: got.month!, day: got.day!, hour: got.hour === "24" ? "00" : got.hour! };
}

export function dayKey(iso: string, timeZone: string): string {
  const p = parts(iso, timeZone);
  return `${p.year}-${p.month}-${p.day}`;
}

function monthKey(iso: string, timeZone: string): string {
  const p = parts(iso, timeZone);
  return `${p.year}-${p.month}`;
}

function hourKey(iso: string, timeZone: string): string {
  const p = parts(iso, timeZone);
  return `${p.year}-${p.month}-${p.day}T${p.hour}`;
}

/** Whether a time zone name is one Intl knows; the hub's own zone otherwise. */
export function safeTimeZone(name: string | null | undefined): string {
  const fallback = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  if (!name) return fallback;
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: name });
    return name;
  } catch {
    return fallback;
  }
}

/** Every hour or day from `from` to `to`, so a chart has its quiet stretches too. */
function slots(range: UsageRange, granularity: "hour" | "day"): string[] {
  const keys: string[] = [];
  const step = 3_600_000;
  const start = Date.parse(range.from);
  const end = Date.parse(range.to);
  const key = granularity === "hour" ? hourKey : dayKey;
  // Hour steps catch every local day, DST days included; duplicates are skipped.
  for (let at = start; at < end; at += step) {
    const next = key(new Date(at).toISOString(), range.timeZone);
    if (keys.at(-1) !== next) keys.push(next);
    if (keys.length > 2400) break;
  }
  // The range rarely starts on the hour, so the hour or day holding its last moment needs adding.
  if (end > start) {
    const last = key(new Date(end - 1).toISOString(), range.timeZone);
    if (keys.at(-1) !== last) keys.push(last);
  }
  return keys;
}

type Totals = {
  calls: number;
  replies: number;
  errors: number;
  /** Billed calls with no price (another provider, or a model missing from the table). */
  unpriced: number;
  charsIn: number;
  charsOut: number;
  tokens: TokenTotals;
  cost: CostParts;
  /** API requests by rate card (Haiku 5.5: up to 100K-token prompts, or over). */
  requestsByTier: Record<PriceTier, number>;
  requests: number;
  batchRequests: number;
  ttftMs: { avg: number | null; p50: number | null; p90: number | null };
  totalMs: { avg: number | null; p50: number | null; p90: number | null };
  toolCalls: number;
  connectorCalls: number;
  pictures: { camera: number; screen: number };
  handoffs: number;
  voice: { clips: number; chars: number; audioMs: number; renderMs: number; plays: number; byEngine: Record<string, { clips: number; chars: number; audioMs: number; renderMs: number }> };
  hearing: { clips: number; chars: number; audioMs: number; renderMs: number; failed: number };
};

function spread(values: number[]) {
  if (!values.length) return { avg: null, p50: null, p90: null };
  const sorted = [...values].sort((a, b) => a - b);
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!;
  return { avg: Math.round(values.reduce((a, b) => a + b, 0) / values.length), p50: at(0.5), p90: at(0.9) };
}

export function usageReport(
  events: readonly Event[],
  range: UsageRange,
  names: { agent: (id: string) => string; chat: (id: string) => string | null },
) {
  const granularity: "hour" | "day" = Date.parse(range.to) - Date.parse(range.from) <= 2 * 86_400_000 ? "hour" : "day";
  const series = new Map(slots(range, granularity).map((key) => [key, emptyBucket(key, key)]));
  const byDay = new Map(slots(range, "day").map((key) => [key, emptyBucket(key, key)]));
  const byMonth = new Map<string, Bucket>();
  const byCompanion = new Map<string, Bucket>();
  const byChat = new Map<string, Bucket>();
  const byModel = new Map<string, Bucket>();
  const byPurpose = new Map<string, Bucket>();
  const ttft: number[] = [];
  const total: number[] = [];
  const totals: Totals = {
    calls: 0,
    replies: 0,
    errors: 0,
    unpriced: 0,
    charsIn: 0,
    charsOut: 0,
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 },
    cost: { ...ZERO_PARTS },
    requestsByTier: { standard: 0, long: 0 },
    requests: 0,
    batchRequests: 0,
    ttftMs: { avg: null, p50: null, p90: null },
    totalMs: { avg: null, p50: null, p90: null },
    toolCalls: 0,
    connectorCalls: 0,
    pictures: { camera: 0, screen: 0 },
    handoffs: 0,
    voice: { clips: 0, chars: 0, audioMs: 0, renderMs: 0, plays: 0, byEngine: {} },
    hearing: { clips: 0, chars: 0, audioMs: 0, renderMs: 0, failed: 0 },
  };

  const bucket = (map: Map<string, Bucket>, key: string, label: () => string) => {
    let found = map.get(key);
    if (!found) {
      found = emptyBucket(key, label());
      map.set(key, found);
    }
    return found;
  };

  for (const event of events) {
    const when = event.created_at;
    const slotKey = granularity === "hour" ? hourKey(when, range.timeZone) : dayKey(when, range.timeZone);
    const touched: Bucket[] = [
      bucket(series, slotKey, () => slotKey),
      bucket(byDay, dayKey(when, range.timeZone), () => dayKey(when, range.timeZone)),
      bucket(byMonth, monthKey(when, range.timeZone), () => monthKey(when, range.timeZone)),
    ];
    if (event.agent_id) touched.push(bucket(byCompanion, event.agent_id, () => names.agent(event.agent_id!)));
    if (event.thread_id) touched.push(bucket(byChat, event.thread_id, () => names.chat(event.thread_id!) ?? "Deleted chat"));

    if (!event.ok) totals.errors += 1;
    if (event.kind === "handoff") totals.handoffs += 1;

    const requests = event.kind === "llm" || event.kind === "error" ? eventRequests(event) : [];
    if (requests.length) {
      const cost = eventCost(event);
      const purpose = purposeOf(event) ?? "reply";
      const extra = [bucket(byModel, event.model ?? "unknown", () => priceFor(event.model)?.name ?? event.model ?? "Unknown"), bucket(byPurpose, purpose, () => purpose)];
      const meta = parseMeta(event.meta);
      const isReply = event.kind === "llm" && purpose === "reply";
      totals.calls += 1;
      if (isReply) totals.replies += 1;
      if (!cost) totals.unpriced += 1;
      totals.requests += requests.length;
      for (const request of requests) {
        if (request.batch) totals.batchRequests += 1;
        const price = priceFor(event.model);
        totals.requestsByTier[price?.long && promptTokens(request) > price.long.above ? "long" : "standard"] += 1;
      }
      if (isReply) {
        if (event.ttft_ms != null) ttft.push(event.ttft_ms);
        if (event.latency_ms != null) total.push(event.latency_ms);
        totals.toolCalls += count(meta.toolCalls) ?? 0;
        totals.connectorCalls += count(meta.connectorCalls) ?? 0;
        if (meta.picture === "camera" || meta.picture === "screen") totals.pictures[meta.picture] += 1;
      }
      for (const target of [...touched, ...extra]) {
        target.calls += 1;
        if (isReply) target.replies += 1;
        target.charsIn += event.chars_in ?? 0;
        target.charsOut += event.kind === "llm" ? (event.chars ?? 0) : 0;
        for (const request of requests) {
          target.tokens.input += request.input;
          target.tokens.output += request.output;
          target.tokens.cacheRead += request.cacheRead;
          target.tokens.cacheWrite5m += request.cacheWrite5m;
          target.tokens.cacheWrite1h += request.cacheWrite1h;
        }
        if (cost) addParts(target.cost, cost);
      }
      totals.charsIn += event.chars_in ?? 0;
      totals.charsOut += event.kind === "llm" ? (event.chars ?? 0) : 0;
      for (const request of requests) {
        totals.tokens.input += request.input;
        totals.tokens.output += request.output;
        totals.tokens.cacheRead += request.cacheRead;
        totals.tokens.cacheWrite5m += request.cacheWrite5m;
        totals.tokens.cacheWrite1h += request.cacheWrite1h;
      }
      if (cost) addParts(totals.cost, cost);
    }

    if (event.kind === "tts") {
      if (!ttsBillable(event)) {
        totals.voice.plays += 1;
        continue;
      }
      const engine = speechEngine(event);
      const by = (totals.voice.byEngine[engine] ??= { clips: 0, chars: 0, audioMs: 0, renderMs: 0 });
      for (const target of [totals.voice, by]) {
        target.clips += 1;
        target.chars += event.chars ?? 0;
        target.audioMs += event.audio_ms ?? 0;
        target.renderMs += event.latency_ms ?? 0;
      }
      for (const target of touched) {
        target.voiceClips += 1;
        target.voiceChars += event.chars ?? 0;
        target.voiceAudioMs += event.audio_ms ?? 0;
      }
    }
    if (event.kind === "stt") {
      totals.hearing.clips += 1;
      if (!event.ok) totals.hearing.failed += 1;
      totals.hearing.chars += event.chars ?? 0;
      totals.hearing.renderMs += event.latency_ms ?? 0;
      const meta = parseMeta(event.meta);
      totals.hearing.audioMs += event.audio_ms ?? (typeof meta.seconds === "number" ? Math.round(meta.seconds * 1000) : 0);
    }
  }
  totals.ttftMs = spread(ttft);
  totals.totalMs = spread(total);

  const byCost = (a: Bucket, b: Bucket) => b.cost.total - a.cost.total || b.calls - a.calls;
  return {
    range,
    granularity,
    prices: priceTable(),
    totals,
    series: [...series.values()],
    byDay: [...byDay.values()],
    byMonth: [...byMonth.values()].sort((a, b) => a.key.localeCompare(b.key)),
    byCompanion: [...byCompanion.values()].sort(byCost),
    byChat: [...byChat.values()].sort(byCost).slice(0, 50),
    chats: byChat.size,
    byModel: [...byModel.values()].sort(byCost),
    byPurpose: [...byPurpose.values()].sort(byCost),
  };
}

export type UsageReport = ReturnType<typeof usageReport>;

const CSV_COLUMNS = [
  "time_utc",
  "time_local",
  "kind",
  "purpose",
  "ok",
  "companion",
  "chat_id",
  "chat_title",
  "provider",
  "model",
  "price_tier",
  "chars_in",
  "chars_out",
  "input_tokens",
  "cache_read_tokens",
  "cache_write_5m_tokens",
  "cache_write_1h_tokens",
  "output_tokens",
  "cost_input_usd",
  "cost_cache_read_usd",
  "cost_cache_write_usd",
  "cost_cache_write_5m_usd",
  "cost_cache_write_1h_usd",
  "cost_output_usd",
  "cost_total_usd",
  "time_to_first_word_ms",
  "total_ms",
  "requests",
  "tool_calls",
  "connector_calls",
  "picture",
  "audio_ms",
  "detail",
] as const;

function cell(value: unknown): string {
  if (value == null) return "";
  const text = typeof value === "number" ? (Number.isInteger(value) ? String(value) : value.toFixed(8).replace(/0+$/, "").replace(/\.$/, "")) : String(value);
  // Quote anything with a comma, quote or line break; a leading = + - @ can't start a formula in a spreadsheet.
  const safe = /^[=+\-@\t\r]/.test(text) && typeof value !== "number" ? `'${text}` : text;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** Every event in the range as one CSV row, oldest first, with the same costs the Logs show. */
export function usageCsv(events: readonly Event[], timeZone: string, names: { agent: (id: string) => string; chat: (id: string) => string | null }): string {
  const local = new Intl.DateTimeFormat("sv-SE", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
  const rows = [CSV_COLUMNS.join(",")];
  for (const event of events) {
    const detail = eventDetail(event);
    const tokens = eventRequests(event);
    const sum = (pick: (r: (typeof tokens)[number]) => number) => (tokens.length ? tokens.reduce((a, r) => a + pick(r), 0) : null);
    rows.push(
      [
        event.created_at,
        local.format(new Date(event.created_at)),
        event.kind,
        detail.purpose,
        event.ok ? 1 : 0,
        event.agent_id ? names.agent(event.agent_id) : null,
        event.thread_id,
        event.thread_id ? names.chat(event.thread_id) : null,
        event.provider,
        event.model,
        detail.priceTier,
        event.chars_in,
        event.kind === "llm" || event.kind === "tts" || event.kind === "stt" ? event.chars : null,
        sum((r) => r.input),
        sum((r) => r.cacheRead),
        sum((r) => r.cacheWrite5m),
        sum((r) => r.cacheWrite1h),
        sum((r) => r.output),
        detail.cost?.input,
        detail.cost?.cacheRead,
        detail.cost?.cacheWrite,
        detail.cost?.cacheWrite5m,
        detail.cost?.cacheWrite1h,
        detail.cost?.output,
        detail.cost?.total,
        event.ttft_ms,
        event.latency_ms,
        detail.requests,
        detail.toolCalls,
        detail.connectorCalls,
        detail.picture,
        event.audio_ms,
        event.detail,
      ]
        .map(cell)
        .join(","),
    );
  }
  return `${rows.join("\r\n")}\r\n`;
}
