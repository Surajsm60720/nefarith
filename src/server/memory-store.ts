import type { DatabaseSync } from "node:sqlite";

export const MEMORY_KINDS = ["preference", "fact", "task", "development"] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];
export const MEMORY_STATUSES = ["active", "proposed", "completed", "archived"] as const;
export type MemoryStatus = (typeof MEMORY_STATUSES)[number];

export type Memory = {
  id: number;
  content: string;
  kind: MemoryKind;
  status: MemoryStatus;
  /** Stable id for a preference (`music.likes`); unique when set. A proposal shows the key it will take. */
  key: string | null;
  agent_id: string | null;
  thread_id: string | null;
  created_at: string;
  updated_at: string;
};

export type NoteChunk = {
  path: string;
  body: string;
};

export type Friendship = {
  points: number;
  today: number;
  day: string;
};

/** Words that never help a search. Trigram matching needs 3+ characters anyway. */
const STOPWORDS = new Set(
  "the and for you your are was were with that this what when where which who why how can could would should will have has had not but all any just like about into from they them their there then than its it's i'm i've i'd i'll me my mine our ours she her his him also very really okay yeah yes no hey".split(
    " ",
  ),
);

/** Build an FTS5 query from free text: quoted terms OR-ed together, or null if nothing usable. */
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;

/**
 * Build an FTS5 query from free text: quoted terms OR-ed together, or null if
 * nothing usable. Japanese has no spaces, so its runs become overlapping
 * three-character pieces that the trigram index can match.
 */
export function ftsQuery(text: string, maxTerms = 8): string | null {
  const terms: string[] = [];
  const seen = new Set<string>();
  const add = (term: string) => {
    if (seen.has(term) || terms.length >= maxTerms) return;
    seen.add(term);
    terms.push(`"${term.replace(/"/g, "")}"`);
  };
  for (const raw of text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}'_-]*/gu) ?? []) {
    if (CJK.test(raw)) {
      const chars = [...raw];
      if (chars.length <= 3) add(raw);
      for (let i = 0; i + 3 <= chars.length; i += 1) add(chars.slice(i, i + 3).join(""));
      continue;
    }
    const word = raw.replace(/'(s|re|ll|ve|d|m|t)$/, "").replace(/^'+|'+$/g, "");
    if (word.length < 3 || STOPWORDS.has(word)) continue;
    add(word);
  }
  return terms.length ? terms.join(" OR ") : null;
}

/** Preference keys the prompt suggests. Near misses ("music.like", "Food Avoids") collapse onto these. */
export const SUGGESTED_KEYS = [
  "name",
  "pronouns",
  "music.likes",
  "music.avoid",
  "food.likes",
  "food.avoid",
  "schedule.sleep",
  "language",
] as const;

/** Cast nicknames a model may write in a `wake.<id>` key. */
const WAKE_ALIASES: Record<string, string> = { nefarith: "nef", ellie: "capella", amy: "amethyst", sunny: "sonora" };

const singular = (segment: string) => segment.replace(/s$/, "");
const KNOWN_KEYS = new Map(SUGGESTED_KEYS.map((key) => [key.split(".").map(singular).join("."), key]));

/**
 * Lowercase, trimmed, dot-separated preference key, or null when nothing
 * usable is left. Singular/plural slips on the suggested keys collapse onto
 * the suggested spelling.
 */
export function normalizeMemoryKey(raw: string | null | undefined): string | null {
  if (raw == null) return null;
  const key = raw
    .trim()
    .toLowerCase()
    .replace(/[\s_/:]+/g, ".")
    .replace(/[^a-z0-9.-]/g, "")
    .replace(/\.{2,}/g, ".")
    .replace(/^[.-]+|[.-]+$/g, "")
    .slice(0, 64);
  if (!key) return null;
  const segments = key.split(".");
  const known = KNOWN_KEYS.get(segments.map(singular).join("."));
  if (known) return known;
  if (singular(segments[0]!) === "wake" && segments.length === 2) {
    return `wake.${WAKE_ALIASES[segments[1]!] ?? segments[1]}`;
  }
  return key;
}

