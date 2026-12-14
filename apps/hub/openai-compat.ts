import { MAX_TOOL_ROUNDS, type createAnthropic, type Translate } from "./anthropic.ts";
import { parseReply } from "./emotion.ts";
import type { ToolCall, ToolDefinition } from "./memory-tools.ts";
import type { ChatProvider } from "./settings.ts";
import { buildModelMessages } from "./turn.ts";
import { localTimeZone } from "./intl-cache.ts";

/**
 * Chat through any server that speaks the OpenAI chat-completions API
 * (OpenAI, OpenRouter, Gemini's compatible endpoint, Ollama, LM Studio, a
 * custom one). Same contract as `createAnthropic`: the turn code can't tell
 * them apart. No thinking fields and no cache markers are sent; reasoning a
 * local model writes inline (`<think>…</think>`) is dropped before anyone sees it.
 */

export type CompatTarget = {
  provider: Exclude<ChatProvider, "anthropic">;
  /** Ends before `/chat/completions`, e.g. https://api.openai.com/v1. */
  baseUrl: string;
  /** Empty for servers that take none (Ollama, LM Studio). */
  apiKey: string;
  /** The env variable the key comes from, for error messages. Null when none is needed. */
  keyEnv: string | null;
  /** The one model every reply runs on. */
  modelFast: string;
};

type StreamArgs = Parameters<ReturnType<typeof createAnthropic>["streamReply"]>[0];
type Fetch = typeof fetch;

/** OpenAI function tools from the hub's Anthropic-shaped definitions. */
export function toFunctionTools(tools: readonly ToolDefinition[]) {
  return tools.map((tool) => ({
    type: "function" as const,
    function: { name: tool.name, description: tool.description, parameters: tool.input_schema },
  }));
}

/**
 * Drops `<think>…</think>` from streamed text, tags split across chunks
 * included, and the blank lines a model leaves before its first real words.
 */
export function createThinkFilter() {
  const OPEN = "<think>";
  const CLOSE = "</think>";
  let buffer = "";
  let inside = false;
  let started = false;
  /** How much of the end of `text` could be the start of `tag`. */
  const partial = (text: string, tag: string) => {
    for (let n = Math.min(tag.length - 1, text.length); n > 0; n--) {
      if (text.endsWith(tag.slice(0, n))) return n;
    }
    return 0;
  };
  const visible = (text: string) => {
    if (started) return text;
    const trimmed = text.replace(/^\s+/, "");
    if (trimmed) started = true;
    return trimmed;
  };
  return {
    push(delta: string): string {
      buffer += delta;
      let out = "";
      for (;;) {
        if (inside) {
          const end = buffer.indexOf(CLOSE);
          if (end < 0) {
            buffer = buffer.slice(buffer.length - partial(buffer, CLOSE));
            return out;
          }
          buffer = buffer.slice(end + CLOSE.length);
          inside = false;
          continue;
        }
        const open = buffer.indexOf(OPEN);
        // A stray closing tag (the opening one was in the prompt template) is dropped too.
        const stray = buffer.indexOf(CLOSE);
        if (stray >= 0 && (open < 0 || stray < open)) {
          out += visible(buffer.slice(0, stray));
          buffer = buffer.slice(stray + CLOSE.length);
          continue;
        }
        if (open >= 0) {
          out += visible(buffer.slice(0, open));
          buffer = buffer.slice(open + OPEN.length);
          inside = true;
          continue;
        }
        const hold = Math.max(partial(buffer, OPEN), partial(buffer, CLOSE));
        out += visible(buffer.slice(0, buffer.length - hold));
        buffer = buffer.slice(buffer.length - hold);
        return out;
      }
    },
    /** What's left at the end of the stream (an unfinished tag is dropped). */
    flush(): string {
      const rest = inside ? "" : visible(buffer);
      buffer = "";
      return rest;
    },
  };
}

/**
 * Whole-text version, for non-streamed replies. Here a closing tag with no
 * opening one can be read properly: everything before it was reasoning.
 */
export function stripThink(text: string): string {
  const close = text.indexOf("</think>");
  const open = text.indexOf("<think>");
  const body = close >= 0 && (open < 0 || close < open) ? text.slice(close + "</think>".length) : text;
  const filter = createThinkFilter();
  return (filter.push(body) + filter.flush()).trim();
}

type Usage = { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number | null } | null };
type Chunk = {
  choices?: {
    delta?: {
      content?: string | null;
      tool_calls?: { index?: number; id?: string; function?: { name?: string; arguments?: string } }[];
    };
    finish_reason?: string | null;
  }[];
  usage?: Usage | null;
  error?: { message?: string } | string;
};

