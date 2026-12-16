import type { SpeechResult } from "./voice.ts";
import { getSpeechError, SPEECH_STOPPED } from "./voice.ts";

/** A render stopped on purpose (a background one giving way): nothing went wrong with the clip. */
const wasStopped = (error: unknown) => getSpeechError(error).status === SPEECH_STOPPED.status || (error instanceof Error && error.name === "AbortError");
import type { SpeechDisk } from "./speech-disk.ts";

type SpeechStatus = "idle" | "pending" | "ready" | "error";

type SpeakFn = (text: string) => Promise<SpeechResult>;

type CacheEntry =
  | { status: "pending"; promise: Promise<SpeechResult>; startedAt: number }
  | { status: "ready"; result: SpeechResult }
  | { status: "error"; message: string };

type CachedSpeech = SpeechResult & {
  cache: "hit" | "wait" | "miss";
};

/**
 * `disk` + `persist`: keys that `persist` accepts (the touch lines) are kept on
 * disk (speech-disk.ts) instead of in memory, so they survive a restart.
 */
/**
 * Replies' audio held in memory, at most this much: past it, the clips played longest ago go first
 * (a reply asked for again is simply rendered again). Without a bound a long day of talk kept every
 * clip, hundreds of MB.
 */
const MEMORY_MAX_BYTES = 32 * 1024 * 1024;
/** Failed renders remembered (a page asking again gets the error, not a new try); past it the oldest go. */
const ERRORS_KEPT = 500;

export function createSpeechCache(
  options: { disk?: SpeechDisk; persist?: (key: string) => boolean; memoryMaxBytes?: number } = {},
) {
  const entries = new Map<string, CacheEntry>();
  const disk = options.disk;
  const persisted = (key: string) => !!disk && (options.persist?.(key) ?? false);
  const memoryMax = options.memoryMaxBytes ?? MEMORY_MAX_BYTES;
  /** Bytes of audio in ready entries. */
  let memoryBytes = 0;
  /** Errors kept since the last sweep (`forgetOldErrors`). */
  let newErrors = 0;

  /** Every ERRORS_KEPT new errors: keep the newest ERRORS_KEPT. A voice server down all day fails every reply. */
  function forgetOldErrors() {
    newErrors = 0;
    let extra = -ERRORS_KEPT;
    for (const entry of entries.values()) if (entry.status === "error") extra += 1;
    for (const [key, entry] of entries) {
      if (extra <= 0) break;
      if (entry.status === "error") {
        entries.delete(key);
        extra -= 1;
      }
    }
  }

  /** Keep a ready clip, newest last (Map order), and drop the oldest past the bound. */
  function keep(key: string, result: SpeechResult) {
    drop(key);
    entries.set(key, { status: "ready", result });
    memoryBytes += result.audio.byteLength;
    for (const [oldKey, entry] of entries) {
      if (memoryBytes <= memoryMax) break;
      if (entry.status === "ready" && oldKey !== key) drop(oldKey);
    }
  }

  /** Forget one entry, keeping the byte count right. */
  function drop(key: string) {
    const entry = entries.get(key);
    if (entry?.status === "ready") memoryBytes -= entry.result.audio.byteLength;
    entries.delete(key);
  }

  /** A hit moves the clip to the end, so the least recently played goes first. */
  function touch(key: string, entry: CacheEntry) {
    entries.delete(key);
    entries.set(key, entry);
  }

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
        else keep(messageId, result);
        return result;
      })
      .catch((error: unknown) => {
        const mapped = getSpeechError(error);
        // Stopped, it's simply not made yet: the next ask renders it, and no error is kept for it.
        if (stillWanted()) {
          if (wasStopped(error)) entries.delete(messageId);
          else {
            entries.set(messageId, { status: "error", message: mapped.message });
            if (++newErrors >= ERRORS_KEPT) forgetOldErrors();
          }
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
      touch(messageId, existing);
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
        drop(key);
        dropped += 1;
      }
    }
    return dropped;
  }

  /** What memory holds now: ready clips and their audio bytes. */
  function memoryStats(): { entries: number; bytes: number; maxBytes: number } {
    let ready = 0;
    for (const entry of entries.values()) if (entry.status === "ready") ready += 1;
    return { entries: ready, bytes: memoryBytes, maxBytes: memoryMax };
  }

  /**
   * Drop every finished clip in memory (ready or failed). Renders in flight are left to finish;
   * they land as usual. Returns how many went.
   */
  function clearMemory(): number {
    let dropped = 0;
    for (const [key, entry] of [...entries]) {
      if (entry.status === "pending") continue;
      drop(key);
      dropped += 1;
    }
    return dropped;
  }

  /** Resolves once every render in flight now has finished or stopped. */
  async function settled(): Promise<void> {
    const pending: Promise<unknown>[] = [];
    for (const entry of entries.values()) if (entry.status === "pending") pending.push(entry.promise);
    await Promise.allSettled(pending);
  }

  return { status, prepare, getOrSpeak, forget, memoryStats, clearMemory, settled, disk };
}