function ensureColumn(db: DatabaseSync, column: string, ddl: string) {
  const columns = db.prepare(`PRAGMA table_info(memories)`).all() as { name: string }[];
  if (!columns.some((entry) => entry.name === column)) db.exec(`ALTER TABLE memories ADD COLUMN ${ddl}`);
}

/**
 * What the API and turns see. `pending_key` (the key a proposal takes when
 * accepted) shows as its key; `message_id` (the reply that wrote the row)
 * stays inside the hub.
 */
const COLUMNS = `id, content, kind, status, COALESCE(key, pending_key) AS key, agent_id, thread_id, created_at, updated_at`;
const M_COLUMNS = `m.id, m.content, m.kind, m.status, COALESCE(m.key, m.pending_key) AS key, m.agent_id, m.thread_id, m.created_at, m.updated_at`;

export type MemoryInput = {
  content: string;
  kind?: MemoryKind;
  status?: "active" | "proposed";
  key?: string | null;
  agentId?: string | null;
  threadId?: string | null;
  /** The reply that wrote it; lets a spoken "yes" find the proposal it answers. */
  messageId?: string | null;
  now: string;
};

export type MemoryPatch = {
  content?: string;
  kind?: MemoryKind;
  key?: string | null;
  status?: "active" | "completed" | "archived";
};

export type MemoryUpdateResult =
  | { ok: true; memory: Memory }
  | { ok: false; error: "not-found" | "key-taken" | "not-proposed" };

export const RECALL_CAPS = { preferences: 12, tasks: 8, matches: 5, developments: 2 } as const;

