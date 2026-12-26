import { clip, duration } from "../connectors/builtin/http.ts";
import type { Kind, Notice, NotifyDeps } from "./types.ts";

const MINUTE = 60_000;

// ---------------------------------------------------------------------------
// Words. Names come from the services themselves, so they are cut to one short, plain line.

export const nameOf = (text: unknown, max = 40) => clip(text, max) || "something unnamed";

/** "A", "A and B", "A, B and C", "A, B, C and 4 more". */
export function listed(names: readonly string[], total = names.length): string {
  if (total <= 1) return names[0] ?? "";
  if (total <= 3 && names.length === total) return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  const shown = names.slice(0, 3);
  return `${shown.join(", ")} and ${total - shown.length} more`;
}

/** "Jellyfin's" for "Jellyfin has" or "Jellyfin is", but "NAS has" and "Node 2 is". */
export const short = (name: string, verb: "has" | "is") => (/[a-rt-z]$/i.test(name) ? `${name}'s` : `${name} ${verb}`);

/** "14 minutes", "2 hours, 5 minutes"; never under a minute. */
export const lasting = (ms: number) => duration(Math.max(1, Math.round(ms / MINUTE)) * 60);

/** What the adapters write ("2 hours, 5 minutes", "20 minutes ago") as ms; null when it says nothing. */
export function parseLasting(text: unknown): number | null {
  if (typeof text !== "string") return null;
  const units: Record<string, number> = { day: 86_400_000, hour: 3_600_000, minute: MINUTE, second: 1000 };
  let total: number | null = null;
  for (const [, count, unit] of text.matchAll(/(\d+) (day|hour|minute|second)/g)) total = (total ?? 0) + Number(count) * units[unit!]!;
  return total;
}

// ---------------------------------------------------------------------------
// Waking.

/** Longer than this between two marks (they come every 30 s) and the Mac was asleep. */
const GAP_MS = 90_000;
const SETTLE_MS = 2 * MINUTE;

/** A Mac that just woke (or a hub that just started) often has no network yet: what fails then says nothing. */
export function createWakeClock(now: () => Date) {
  let last = now().getTime();
  let wokeAt = last;
  const mark = () => {
    const at = now().getTime();
    if (at - last > GAP_MS) wokeAt = at;
    last = at;
  };
  return {
    mark,
    woke: () => {
      wokeAt = last = now().getTime();
    },
    /** Awake long enough for a failure to count. Asked after a read, so one that slept half-way doesn't. */
    settled: () => {
      mark();
      return now().getTime() - wokeAt >= SETTLE_MS;
    },
  };
}
export type WakeClock = ReturnType<typeof createWakeClock>;

/** Is the Mac app listening? It ignores an event it doesn't know, so asking costs it nothing. */
export const macAppHere = (deps: NotifyDeps) => deps.events.sendNative("notify_probe", {});

// ---------------------------------------------------------------------------
// Reads.

export const HOMELAB = ["uptimekuma", "prometheus", "grafana"] as const;
export type HomelabId = (typeof HOMELAB)[number];
/**
 * What one read says about a connector. `silent`: it didn't answer. `refused`: it answered, with something
 * other than what was asked (a bad token too). `unknown`: not set up (or its token hasn't arrived since the
 * hub started), so nothing can be said. `off`: the owner isn't using it.
 */
export type Look = { state: "ok"; result: unknown } | { state: "silent" | "refused" | "unknown" | "off" };
export type Looks = Record<HomelabId, Look>;

const NO_ANSWER = /couldn't reach it|didn't answer in time|answered 5\d\d|hang up|aborted|ECONN/i;
/** The service turned the token itself down. A 403 for one thing it may not read is not that. */
const TOKEN_REFUSED = /answered 401\b|answered 403: the (?:API key was refused|sign-in is wrong)|\(HTTP 40[13]\)/;
export const tokenRefused = (error: string) => TOKEN_REFUSED.test(error);

const REFUSED = "homelab:refused";
export const refusedTokens = (deps: NotifyDeps) => new Set(deps.db.notify.get<string[]>(REFUSED) ?? []);

export const isOff = (deps: NotifyDeps, id: string) => {
  const view = deps.db.connectors.view(id);
  return !view?.enabled || view.status === "master_off";
};

