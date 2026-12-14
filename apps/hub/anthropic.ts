import Anthropic from "@anthropic-ai/sdk";
import type { Config } from "./config.ts";
import type { Message } from "./db.ts";
import { parseReply } from "./emotion.ts";
import type { SpokenSentence } from "./sentences.ts";
import type { ToolCall, ToolDefinition, ToolRound } from "./memory-tools.ts";
import { buildModelMessages, type TurnSpeaker } from "./turn.ts";
import type { RequestTokens } from "./pricing.ts";
import { localTimeZone } from "./intl-cache.ts";

/** Anthropic's `usage` block, as much of it as the hub reads. */
type ApiUsage = {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  cache_creation?: { ephemeral_5m_input_tokens?: number | null; ephemeral_1h_input_tokens?: number | null } | null;
};

/**
 * One request's tokens, cache writes split by lifetime. When the API leaves out the split, the
 * lifetime the hub's own markers use (5 minutes, `ownCache`) or the gateway's (1 hour) is assumed.
 */
export function requestTokens(used: ApiUsage, ownCache: boolean): RequestTokens & { ttlAssumed?: true } {
  const written = used.cache_creation_input_tokens ?? 0;
  const split = used.cache_creation;
  const reported = split && (split.ephemeral_5m_input_tokens != null || split.ephemeral_1h_input_tokens != null);
  const w5 = reported ? (split!.ephemeral_5m_input_tokens ?? 0) : ownCache ? written : 0;
  const w1 = reported ? (split!.ephemeral_1h_input_tokens ?? 0) : ownCache ? 0 : written;
  return {
    input: used.input_tokens ?? 0,
    output: used.output_tokens ?? 0,
    cacheRead: used.cache_read_input_tokens ?? 0,
    cacheWrite5m: w5,
    cacheWrite1h: w1,
    ...(written > 0 && !reported ? { ttlAssumed: true as const } : {}),
  };
}

/** Tool rounds one reply may take before the hub stops answering tool calls. */
export const MAX_TOOL_ROUNDS = 3;

export type ThinkingPlan =
  | { mode: "off" }
  | { mode: "light" }
  | { mode: "full" };

/**
 * Casual chat skips thinking: measured on Haiku 5.5 it cut time to first words
 * from 2.7s to 0.9s with no loss of character. Companions think a little when
 * the owner sends real work, and fully when the task analyzer reads a real job.
 */
export function planThinking(args: { full?: boolean; latestUserText: string; light?: boolean }): ThinkingPlan {
  if (args.full) return { mode: "full" };
  // The task analyzer asks for a little thought on personal moments (see task-analyzer.ts).
  if (args.light) return { mode: "light" };
  const text = args.latestUserText;
  const looksLikeWork =
    text.length > 400 || text.includes("```") || text.split("\n").length > 6;
  return looksLikeWork ? { mode: "light" } : { mode: "off" };
}

/**
 * Request fields that turn thinking off on `model`. Only some models take
 * `disabled`: Claude Sonnet 5.5 rejects it (400) and takes `between_tools`;
 * Opus 5.5, Fable and Mythos can't turn thinking off at all, and anything
 * unknown is treated the same way: thinking stays adaptive at low effort.
 */
export function thinkingOff(model: string): Record<string, unknown> {
  if (/sonnet-5-5/.test(model)) return { thinking: { type: "between_tools" } };
  if (/haiku|sonnet-4|sonnet-5(?!-\d)|opus-4/.test(model)) return { thinking: { type: "disabled" } };
  return { output_config: { effort: "low" } };
}

/**
 * Models whose words between tool calls can come back as progress-update
 * thinking blocks (empty under the default display) instead of text.
 */
export function hidesWordsBetweenTools(model: string): boolean {
  return /sonnet-5-5|opus-5-5|fable|mythos/.test(model);
}

/** Request fields for a plan. Passed through because SDK 0.71 predates them. */
export function thinkingFields(plan: ThinkingPlan, model: string): Record<string, unknown> {
  if (plan.mode === "off") return thinkingOff(model);
  if (plan.mode === "light") return { output_config: { effort: "low" } };
  return {};
}

