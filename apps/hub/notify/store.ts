import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { KIND_IDS, KINDS, LEVELS, type Kind, type Level, type Notice, type Open } from "./types.ts";
import type { Quiet } from "./quiet.ts";

const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "must be a time like 07:30");
export const notifyPatch = z
  .object({
    on: z.boolean(),
    kinds: z.partialRecord(z.enum(KIND_IDS as [Kind, ...Kind[]]), z.enum(LEVELS)),
    quiet: z.object({ on: z.boolean(), from: clock, to: clock, reminders: z.boolean() }).partial().strict(),
    summaryAt: clock,
  })
  .partial()
  .strict();
export type NotifyPatch = z.infer<typeof notifyPatch>;
export type NotifyConfig = { on: boolean; topic: string; kinds: Record<Kind, Level>; quiet: Quiet; summaryAt: string };

/** open: told, or waiting to be told, and still true. */
export type NoticeState = "held" | "summary" | "sent" | "failed";
export type NoticeRow = { key: string; kind: Kind; agent: Notice["agent"]; text: string; open: Open | null; ring: boolean; state: NoticeState; created_at: string; sent_at: string | null; failed_at: string | null; settled: boolean };

const newTopic = () => `nefarith-${randomBytes(16).toString("hex")}`;

export function createNotifyStore(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS notify_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS notices (
      id INTEGER PRIMARY KEY, key TEXT NOT NULL, kind TEXT NOT NULL, agent TEXT NOT NULL, text TEXT NOT NULL, open TEXT,
      ring INTEGER NOT NULL, state TEXT NOT NULL, created_at TEXT NOT NULL, sent_at TEXT, failed_at TEXT, settled INTEGER NOT NULL DEFAULT 0
    );
    CREATE UNIQUE INDEX IF NOT EXISTS notices_live ON notices (key) WHERE settled = 0;
    CREATE INDEX IF NOT EXISTS notices_state ON notices (state);`);
  const readMeta = db.prepare(`SELECT value FROM notify_meta WHERE key = ?`);
  const writeMeta = db.prepare(`INSERT INTO notify_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`);
  const dropMeta = db.prepare(`DELETE FROM notify_meta WHERE key = ?`);
  const row = (raw: unknown): NoticeRow => {
    const r = raw as Record<string, unknown>;
    return { ...r, open: r.open ? JSON.parse(String(r.open)) : null, ring: Boolean(r.ring), settled: Boolean(r.settled) } as NoticeRow;
  };
  const get = <T>(key: string): T | null => {
    const found = readMeta.get(key) as { value: string } | undefined;
    if (!found) return null;
    try {
      return JSON.parse(found.value) as T;
    } catch {
      return null;
    }
  };
  /** Written only when it changed: a check every minute shouldn't touch the disk. */
  const set = (key: string, value: unknown) => {
    if (value === null || value === undefined) return void (readMeta.get(key) && dropMeta.run(key));
    const json = JSON.stringify(value);
    if ((readMeta.get(key) as { value: string } | undefined)?.value !== json) writeMeta.run(key, json);
  };
  const config = (): NotifyConfig => {
    const saved = get<Partial<NotifyConfig>>("config") ?? {};
    if (!saved.topic) set("config", { ...saved, topic: (saved.topic = newTopic()) });
    return {
      on: saved.on ?? false,
      topic: saved.topic!,
      kinds: { ...KINDS, ...saved.kinds },
      quiet: { on: false, from: "23:00", to: "07:00", reminders: true, ...saved.quiet },
      summaryAt: saved.summaryAt ?? "07:30",
    };
  };
  return {
    /** A source's own memory across restarts (what it last saw). */
    get,
    set,
    keys: (prefix: string): string[] => (db.prepare(`SELECT key FROM notify_meta WHERE substr(key, 1, ?) = ? ORDER BY key`).all(prefix.length, prefix) as { key: string }[]).map((found) => found.key),
    /** How many times the owner turned this kind on: a source that gave up starts again when it goes up. */
    timesOn: (kind: Kind): number => get<number>(`times-on:${kind}`) ?? 0,
    config,
    patch(patch: NotifyPatch): NotifyConfig {
      const was = config();
      set("config", { ...was, ...patch, kinds: { ...was.kinds, ...patch.kinds }, quiet: { ...was.quiet, ...patch.quiet } });
      for (const [kind, level] of Object.entries(patch.kinds ?? {})) {
        if (was.kinds[kind as Kind] === "off" && level !== "off") set(`times-on:${kind}`, (get<number>(`times-on:${kind}`) ?? 0) + 1);
      }
      return config();
    },
    /** A fresh topic: whoever had the old one hears nothing more. */
    renewTopic(): NotifyConfig {
      set("config", { ...config(), topic: newTopic() });
      return config();
    },
    live: (key: string) => {
      const found = db.prepare(`SELECT * FROM notices WHERE key = ? AND settled = 0`).get(key);
      return found ? row(found) : null;
    },
    /** False when this key is already live. */
    add(notice: Notice, ring: boolean, state: NoticeState, at: string): boolean {
      return (
        db
          .prepare(`INSERT OR IGNORE INTO notices (key, kind, agent, text, open, ring, state, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(notice.key, notice.kind, notice.agent, notice.text, notice.open ? JSON.stringify(notice.open) : null, ring ? 1 : 0, state, at).changes > 0
      );
    },
    mark(key: string, state: NoticeState, at: string | null = null): void {
      db.prepare(`UPDATE notices SET state = ?, sent_at = COALESCE(?, sent_at) WHERE key = ? AND settled = 0`).run(state, at, key);
    },
    /** Everything that started since then, over or not, oldest first. */
    since: (iso: string): NoticeRow[] => db.prepare(`SELECT * FROM notices WHERE created_at >= ? ORDER BY id`).all(iso).map(row),
    /** It couldn't be sent. The first time is what counts for how long to keep trying. */
    fail(key: string, at: string): void {
      db.prepare(`UPDATE notices SET state = 'failed', failed_at = COALESCE(failed_at, ?) WHERE key = ? AND settled = 0`).run(at, key);
    },
    /** How often this was told since then: rows with this key, or starting with it when it ends in ":". */
    rounds: (key: string, since: string): number =>
      Number((db.prepare(`SELECT count(*) AS n FROM notices WHERE created_at >= ? AND (key = ? OR (? LIKE '%:' AND substr(key, 1, length(?)) = ?))`).get(since, key, key, key, key) as { n: number }).n),
    unsettled: (): NoticeRow[] => db.prepare(`SELECT * FROM notices WHERE settled = 0 ORDER BY id`).all().map(row),
    /** Unsettled ones in a state, oldest first. */
    waiting: (state: NoticeState): NoticeRow[] => db.prepare(`SELECT * FROM notices WHERE state = ? AND settled = 0 ORDER BY id`).all(state).map(row),
    settle(key: string): void {
      db.prepare(`UPDATE notices SET settled = 1 WHERE key = ? AND settled = 0`).run(key);
    },
    recent: (limit = 30): NoticeRow[] => db.prepare(`SELECT * FROM notices WHERE state = 'sent' ORDER BY sent_at DESC, id DESC LIMIT ?`).all(limit).map(row),
    prune(before: string): void {
      db.prepare(`DELETE FROM notices WHERE settled = 1 AND created_at < ?`).run(before);
    },
  };
}
export type NotifyStore = ReturnType<typeof createNotifyStore>;
