import { mkdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type { Config } from "./config.ts";

export type Thread = {
  id: string;
  title: string;
  long_session: number;
  created_at: string;
  updated_at: string;
};

export type Message = {
  id: string;
  thread_id: string;
  role: "user" | "assistant";
  content: string;
  emotion: string | null;
  model: string | null;
  created_at: string;
};

export type Db = ReturnType<typeof openDb>;

export function openDb(cfg: Config) {
  mkdirSync(cfg.dataDir, { recursive: true });
  const db = new DatabaseSync(cfg.dbPath);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec(`
    CREATE TABLE IF NOT EXISTS threads (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      long_session INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
      role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
      content TEXT NOT NULL,
      emotion TEXT,
      model TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS messages_thread_created
      ON messages(thread_id, created_at);
  `);

  return {
    listThreads(): Thread[] {
      return db
        .prepare(
          `SELECT id, title, long_session, created_at, updated_at
           FROM threads
           ORDER BY updated_at DESC`,
        )
        .all() as Thread[];
    },

    getThread(id: string): Thread | undefined {
      return db
        .prepare(
          `SELECT id, title, long_session, created_at, updated_at
           FROM threads WHERE id = ?`,
        )
        .get(id) as Thread | undefined;
    },

    createThread(id: string, title: string, now: string): Thread {
      db.prepare(
        `INSERT INTO threads (id, title, long_session, created_at, updated_at)
         VALUES (?, ?, 0, ?, ?)`,
      ).run(id, title, now, now);
      return this.getThread(id)!;
    },

    setLongSession(id: string, longSession: boolean, now: string): Thread | undefined {
      const result = db
        .prepare(
          `UPDATE threads SET long_session = ?, updated_at = ? WHERE id = ?`,
        )
        .run(longSession ? 1 : 0, now, id);
      if (result.changes === 0) return undefined;
      return this.getThread(id);
    },

    touchThread(id: string, now: string, title?: string): void {
      if (title) {
        db.prepare(`UPDATE threads SET updated_at = ?, title = ? WHERE id = ?`).run(
          now,
          title,
          id,
        );
      } else {
        db.prepare(`UPDATE threads SET updated_at = ? WHERE id = ?`).run(now, id);
      }
    },

    listMessages(threadId: string): Message[] {
      return db
        .prepare(
          `SELECT id, thread_id, role, content, emotion, model, created_at
           FROM messages
           WHERE thread_id = ?
           ORDER BY created_at ASC`,
        )
        .all(threadId) as Message[];
    },

    getMessage(id: string): Message | undefined {
      return db
        .prepare(
          `SELECT id, thread_id, role, content, emotion, model, created_at
           FROM messages WHERE id = ?`,
        )
        .get(id) as Message | undefined;
    },

    lastAssistantMessage(threadId: string): Message | undefined {
      return db
        .prepare(
          `SELECT id, thread_id, role, content, emotion, model, created_at
           FROM messages
           WHERE thread_id = ? AND role = 'assistant'
           ORDER BY created_at DESC
           LIMIT 1`,
        )
        .get(threadId) as Message | undefined;
    },

    addMessage(message: Message): void {
      db.prepare(
        `INSERT INTO messages (id, thread_id, role, content, emotion, model, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        message.id,
        message.thread_id,
        message.role,
        message.content,
        message.emotion,
        message.model,
        message.created_at,
      );
    },

    close(): void {
      db.close();
    },
  };
}
