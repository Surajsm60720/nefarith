import type { SpeechResult } from "./voice.ts";
import { getSpeechError } from "./voice.ts";

export type SpeechStatus = "idle" | "pending" | "ready" | "error";

type SpeakFn = (text: string) => Promise<SpeechResult>;

type CacheEntry =
  | { status: "pending"; promise: Promise<SpeechResult>; startedAt: number }
  | { status: "ready"; result: SpeechResult }
  | { status: "error"; message: string };

export type CachedSpeech = SpeechResult & {
  cache: "hit" | "wait" | "miss";
};

export function createSpeechCache() {
  const entries = new Map<string, CacheEntry>();

  function status(messageId: string): {
    status: SpeechStatus;
    wallMs?: number;
    error?: string;
  } {
    const entry = entries.get(messageId);
    if (!entry) return { status: "idle" };
    if (entry.status === "pending") return { status: "pending" };
    if (entry.status === "ready") {
      return { status: "ready", wallMs: entry.result.wallMs };
    }
    return { status: "error", error: entry.message };
  }

  function prepare(messageId: string, text: string, speak: SpeakFn): void {
    const existing = entries.get(messageId);
    if (existing && (existing.status === "pending" || existing.status === "ready")) {
      return;
    }
    const startedAt = Date.now();
    // A render that finishes after its entry was forgotten (the chat was deleted) is dropped.
    const stillWanted = () => {
      const current = entries.get(messageId);
      return current?.status === "pending" && current.promise === promise;
    };
    const promise: Promise<SpeechResult> = Promise.resolve()
      .then(() => speak(text))
      .then((result) => {
        if (stillWanted()) entries.set(messageId, { status: "ready", result });
        return result;
      })
      .catch((error: unknown) => {
        const mapped = getSpeechError(error);
        if (stillWanted()) entries.set(messageId, { status: "error", message: mapped.message });
        throw error;
      });
    // Page load prepares in the background. Swallow that observer so a missing
    // key rejects the promise without taking down the process. Callers that
    // await getOrSpeak still see the rejection.
    promise.catch(() => {});
    entries.set(messageId, { status: "pending", promise, startedAt });
  }

  async function getOrSpeak(
    messageId: string,
    text: string,
    speak: SpeakFn,
  ): Promise<CachedSpeech> {
    const existing = entries.get(messageId);
    if (existing?.status === "ready") {
      return { ...existing.result, cache: "hit" };
    }
    if (existing?.status === "pending") {
      const result = await existing.promise;
      return { ...result, cache: "wait" };
    }

    prepare(messageId, text, speak);
    const entry = entries.get(messageId);
    if (entry?.status === "ready") {
      return { ...entry.result, cache: "miss" };
    }
    if (entry?.status === "error") {
      throw Object.assign(new Error(entry.message), {
        speech: { status: 502, message: entry.message },
      });
    }
    if (entry?.status === "pending") {
      const result = await entry.promise;
      return { ...result, cache: "miss" };
    }
    throw Object.assign(new Error("Speech cache failed to start"), {
      speech: { status: 500, message: "Speech cache failed to start" },
    });
  }

  /**
   * Drop the audio of these messages. Keys start with the message id
   * (`<id>:<voice>:…`, see speechCacheKey), so every voice's copy goes.
   * Returns how many entries were dropped.
   */
  function forget(messageIds: Iterable<string>): number {
    const ids = new Set(messageIds);
    if (!ids.size) return 0;
    let dropped = 0;
    for (const key of [...entries.keys()]) {
      if (ids.has(key.split(":", 1)[0]!)) {
        entries.delete(key);
        dropped += 1;
      }
    }
    return dropped;
  }

  return { status, prepare, getOrSpeak, forget };
}
