import type { FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { fromNativeClient } from "../connectors/routes.ts";
import { macAppHere, type WakeClock } from "./homelab-shared.ts";
import type { NotifyDeps } from "./types.ts";

const LOOK_MS = 30_000;
const AHEAD_MS = 30 * 60_000;
/** ntfy.sh takes 250 messages a day from one address, and each renewal is one: this makes 96. */
const RENEW_MS = 15 * 60_000;
const RETRY_MS = 60_000;
/** The Mac app gives a restarting hub two seconds before it's killed (ManagedProcess.swift). */
const CLOSE_MS = 1500;
const ID = "mac";

/**
 * `mac`: a dead man's switch. ntfy holds one message half an hour ahead, and this hub keeps pushing it back;
 * if the Mac crashes, loses power or drops off the network, nobody does, and it's delivered. Sleep, quitting
 * and shutting down take it back first. It's armed only while the Mac app is connected, because only the app
 * hears that the Mac is about to sleep.
 */
export function macWatch(deps: NotifyDeps, wake: WakeClock) {
  const { app, center, db } = deps;
  /** From "sleeping" until "awake": timers also tick when macOS wakes for a moment by itself in the night. */
  let asleep = false;
  let closed = false;
  let missing = 0;
  let renewedAt: number | null = null;
  let triedAt = -Infinity;
  /** One at a time, so a renewal already on its way can't land after the cancel. */
  let queue: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const next = queue.then(work);
    queue = next.catch(() => undefined);
    return next;
  };

  const disarm = () =>
    inTurn(async () => {
      renewedAt = null;
      triedAt = -Infinity;
      return center.unschedule(ID);
    });
  const arm = () =>
    inTurn(async () => {
      if (asleep || closed) return;
      // Nothing waits at the owner's address (it's a new one, or the center took the message back): start over.
      const waiting = db.notify.get<{ topic: string }>(`scheduled:${ID}`);
      if (waiting?.topic !== db.notify.config().topic) {
        if (!(await center.unschedule(ID))) return;
        renewedAt = null;
        triedAt = waiting ? -Infinity : triedAt;
      }
      const at = deps.now().getTime();
      if ((renewedAt !== null && at - renewedAt < RENEW_MS) || at - triedAt < RETRY_MS) return;
      triedAt = at;
      const text = "Your Mac has stopped answering. It may have crashed, lost power or gone offline.";
      if (await center.schedule(ID, new Date(at + AHEAD_MS), { kind: "mac", agent: "nef", text })) renewedAt = at;
    });

  const look = async (): Promise<void> => {
    if (closed) return;
    wake.mark();
    missing = macAppHere(deps) ? 0 : missing + 1;
    if (asleep || !center.wants("mac") || missing >= 2) await disarm();
    // One look without the app is its stream reconnecting: leave things as they are.
    else if (!missing) await arm();
  };
  const logged = () => void look().catch((error) => app.log.error(error, "notifications: mac watch failed"));
  const timer = setInterval(logged, LOOK_MS);
  timer.unref();

  // The Mac app calls this just before the Mac sleeps, and waits for the answer (HubPower.swift).
  const body = z.object({ state: z.enum(["sleeping", "awake"]) }).strict();
  const onlyTheMac = async (request: FastifyRequest, reply: FastifyReply) => {
    if (!fromNativeClient(request)) return reply.code(403).send({ error: "Only the Mac app answers these." });
  };
  app.post("/api/mac/notifications/power", { onRequest: onlyTheMac }, async (request, reply) => {
    const parsed = body.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "state (sleeping or awake) required" });
    if (parsed.data.state === "sleeping") {
      asleep = true;
      deps.atMac.is = false;
      return { ok: true, cleared: await disarm() };
    }
    // The app also says so each time it connects, in case the word at waking was lost.
    if (asleep) {
      asleep = false;
      wake.woke();
    }
    logged();
    return { ok: true };
  });

  // The screen locked, slept or came back: whether a reminder said at the Mac would be heard.
  app.post("/api/mac/notifications/presence", { onRequest: onlyTheMac }, async (request, reply) => {
    const parsed = z.object({ away: z.boolean() }).strict().safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "away (true or false) required" });
    deps.atMac.is = !parsed.data.away;
    return { ok: true };
  });

  app.addHook("onClose", async () => {
    closed = true;
    center.hurry();
    clearInterval(timer);
    let limit: NodeJS.Timeout | undefined;
    await Promise.race([disarm().catch(() => false), new Promise((resolve) => (limit = setTimeout(resolve, CLOSE_MS)))]);
    clearTimeout(limit);
  });
  return { look };
}
