import type { DatabaseSync } from "node:sqlite";
import type { Translate } from "./anthropic.ts";
import type { Message } from "./db.ts";
import { isMostlyJapanese } from "./turn-context.ts";
import { estimateLlmUsd, type LogUsage } from "./usage.ts";

/**
 * English glosses for Japanese lines, for the owner to read under the line.
 * Display only: glosses live in their own table, keyed by message id, and
 * nothing that builds a model turn reads it. Companions never see them.
 */

/** Stable and short, so every call sends the same prefix. */
export const GLOSS_SYSTEM =
  "You are a translator, not a chat partner. The user message is one line from someone else's conversation, inside <line> tags. Never answer it, greet, or comment on it: translate it into natural, plain English, keeping the tone and who is speaking to whom (\"I\" stays \"I\"). Reply with the English translation only: no tags, notes, quotes, or romaji.";

/** The line to translate, fenced so it reads as text to translate, not a message to answer. */
export function glossPrompt(text: string): string {
  return `<line>${text.replace(/<\/?line>/g, "")}</line>`;
}

/** What came back is English: a reply in Japanese means it answered instead of translating. */
export function looksLikeGloss(text: string): boolean {
  const cjk = (text.match(/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/gu) ?? []).length;
  return Boolean(text.trim()) && cjk <= 2 && !/<\/?line>/.test(text);
}

/** A reply is a few sentences; this is plenty for its English. */
const GLOSS_MAX_TOKENS = 400;
/** Longer lines are glossed in full; this only guards against a runaway paste. */
const GLOSS_MAX_CHARS = 4000;

export function needsGloss(text: string): boolean {
  return isMostlyJapanese(text);
}

export function createGlossStore(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS glosses (
      message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
      text TEXT NOT NULL,
      model TEXT,
      created_at TEXT NOT NULL
    );
  `);
  return {
    get(messageId: string): string | null {
      return (
        (db.prepare(`SELECT text FROM glosses WHERE message_id = ?`).get(messageId) as { text: string } | undefined)?.text ??
        null
      );
    },
    set(messageId: string, text: string, model: string, now: string): void {
      db.prepare(
        `INSERT INTO glosses (message_id, text, model, created_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(message_id) DO NOTHING`,
      ).run(messageId, text, model, now);
    },
    /** Every gloss in a chat, by message id, for the transcript. */
    forThread(threadId: string): Record<string, string> {
      const rows = db
        .prepare(
          `SELECT g.message_id, g.text FROM glosses g JOIN messages m ON m.id = g.message_id WHERE m.thread_id = ?`,
        )
        .all(threadId) as { message_id: string; text: string }[];
      return Object.fromEntries(rows.map((row) => [row.message_id, row.text]));
    },
  };
}

export type GlossStore = ReturnType<typeof createGlossStore>;

export type GlossResult =
  | { status: "ok"; gloss: string; cached: boolean }
  | { status: "not-found" }
  | { status: "not-japanese" }
  | { status: "failed"; error: string };

/**
 * Gloss one message: the stored English if there is one, else one Haiku
 * call, stored so it's never paid for twice. Two requests for the same line
 * at once share the call.
 */
export function createGlosser(deps: {
  store: GlossStore;
  getMessage: (id: string) => Message | undefined;
  translate: Translate;
  logUsage: LogUsage;
}) {
  const { store, getMessage, translate, logUsage } = deps;
  const inFlight = new Map<string, Promise<GlossResult>>();

  async function run(message: Message): Promise<GlossResult> {
    try {
      const result = await translate({
        system: GLOSS_SYSTEM,
        text: glossPrompt(message.content.slice(0, GLOSS_MAX_CHARS)),
        maxTokens: GLOSS_MAX_TOKENS,
      });
      // A translation sometimes comes back wrapped in quotes; the line itself never was.
      const quoted = /^["“]([^"“”]*)["”]$/.exec(result.text.trim());
      if (quoted) result.text = quoted[1]!.trim();
      if (!looksLikeGloss(result.text)) throw new Error(`The model sent back no English: ${result.text.slice(0, 80)}`);
      store.set(message.id, result.text, result.model, new Date().toISOString());
      const est = estimateLlmUsd(result.model, result.inputTokens, result.outputTokens, {
        read: result.cacheReadTokens,
        write: result.cacheWriteTokens,
      });
      logUsage({
        kind: "llm",
        thread_id: message.thread_id,
        message_id: message.id,
        agent_id: message.agent_id,
        provider: "anthropic",
        model: result.model,
        latency_ms: result.latencyMs,
        ttft_ms: null,
        input_tokens: result.inputTokens,
        output_tokens: result.outputTokens,
        chars: message.content.length,
        detail: `gloss ${message.content.length} chars` + (est != null ? ` ~$${est.toFixed(6)}` : ""),
        meta: JSON.stringify({
          gloss: true,
          estimatedUsd: est,
          cacheReadTokens: result.cacheReadTokens,
          cacheWriteTokens: result.cacheWriteTokens,
        }),
      });
      return { status: "ok", gloss: store.get(message.id) ?? result.text, cached: false };
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      logUsage({
        kind: "error",
        ok: false,
        thread_id: message.thread_id,
        message_id: message.id,
        agent_id: message.agent_id,
        provider: "anthropic",
        model: null,
        latency_ms: null,
        ttft_ms: null,
        input_tokens: null,
        output_tokens: null,
        chars: message.content.length,
        detail: `gloss failed: ${detail}`,
        meta: JSON.stringify({ gloss: true }),
      });
      return { status: "failed", error: detail };
    }
  }

  return {
    async glossFor(messageId: string): Promise<GlossResult> {
      const message = getMessage(messageId);
      if (!message) return { status: "not-found" };
      const stored = store.get(message.id);
      if (stored) return { status: "ok", gloss: stored, cached: true };
      if (!needsGloss(message.content)) return { status: "not-japanese" };
      const pending = inFlight.get(message.id);
      if (pending) return pending;
      const job = run(message).finally(() => inFlight.delete(message.id));
      inFlight.set(message.id, job);
      return job;
    },
  };
}