/** Parsed `data:` payloads of an SSE body, until `[DONE]`. */
async function* sseEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<Chunk> {
  const decoder = new TextDecoder();
  const reader = body.getReader();
  let buffer = "";
  let data: string[] = [];
  try {
    for (;;) {
      const { value, done } = await reader.read();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      let newline: number;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline).replace(/\r$/, "");
        buffer = buffer.slice(newline + 1);
        if (line.startsWith("data:")) {
          data.push(line.slice(5).replace(/^ /, ""));
          continue;
        }
        if (line === "" && data.length) {
          const payload = data.join("\n");
          data = [];
          if (payload.trim() === "[DONE]") return;
          yield JSON.parse(payload) as Chunk;
        }
      }
      if (done) {
        if (data.length && data.join("\n").trim() !== "[DONE]") yield JSON.parse(data.join("\n")) as Chunk;
        return;
      }
    }
  } finally {
    reader.releaseLock();
  }
}

/** Key-shaped text, which some providers echo (masked) in their errors. */
const KEYISH = /\b(?:sk|rk|pk|AIza)[-_A-Za-z0-9*]{6,}/g;
/** A picture echoed back in an error (a data: URL, or a long base64 run): never logged or shown (capture.ts). */
const PICTURE_DATA = /data:image\/[\w.+-]+(?:;[\w=.+-]+)*,[A-Za-z0-9+/=_-]*|[A-Za-z0-9+/_-]{41,}={0,2}/g;

/** An error's words without keys or picture data. */
export function scrubError(text: string): string {
  return text.replace(PICTURE_DATA, "[data]").replace(KEYISH, "[redacted]");
}

async function failure(response: Response, provider: string, keyEnv: string | null = null): Promise<Error> {
  // A refused key: say so, without the body (OpenAI quotes part of the key back).
  if (response.status === 401 || response.status === 403) {
    return new Error(`${provider} answered ${response.status}: the key wasn't accepted${keyEnv ? ` (check ${keyEnv})` : ""}`);
  }
  let detail = "";
  try {
    const text = await response.text();
    try {
      const json = JSON.parse(text) as { error?: { message?: string } | string; message?: string };
      detail = (typeof json.error === "string" ? json.error : json.error?.message) ?? json.message ?? text;
    } catch {
      detail = text;
    }
  } catch {
    detail = "";
  }
  detail = scrubError(detail).replace(/\s+/g, " ").trim().slice(0, 300);
  return new Error(`${provider} answered ${response.status}${detail ? `: ${detail}` : ""}`);
}

function chunkError(chunk: Chunk): string | null {
  if (!chunk.error) return null;
  const message = typeof chunk.error === "string" ? chunk.error : chunk.error.message ?? "stream error";
  return scrubError(message).slice(0, 300);
}

