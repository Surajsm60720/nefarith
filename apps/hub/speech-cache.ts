import type { SpeechResult } from "./voice.ts";
import { getSpeechError, SPEECH_STOPPED } from "./voice.ts";

/** A render stopped on purpose (a background one giving way): nothing went wrong with the clip. */
const wasStopped = (error: unknown) => getSpeechError(error).status === SPEECH_STOPPED.status || (error instanceof Error && error.name === "AbortError");
import type { SpeechDisk } from "./speech-disk.ts";

export type SpeechStatus = "idle" | "pending" | "ready" | "error";

type SpeakFn = (text: string) => Promise<SpeechResult>;

type CacheEntry =
  | { status: "pending"; promise: Promise<SpeechResult>; startedAt: number }
  | { status: "ready"; result: SpeechResult }
  | { status: "error"; message: string };

export type CachedSpeech = SpeechResult & {
  cache: "hit" | "wait" | "miss";
};

/**
 * `disk` + `persist`: keys that `persist` accepts (the touch lines) are kept on
 * disk (speech-disk.ts) instead of in memory, so they survive a restart.
 */
export function createSpeechCache(options: { disk?: SpeechDisk; persist?: (key: string) => boolean } = {}) {
  const entries = new Map<string, CacheEntry>();
  const disk = options.disk;
  const persisted = (key: string) => !!disk && (options.persist?.(key) ?? false);

  function status(messageId: string): {
    status: SpeechStatus;
    wallMs?: number;
    error?: string;
  } {
    const entry = entries.get(messageId);
    if (!entry) return persisted(messageId) && disk!.has(messageId) ? { status: "ready" } : { status: "idle" };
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
    if (!existing && persisted(messageId) && disk!.has(messageId)) return;
    const startedAt = Date.now();
    // A render that finishes after its entry was forgotten (the chat was deleted) is dropped.
    const stillWanted = () => {
      const current = entries.get(messageId);
      return current?.status === "pending" && current.promise === promise;
    };
    const promise: Promise<SpeechResult> = Promise.resolve()
      .then(() => speak(text))
      .then((result) => {
        if (!stillWanted()) return result;
        // A clip saved to disk is served from there; memory holds only what couldn't be saved.
        if (persisted(messageId) && disk!.put(messageId, result)) entries.delete(messageId);
        else entries.set(messageId, { status: "ready", result });
        return result;
      })
      .catch((error: unknown) => {
        const mapped = getSpeechError(error);
        // Stopped, it's simply not made yet: the next ask renders it, and no error is kept for it.
        if (stillWanted()) {
          if (wasStopped(error)) entries.delete(messageId);
          else entries.set(messageId, { status: "error", message: mapped.message });
        }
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
      try {
        const result = await existing.promise;
        return { ...result, cache: "wait" };
      } catch (error) {
        // The render it waited on was a background one that gave way: this ask renders it itself.
        if (!wasStopped(error)) throw error;
        return getOrSpeak(messageId, text, speak);
      }
    }
    if (!existing && persisted(messageId)) {
      const saved = disk!.get(messageId);
      if (saved) return { ...saved, cache: "hit" };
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
   * (`<id>:<lang>:…`, see speechCacheKey), so every copy goes.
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

  return { status, prepare, getOrSpeak, forget, disk };
}
