import type { FastifyInstance } from "fastify";
import { isLocalRequest } from "./devices.ts";
import type { createSpeechCache } from "./speech-cache.ts";

type SpeechCache = ReturnType<typeof createSpeechCache>;

const MB = 1024 * 1024;
const mb = (bytes: number) => Math.round((bytes / MB) * 10) / 10;

export type SpeechCacheStats = {
  /** Touch lines saved on disk (data/speech-cache). */
  disk: {
    clips: number;
    mb: number;
    limitMB: number;
    /** Per companion and spoken language ("en", "ja"). */
    groups: { agentId: string; lang: string; clips: number; mb: number }[];
  } | null;
  /** Recent replies' audio held in memory (bounded, least recently played go first). */
  memory: { clips: number; mb: number; limitMB: number };
};

export function speechCacheStats(cache: SpeechCache): SpeechCacheStats {
  const disk = cache.disk?.stats();
  const memory = cache.memoryStats();
  return {
    disk: disk
      ? {
          clips: disk.clips,
          mb: mb(disk.bytes),
          limitMB: mb(disk.maxBytes),
          groups: disk.groups.map((group) => ({ agentId: group.agentId, lang: group.lang, clips: group.clips, mb: mb(group.bytes) })),
        }
      : null,
    memory: { clips: memory.entries, mb: mb(memory.bytes), limitMB: mb(memory.maxBytes) },
  };
}

/**
 * Saved speech, for Settings › Voice: how much is kept, and (from this Mac only) clearing it.
 *
 * Clearing first stops the touch pre-render (touch-prerender.ts): `pause` holds it off and
 * `asLive` counts as live speech, which aborts a background render in flight. Then it waits
 * for renders in flight to settle, so none lands after the folder is emptied.
 */
export function registerSpeechCacheRoutes(
  app: FastifyInstance,
  deps: {
    speechCache: SpeechCache;
    /** Holds the touch pre-render off while true (its idle check reads it). */
    pause: (paused: boolean) => void;
    asLive: <T>(work: () => Promise<T>) => Promise<T>;
  },
) {
  app.get("/api/speech-cache/stats", async () => speechCacheStats(deps.speechCache));

  app.post("/api/speech-cache/clear", async (request, reply) => {
    if (!isLocalRequest(request)) return reply.code(403).send({ error: "Saved speech can be cleared on the Mac only" });
    deps.pause(true);
    try {
      const removed = await deps.asLive(async () => {
        await deps.speechCache.settled();
        return { disk: deps.speechCache.disk?.clear() ?? 0, memory: deps.speechCache.clearMemory() };
      });
      return { removed, ...speechCacheStats(deps.speechCache) };
    } finally {
      deps.pause(false);
    }
  });
}
