import type { AgentId, AgentRecord, VoiceLocale } from "./agents.ts";
import type { Translate } from "./anthropic.ts";
import { stripControlTags } from "./directive-gate.ts";
import { contentWords, overlaps } from "./memory-intent.ts";
import { extractMoodLines } from "./mood-line.ts";
import { dropToolCallText, selfNames, stripEmoji, stripSelfLabels } from "./reply-filter.ts";
import { localWhen, type ComposeReminder } from "./reminders.ts";
import { estimateUsd, callRequest, tokenColumns, type LogUsage } from "./usage.ts";

/*
 * A fired reminder in her own words (owner, 3 Dec: "it will be better if the
 * companion told it out loud"). One short call on the fast model at fire time,
 * with her character sheet as the system prompt; past REMINDER_LINE_TIMEOUT_MS,
 * or for anything that doesn't read as her reminding them of that thing, the
 * templated line goes instead. Every call is logged with its cost.
 */

/** A reminder never waits longer than this for her words. */
const REMINDER_LINE_TIMEOUT_MS = 4000;
const MAX_TOKENS = 120;
const MAX_CHARS = 260;
/** Lines put in her words per hour at most; past it (a flood of reminders) they go off with the template. */
export const LINES_PER_HOUR = 20;
const HOUR_MS = 3_600_000;

export function reminderLinePrompt(args: {
  agent: Pick<AgentRecord, "note" | "shortName">;
  text: string;
  late: boolean;
  dueMs: number;
  nowMs: number;
  timeZone: string;
  locale: VoiceLocale;
}): { system: string; text: string } {
  const system = `${args.agent.note.trim()}

## Right now

A reminder the owner asked you for has just come due, and you're telling them, out loud. Everything you write is spoken in your voice, exactly as written: only the words you say. No mood line, no name label, no quotes around it, no *actions*, no emoji, no lists. Don't mention tools, the hub, the app, or how reminders work.`;
  const when = localWhen(args.dueMs, args.nowMs, args.timeZone);
  const late = args.late
    ? ` It's late: it was due ${when}, and it's only going off now. Say plainly when it was due, without blaming them.`
    : "";
  const language = args.locale === "jp" ? " Say it in natural spoken Japanese." : "";
  return {
    system,
    text: `Remind them now: "${args.text}". Short, in your own voice, the way you'd nudge them if you were in the room: one or two sentences that name the thing. Don't say who you are, and don't explain that it's a reminder they set.${late}${language}`,
  };
}

/**
 * Her words, cleaned the way a reply is (mood lines, control tags, emoji, a
 * tool's name, her own label), or null when nothing usable is left or it
 * doesn't name the reminder.
 */
export function cleanReminderLine(raw: string, args: { agentId: string; text: string; locale: VoiceLocale }): string | null {
  let line = extractMoodLines(stripControlTags(raw), args.agentId, true).text;
  line = stripSelfLabels(dropToolCallText(stripEmoji(line), true), selfNames(args.agentId));
  line = line
    .replace(/\*[^*\n]{1,80}\*/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^["“”'「]+|["“”'」]+$/g, "")
    .trim();
  if (!line) return null;
  if (line.length > MAX_CHARS) {
    const cut = line.slice(0, MAX_CHARS);
    const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "), cut.lastIndexOf("。"));
    if (end < 20) return null;
    line = cut.slice(0, end + 1).trim();
  }
  if (args.locale === "jp") return /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u.test(line) ? line : null;
  // It has to be about the thing: "Hey, it's time!" alone tells them nothing.
  const about = contentWords(args.text);
  if (about.size && !overlaps(contentWords(line), about)) return null;
  return line;
}

/** The scheduler's composer: her words for a reminder, or null for the template. */
export function createReminderComposer(deps: {
  call: Translate;
  agents: Map<AgentId, AgentRecord>;
  /** The chat model, read at fire time so a model changed in Settings applies without a restart. */
  model: string | (() => string);
  logUsage: LogUsage;
  timeoutMs?: number;
}): ComposeReminder {
  const timeoutMs = deps.timeoutMs ?? REMINDER_LINE_TIMEOUT_MS;
  const modelNow = () => (typeof deps.model === "function" ? deps.model() : deps.model);
  /** When this hour's calls were made (wall clock: a reminder's own times may be anything). */
  const calls: number[] = [];
  return async ({ reminder, agentId, late, nowMs, timeZone, locale, threadId }) => {
    const agent = deps.agents.get(agentId as AgentId);
    if (!agent) return null;
    const at = Date.now();
    while (calls.length && at - calls[0]! >= HOUR_MS) calls.shift();
    if (calls.length >= LINES_PER_HOUR) return null;
    calls.push(at);
    const prompt = reminderLinePrompt({ agent, text: reminder.text, late, dueMs: Date.parse(reminder.due_at), nowMs, timeZone, locale });
    const controller = new AbortController();
    const started = performance.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const log = (fields: { ok: boolean; detail: string; model?: string; provider?: string; latencyMs: number; inputTokens?: number | null; outputTokens?: number | null; columns?: ReturnType<typeof tokenColumns>; chars?: number | null; usd?: number | null; meta?: Record<string, unknown> }) =>
      deps.logUsage({
        kind: fields.ok ? "llm" : "error",
        thread_id: threadId,
        message_id: null,
        agent_id: agentId,
        provider: fields.provider ?? "anthropic",
        model: fields.model ?? modelNow(),
        ok: fields.ok,
        latency_ms: fields.latencyMs,
        ttft_ms: null,
        input_tokens: fields.inputTokens ?? null,
        output_tokens: fields.outputTokens ?? null,
        ...fields.columns,
        chars: fields.chars ?? null,
        chars_in: reminder.text.length,
        detail: fields.detail,
        meta: JSON.stringify({ reminderId: reminder.id, purpose: "reminder line", estimatedUsd: fields.usd ?? null, late, ...fields.meta }),
      });
    try {
      const result = await Promise.race([
        deps.call({ system: prompt.system, text: prompt.text, maxTokens: MAX_TOKENS, model: modelNow(), signal: controller.signal }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(new Error(`no words within ${timeoutMs} ms`));
            controller.abort();
          }, timeoutMs);
        }),
      ]);
      const request = callRequest(result);
      const usd = estimateUsd(result.model, [request]);
      const line = cleanReminderLine(result.text, { agentId, text: reminder.text, locale });
      log({
        ok: true,
        model: result.model,
        provider: result.provider,
        latencyMs: result.latencyMs,
        inputTokens: result.inputTokens,
        outputTokens: result.outputTokens,
        columns: tokenColumns([request]),
        chars: line?.length ?? null,
        usd,
        detail: `reminder line ${line ? `${line.length} chars` : "unusable, template used"}${usd != null ? ` ~$${usd.toFixed(5)}` : ""}`,
        meta: { fallback: line ? null : "unusable", raw: line ? undefined : result.text.slice(0, 200) },
      });
      return line;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log({ ok: false, latencyMs: Math.round(performance.now() - started), detail: `reminder line failed, template used: ${message}`, meta: { fallback: "error" } });
      return null;
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
}