export function createReads(deps: NotifyDeps) {
  return {
    async look(id: HomelabId, action: string): Promise<Look> {
      if (isOff(deps, id)) return { state: "off" };
      const read = await deps.db.connectors.watch(id, action);
      // Kept, because these reads leave no error on the connector for homelab-connectors.ts to find.
      const refused = refusedTokens(deps);
      const badToken = !read.ok && tokenRefused(read.error);
      if (read.ok ? refused.delete(id) : badToken && !refused.has(id)) {
        if (badToken) refused.add(id);
        deps.db.notify.set(REFUSED, [...refused]);
      }
      if (read.ok) return { state: "ok", result: read.result };
      if (!read.down) return { state: "unknown" };
      if (NO_ANSWER.test(read.error)) return { state: "silent" };
      return { state: /answered \d{3}/.test(read.error) ? "refused" : "unknown" };
    },
  };
}

// ---------------------------------------------------------------------------
// What has been told.

export type Thing = { id: string; name: string; since: number };
type Entry = { since: number; names: string[]; open: string[] };
type Words = Omit<Notice, "key" | "kind" | "quietly">;

/**
 * The troubles the owner has been told about, across restarts. Each has its own notice, or shares one with
 * what broke at the same moment; a shared one is over when its last thing is.
 */
export function createBook(deps: NotifyDeps, kind: Kind) {
  const { center, db, now } = deps;
  const at = `homelab:told:${kind}`;
  const read = () => db.notify.get<Record<string, Entry>>(at) ?? {};
  const save = (entries: Record<string, Entry>) => db.notify.set(at, Object.keys(entries).length ? entries : null);
  const change = (key: string, entry: Entry | null) => {
    const { [key]: _old, ...rest } = read();
    save(entry ? { ...rest, [key]: entry } : rest);
  };
  return {
    told: () => Object.values(read()).flatMap((entry) => entry.open),
    async tell(things: Thing[], words: Words): Promise<void> {
      if (!things.length) return;
      const key = things.length === 1 ? `${kind}:${things[0]!.id}` : `${kind}:several:${now().getTime()}`;
      // Written first: a hub that stops in between must know the notice is out, or nothing would ever end it.
      change(key, { since: Math.min(...things.map((thing) => thing.since)), names: things.map((thing) => thing.name), open: things.map((thing) => thing.id) });
      await center.post({ ...words, kind, key });
      if (!db.notify.live(key)) change(key, null);
    },
    /** These are over. `then` words the end, for a notice with nothing left open; without it, it ends in silence. */
    async over(ids: Iterable<string>, then?: (names: string[], since: number) => Words): Promise<void> {
      const done = new Set(ids);
      for (const [key, entry] of Object.entries(read())) {
        const open = entry.open.filter((id) => !done.has(id));
        if (open.length === entry.open.length) continue;
        if (open.length) change(key, { ...entry, open });
        else {
          await center.settle(key, then && { ...then(entry.names, entry.since), kind, quietly: true });
          change(key, null);
        }
      }
    },
  };
}

/** Two failed looks in a row before anything is said. */
export function createStreaks(now: () => Date) {
  const runs = new Map<string, { looks: number; since: number }>();
  return {
    since: (id: string) => runs.get(id)?.since ?? now().getTime(),
    /** Which of the failing ones to tell now. `counts` false: this look says nothing, start over. */
    look(failing: Iterable<string>, told: Iterable<string>, counts: boolean): string[] {
      const known = new Set(told);
      const fresh = new Set([...failing].filter((id) => !known.has(id)));
      for (const id of runs.keys()) if (!counts || !fresh.has(id)) runs.delete(id);
      if (!counts) return [];
      for (const id of fresh) {
        const run = runs.get(id);
        if (run) run.looks += 1;
        else runs.set(id, { looks: 1, since: now().getTime() });
      }
      const due = [...fresh].filter((id) => runs.get(id)!.looks >= 2);
      // Others failed only just now: one more look, and they're told together.
      if (due.length < fresh.size && !due.some((id) => runs.get(id)!.looks >= 3)) return [];
      return due;
    },
  };
}