/**
 * The hub's note for one quiet follow-up after the reply ends. `requireTool`: the follow-up must
 * make a call (sent as tool_choice "any" where the model allows it, i.e. with thinking off). On
 * 4 Dec Haiku answered "Moving TextEdit to the left half now." twice, with no call, even after the note.
 */
export type EndTurnNote = string | { note: string; requireTool: true };

/** Whether a request with these thinking fields may force a tool call (tool_choice any/tool needs thinking off). */
export function canForceTool(fields: Record<string, unknown>): boolean {
  return (fields.thinking as { type?: string } | undefined)?.type === "disabled";
}

export type StreamHandlers = {
  onText: (delta: string) => void;
  onDone: (result: {
    text: string;
    emotion: string;
    model: string;
    sentences: SpokenSentence[];
    latencyMs: number;
    ttftMs: number | null;
    inputTokens: number | null;
    outputTokens: number | null;
    cacheReadTokens: number | null;
    cacheWriteTokens: number | null;
    /** Each request's tokens (tool rounds and follow-ups are requests of their own). */
    requests?: Array<RequestTokens & { ttlAssumed?: true }>;
    thinking: ThinkingPlan["mode"];
    /** Requests this reply took: 1 plus one per tool round and follow-up. */
    rounds?: number;
    /** Tool calls the model made. */
    toolCalls?: number;
    /** The hub asked for one more pass after the model ended (the consistency check). */
    followUp?: boolean;
    /** Which request the first words came in (2 means she called a tool before saying anything). */
    firstTextRound?: number | null;
    /** Why the last spoken request ended; "max_tokens" means her words were cut off at the cap. */
    stopReason?: string | null;
  }) => void;
  onError: (error: Error, timing?: { latencyMs: number; ttftMs: number | null; requests?: Array<RequestTokens & { ttlAssumed?: true }> }) => void;
};

/**
 * A picture for one reply (capture.ts): JPEG as base64, the line that says what it is, and for a screen
 * the text and colours the Mac read from it (`readout`, labelled as outside data too).
 */
export type LookAttachment = { mediaType: "image/jpeg"; data: string; label: string; readout?: string };

/** The closing user turn with a picture in it: its label, the picture, what was read from it, then the hub lines. Null without one. */
export function lookBlocks(image: LookAttachment | undefined, trailingContext: string | undefined) {
  if (!image) return null;
  return [
    { type: "text" as const, text: image.label },
    { type: "image" as const, source: { type: "base64" as const, media_type: image.mediaType, data: image.data } },
    ...(image.readout ? [{ type: "text" as const, text: image.readout }] : []),
    ...(trailingContext ? [{ type: "text" as const, text: trailingContext }] : []),
  ];
}

/** The same messages with a cache breakpoint on the last one. */
export function withCacheBreakpoint<M extends { role: "user" | "assistant"; content: string }>(messages: M[], ttl?: "1h") {
  const cache_control = ttl ? { type: "ephemeral" as const, ttl } : { type: "ephemeral" as const };
  return messages.map((message, index) =>
    index === messages.length - 1
      ? { role: message.role, content: [{ type: "text" as const, text: message.content, cache_control }] }
      : { role: message.role, content: message.content },
  );
}

/** The API refused the request's cache markers (more than four, or lifetimes out of order). */
export function refusesCacheMarks(error: unknown): boolean {
  const status = (error as { status?: number } | null)?.status;
  const message = error instanceof Error ? error.message : String(error);
  return status === 400 && /cache_control|breakpoint/i.test(message);
}

/** Gateways in front of the API may add their own cache markers; only mark direct calls. */
export function marksOwnCache(baseUrl: string): boolean {
  try {
    return new URL(baseUrl).host === "api.anthropic.com";
  } catch {
    return false;
  }
}

function clientFor(cfg: Config) {
  return new Anthropic({
    apiKey: cfg.anthropicApiKey || "missing-key",
    baseURL: cfg.anthropicBaseUrl,
  });
}

