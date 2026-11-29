import type { DatabaseSync } from "node:sqlite";

export type Memory = {
  id: number;
  content: string;
  agent_id: string | null;
  thread_id: string | null;
  created_at: string;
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

    CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(path UNINDEXED, body, tokenize='trigram');
    CREATE TABLE IF NOT EXISTS notes_index (path TEXT PRIMARY KEY, mtime_ms INTEGER NOT NULL);

    CREATE TABLE IF NOT EXISTS profile (key TEXT PRIMARY KEY, value TEXT NOT NULL);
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

  return {
    add(args: { content: string; agentId?: string | null; threadId?: string | null; now: string }): Memory {
      const content = args.content.trim().slice(0, 500);
      const existing = db
        .prepare(`SELECT * FROM memories WHERE lower(content) = lower(?)`)
        .get(content) as Memory | undefined;
      if (existing) return existing;
      const result = db
        .prepare(`INSERT INTO memories (content, agent_id, thread_id, created_at) VALUES (?, ?, ?, ?)`)
        .run(content, args.agentId ?? null, args.threadId ?? null, args.now);
      return db.prepare(`SELECT * FROM memories WHERE id = ?`).get(result.lastInsertRowid) as Memory;
    },

    remove(id: number): boolean {
      return db.prepare(`DELETE FROM memories WHERE id = ?`).run(id).changes > 0;
    },

    list(limit = 200): Memory[] {
      return db
        .prepare(`SELECT * FROM memories ORDER BY created_at DESC, id DESC LIMIT ?`)
        .all(limit) as Memory[];
    },

    /** Best matches for `text`, then the newest memories, without duplicates. */
    recall(text: string, args: { matches?: number; recent?: number } = {}): Memory[] {
      const out = new Map<number, Memory>();
      const query = ftsQuery(text);
      if (query) {
        const rows = db
          .prepare(
            `SELECT m.* FROM memories_fts f JOIN memories m ON m.id = f.rowid
             WHERE memories_fts MATCH ? ORDER BY bm25(memories_fts) LIMIT ?`,
          )
          .all(query, args.matches ?? 5) as Memory[];
        for (const row of rows) out.set(row.id, row);
      }
      for (const row of this.list(args.recent ?? 3)) out.set(row.id, row);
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