export function createMemoryStore(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS memories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      content TEXT NOT NULL,
      agent_id TEXT,
      thread_id TEXT,
      created_at TEXT NOT NULL
    );
    CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(
      content, content='memories', content_rowid='id', tokenize='trigram'
    );
    CREATE TRIGGER IF NOT EXISTS memories_ai AFTER INSERT ON memories BEGIN
      INSERT INTO memories_fts(rowid, content) VALUES (new.id, new.content);
    END;
    CREATE TRIGGER IF NOT EXISTS memories_ad AFTER DELETE ON memories BEGIN
      INSERT INTO memories_fts(memories_fts, rowid, content) VALUES ('delete', old.id, old.content);
    END;
    CREATE TRIGGER IF NOT EXISTS memories_au AFTER UPDATE OF content ON memories BEGIN
      INSERT INTO memories_fts(memories_fts, rowid, content) VALUES ('delete', old.id, old.content);
      INSERT INTO memories_fts(rowid, content) VALUES (new.id, new.content);
    END;

    CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(path UNINDEXED, body, tokenize='trigram');
    CREATE TABLE IF NOT EXISTS notes_index (path TEXT PRIMARY KEY, mtime_ms INTEGER NOT NULL);

    CREATE TABLE IF NOT EXISTS profile (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);
  // Rows from before typed memory become active facts.
  ensureColumn(db, "kind", "kind TEXT NOT NULL DEFAULT 'fact'");
  ensureColumn(db, "status", "status TEXT NOT NULL DEFAULT 'active'");
  ensureColumn(db, "key", "key TEXT");
  ensureColumn(db, "pending_key", "pending_key TEXT");
  ensureColumn(db, "updated_at", "updated_at TEXT");
  ensureColumn(db, "message_id", "message_id TEXT");
  db.exec(`
    UPDATE memories SET updated_at = created_at WHERE updated_at IS NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS memories_key ON memories(key) WHERE key IS NOT NULL;
    CREATE INDEX IF NOT EXISTS memories_kind_status ON memories(kind, status, updated_at DESC);
    CREATE INDEX IF NOT EXISTS memories_message ON memories(message_id) WHERE message_id IS NOT NULL;
  `);

  const getProfile = (key: string): string | null =>
    (db.prepare(`SELECT value FROM profile WHERE key = ?`).get(key) as { value: string } | undefined)
      ?.value ?? null;
  const setProfile = (key: string, value: string) =>
    db
      .prepare(
        `INSERT INTO profile (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .run(key, value);

  const get = (id: number): Memory | null =>
    (db.prepare(`SELECT ${COLUMNS} FROM memories WHERE id = ?`).get(id) as Memory | undefined) ?? null;
  const idForKey = (key: string): number | null =>
    (db.prepare(`SELECT id FROM memories WHERE key = ?`).get(key) as { id: number } | undefined)?.id ?? null;
  const active = (kind: MemoryKind, limit: number): Memory[] =>
    db
      .prepare(`SELECT ${COLUMNS} FROM memories WHERE kind = ? AND status = 'active' ORDER BY updated_at DESC, id DESC LIMIT ?`)
      .all(kind, limit) as Memory[];

  /** Make a proposal active; it takes its pending key, retiring whatever held that key before. */
  function activate(id: number, now: string) {
    const row = db.prepare(`SELECT pending_key FROM memories WHERE id = ?`).get(id) as { pending_key: string | null };
    if (row.pending_key) {
      db.prepare(`UPDATE memories SET key = NULL, status = 'archived', updated_at = ? WHERE key = ? AND id != ?`).run(
        now,
        row.pending_key,
        id,
      );
      db.prepare(`UPDATE memories SET key = pending_key, pending_key = NULL WHERE id = ?`).run(id);
    }
    db.prepare(`UPDATE memories SET status = 'active', updated_at = ? WHERE id = ?`).run(now, id);
  }

  return {
    /**
     * Save a memory. The same words (any case) return the existing row,
     * promoted to active if this write is active; a preference with a key
     * replaces the content under that key. A proposal never touches an
     * active row: it waits with its key on the side until accepted.
     */
    add(args: MemoryInput): Memory {
      const content = args.content.trim().slice(0, 500);
      const status = args.status ?? "active";
      let kind: MemoryKind = args.kind ?? "fact";
      const key = normalizeMemoryKey(args.key);
      if (key) kind = "preference";
      const keyHolder = key ? idForKey(key) : null;
      if (key && keyHolder != null && status === "active") {
        db.prepare(
          `UPDATE memories SET content = ?, kind = 'preference', status = 'active', agent_id = ?, thread_id = ?,
           message_id = ?, updated_at = ? WHERE id = ?`,
        ).run(content, args.agentId ?? null, args.threadId ?? null, args.messageId ?? null, args.now, keyHolder);
        return get(keyHolder)!;
      }
      const existing = db
        .prepare(`SELECT id, status FROM memories WHERE lower(content) = lower(?) ORDER BY id LIMIT 1`)
        .get(content) as { id: number; status: MemoryStatus } | undefined;
      if (existing) {
        if (status === "active" && existing.status !== "active") {
          if (existing.status === "proposed") activate(existing.id, args.now);
          else db.prepare(`UPDATE memories SET status = 'active', updated_at = ? WHERE id = ?`).run(args.now, existing.id);
        } else if (status === "proposed" && existing.status === "proposed" && args.messageId) {
          // Asked again: the newest ask is the one a "yes" answers.
          db.prepare(`UPDATE memories SET message_id = ? WHERE id = ?`).run(args.messageId, existing.id);
        }
        return get(existing.id)!;
      }
      const claimKey = key && status === "active" ? key : null;
      const pendingKey = key && status === "proposed" ? key : null;
      const result = db
        .prepare(
          `INSERT INTO memories (content, kind, status, key, pending_key, agent_id, thread_id, message_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          content,
          kind,
          status,
          claimKey,
          pendingKey,
          args.agentId ?? null,
          args.threadId ?? null,
          args.messageId ?? null,
          args.now,
          args.now,
        );
      return get(Number(result.lastInsertRowid))!;
    },

    get,

    remove(id: number): boolean {
      return db.prepare(`DELETE FROM memories WHERE id = ?`).run(id).changes > 0;
    },

    /** Newest first. Without a status, everything except archived. */
    list(args: { kind?: MemoryKind; status?: MemoryStatus; limit?: number } = {}): Memory[] {
      const where: string[] = [];
      const params: (string | number)[] = [];
      if (args.kind) {
        where.push("kind = ?");
        params.push(args.kind);
      }
      if (args.status) {
        where.push("status = ?");
        params.push(args.status);
      } else where.push("status != 'archived'");
      return db
        .prepare(
          `SELECT ${COLUMNS} FROM memories WHERE ${where.join(" AND ")} ORDER BY created_at DESC, id DESC LIMIT ?`,
        )
        .all(...params, args.limit ?? 500) as Memory[];
    },

    /** Owner edit from the Memory panel. Setting `active` on a proposal accepts it. */
    update(id: number, patch: MemoryPatch, now: string): MemoryUpdateResult {
      const current = db
        .prepare(`SELECT kind, status, key, pending_key FROM memories WHERE id = ?`)
        .get(id) as { kind: MemoryKind; status: MemoryStatus; key: string | null; pending_key: string | null } | undefined;
      if (!current) return { ok: false, error: "not-found" };
      const kind = patch.kind ?? current.kind;
      // A proposal keeps its key on the side; accepting it below claims the key.
      const proposed = current.status === "proposed";
      let key = patch.key !== undefined ? normalizeMemoryKey(patch.key) : (current.key ?? current.pending_key);
      if (kind !== "preference") key = null;
      if (key && !proposed) {
        const holder = idForKey(key);
        if (holder != null && holder !== id) return { ok: false, error: "key-taken" };
      }
      db.prepare(
        `UPDATE memories SET content = COALESCE(?, content), kind = ?, key = ?, pending_key = ?, updated_at = ? WHERE id = ?`,
      ).run(patch.content?.trim().slice(0, 500) ?? null, kind, proposed ? null : key, proposed ? key : null, now, id);
      if (patch.status === "active" && current.status === "proposed") activate(id, now);
      else if (patch.status) db.prepare(`UPDATE memories SET status = ? WHERE id = ?`).run(patch.status, id);
      return { ok: true, memory: get(id)! };
    },

    accept(id: number, now: string): MemoryUpdateResult {
      const memory = get(id);
      if (!memory) return { ok: false, error: "not-found" };
      if (memory.status !== "proposed") return { ok: false, error: "not-proposed" };
      activate(id, now);
      return { ok: true, memory: get(id)! };
    },

    reject(id: number, now: string): MemoryUpdateResult {
      const memory = get(id);
      if (!memory) return { ok: false, error: "not-found" };
      if (memory.status !== "proposed") return { ok: false, error: "not-proposed" };
      db.prepare(`UPDATE memories SET status = 'archived', updated_at = ? WHERE id = ?`).run(now, id);
      return { ok: true, memory: get(id)! };
    },

    /** Close an open task. Anything that isn't an active task is left alone. */
    completeTask(id: number, now: string): Memory | null {
      const changed = db
        .prepare(`UPDATE memories SET status = 'completed', updated_at = ? WHERE id = ? AND kind = 'task' AND status = 'active'`)
        .run(now, id).changes;
      return changed ? get(id) : null;
    },

    /** Proposals still waiting that these replies wrote. */
    proposalsFrom(messageIds: string[]): Memory[] {
      if (!messageIds.length) return [];
      return db
        .prepare(
          `SELECT ${COLUMNS} FROM memories WHERE status = 'proposed' AND message_id IN (${messageIds.map(() => "?").join(", ")})
           ORDER BY id`,
        )
        .all(...messageIds) as Memory[];
    },

    /**
     * What a turn gets to know, in layers: every active preference, every open
     * task, the best active matches for `text` among facts, developments and
     * tasks, then the newest developments. `include` adds rows the turn must
     * see (one the owner just said yes to). Proposed, completed and archived
     * rows are never recalled.
     */
    recallForTurn(text: string, args: { include?: number[] } = {}): Memory[] {
      const out = new Map<number, Memory>();
      const put = (rows: Memory[]) => {
        for (const row of rows) if (!out.has(row.id)) out.set(row.id, row);
      };
      put(active("preference", RECALL_CAPS.preferences));
      put(active("task", RECALL_CAPS.tasks));
      const query = ftsQuery(text);
      if (query) {
        put(
          db
            .prepare(
              `SELECT ${M_COLUMNS} FROM memories_fts f JOIN memories m ON m.id = f.rowid
               WHERE memories_fts MATCH ? AND m.status = 'active' AND m.kind IN ('fact', 'development', 'task')
               ORDER BY bm25(memories_fts) LIMIT ?`,
            )
            .all(query, RECALL_CAPS.matches) as Memory[],
        );
      }
      put((args.include ?? []).flatMap((id) => get(id) ?? []).filter((row) => row.status === "active"));
      put(active("development", RECALL_CAPS.developments));
      return [...out.values()];
    },

    notes: {
      indexed(): Map<string, number> {
        const rows = db.prepare(`SELECT path, mtime_ms FROM notes_index`).all() as {
          path: string;
          mtime_ms: number;
        }[];
        return new Map(rows.map((row) => [row.path, row.mtime_ms]));
      },
      replace(path: string, mtimeMs: number, chunks: string[]): void {
        db.prepare(`DELETE FROM notes_fts WHERE path = ?`).run(path);
        const insert = db.prepare(`INSERT INTO notes_fts (path, body) VALUES (?, ?)`);
        for (const chunk of chunks) insert.run(path, chunk);
        db.prepare(
          `INSERT INTO notes_index (path, mtime_ms) VALUES (?, ?)
           ON CONFLICT(path) DO UPDATE SET mtime_ms = excluded.mtime_ms`,
        ).run(path, mtimeMs);
      },
      drop(path: string): void {
        db.prepare(`DELETE FROM notes_fts WHERE path = ?`).run(path);
        db.prepare(`DELETE FROM notes_index WHERE path = ?`).run(path);
      },
      search(text: string, limit = 2): NoteChunk[] {
        const query = ftsQuery(text);
        if (!query) return [];
        return db
          .prepare(
            `SELECT path, body FROM notes_fts WHERE notes_fts MATCH ? ORDER BY bm25(notes_fts) LIMIT ?`,
          )
          .all(query, limit) as NoteChunk[];
      },
    },

    friendship: {
      get(): Friendship {
        return {
          points: Number(getProfile("capella.friendship") ?? 0),
          today: Number(getProfile("capella.friendship.today") ?? 0),
          day: getProfile("capella.friendship.day") ?? "",
        };
      },
      /** Add one point unless today's cap is reached. Returns the new state. */
      bump(day: string, dailyCap: number): Friendship & { gained: boolean } {
        const current = this.get();
        const today = current.day === day ? current.today : 0;
        if (today >= dailyCap) return { ...current, today, day, gained: false };
        const next = { points: current.points + 1, today: today + 1, day };
        setProfile("capella.friendship", String(next.points));
        setProfile("capella.friendship.today", String(next.today));
        setProfile("capella.friendship.day", day);
        return { ...next, gained: true };
      },
      reset(): Friendship {
        setProfile("capella.friendship", "0");
        setProfile("capella.friendship.today", "0");
        return this.get();
      },
    },
  };
}

export type MemoryStore = ReturnType<typeof createMemoryStore>;
