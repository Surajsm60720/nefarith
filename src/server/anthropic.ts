import Anthropic from "@anthropic-ai/sdk";
import type { Config } from "./config.ts";
import type { Message } from "./db.ts";
import { parseReply } from "./emotion.ts";
import type { SpokenSentence } from "./sentences.ts";
import { buildModelMessages, type TurnSpeaker } from "./turn.ts";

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
  }) => void;
  onError: (error: Error, timing?: { latencyMs: number; ttftMs: number | null }) => void;
};

export function createAnthropic(cfg: Config) {
  const client = new Anthropic({ apiKey: cfg.anthropicApiKey || "missing-key" });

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
      longSession: boolean;
      speaker?: TurnSpeaker;
      handlers: StreamHandlers;
    }): Promise<void> {
      if (!cfg.anthropicApiKey) {
        args.handlers.onError(new Error("ANTHROPIC_API_KEY is not set"));
        return;
      }

      const model = args.longSession ? cfg.modelDeep : cfg.modelFast;
      const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
      const messages = buildModelMessages(args.history, new Date(), zone, args.speaker);

      let raw = "";
      let ttftMs: number | null = null;
      const started = performance.now();
      try {
        const stream = client.messages.stream({
          model,
          max_tokens: 2048,
          system: args.system,
          messages,
        });

        stream.on("text", (delta) => {
          if (ttftMs == null) ttftMs = Math.round(performance.now() - started);
          raw += delta;
          args.handlers.onText(delta);
        });

        const final = await stream.finalMessage();
        const latencyMs = Math.round(performance.now() - started);
        const parsed = parseReply(raw);
        const usage = final.usage as { input_tokens?: number; output_tokens?: number } | undefined;
        args.handlers.onDone({
          text: parsed.text,
          emotion: parsed.emotion,
          model,
          sentences: parsed.sentences,
          latencyMs,
          ttftMs,
          inputTokens: usage?.input_tokens ?? null,
          outputTokens: usage?.output_tokens ?? null,
        });
      } catch (error) {
        args.handlers.onError(
          error instanceof Error ? error : new Error(String(error)),
          {
            latencyMs: Math.round(performance.now() - started),
            ttftMs,
          },
        );
      }
    },
  };
}