export type TranslateResult = {
  text: string;
  model: string;
  /** Who answered, for the usage log; missing means Anthropic. */
  provider?: string;
  latencyMs: number;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  /** The request's tokens with cache writes split by lifetime, for pricing (Anthropic only). */
  request?: RequestTokens;
  /** "max_tokens" means the English was cut off. */
  stopReason?: string | null;
};
export type Translate = (args: {
  system: string;
  text: string;
  maxTokens: number;
  /** Defaults to the gloss model. */
  model?: string;
  /** Aborts the request (a timeout). */
  signal?: AbortSignal;
}) => Promise<TranslateResult>;

/**
 * One short, non-streamed call on the gloss model (Haiku), same key and
 * gateway as the companions. Thinking off: a line of translation doesn't
 * need it and it would only add latency.
 */
export function createTranslator(cfg: Config): Translate {
  const client = clientFor(cfg);
  return async ({ system, text, maxTokens, model: wanted, signal }) => {
    if (!cfg.anthropicApiKey) throw new Error("ANTHROPIC_API_KEY is not set");
    const model = wanted ?? cfg.modelGloss;
    const started = performance.now();
    const response = await client.messages.create(
      {
        model,
        max_tokens: maxTokens,
        system,
        messages: [{ role: "user", content: text }],
        ...thinkingOff(model),
      } as Parameters<typeof client.messages.create>[0] & { stream?: false },
      signal ? { signal } : undefined,
    );
    const message = response as Anthropic.Message;
    if (message.stop_reason === "refusal") throw new Error("The model declined to translate this line");
    const usage = message.usage as ApiUsage;
    return {
      text: message.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("").trim(),
      model: message.model || model,
      latencyMs: Math.round(performance.now() - started),
      inputTokens: usage?.input_tokens ?? null,
      outputTokens: usage?.output_tokens ?? null,
      cacheReadTokens: usage?.cache_read_input_tokens ?? null,
      cacheWriteTokens: usage?.cache_creation_input_tokens ?? null,
      ...(usage ? { request: requestTokens(usage, marksOwnCache(cfg.anthropicBaseUrl)) } : {}),
      stopReason: message.stop_reason ?? null,
    };
  };
}

/** The part of the SDK client a reply uses; tests pass a scripted one. */
export type ReplyClient = Pick<Anthropic, "messages" | "models">;

