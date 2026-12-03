import { useCallback, useEffect, useState } from "react";

type UsageEvent = {
  id: string;
  created_at: string;
  kind: string;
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
  meta?: string | null;
  estimatedUsd?: number | null;
};

type DailySummary = {
  llmTurns: number;
  ttsCalls: number;
  handoffs: number;
  errors: number;
  inputTokens: number;
  outputTokens: number;
  ttsChars: number;
  llmMsTotal: number;
  ttsMsTotal: number;
  estimatedLlmUsd: number;
};

type Props = {
  refreshKey?: number;
};

async function loadJson<T>(path: string): Promise<T> {
  const res = await fetch(path, { cache: "no-store" });
  if (!res.ok) throw new Error(`Logs request failed (${res.status})`);
  return res.json() as Promise<T>;
}

function formatTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

/** The task analyzer's call on a reply ("deep: task: data +2, asks +1"), when the event has one. */
function tierNote(meta: string | null | undefined): string | null {
  if (!meta) return null;
  try {
    const tier = (JSON.parse(meta) as { tier?: { tier?: string; reason?: string } }).tier;
    return tier?.tier ? `${tier.tier}: ${tier.reason ?? ""}`.trim() : null;
  } catch {
    return null;
  }
}

/** What each memory or reminder call came to ("correct_memory corrected", "save_memory refused: Not saved: …"). */
function toolsNote(meta: string | null | undefined): string | null {
  if (!meta) return null;
  try {
    const tools = (JSON.parse(meta) as { tools?: { name?: string; status?: string; why?: string }[] | null }).tools;
    if (!Array.isArray(tools) || !tools.length) return null;
    return `tools: ${tools.map((tool) => `${tool.name ?? "?"} ${tool.status ?? "?"}${tool.why ? ` (${tool.why})` : ""}`).join(", ")}`;
  } catch {
    return null;
  }
}

function eventLine(event: UsageEvent): string {
  const bits = [
    event.kind,
    event.ok ? "ok" : "fail",
    event.agent_id || "-",
    event.provider || "-",
    event.model || "-",
  ];
  if (event.latency_ms != null) bits.push(`${event.latency_ms}ms`);
  if (event.ttft_ms != null) bits.push(`ttft ${event.ttft_ms}ms`);
  if (event.input_tokens != null || event.output_tokens != null) {
    bits.push(`tok ${event.input_tokens ?? 0}/${event.output_tokens ?? 0}`);
  }
  if (event.chars != null) bits.push(`${event.chars}ch`);
  if (event.estimatedUsd != null) bits.push(`~$${event.estimatedUsd.toFixed(5)}`);
  if (event.detail) bits.push(event.detail);
  const tier = tierNote(event.meta);
  if (tier) bits.push(tier);
  const tools = toolsNote(event.meta);
  if (tools) bits.push(tools);
  return bits.join(" · ");
}

export function LogsPanel({ refreshKey = 0 }: Props) {
  const [events, setEvents] = useState<UsageEvent[]>([]);
  const [summary, setSummary] = useState<DailySummary | null>(null);
  const [day, setDay] = useState("");
  const [error, setError] = useState("");
  const [filter, setFilter] = useState<"all" | "llm" | "tts" | "handoff" | "error">("all");

  const refresh = useCallback(async () => {
    try {
      const kindQuery = filter === "all" ? "" : `?kind=${filter}&limit=120`;
      const [daily, list] = await Promise.all([
        loadJson<{ day: string; summary: DailySummary }>("/api/usage/daily"),
        loadJson<{ events: UsageEvent[] }>(`/api/usage/events${kindQuery || "?limit=120"}`),
      ]);
      setDay(daily.day);
      setSummary(daily.summary);
      setEvents(list.events);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [filter]);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), 4000);
    return () => window.clearInterval(timer);
  }, [refresh, refreshKey]);

  return (
    <section className="logs-panel" aria-label="Usage logs">
      <div className="logs-head">
        <div>
          <p className="logs-title">Logs</p>
          <p className="logs-sub">{day || "Today"} · debug trail</p>
        </div>
        <button type="button" className="ghost" onClick={() => void refresh()}>
          Refresh
        </button>
      </div>

      {summary && (
        <dl className="logs-summary">
          <div>
            <dt>LLM</dt>
            <dd>
              {summary.llmTurns} · {(summary.llmMsTotal / 1000).toFixed(1)}s · ~$
              {summary.estimatedLlmUsd.toFixed(4)}
            </dd>
          </div>
          <div>
            <dt>TTS</dt>
            <dd>
              {summary.ttsCalls} · {(summary.ttsMsTotal / 1000).toFixed(1)}s · {summary.ttsChars}ch
            </dd>
          </div>
          <div>
            <dt>Handoff</dt>
            <dd>{summary.handoffs}</dd>
          </div>
          <div>
            <dt>Errors</dt>
            <dd>{summary.errors}</dd>
          </div>
          <div>
            <dt>Tokens</dt>
            <dd>
              {summary.inputTokens}/{summary.outputTokens}
            </dd>
          </div>
        </dl>
      )}

      <div className="logs-filters" role="tablist" aria-label="Log filters">
        {(["all", "llm", "tts", "handoff", "error"] as const).map((value) => (
          <button
            key={value}
            type="button"
            role="tab"
            className={`logs-filter${filter === value ? " active" : ""}`}
            aria-selected={filter === value}
            onClick={() => setFilter(value)}
          >
            {value}
          </button>
        ))}
      </div>

      {error ? <p className="logs-error">{error}</p> : null}

      <ul className="logs-list">
        {events.length === 0 ? (
          <li className="logs-empty">No events yet. Chat, hand off, or Say that to fill this.</li>
        ) : (
          events.map((event) => (
            <li key={event.id} className={`logs-item${event.ok ? "" : " bad"}`} data-kind={event.kind}>
              <span className="logs-time">{formatTime(event.created_at)}</span>
              <span className="logs-body">{eventLine(event)}</span>
            </li>
          ))
        )}
      </ul>
      <p className="logs-note">STT is still browser/OS dictation — not metered by the hub yet. Hub also prints `[usage]` lines in the server terminal.</p>
    </section>
  );
}
