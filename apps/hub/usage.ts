import { randomUUID } from "node:crypto";
import { priceRequests, type Cost, type RequestTokens } from "./pricing.ts";

export type UsageKind =
  | "llm"
  | "tts"
  | "handoff"
  | "stt"
  | "error"
  | "info";

export type UsageEventInput = {
  id: string;
  created_at: string;
  kind: UsageKind;
  thread_id: string | null;
  message_id: string | null;
  agent_id: string | null;
  provider: string | null;
  model: string | null;
  ok: number;
  latency_ms: number | null;
  ttft_ms: number | null;
  input_tokens: number | null;
  output_tokens: number | null;
  chars: number | null;
  detail: string | null;
  meta: string | null;
  /** Summed over the reply's requests. `input_tokens` is new (uncached) input only, as Anthropic reports it. */
  cache_read_tokens?: number | null;
  /** All cache writes; `cache_write_1h_tokens` is the part written for 1 hour (the rest for 5 minutes). */
  cache_write_tokens?: number | null;
  cache_write_1h_tokens?: number | null;
  /** The owner's message, in characters (a reply's `chars` is what she wrote). */
  chars_in?: number | null;
  /** Seconds of audio, in ms: a voice clip's length, or what speech-to-text heard. */
  audio_ms?: number | null;
};

/** A reply's requests, summed into the event's token columns. */
export function tokenColumns(requests: readonly RequestTokens[] | null | undefined) {
  if (!requests?.length) return {};
  const sum = (pick: (request: RequestTokens) => number) => requests.reduce((total, request) => total + pick(request), 0);
  return {
    input_tokens: sum((r) => r.input),
    output_tokens: sum((r) => r.output),
    cache_read_tokens: sum((r) => r.cacheRead),
    cache_write_tokens: sum((r) => r.cacheWrite5m + r.cacheWrite1h),
    cache_write_1h_tokens: sum((r) => r.cacheWrite1h),
  };
}

/** Kept in meta when a reply took more than one request: each is priced on its own card. */
export function compactRequests(requests: readonly RequestTokens[]): number[][] {
  return requests.map((r) => [r.input, r.output, r.cacheRead, r.cacheWrite5m, r.cacheWrite1h]);
}

type Priceable = {
  kind: string;
  model: string | null;
  input_tokens: number | null;
  output_tokens: number | null;
  cache_read_tokens?: number | null;
  cache_write_tokens?: number | null;
  cache_write_1h_tokens?: number | null;
  meta?: string | null;
};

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
 * The requests an event stands for. A reply logged since 9 Dec 2026 carries each request (or its
 * totals in columns); older ones kept cache tokens in meta without the lifetime: priced as 1 hour,
 * which is what the gateway writes (anthropic-gateway).
 */
export function eventRequests(event: Priceable): RequestTokens[] {
  const meta = parseMeta(event.meta);
  if (Array.isArray(meta.requests) && meta.requests.length) {
    return (meta.requests as unknown[]).flatMap((row) =>
      Array.isArray(row) ? [{ input: num(row[0]), output: num(row[1]), cacheRead: num(row[2]), cacheWrite5m: num(row[3]), cacheWrite1h: num(row[4]) }] : [],
    );
  }
  const input = event.input_tokens;
  const output = event.output_tokens;
  const cacheRead = event.cache_read_tokens ?? (typeof meta.cacheReadTokens === "number" ? meta.cacheReadTokens : null);
  const written = event.cache_write_tokens ?? (typeof meta.cacheWriteTokens === "number" ? meta.cacheWriteTokens : null);
  if (input == null && output == null && cacheRead == null && written == null) return [];
  const write1h = event.cache_write_1h_tokens ?? (event.cache_write_tokens == null ? (written ?? 0) : 0);
  return [{ input: input ?? 0, output: output ?? 0, cacheRead: cacheRead ?? 0, cacheWrite5m: Math.max(0, (written ?? 0) - write1h), cacheWrite1h: write1h }];
}

/**
 * What an event cost on Claude, part by part. Replies, glosses and reminder wording, and failed
 * replies whose requests were billed before they failed. Null: nothing billed, or no price for the model.
 */
export function eventCost(event: Priceable): Cost | null {
  if (event.kind !== "llm" && event.kind !== "error") return null;
  const requests = eventRequests(event);
  if (!requests.length) return null;
  return priceRequests(event.model, requests);
}

/** A short call's request (glosses, reminder wording): the split one when Anthropic gave it. */
export function callRequest(result: {
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  request?: RequestTokens;
}): RequestTokens {
  return (
    result.request ?? {
      input: result.inputTokens ?? 0,
      output: result.outputTokens ?? 0,
      cacheRead: result.cacheReadTokens ?? 0,
      cacheWrite5m: 0,
      cacheWrite1h: result.cacheWriteTokens ?? 0,
    }
  );
}

/** One request or several, as a reply logs them; null without a price. */
export function estimateUsd(model: string | null | undefined, requests: readonly RequestTokens[]): number | null {
  if (!requests.length) return null;
  const cost = priceRequests(model, requests);
  return cost ? Number(cost.total.toFixed(8)) : null;
}

