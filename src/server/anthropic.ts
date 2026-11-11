import Anthropic from "@anthropic-ai/sdk";
import type { Config } from "./config.ts";
import type { Message } from "./db.ts";
import { parseReply } from "./emotion.ts";

export type StreamHandlers = {
  onText: (delta: string) => void;
  onDone: (result: { text: string; emotion: string; model: string }) => void;
  onError: (error: Error) => void;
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
      handlers: StreamHandlers;
    }): Promise<void> {
      if (!cfg.anthropicApiKey) {
        args.handlers.onError(new Error("ANTHROPIC_API_KEY is not set"));
        return;
      }

      const model = args.longSession ? cfg.modelDeep : cfg.modelFast;
      const messages = args.history.map((m) => ({
        role: m.role as "user" | "assistant",
        content: m.content,
      }));

      let raw = "";
      try {
        const stream = client.messages.stream({
          model,
          max_tokens: 2048,
          system: args.system,
          messages,
        });

        stream.on("text", (delta) => {
          raw += delta;
          args.handlers.onText(delta);
        });

        await stream.finalMessage();
        const parsed = parseReply(raw);
        args.handlers.onDone({
          text: parsed.text,
          emotion: parsed.emotion,
          model,
        });
      } catch (error) {
        args.handlers.onError(
          error instanceof Error ? error : new Error(String(error)),
        );
      }
    },
  };
}
