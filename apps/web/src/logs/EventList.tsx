import { useState, type ReactNode } from "react";
import {
  cacheLifetimeLabel,
  eventAudioMs,
  eventTokens,
  formatAudio,
  formatCount,
  formatDuration,
  formatUsd,
  modelName,
  modelShortName,
  rateCardLabel,
  type UsageEvent,
  type UsageReport,
} from "../logs.ts";
import { Facts, PartsTable } from "./Breakdown.tsx";

const timeOnly = new Intl.DateTimeFormat([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const dayAndTime = new Intl.DateTimeFormat([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const whenFormat = new Intl.DateTimeFormat([], { dateStyle: "medium", timeStyle: "medium" });

const KIND_WORDS: Record<string, string> = { llm: "Reply", tts: "Voice", stt: "Hearing", handoff: "Handoff", error: "Error", info: "Note" };

type RowProps = { report: UsageReport | null; nameFor: (id: string) => string; withDay: boolean };

/** Every event in the range, newest first; each opens to its details. */
export function EventList({ events, ...rest }: RowProps & { events: UsageEvent[] }) {
  return (
    <ul className="logs-events">
      {events.map((event) => (
        <EventRow key={event.id} event={event} {...rest} />
      ))}
    </ul>
  );
}

function speechEngineOf(event: UsageEvent): string {
  const model = event.model ?? "";
  if (model.startsWith("qwen")) return "Qwen3 TTS";
  if (model === "irodori") return "Irodori TTS";
  // Clips from before 10 Dec 2026 (Kokoro, or a Kokoro voice id like "af_heart").
  if (model === "kokoro" || /^[a-z]{2}_[a-z]+$/.test(model)) return "Kokoro";
  return model || event.provider || "Voice";
}

/** Who passed the conversation to whom, from a handoff's meta. */
function handoffOf(meta: string | null): { from: string; to: string } | null {
  if (!meta) return null;
  try {
    const parsed = JSON.parse(meta) as { from?: unknown; to?: unknown };
    return typeof parsed.from === "string" && typeof parsed.to === "string" ? { from: parsed.from, to: parsed.to } : null;
  } catch {
    return null;
  }
}

function EventRow({ event, report, nameFor, withDay }: RowProps & { event: UsageEvent }) {
  const [open, setOpen] = useState(false);
  const models = report?.prices.models ?? [];
  const when = new Date(event.created_at);
  const time = Number.isNaN(when.getTime()) ? event.created_at : (withDay ? dayAndTime : timeOnly).format(when);
  const who = event.agent_id ? nameFor(event.agent_id) : null;
  const bad = !event.ok;

  let title: string;
  let meta: string[];
  let value: string | null = null;
  // A cost sits in the value column; a clip's working time is quieter, and says what it is.
  let took = false;
  if (event.kind === "llm" || (event.kind === "error" && event.cost)) {
    const what = event.purpose === "gloss" ? "English gloss" : event.purpose === "reminder" ? "Reminder line" : event.kind === "error" ? "Failed reply" : null;
    title = [who ?? "Reply", what].filter(Boolean).join(", ");
    meta = [modelShortName(event.model, models), time];
    value = event.cost ? formatUsd(event.cost.total) : "No price";
  } else if (event.kind === "tts") {
    title = who ? `${who}'s voice` : "Voice";
    const audio = eventAudioMs(event);
    meta = [speechEngineOf(event), `${formatCount(event.chars ?? 0)} characters`, ...(audio ? [formatAudio(audio)] : []), time];
    value = event.latency_ms != null ? `made in ${formatDuration(event.latency_ms)}` : null;
    took = true;
  } else if (event.kind === "stt") {
    title = bad ? "Didn't catch it" : "Heard you";
    const audio = eventAudioMs(event);
    meta = [...(audio ? [`${formatAudio(audio)} heard`] : []), `${formatCount(event.chars ?? 0)} characters`, time];
    value = event.latency_ms != null ? `transcribed in ${formatDuration(event.latency_ms)}` : null;
    took = true;
  } else if (event.kind === "handoff") {
    const hand = handoffOf(event.meta);
    title = hand ? `${nameFor(hand.from)} to ${nameFor(hand.to)}` : "Handoff";
    meta = ["Handoff", time];
  } else {
    title = KIND_WORDS[event.kind] ?? event.kind;
    if (who) title = `${title}, ${who}`;
    meta = [time];
  }
  const line =
    event.kind === "handoff"
      ? (event.detail?.split(": ").slice(1).join(": ") || null)
      : event.kind === "error" || event.kind === "info"
        ? event.detail
        : null;

  return (
    <li className={`logs-event${bad ? " bad" : ""}${open ? " open" : ""}`} data-kind={event.kind}>
      <button type="button" className="logs-row-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="logs-row-name">{title}</span>
        {value ? <span className={`logs-num logs-row-cost${took ? " took" : ""}`}>{value}</span> : null}
        <span className="logs-row-meta">
          {meta.map((bit, index) => (
            <span key={index}>{bit}</span>
          ))}
        </span>
        {line ? <span className="logs-event-line">{line}</span> : null}
      </button>
      {open ? <EventDetail event={event} report={report} /> : null}
    </li>
  );
}

function EventDetail({ event, report }: { event: UsageEvent; report: UsageReport | null }) {
  const models = report?.prices.models ?? [];
  const tokens = eventTokens(event);
  const facts: [string, ReactNode][] = [];
  const add = (name: string, value: ReactNode | null | undefined) => {
    if (value != null && value !== "") facts.push([name, value]);
  };
  if (event.kind === "llm" || event.kind === "error") {
    add("Model", event.model ? modelName(event.model, models) : null);
    add("Rate card", rateCardLabel(event.priceTier, models.find((model) => model.id === event.model)?.long?.above));
    add("Cache lifetime", cacheLifetimeLabel(event.cacheTtl));
    if (event.chars_in != null || event.chars != null)
      add("Characters", event.chars_in != null ? `${formatCount(event.chars_in)} in, ${formatCount(event.chars ?? 0)} out` : `${formatCount(event.chars ?? 0)} out`);
    add("First word", event.ttft_ms != null ? formatDuration(event.ttft_ms) : null);
    add("Total time", event.latency_ms != null ? formatDuration(event.latency_ms) : null);
    add("Requests", event.requests != null ? formatCount(event.requests) : null);
    add("Tool calls", event.toolCalls != null ? formatCount(event.toolCalls) : null);
    add("Connector calls", event.connectorCalls != null ? formatCount(event.connectorCalls) : null);
    add("Picture", event.picture === "camera" ? "From the camera" : event.picture === "screen" ? "Of the screen" : null);
    add("Thinking", event.thinking);
    add("Why", event.analysis);
    add("Tools", event.tools);
  } else if (event.kind === "tts") {
    add("Engine", speechEngineOf(event));
    add("Characters", formatCount(event.chars ?? 0));
    const audio = eventAudioMs(event);
    add("Audio", audio ? formatAudio(audio) : null);
    add("Time to make", event.latency_ms != null ? formatDuration(event.latency_ms) : null);
  } else if (event.kind === "stt") {
    const audio = eventAudioMs(event);
    add("Heard", audio ? formatAudio(audio) : null);
    add("Characters", formatCount(event.chars ?? 0));
    add("Time to transcribe", event.latency_ms != null ? formatDuration(event.latency_ms) : null);
  }
  add("Detail", event.detail);
  add("When", whenFormat.format(new Date(event.created_at)));

  return (
    <div className="logs-detail">
      {tokens ? <PartsTable tokens={tokens} cost={event.cost} /> : null}
      <Facts rows={facts} />
    </div>
  );
}
