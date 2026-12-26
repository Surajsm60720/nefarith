import { FULL_NAMES } from "../cast-names.ts";
import { MAX_AHEAD_MS, MIN_AHEAD_MS, type Ntfy, type Push } from "./ntfy.ts";
import { dayAt, isQuiet, quietEnds } from "./quiet.ts";
import type { NoticeRow, NotifyPatch, NotifyStore } from "./store.ts";
import type { Kind, Notice } from "./types.ts";

/** ntfy.sh takes 250 messages a day from one address; the "Mac has gone quiet" watch uses about 100 of them. */
const DAILY_MAX = 80;
const RETRY_FOR_MS = 60 * 60_000;
const KEEP_MS = 30 * 86_400_000;

/**
 * Decides whether, when and how a notice reaches the phone (docs/apps/NOTIFICATIONS.md). Sources only
 * say what is true: `post` when something starts, `settle` when it ends. The owner's level for the kind,
 * quiet hours, repeats, retries and the daily ceiling are all settled here.
 */
export function createNotifyCenter(deps: { store: NotifyStore; ntfy: Ntfy; now: () => Date; timeZone: () => string; onChange?: () => void }) {
  const { store, ntfy, now } = deps;
  let lastError: string | null = null;
  let flushing: Promise<void> | null = null;
  /** What waits at ntfy, kept across restarts: `same` says exactly what was sent, so it isn't sent twice. `unsure`: sent, and ntfy hasn't said it has it. */
  type Waiting = { topic: string; at: string; kind?: Kind; same?: string; unsure?: boolean };
  const SCHEDULED = "scheduled:";

  const asPush = (row: Pick<NoticeRow, "agent" | "text" | "open" | "ring">): Push => ({ agent: row.agent, text: row.text, open: row.open ?? undefined, ring: row.ring });
  const failed = (error: unknown) => {
    const text = error instanceof Error ? (error.name === "TimeoutError" || error.message === "fetch failed" ? "Couldn't reach ntfy." : error.message) : String(error);
    if (text !== lastError) {
      lastError = text;
      deps.onChange?.();
    }
  };
  const worked = () => {
    if (lastError !== null) {
      lastError = null;
      deps.onChange?.();
    }
  };
  const quietFor = (kind: Kind, at = now()) => {
    const { quiet } = store.config();
    return !(kind === "reminder" && quiet.reminders) && isQuiet(quiet, at, deps.timeZone());
  };
  const roomToday = () => store.sentSince(new Date(now().getTime() - 86_400_000).toISOString()) < DAILY_MAX;

  async function deliver(row: NoticeRow): Promise<void> {
    if (row.kind !== "reminder" && !roomToday()) return store.mark(row.key, "summary");
    try {
      await ntfy.send(store.config().topic, asPush(row));
      store.mark(row.key, "sent", now().toISOString());
      worked();
    } catch (error) {
      store.mark(row.key, "failed");
      failed(error);
    }
  }

  /** Sends what quiet hours held (several as one message) and tries failed ones again for an hour. */
  async function flushNow(): Promise<void> {
    if (!store.config().on) return;
    const cutoff = now().getTime() - RETRY_FOR_MS;
    for (const row of store.waiting("failed")) {
      if (Date.parse(row.created_at) < cutoff) store.mark(row.key, "summary");
      else if (!quietFor(row.kind)) await deliver(row);
    }
    const ready = store.waiting("held").filter((row) => !quietFor(row.kind));
    if (ready.length < 2) {
      for (const row of ready) await deliver(row);
      return;
    }
    // ntfy cuts a message at 4 KB: the newest that fit, one line each.
    const lines = ready.map((row) => `${FULL_NAMES[row.agent]}: ${row.text}`);
    let text = "";
    let shown = 0;
    for (const line of lines) {
      if (Buffer.byteLength(text + line, "utf8") > 3000) break;
      text += `${text ? "\n" : ""}${line}`;
      shown += 1;
    }
    if (shown < lines.length) text += `\n${lines.length - shown} more in the app.`;
    try {
      await ntfy.send(store.config().topic, { agent: "nef", text, open: "notifications", ring: ready.some((row) => row.ring) });
      const at = now().toISOString();
      for (const row of ready) store.mark(row.key, "sent", at);
      worked();
    } catch (error) {
      failed(error);
    }
  }

  const center = {
    store,
    /** Is this kind on at all? A source with every kind off isn't run. */
    wants: (kind: Kind) => {
      const config = store.config();
      return config.on && config.kinds[kind] !== "off";
    },
    /** Tell the owner, once per key until `settle`. */
    async post(notice: Notice): Promise<void> {
      if (!center.wants(notice.kind)) return;
      const level = store.config().kinds[notice.kind];
      const held = quietFor(notice.kind);
      // The summary itself can't wait for the summary: set to "summary", it comes without a sound.
      const state = level === "summary" && notice.kind !== "summary" ? "summary" : "held";
      if (!store.add(notice, level === "ring" && !notice.quietly, state, now().toISOString())) return;
      if (state === "held" && !held) {
        const row = store.live(notice.key);
        if (row) await deliver(row);
      }
      deps.onChange?.();
    },
    /**
     * It's over. `then` is said only if the owner was told it started; one still waiting (quiet hours,
     * the summary) just goes, and nobody hears about something that fixed itself overnight.
     */
    async settle(key: string, then?: Omit<Notice, "key">): Promise<void> {
      const row = store.live(key);
      if (!row) return;
      store.settle(key);
      if (then && row.state === "sent") {
        const after = `${key}:after:${now().getTime()}`;
        await center.post({ ...then, key: after });
        // Said once; it has no end of its own. One still held keeps waiting.
        if (store.live(after)?.state === "sent") store.settle(after);
      }
      deps.onChange?.();
    },
    /**
     * Has ntfy send this later, even if this Mac is asleep by then. The same `id` replaces it. Moved to the
     * end of quiet hours when it would land in them. Returns false when it's off, only for the summary, too
     * soon or too far; nothing older is left waiting under that id then.
     */
    async schedule(id: string, at: Date, notice: Omit<Notice, "key">): Promise<boolean> {
      const config = store.config();
      if (!center.wants(notice.kind) || config.kinds[notice.kind] === "summary") {
        await center.unschedule(id);
        return false;
      }
      const due = quietFor(notice.kind, at) ? quietEnds(config.quiet, at, deps.timeZone()) : at;
      const ahead = due.getTime() - now().getTime();
      const push: Push = { agent: notice.agent, text: notice.text, open: notice.open, ring: config.kinds[notice.kind] === "ring" && !notice.quietly };
      const same = JSON.stringify([config.topic, due.getTime(), push]);
      const known = store.get<Waiting>(SCHEDULED + id);
      if (known?.same === same) return true;
      if (ahead < MIN_AHEAD_MS || ahead > MAX_AHEAD_MS) {
        await center.unschedule(id);
        return false;
      }
      // A new topic: the old one's listener mustn't get it.
      if (known && known.topic !== config.topic && !(await center.unschedule(id))) return false;
      const next: Waiting = { topic: config.topic, at: due.toISOString(), kind: notice.kind };
      // Kept before it's sent: if ntfy takes it and the answer is lost, it can still be taken back.
      if (!known) store.set(SCHEDULED + id, { ...next, unsure: true });
      try {
        await ntfy.send(config.topic, push, { id, at: due });
        store.set(SCHEDULED + id, { ...next, same });
        worked();
        return true;
      } catch (error) {
        failed(error);
        return false;
      }
    },
    /** Takes back a scheduled one. True when nothing is left waiting at ntfy. */
    async unschedule(id: string): Promise<boolean> {
      const known = store.get<Waiting>(SCHEDULED + id);
      if (!known) return true;
      try {
        if (Date.parse(known.at) > now().getTime()) await ntfy.cancel(known.topic, id);
        // Replaced while the cancel was on its way: the new one stays known.
        if (store.get<Waiting>(SCHEDULED + id)?.same === known.same) store.set(SCHEDULED + id, null);
        return true;
      } catch (error) {
        failed(error);
        return false;
      }
    },
    /** When ntfy sends (or sent, within the last day) this one; null when nothing was scheduled under it. */
    scheduledAt(id: string): Date | null {
      const known = store.get<Waiting>(SCHEDULED + id);
      return known && !known.unsure ? new Date(known.at) : null;
    },
    scheduledIds: (prefix: string): string[] => store.keys(SCHEDULED + prefix).map((key) => key.slice(SCHEDULED.length)),
    /**
     * Takes back what must no longer arrive: notifications or the kind went off, or the topic is an old one.
     * ntfy would deliver those whatever the hub thinks by then. Long delivered ones are forgotten.
     */
    async sweep(): Promise<void> {
      const config = store.config();
      for (const key of store.keys(SCHEDULED)) {
        const known = store.get<Waiting>(key);
        if (!known) continue;
        const left = Date.parse(known.at) - now().getTime();
        if (left < -86_400_000) store.set(key, null);
        else if (left > 0 && (known.topic !== config.topic || (known.kind ? !center.wants(known.kind) : !config.on))) {
          // ntfy can't be reached: the next sweep tries again.
          if (!(await center.unschedule(key.slice(SCHEDULED.length)))) return;
        }
      }
    },
    /** What waits for the morning summary, taken once. */
    takeSummary(): NoticeRow[] {
      const rows = store.waiting("summary");
      const at = now().toISOString();
      for (const row of rows) store.mark(row.key, "sent", at);
      return rows;
    },
    /** Straight to the phone, whatever is on or quiet. Throws with words for the owner. */
    async test(): Promise<void> {
      try {
        await ntfy.send(store.config().topic, { agent: "nef", text: "This is a test. If you can see it, notifications are working.", open: "notifications", ring: true });
        worked();
      } catch (error) {
        failed(error);
        throw new Error(lastError ?? "It didn't go through.");
      }
    },
    patch(patch: NotifyPatch) {
      store.patch(patch);
      deps.onChange?.();
      return center.view();
    },
    async renewTopic() {
      store.renewTopic();
      await center.sweep();
      deps.onChange?.();
      return center.view();
    },
    view() {
      const config = store.config();
      const quietNow = isQuiet(config.quiet, now(), deps.timeZone());
      return {
        ...config,
        server: ntfy.server,
        quietNow,
        waiting: store.waiting("held").length,
        lastError,
        recent: store.recent().map((row) => ({ kind: row.kind, agentId: row.agent, text: row.text, open: row.open, at: row.sent_at })),
      };
    },
    flush(): Promise<void> {
      flushing ??= flushNow().finally(() => (flushing = null));
      return flushing;
    },
    prune: () => store.prune(new Date(now().getTime() - KEEP_MS).toISOString()),
    today: () => dayAt(now(), deps.timeZone()),
  };
  return center;
}
export type NotifyCenter = ReturnType<typeof createNotifyCenter>;
