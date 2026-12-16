import type { DatabaseSync } from "node:sqlite";
import { ftsQuery, likePattern, searchTerms } from "./memory-store.ts";

/**
 * The owner's notes: things they wrote down (or asked a companion to), kept
 * word for word, listed and searched in the Notes tab. Not memories: a memory
 * is one sentence about the owner that a companion recalls on her own; a note
 * is the owner's text, edited only when they ask. Searched with the same
 * trigram FTS5 index shape as memories (`ftsQuery`).
 */
export type Note = {
  id: number;
  text: string;
  /** Who wrote it down: a companion's id, or null when the owner did (panel, menu bar). */
  agent_id: string | null;
  thread_id: string | null;
  created_at: string;
  updated_at: string;
};

type NoteChange = { change: "added" | "edited" | "deleted"; id: number };

/** Longest note, in characters. */
export const NOTE_MAX = 4000;

const COLUMNS = "n.id, n.text, n.agent_id, n.thread_id, n.created_at, n.updated_at";

/**
 * Spaces tidied inside each line, but line breaks and each line's own
 * indentation kept: a note can be an indented list.
 */
export function cleanNoteText(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => {
      const lead = line.match(/^[ \t]*/)![0];
      return `${lead}${line.slice(lead.length).replace(/[ \t\f\v]+/g, " ")}`.trimEnd();
    })
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/^(?:[ \t]*\n)+/, "")
    .trimEnd()
    .replace(/^[ \t]+(?=\S[^\n]*$)/, "");
}

export function createNoteStore(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS notes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      text TEXT NOT NULL,
      agent_id TEXT,
      thread_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS notes_updated ON notes(updated_at DESC);
    CREATE VIRTUAL TABLE IF NOT EXISTS notes_text_fts USING fts5(
      text, content='notes', content_rowid='id', tokenize='trigram'
    );
    CREATE TRIGGER IF NOT EXISTS notes_ai AFTER INSERT ON notes BEGIN
      INSERT INTO notes_text_fts(rowid, text) VALUES (new.id, new.text);
    END;
    CREATE TRIGGER IF NOT EXISTS notes_ad AFTER DELETE ON notes BEGIN
      INSERT INTO notes_text_fts(notes_text_fts, rowid, text) VALUES ('delete', old.id, old.text);
    END;
    CREATE TRIGGER IF NOT EXISTS notes_au AFTER UPDATE OF text ON notes BEGIN
      INSERT INTO notes_text_fts(notes_text_fts, rowid, text) VALUES ('delete', old.id, old.text);
      INSERT INTO notes_text_fts(rowid, text) VALUES (new.id, new.text);
    END;
  `);

  // SQLite's lower() folds ASCII only: "äb" never found "ÄB". Short words are matched with this instead,
  // the same JavaScript folding the search words get (searchTerms).
  db.function("nef_lower", { deterministic: true }, (value) => (typeof value === "string" ? value.toLowerCase() : value));

  const listeners = new Set<(change: NoteChange) => void>();
  const changed = (change: NoteChange) => {
    for (const listener of listeners) {
      try {
        listener(change);
      } catch {
        // A listener's failure never undoes the write.
      }
    }
  };
  const get = (id: number) => db.prepare(`SELECT ${COLUMNS} FROM notes n WHERE n.id = ?`).get(id) as Note | undefined;

  return {
    /** Told about every add, edit and delete, from any route or tool (the hub pushes a `notes` event). */
    subscribe(listener: (change: NoteChange) => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    get,
    /** Newest change first. */
    list(limit = 200): Note[] {
      return db.prepare(`SELECT ${COLUMNS} FROM notes n ORDER BY n.updated_at DESC, n.id DESC LIMIT ?`).all(limit) as Note[];
    },
    count(): number {
      return (db.prepare(`SELECT COUNT(*) AS n FROM notes`).get() as { n: number }).n;
    },
    /**
     * A search box (the Notes tab, her find_notes tool): every word must be in the note. Words of three
     * characters or more go through the index, best matches first; shorter ones ("tv", 「卵 パン」) are
     * matched as substrings, since the trigram index never holds them.
     */
    search(text: string, limit = 50): Note[] {
      const terms = searchTerms(text);
      if (!terms) return [];
      const likes = terms.short.map(() => `nef_lower(n.text) LIKE ? ESCAPE '\\'`);
      const patterns = terms.short.map(likePattern);
      if (!terms.fts) {
        return db
          .prepare(`SELECT ${COLUMNS} FROM notes n WHERE ${likes.join(" AND ")} ORDER BY n.updated_at DESC, n.id DESC LIMIT ?`)
          .all(...patterns, limit) as Note[];
      }
      return db
        .prepare(
          `SELECT ${COLUMNS} FROM notes_text_fts f JOIN notes n ON n.id = f.rowid
           WHERE notes_text_fts MATCH ? ${likes.map((like) => `AND ${like}`).join(" ")}
           ORDER BY bm25(notes_text_fts), n.updated_at DESC LIMIT ?`,
        )
        .all(terms.fts, ...patterns, limit) as Note[];
    },
    /**
     * Notes that may bear on what was said (a turn's recall): any word of three letters or more
     * through the index, best first; with none, a plain substring match of the whole text.
     */
    recall(text: string, limit = 50): Note[] {
      const query = ftsQuery(text);
      if (query) {
        const rows = db
          .prepare(
            `SELECT ${COLUMNS} FROM notes_text_fts f JOIN notes n ON n.id = f.rowid
             WHERE notes_text_fts MATCH ? ORDER BY bm25(notes_text_fts), n.updated_at DESC LIMIT ?`,
          )
          .all(query, limit) as Note[];
        if (rows.length) return rows;
      }
      const needle = text.trim().toLowerCase();
      if (!needle) return [];
      const like = `%${needle.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      return db
        .prepare(`SELECT ${COLUMNS} FROM notes n WHERE nef_lower(n.text) LIKE ? ESCAPE '\\' ORDER BY n.updated_at DESC LIMIT ?`)
        .all(like, limit) as Note[];
    },
    add(args: { text: string; agentId?: string | null; threadId?: string | null; now: string }): Note {
      const row = db
        .prepare(`INSERT INTO notes (text, agent_id, thread_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?) RETURNING id`)
        .get(args.text, args.agentId ?? null, args.threadId ?? null, args.now, args.now) as { id: number };
      changed({ change: "added", id: row.id });
      return get(row.id)!;
    },
    /** Null when there's no such note. The same words again changes nothing and tells no one. */
    update(id: number, text: string, now: string): Note | null {
      const current = get(id);
      if (!current) return null;
      if (current.text === text) return current;
      db.prepare(`UPDATE notes SET text = ?, updated_at = ? WHERE id = ?`).run(text, now, id);
      changed({ change: "edited", id });
      return get(id)!;
    },
    remove(id: number): Note | null {
      const current = get(id);
      if (!current) return null;
      db.prepare(`DELETE FROM notes WHERE id = ?`).run(id);
      changed({ change: "deleted", id });
      return current;
    },
  };
}
