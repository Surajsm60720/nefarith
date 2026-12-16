import type { FastifyInstance } from "fastify";

/**
 * A ceiling on how hard anything can drive the model, hub-wide. Each chat already answers one
 * message at a time (turn-lock.ts); this caps how many chats answer at once and how many turns
 * start per minute and per hour, whoever sends them (this Mac, a linked phone, a script). Far above
 * anyone talking or typing, so it only ever stops a runaway client. Checked after the request
 * guard and the device check, so a refused stranger never uses it up.
 */

/** Routes that start a turn (one or more model calls). */
const TURN_ROUTES = new Set(["POST /api/threads/:id/messages", "POST /api/threads/:id/listen"]);
/** A Japanese line's English gloss: one short call each, cached once made (gloss.ts). */
const GLOSS_ROUTE = "POST /api/messages/:id/gloss";

export const TURN_LIMITS = { perMinute: 20, perHour: 300, parallel: 3 };
export type TurnLimits = typeof TURN_LIMITS;
export const GLOSS_LIMITS = { perMinute: 60, perHour: 600 };

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;

/** Counts starts over the last minute and hour. At most `perHour` timestamps are ever held. */
export function createStartLimit(limits: { perMinute: number; perHour: number }, now: () => number = Date.now) {
  const starts: number[] = [];
  return {
    /** Counts one start, or says how long to wait (seconds) when a window is full. */
    hit(): { ok: true } | { ok: false; retryAfterS: number } {
      const at = now();
      while (starts.length && at - starts[0]! >= HOUR_MS) starts.shift();
      if (starts.length >= limits.perHour) return { ok: false, retryAfterS: Math.ceil((starts[0]! + HOUR_MS - at) / 1000) };
      const minuteStart = starts.length - limits.perMinute;
      if (minuteStart >= 0 && at - starts[minuteStart]! < MINUTE_MS) {
        return { ok: false, retryAfterS: Math.max(1, Math.ceil((starts[minuteStart]! + MINUTE_MS - at) / 1000)) };
      }
      starts.push(at);
      return { ok: true };
    },
  };
}

const TOO_FAST = { error: "Too many messages in a short time. Wait a moment and try again.", reason: "rate-limited" };
const TOO_MANY = { error: "Too many chats are answering at once. Wait for one to finish.", reason: "busy" };

export function registerTurnLimits(
  app: FastifyInstance,
  deps: {
    /** Is this chat answering now? (An interruption takes its own chat over: not another chat.) */
    isBusy: (threadId: string) => boolean;
    /** Chats answering now. */
    running: () => number;
    /** Tests that drive many turns raise these. */
    limits?: Partial<TurnLimits>;
    now?: () => number;
  },
) {
  const limits = { ...TURN_LIMITS, ...deps.limits };
  const turns = createStartLimit(limits, deps.now);
  const glosses = createStartLimit(GLOSS_LIMITS, deps.now);
  app.addHook("onRequest", async (request, reply) => {
    if (request.method !== "POST") return;
    const route = `${request.method} ${request.routeOptions.url}`;
    const isTurn = TURN_ROUTES.has(route);
    if (!isTurn && route !== GLOSS_ROUTE) return;
    if (isTurn) {
      const threadId = (request.params as { id?: string }).id ?? "";
      if (!deps.isBusy(threadId) && deps.running() >= limits.parallel) return reply.code(429).header("retry-after", "5").send(TOO_MANY);
    }
    const limited = (isTurn ? turns : glosses).hit();
    if (!limited.ok) return reply.code(429).header("retry-after", String(limited.retryAfterS)).send(TOO_FAST);
  });
}