export function formatUsageLine(event: UsageEventInput): string {
  const bits = [
    `[usage]`,
    event.kind,
    event.ok ? "ok" : "fail",
    event.agent_id || "-",
    event.provider || "-",
    event.model || "-",
  ];
  if (event.latency_ms != null) bits.push(`${event.latency_ms}ms`);
  if (event.ttft_ms != null) bits.push(`ttft=${event.ttft_ms}ms`);
  if (event.input_tokens != null || event.output_tokens != null) {
    bits.push(`tok=${event.input_tokens ?? 0}/${event.output_tokens ?? 0}`);
  }
  if (event.cache_read_tokens || event.cache_write_tokens) bits.push(`cache=r${event.cache_read_tokens ?? 0}/w${event.cache_write_tokens ?? 0}`);
  if (event.chars != null) bits.push(`chars=${event.chars}`);
  if (event.detail) bits.push(event.detail.replace(/\s+/g, " ").slice(0, 160));
  return bits.join(" ");
}

export function printUsage(event: UsageEventInput): void {
  console.log(formatUsageLine(event));
}

export type UsageLogInput = Omit<UsageEventInput, "id" | "created_at" | "ok"> & { ok?: boolean };
export type LogUsage = (partial: UsageLogInput) => UsageEventInput;

/** Stamps, stores and prints one usage event. */
export function createUsageLog(sink: { addUsageEvent(event: UsageEventInput): void }): LogUsage {
  return (partial) => {
    const event: UsageEventInput = {
      id: randomUUID(),
      created_at: new Date().toISOString(),
      kind: partial.kind,
      thread_id: partial.thread_id,
      message_id: partial.message_id,
      agent_id: partial.agent_id,
      provider: partial.provider,
      model: partial.model,
      ok: partial.ok === false ? 0 : 1,
      latency_ms: partial.latency_ms,
      ttft_ms: partial.ttft_ms,
      input_tokens: partial.input_tokens,
      output_tokens: partial.output_tokens,
      chars: partial.chars,
      detail: partial.detail,
      meta: partial.meta,
      cache_read_tokens: partial.cache_read_tokens ?? null,
      cache_write_tokens: partial.cache_write_tokens ?? null,
      cache_write_1h_tokens: partial.cache_write_1h_tokens ?? null,
      chars_in: partial.chars_in ?? null,
      audio_ms: partial.audio_ms ?? null,
    };
    sink.addUsageEvent(event);
    printUsage(event);
    return event;
  };
}

/**
 * Did this speech event cost a render? Renders and live clips do; a Play
 * served from the cache (or waiting on a render already logged) doesn't.
 * Events from before `billable` was recorded: anything but a cache hit or wait.
 */
export function ttsBillable(event: { kind: string; ok: number; meta?: string | null }): boolean {
  if (event.kind !== "tts" || !event.ok) return false;
  let meta: { billable?: unknown; cache?: unknown } = {};
  try {
    meta = event.meta ? (JSON.parse(event.meta) as typeof meta) : {};
  } catch {
    // Unreadable meta: count it, so cost is never under-reported.
  }
  if (typeof meta.billable === "boolean") return meta.billable;
  return meta.cache !== "hit" && meta.cache !== "wait";
}

export function summarizeDaily(
  events: Array<{
    kind: string;
    ok: number;
    latency_ms: number | null;
    input_tokens: number | null;
    output_tokens: number | null;
    chars: number | null;
    model: string | null;
    provider?: string | null;
    meta?: string | null;
    cache_read_tokens?: number | null;
    cache_write_tokens?: number | null;
    cache_write_1h_tokens?: number | null;
  }>,
) {
  let llm = 0;
  let tts = 0;
  let handoff = 0;
  let errors = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let ttsChars = 0;
  let llmMs = 0;
  let ttsMs = 0;
  let ttsPlays = 0;
  /** Billable characters per speech provider: what a paid voice charges by. */
  const ttsCharsByProvider: Record<string, number> = {};
  let estUsd = 0;

  for (const event of events) {
    if (!event.ok) errors += 1;
    if (event.kind === "error") estUsd += eventCost(event)?.total ?? 0;
    if (event.kind === "llm") {
      llm += 1;
      inputTokens += event.input_tokens ?? 0;
      outputTokens += event.output_tokens ?? 0;
      llmMs += event.latency_ms ?? 0;
      estUsd += eventCost(event)?.total ?? 0;
    } else if (event.kind === "tts") {
      if (!ttsBillable(event)) {
        ttsPlays += 1;
        continue;
      }
      tts += 1;
      ttsChars += event.chars ?? 0;
      ttsMs += event.latency_ms ?? 0;
      const provider = event.provider ?? "unknown";
      ttsCharsByProvider[provider] = (ttsCharsByProvider[provider] ?? 0) + (event.chars ?? 0);
    } else if (event.kind === "handoff") {
      handoff += 1;
    }
  }

  return {
    llmTurns: llm,
    /** Paid renders only; plays from the cache are `ttsPlays`. */
    ttsCalls: tts,
    ttsPlays,
    ttsCharsByProvider,
    handoffs: handoff,
    errors,
    inputTokens,
    outputTokens,
    ttsChars,
    llmMsTotal: llmMs,
    ttsMsTotal: ttsMs,
    estimatedLlmUsd: Number(estUsd.toFixed(6)),
  };
}
