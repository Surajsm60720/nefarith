import { createNotifyCenter } from "./center.ts";
import { homelabSources } from "./homelab.ts";
import { createNtfy, type Ntfy } from "./ntfy.ts";
import { personalNotifications } from "./personal.ts";
import { notifyPatch } from "./store.ts";
import type { NotifyDeps, Source } from "./types.ts";

const TICK_MS = 15_000;

/**
 * Notifications for the iPhone (docs/apps/NOTIFICATIONS.md): the routes the phone's settings use, and the
 * checks the hub runs while notifications are on. Off until the owner turns them on.
 */
export function registerNotifications(deps: Omit<NotifyDeps, "center" | "atMac"> & { ntfy?: Ntfy; tickMs?: number }) {
  const { app, db, events, now } = deps;
  const center = createNotifyCenter({
    store: db.notify,
    ntfy: deps.ntfy ?? createNtfy(),
    now,
    timeZone: deps.timeZone,
    onChange: () => events.broadcast("notifications", { changed: true }),
  });
  // Away until the Mac app says otherwise: a reminder heard twice is better than one nobody hears.
  const all: NotifyDeps = { ...deps, center, atMac: { is: false } };

  app.get("/api/notifications", async () => center.view());
  app.patch("/api/notifications", async (request, reply) => {
    const parsed = notifyPatch.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues.map((issue) => issue.message).join("; "), reason: "invalid" });
    const view = center.patch(parsed.data);
    void tick();
    return view;
  });
  app.post("/api/notifications/test", async (_request, reply) => {
    try {
      await center.test();
      return { ok: true };
    } catch (error) {
      return reply.code(502).send({ error: error instanceof Error ? error.message : "It didn't go through.", reason: "ntfy" });
    }
  });
  app.post("/api/notifications/topic", async () => center.renewTopic());

  const personal = personalNotifications(all);
  const sources: Source[] = [...homelabSources(all), ...personal.sources];
  const dueAt = new Map<string, number>();
  const running = new Set<string>();
  let sweeping = false;
  const sweep = async () => {
    if (sweeping) return;
    sweeping = true;
    await center.sweep().finally(() => (sweeping = false));
  };
  const tick = async () => {
    // Off too: what was scheduled ahead would still arrive.
    void sweep().catch((error) => app.log.error(error, "notifications: sweep failed"));
    if (!db.notify.config().on) return;
    // What's over by now goes first, so it isn't said.
    void personal
      .expire()
      .then(() => center.flush())
      .catch((error) => app.log.error(error, "notifications: flush failed"));
    for (const source of sources) {
      const at = now().getTime();
      if (running.has(source.id) || at < (dueAt.get(source.id) ?? 0) || !source.kinds.some(center.wants)) continue;
      running.add(source.id);
      dueAt.set(source.id, at + source.everyMs);
      void source
        .run()
        .catch((error) => app.log.error(error, `notifications: ${source.id} failed`))
        .finally(() => running.delete(source.id));
    }
  };
  center.prune();
  const timer = deps.tickMs === 0 ? null : setInterval(() => void tick(), deps.tickMs ?? TICK_MS);
  timer?.unref();
  app.addHook("onClose", async () => void (timer && clearInterval(timer)));
  return { center, tick, ...personal.hooks };
}