export function createAnthropic(cfg: Config, client: ReplyClient = clientFor(cfg)) {
  const ownCache = marksOwnCache(cfg.anthropicBaseUrl);
  // Through the gateway, its own marker sits on the last message: the per-turn hub lines, new every turn,
  // so the conversation before them was written to the cache again on every turn (~6k tokens a turn,
  // 13 Dec). One more 1h marker on the last stable message lets the next turn read it instead.
  // The gateway uses 1h too, so the lifetimes never mix. NEF_GATEWAY_HISTORY_MARK=0 turns it off.
  // Checked live 13 Dec (plain turns and tool rounds): within the API's four breakpoints with the gateway's own.
  // Should the API ever refuse it (too many breakpoints), it's dropped for the rest of this run.
  let gatewayHistoryMark = process.env.NEF_GATEWAY_HISTORY_MARK !== "0";

  return {
    async health(): Promise<{ ok: boolean; detail: string }> {
      if (!cfg.anthropicApiKey) {
        return { ok: false, detail: "ANTHROPIC_API_KEY is not set" };
      }
      try {
        await client.models.list({ limit: 1 });
        return { ok: true, detail: "reachable" };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { ok: false, detail: message };
      }
    },

    async streamReply(args: {
      system: string;
      history: Message[];
      /** Full thinking on the one model: the task analyzer read real work (task-analyzer.ts). */
      fullThinking?: boolean;
      /** Think a little even on casual chat (a personal moment on the fast model). */
      lightThinking?: boolean;
      speaker?: TurnSpeaker;
      /**
       * Hub lines sent after the conversation ([context], [memory], [note …]).
       * Not stored. Also closes the turn on the user side after a summon.
       */
      trailingContext?: string;
      /**
       * Tools the model may call. Keep the list the same on every request
       * (same tools, same order): tools render before the system prompt, so a
       * change moves the whole prompt cache.
       */
      tools?: readonly ToolDefinition[];
      /**
       * Runs the model's tool calls. The results go back and the model carries
       * on speaking, unless `stop` says the reply is already complete (nothing
       * she could add would change what the owner knows).
       */
      onToolCalls?: (calls: ToolCall[], info: { hiddenWords: boolean }) => ToolRound | Promise<ToolRound>;
      /**
       * The model ended its reply. Return a hub note to give it one quiet
       * follow-up (asked at most once per reply): its tool calls are applied,
       * its words go to `onQuietText` instead of the owner, and the reply ends there.
       */
      onEndTurn?: (text: string) => EndTurnNote | null;
      /**
       * The first round must be a tool call, before any words (tool_choice any, where the model
       * allows it: thinking off). For a plain ask she can only answer by doing: on 4 Dec "can you try
       * opening Discord" got "I can't open other apps" spoken before any follow-up could catch it.
       */
      forceToolFirst?: boolean;
      /** What a quiet round after a save wrote (never shown or spoken); the caller keeps only a summon/hand_back line. */
      onQuietText?: (text: string) => void;
      /**
       * One picture the owner asked her to look at (capture.ts), sent with its label on the user side after
       * the conversation, beside the hub lines: never stored, never in the cached prefix, never replayed.
       */
      image?: LookAttachment;
      /** Calls the request off (the owner hung up on a turn that carries a picture). */
      signal?: AbortSignal;
      /**
       * The output cap for each request with thinking off (reply-shape.ts `replyTokenCap`): a backstop with
       * headroom, sized to the turn. Thinking turns keep their own caps; unset, 4096.
       */
      maxTokens?: number;
      handlers: StreamHandlers;
    }): Promise<void> {
      if (!cfg.anthropicApiKey) {
        args.handlers.onError(new Error("ANTHROPIC_API_KEY is not set"));
        return;
      }

      // One model for every reply, so every reply reads the same prompt cache.
      const model = cfg.modelFast;
      const latestUser = [...args.history].reverse().find((m) => m.role === "user");
      const plan = planThinking({
        full: args.fullThinking,
        light: args.lightThinking,
        latestUserText: latestUser?.content ?? "",
      });
      const zone = localTimeZone();
      const built = buildModelMessages(args.history, new Date(), zone, args.speaker);
      // The API needs the turn to end on the user side; a summon leaves the
      // previous companion's reply last, so the hub's note closes the turn.
      // On direct calls the cache breakpoint sits on the last stable message
      // (the conversation so far), never on the per-turn hub lines after it,
      // so the next turn reads this one's cache. A gateway adds its own markers.
      const stable = ownCache ? withCacheBreakpoint(built) : gatewayHistoryMark ? withCacheBreakpoint(built, "1h") : built;
      const closing = lookBlocks(args.image, args.trailingContext);
      const messages: unknown[] = closing
        ? [...stable, { role: "user" as const, content: closing }]
        : args.trailingContext
          ? [...stable, { role: "user" as const, content: args.trailingContext }]
          : [...stable];

      let raw = "";
      let ttftMs: number | null = null;
      const started = performance.now();
      const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, seen: false };
      /** Every request this reply made, each priced on its own (pricing.ts): what Anthropic bills. */
      const requests: Array<RequestTokens & { ttlAssumed?: true }> = [];
      let rounds = 0;
      let toolRounds = 0;
      let toolCalls = 0;
      let followUp = false;
      /**
       * "handoff": the round after a landed save, kept only for a summon line
       * she may still owe; its tool calls are never applied. "tools": the
       * consistency check's follow-up, kept only for its tool calls.
       */
      let quiet: null | "handoff" | "tools" = null;
      let firstTextRound: number | null = null;
      /** How the last request she spoke in ended. */
      let stopReason: string | null = null;
      // A smaller cap only where nothing thinks: thinking tokens count against it too.
      let cap = plan.mode === "full" ? 16000 : args.maxTokens && canForceTool(thinkingFields(plan, model)) ? args.maxTokens : 4096;
      /**
       * A request cut at a small cap in the middle of a tool call (a long draft for the clipboard or a note)
       * is asked once more at 4096, never dropped. The words she already said in it aren't said again:
       * the retry's text is passed on only where it carries on past them (`redoSaid`).
       */
      let capRetried = false;
      let redoSaid: string | null = null;
      /** The quiet follow-up must make a call (`EndTurnNote.requireTool`). */
      let forceTool = false;
      /** The request in flight: if it dies mid-stream, what it read in was billed all the same. */
      const inFlight: { stream: { currentMessage?: { usage?: unknown } } | null } = { stream: null };
      try {
        for (;;) {
          rounds += 1;
          /** A quiet round (after a settled save, or the consistency check's follow-up) is never shown or spoken. */
          const silent = quiet;
          let quietText = "";
          /** What this request said out loud, and (on a cap retry) what the retry has written so far. */
          let roundSaid = "";
          let redoText = "";
          const redo: string | null = redoSaid;
          redoSaid = null;
          // Cache the per-agent system prompt and the conversation so far. Both
          // stay byte-stable between turns; the tool list never changes.
          const stream = client.messages.stream({
            model,
            max_tokens: cap,
            system: ownCache
              ? [{ type: "text", text: args.system, cache_control: { type: "ephemeral" } }]
              : args.system,
            ...(args.tools?.length ? { tools: args.tools } : {}),
            messages,
            ...thinkingFields(plan, model),
            ...((forceTool && silent === "tools") || (args.forceToolFirst && rounds === 1 && !silent)
              ? canForceTool(thinkingFields(plan, model))
                ? { tool_choice: { type: "any" } }
                : {}
              : {}),
          } as Parameters<typeof client.messages.stream>[0], args.signal ? { signal: args.signal } : undefined);

          inFlight.stream = stream;
          stream.on("text", (delta) => {
            if (!delta) return;
            if (silent) {
              quietText += delta;
              return;
            }
            if (redo != null) {
              const before = redoText;
              redoText += delta;
              // Still inside what she already said, or gone another way: nothing new to pass on.
              if (redoText.length <= redo.length || !redoText.startsWith(redo)) return;
              delta = before.length >= redo.length ? delta : redoText.slice(redo.length);
            }
            roundSaid += delta;
            if (ttftMs == null) {
              ttftMs = Math.round(performance.now() - started);
              firstTextRound = rounds;
            }
            raw += delta;
            args.handlers.onText(delta);
          });

          const final = await stream.finalMessage();
          inFlight.stream = null;
          const used = final.usage as ApiUsage | undefined;
          if (used) {
            requests.push(requestTokens(used, ownCache));
            usage.seen = true;
            usage.input += used.input_tokens ?? 0;
            usage.output += used.output_tokens ?? 0;
            usage.cacheRead += used.cache_read_input_tokens ?? 0;
            usage.cacheWrite += used.cache_creation_input_tokens ?? 0;
          }
          if (silent === "handoff" && quietText) args.onQuietText?.(quietText);
          if (!silent) stopReason = final.stop_reason ?? null;
          const calls: ToolCall[] = final.content.flatMap((block) =>
            block.type === "tool_use" ? [{ id: block.id, name: block.name, input: block.input }] : [],
          );
          if (!silent && final.stop_reason === "max_tokens" && calls.length && !capRetried && cap < 4096) {
            capRetried = true;
            cap = 4096;
            redoSaid = (redo ?? "") + roundSaid;
            continue;
          }
          /**
           * The round ends here for the owner: close the last line now, so the
           * gate and the speech reader let go of her last sentence instead of
           * holding it through another request. Later words start a new line,
           * so they don't glue onto these (or hide a mood line).
           */
          const closeLine = () => {
            if (raw && !raw.endsWith("\n")) {
              raw += "\n";
              args.handlers.onText("\n");
            }
          };
          // A cut-off or refused turn may hold a half-written call: never run it.
          // The handoff round only gets to write a summon line: its calls are never applied.
          if (silent === "handoff") break;
          // A cut-off or refused turn may hold a half-written call: never run it. Any other ending with calls in it
          // runs them: on 4 Dec two open_view calls came back on a turn the hub didn't treat as a tool turn, the
          // follow-up pass sent them back unanswered, and the API refused the request (400, "tool_use ids were
          // found without tool_result blocks"). Same rule as the OpenAI-compatible path.
          const complete = final.stop_reason !== "max_tokens" && final.stop_reason !== "refusal";
          if (complete && calls.length && args.onToolCalls && toolRounds < MAX_TOOL_ROUNDS) {
            toolRounds += 1;
            toolCalls += calls.length;
            closeLine();
            // Sonnet 5.5 and Opus 5.5 return a longer note before a tool call as a
            // thinking block (empty under the default display): words she meant to say were lost.
            const lastText = final.content.findLastIndex((block) => block.type === "text");
            const hiddenWords =
              hidesWordsBetweenTools(model) && final.content.some((block, index) => block.type === "thinking" && lastText >= 0 && index > lastText);
            const round = await args.onToolCalls(calls, { hiddenWords });
            // The calls are applied. Nothing of this exchange is stored, so a
            // finished reply can end here without the model's last word.
            if (round.next === "stop" || (silent && round.next !== "answer")) break;
            if (round.next === "quiet") quiet = "handoff";
            // A lookup made in the quiet follow-up: her answer to it is shown.
            if (round.next === "answer") quiet = null;
            // The whole assistant turn goes back unchanged (thinking blocks included), then every result in one message.
            messages.push({ role: "assistant", content: final.content });
            messages.push({
              role: "user",
              content: calls.map((call, index) => ({
                type: "tool_result",
                tool_use_id: call.id,
                content: round.results[index]?.content ?? "not applied.",
                ...(round.results[index]?.is_error ? { is_error: true } : {}),
              })),
            });
            continue;
          }
          if (calls.length) {
            // Out of rounds (or cut off): the calls go unanswered, so nothing was applied.
            toolCalls += calls.length;
          }
          // Never after unanswered calls: the turn sent back would hold tool_use blocks with no results.
          if (!followUp && args.onEndTurn && complete && !calls.length && final.content.length) {
            const asked = args.onEndTurn(raw);
            const note = typeof asked === "string" ? asked : asked?.note;
            if (note) {
              forceTool = typeof asked === "object" && asked != null && asked.requireTool;
              followUp = true;
              quiet = "tools";
              closeLine();
              messages.push({ role: "assistant", content: final.content });
              messages.push({ role: "user", content: note });
              continue;
            }
          }
          break;
        }
        const latencyMs = Math.round(performance.now() - started);
        const parsed = parseReply(raw);
        args.handlers.onDone({
          text: parsed.text,
          emotion: parsed.emotion,
          model,
          sentences: parsed.sentences,
          latencyMs,
          ttftMs,
          inputTokens: usage.seen ? usage.input : null,
          outputTokens: usage.seen ? usage.output : null,
          cacheReadTokens: usage.seen ? usage.cacheRead : null,
          cacheWriteTokens: usage.seen ? usage.cacheWrite : null,
          requests,
          thinking: plan.mode,
          rounds,
          toolCalls,
          followUp,
          firstTextRound,
          stopReason,
        });
      } catch (error) {
        if (gatewayHistoryMark && !ownCache && refusesCacheMarks(error)) {
          gatewayHistoryMark = false;
          console.warn("[anthropic] the gateway refused the conversation cache marker: sending without it from now on");
        }
        // Cut off mid-stream: the request's input and the words so far were still billed.
        const partial = inFlight.stream?.currentMessage?.usage as ApiUsage | undefined;
        if (partial) requests.push(requestTokens(partial, ownCache));
        args.handlers.onError(
          error instanceof Error ? error : new Error(String(error)),
          {
            latencyMs: Math.round(performance.now() - started),
            ttftMs,
            // Requests that finished before the failure were billed all the same.
            requests,
          },
        );
      }
    },
  };
}
