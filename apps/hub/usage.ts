import { randomUUID } from "node:crypto";

/** Rough published Anthropic rates (USD per million tokens) for “would cost” estimates. */
const MODEL_RATES: Record<string, { input: number; output: number }> = {
  "claude-haiku-5-5": { input: 0.1, output: 0.5 },
  "claude-sonnet-5-5": { input: 2, output: 10 },
  "claude-haiku-4-5": { input: 1, output: 5 },
  "claude-sonnet-4-5": { input: 3, output: 15 },
};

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
};

export function estimateLlmUsd(
  model: string | null | undefined,
  inputTokens: number | null | undefined,
  outputTokens: number | null | undefined,
  cache?: { read?: number | null; write?: number | null },
): number | null {
  if (!model) return null;
  const rates = MODEL_RATES[model] ?? null;
  if (!rates) return null;
  const input = inputTokens ?? 0;
  const output = outputTokens ?? 0;
  // Published multipliers: cache writes 1.25x input, cache reads 0.1x input.
  const cached = (cache?.write ?? 0) * 1.25 + (cache?.read ?? 0) * 0.1;
  return ((input + cached) * rates.input + output * rates.output) / 1_000_000;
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
    if (event.kind === "llm") {
      llm += 1;
      inputTokens += event.input_tokens ?? 0;
      outputTokens += event.output_tokens ?? 0;
      llmMs += event.latency_ms ?? 0;
      estUsd += estimateLlmUsd(event.model, event.input_tokens, event.output_tokens) ?? 0;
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