export function createOpenAICompat(target: CompatTarget, fetchImpl: Fetch = fetch) {
  const base = target.baseUrl.replace(/\/+$/, "");
  const missingKey = target.keyEnv && !target.apiKey ? `${target.keyEnv} is not set` : null;
  const headers = (json: boolean): Record<string, string> => ({
    ...(json ? { "content-type": "application/json" } : {}),
    ...(target.apiKey ? { authorization: `Bearer ${target.apiKey}` } : {}),
  });
  const modelFor = () => target.modelFast;

  const translate: Translate = async ({ system, text, signal }) => {
    if (missingKey) throw new Error(missingKey);
    const model = target.modelFast;
    const started = performance.now();
    const response = await fetchImpl(`${base}/chat/completions`, {
      method: "POST",
      headers: headers(true),
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: system },
          { role: "user", content: text },
        ],
        // No token cap: newer OpenAI models refuse `max_tokens`, and a local
        // model's inline reasoning (stripped below) would eat a tight one.
        stream: false,
      }),
      signal,
    });
    if (!response.ok) throw await failure(response, target.provider, target.keyEnv);
    const json = (await response.json()) as {
      model?: string;
      choices?: { message?: { content?: string | null }; finish_reason?: string | null }[];
      usage?: Usage | null;
    };
    const choice = json.choices?.[0];
    return {
      text: stripThink(choice?.message?.content ?? ""),
      model: json.model || model,
      provider: target.provider,
      latencyMs: Math.round(performance.now() - started),
      inputTokens: json.usage?.prompt_tokens ?? null,
      outputTokens: json.usage?.completion_tokens ?? null,
      cacheReadTokens: json.usage?.prompt_tokens_details?.cached_tokens ?? null,
      cacheWriteTokens: null,
      stopReason: choice?.finish_reason === "length" ? "max_tokens" : (choice?.finish_reason ?? null),
    };
  };

  return {
    provider: target.provider,
    modelFor,
    translate,

    async health(): Promise<{ ok: boolean; detail: string }> {
      if (missingKey) return { ok: false, detail: missingKey };
      try {
        const response = await fetchImpl(`${base}/models`, { headers: headers(false), signal: AbortSignal.timeout(5000) });
        if (!response.ok) return { ok: false, detail: (await failure(response, target.provider, target.keyEnv)).message };
        if (target.provider === "ollama") {
          const small = await ollamaContext(fetchImpl, base, target.modelFast);
          // Ollama's OpenAI API quietly cuts a prompt longer than its window: she'd lose her own character note.
          if (small != null && small < MIN_CONTEXT) {
            return { ok: true, detail: `reachable, but Ollama's context is ${small} tokens and the companions need about ${MIN_CONTEXT}: restart Ollama with OLLAMA_CONTEXT_LENGTH=${MIN_CONTEXT}` };
          }
        }
        return { ok: true, detail: "reachable" };
      } catch (error) {
        return { ok: false, detail: error instanceof Error ? error.message : String(error) };
      }
    },

    async streamReply(args: StreamArgs): Promise<void> {
      if (missingKey) {
        args.handlers.onError(new Error(missingKey));
        return;
      }
      const model = modelFor();
      const zone = localTimeZone();
      const built = buildModelMessages(args.history, new Date(), zone, args.speaker);
      const messages: unknown[] = [
        { role: "system", content: args.system },
        ...built.map((message) => ({ role: message.role, content: message.content })),
        // A picture the owner asked her to look at (capture.ts): label, picture, the screen's text and colours, then the hub lines.
        ...(args.image
          ? [
              {
                role: "user",
                content: [
                  { type: "text", text: args.image.label },
                  { type: "image_url", image_url: { url: `data:${args.image.mediaType};base64,${args.image.data}` } },
                  ...(args.image.readout ? [{ type: "text", text: args.image.readout }] : []),
                  ...(args.trailingContext ? [{ type: "text", text: args.trailingContext }] : []),
                ],
              },
            ]
          : args.trailingContext
            ? [{ role: "user", content: args.trailingContext }]
            : []),
      ];
      const tools = args.tools?.length ? toFunctionTools(args.tools) : null;

      let raw = "";
      let ttftMs: number | null = null;
      const started = performance.now();
      const usage = { input: 0, output: 0, cacheRead: 0, seen: false, cacheSeen: false };
      let rounds = 0;
      let toolRounds = 0;
      let toolCalls = 0;
      let followUp = false;
      /** Same meaning as in anthropic.ts: "handoff" keeps only a summon line, "tools" only tool calls. */
      let quiet: null | "handoff" | "tools" = null;
      let firstTextRound: number | null = null;
      /** How the last request she spoke in ended ("max_tokens" when a server caps it). */
      let stopReason: string | null = null;
      try {
        for (;;) {
          rounds += 1;
          const silent = quiet;
          let quietText = "";
          let roundText = "";
          const response = await fetchImpl(`${base}/chat/completions`, {
            method: "POST",
            headers: headers(true),
            body: JSON.stringify({
              model,
              messages,
              ...(tools ? { tools } : {}),
              stream: true,
              stream_options: { include_usage: true },
            }),
            ...(args.signal ? { signal: args.signal } : {}),
          });
          if (!response.ok || !response.body) throw await failure(response, target.provider, target.keyEnv);

          const filter = createThinkFilter();
          const emit = (text: string) => {
            if (!text) return;
            roundText += text;
            if (silent) {
              quietText += text;
              return;
            }
            if (ttftMs == null) {
              ttftMs = Math.round(performance.now() - started);
              firstTextRound = rounds;
            }
            raw += text;
            args.handlers.onText(text);
          };
          const pending: { id: string; name: string; args: string }[] = [];
          let finish: string | null = null;
          for await (const chunk of sseEvents(response.body)) {
            const problem = chunkError(chunk);
            if (problem) throw new Error(`${target.provider}: ${problem}`);
            if (chunk.usage) {
              usage.seen = true;
              usage.input += chunk.usage.prompt_tokens ?? 0;
              usage.output += chunk.usage.completion_tokens ?? 0;
              const cached = chunk.usage.prompt_tokens_details?.cached_tokens;
              if (cached != null) {
                usage.cacheSeen = true;
                usage.cacheRead += cached;
              }
            }
            const choice = chunk.choices?.[0];
            if (!choice) continue;
            if (choice.delta?.content) emit(filter.push(choice.delta.content));
            for (const part of choice.delta?.tool_calls ?? []) {
              const index = part.index ?? pending.length;
              const call = (pending[index] ??= { id: "", name: "", args: "" });
              if (part.id) call.id = part.id;
              if (part.function?.name) call.name += part.function.name;
              if (part.function?.arguments) call.args += part.function.arguments;
            }
            if (choice.finish_reason) finish = choice.finish_reason;
          }
          emit(filter.flush());

          if (silent === "handoff" && quietText) args.onQuietText?.(quietText);
          const called = pending.filter((call) => call && call.name);
          called.forEach((call, index) => {
            if (!call.id) call.id = `call_${rounds}_${index}`;
          });
          const calls: ToolCall[] = called.map((call) => ({ id: call.id, name: call.name, input: parseArguments(call.args) }));
          const closeLine = () => {
            if (raw && !raw.endsWith("\n")) {
              raw += "\n";
              args.handlers.onText("\n");
            }
          };
          if (!silent) stopReason = finish === "length" ? "max_tokens" : finish;
          if (silent === "handoff") break;
          // A cut-off or filtered reply may hold a half-written call: never run it.
          const complete = finish !== "length" && finish !== "content_filter";
          if (complete && calls.length && args.onToolCalls && toolRounds < MAX_TOOL_ROUNDS) {
            toolRounds += 1;
            toolCalls += calls.length;
            closeLine();
            const round = await args.onToolCalls(calls, { hiddenWords: false });
            if (round.next === "stop" || (silent && round.next !== "answer")) break;
            if (round.next === "quiet") quiet = "handoff";
            // A lookup made in the quiet follow-up: her answer to it is shown.
            if (round.next === "answer") quiet = null;
            messages.push({
              role: "assistant",
              content: roundText || null,
              tool_calls: called.map((call) => ({
                id: call.id,
                type: "function",
                function: { name: call.name, arguments: call.args || "{}" },
              })),
            });
            calls.forEach((call, index) => {
              const result = round.results[index];
              const content = result?.content ?? "not applied.";
              messages.push({ role: "tool", tool_call_id: call.id, content: result?.is_error ? `error: ${content}` : content });
            });
            continue;
          }
          if (calls.length) toolCalls += calls.length;
          if (!followUp && args.onEndTurn && complete && !calls.length && roundText) {
            const asked = args.onEndTurn(raw);
            const note = typeof asked === "string" ? asked : asked?.note;
            if (note) {
              followUp = true;
              quiet = "tools";
              closeLine();
              messages.push({ role: "assistant", content: roundText });
              messages.push({ role: "user", content: note });
              continue;
            }
          }
          break;
        }
        const parsed = parseReply(raw);
        args.handlers.onDone({
          text: parsed.text,
          emotion: parsed.emotion,
          model,
          sentences: parsed.sentences,
          latencyMs: Math.round(performance.now() - started),
          ttftMs,
          inputTokens: usage.seen ? usage.input : null,
          outputTokens: usage.seen ? usage.output : null,
          cacheReadTokens: usage.cacheSeen ? usage.cacheRead : null,
          cacheWriteTokens: null,
          thinking: "off",
          rounds,
          toolCalls,
          followUp,
          firstTextRound,
          stopReason,
        });
      } catch (error) {
        args.handlers.onError(error instanceof Error ? error : new Error(String(error)), {
          latencyMs: Math.round(performance.now() - started),
          ttftMs,
        });
      }
    },
  };
}

/** The companions' system prompt and tools run to about 8k tokens, plus the conversation. */
export const MIN_CONTEXT = 16384;

/** The context window Ollama loaded `model` with, when it's loaded (`/api/ps`). */
async function ollamaContext(fetchImpl: Fetch, base: string, model: string): Promise<number | null> {
  try {
    const root = base.replace(/\/v1$/, "");
    const response = await fetchImpl(`${root}/api/ps`, { signal: AbortSignal.timeout(2000) });
    if (!response.ok) return null;
    const json = (await response.json()) as { models?: { name?: string; model?: string; context_length?: number }[] };
    const loaded = json.models?.find((entry) => entry.name === model || entry.model === model);
    return typeof loaded?.context_length === "number" ? loaded.context_length : null;
  } catch {
    return null;
  }
}

function parseArguments(text: string): unknown {
  if (!text.trim()) return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    // Unparseable arguments: the tool's own validation refuses them and tells the model.
    return {};
  }
}
