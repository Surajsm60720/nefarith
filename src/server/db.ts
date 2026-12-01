import { mkdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type { Config } from "./config.ts";
import { createGlossStore } from "./gloss.ts";
import { createMemoryStore } from "./memory-store.ts";
import type { UsageEventInput, UsageKind } from "./usage.ts";

export type Thread = {
  id: string;
  title: string;
  long_session: number;
  active_agent_id: string;
  voice_locale: string;
  created_at: string;
  updated_at: string;
};

/** How the owner's words arrived. Assistant replies keep the default. */
export type MessageSource = "typed" | "voice";

export type Message = {
  id: string;
  thread_id: string;
  role: "user" | "assistant";
  content: string;
  emotion: string | null;
  model: string | null;
  sentences: string | null;
  agent_id: string | null;
  /** Defaults to "typed" when omitted. */
  source?: MessageSource;
  /** How the companion felt as she answered (src/server/mood.ts). Null for the owner and older replies. */
  mood?: string | null;
  /** 0–1, with `mood`. */
  mood_intensity?: number | null;
  /** Her mood line as she wrote it ("happy 0.6"), when she wrote one. Replayed in her history; `mood` may differ (an override). */
  mood_line?: string | null;
  created_at: string;
};

export type UsageEvent = UsageEventInput;

export type Db = ReturnType<typeof openDb>;

function ensureColumn(db: DatabaseSync, table: string, column: string, ddl: string) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  if (!columns.some((entry) => entry.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
  }
}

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

    CREATE TABLE IF NOT EXISTS usage_events (
      id TEXT PRIMARY KEY,
      created_at TEXT NOT NULL,
      kind TEXT NOT NULL,
      thread_id TEXT,
      message_id TEXT,
      agent_id TEXT,
      provider TEXT,
      model TEXT,
      ok INTEGER NOT NULL DEFAULT 1,
      latency_ms INTEGER,
      ttft_ms INTEGER,
      input_tokens INTEGER,
      output_tokens INTEGER,
      chars INTEGER,
      detail TEXT,
      meta TEXT
    );

    CREATE INDEX IF NOT EXISTS usage_events_created
      ON usage_events(created_at DESC);
    CREATE INDEX IF NOT EXISTS usage_events_kind_created
      ON usage_events(kind, created_at DESC);
  `);

  ensureColumn(db, "messages", "sentences", "sentences TEXT");
  ensureColumn(db, "messages", "agent_id", "agent_id TEXT");
  ensureColumn(db, "messages", "source", "source TEXT NOT NULL DEFAULT 'typed'");
  ensureColumn(db, "messages", "mood", "mood TEXT");
  ensureColumn(db, "messages", "mood_intensity", "mood_intensity REAL");
  ensureColumn(db, "messages", "mood_line", "mood_line TEXT");
  ensureColumn(db, "threads", "active_agent_id", "active_agent_id TEXT NOT NULL DEFAULT 'nef'");
  ensureColumn(db, "threads", "voice_locale", "voice_locale TEXT NOT NULL DEFAULT 'en'");
  db.exec(`UPDATE threads SET active_agent_id = 'nef' WHERE active_agent_id IS NULL OR active_agent_id = ''`);
  db.exec(`UPDATE threads SET voice_locale = 'en' WHERE voice_locale IS NULL OR voice_locale = ''`);

  const memory = createMemoryStore(db);
  /** English for Japanese lines: display only, never read into a model turn. */
  const glosses = createGlossStore(db);

  return {
    memory,
    glosses,

    listThreads(): Thread[] {
      return db
        .prepare(
          `SELECT id, title, long_session, active_agent_id, voice_locale, created_at, updated_at
           FROM threads
           ORDER BY updated_at DESC`,
        )
        .all() as Thread[];
    },

    getThread(id: string): Thread | undefined {
      return db
        .prepare(
          `SELECT id, title, long_session, active_agent_id, voice_locale, created_at, updated_at
           FROM threads WHERE id = ?`,
        )
        .get(id) as Thread | undefined;
    },

    createThread(id: string, title: string, now: string, activeAgentId = "nef"): Thread {
      db.prepare(
        `INSERT INTO threads (id, title, long_session, active_agent_id, voice_locale, created_at, updated_at)
         VALUES (?, ?, 0, ?, 'en', ?, ?)`,
      ).run(id, title, activeAgentId, now, now);
      return this.getThread(id)!;
    },

    setLongSession(id: string, longSession: boolean, now: string): Thread | undefined {
      const result = db
        .prepare(`UPDATE threads SET long_session = ?, updated_at = ? WHERE id = ?`)
        .run(longSession ? 1 : 0, now, id);
      if (result.changes === 0) return undefined;
      return this.getThread(id);
    },

    setVoiceLocale(id: string, voiceLocale: string, now: string): Thread | undefined {
      const result = db
        .prepare(`UPDATE threads SET voice_locale = ?, updated_at = ? WHERE id = ?`)
        .run(voiceLocale, now, id);
      if (result.changes === 0) return undefined;
      return this.getThread(id);
    },

    setActiveAgent(id: string, agentId: string, now: string): Thread | undefined {
      const result = db
        .prepare(`UPDATE threads SET active_agent_id = ?, updated_at = ? WHERE id = ?`)
        .run(agentId, now, id);
      if (result.changes === 0) return undefined;
      return this.getThread(id);
    },

    touchThread(id: string, now: string, title?: string): void {
      if (title) {
        db.prepare(`UPDATE threads SET updated_at = ?, title = ? WHERE id = ?`).run(now, title, id);
      } else {
        db.prepare(`UPDATE threads SET updated_at = ? WHERE id = ?`).run(now, id);
      }
    },

    listMessages(threadId: string): Message[] {
      return db
        .prepare(
          `SELECT id, thread_id, role, content, emotion, model, sentences, agent_id, source, mood, mood_intensity, mood_line, created_at
           FROM messages
           WHERE thread_id = ?
           ORDER BY created_at ASC`,
        )
        .all(threadId) as Message[];
    },

    getMessage(id: string): Message | undefined {
      return db
        .prepare(
          `SELECT id, thread_id, role, content, emotion, model, sentences, agent_id, source, mood, mood_intensity, mood_line, created_at
           FROM messages WHERE id = ?`,
        )
        .get(id) as Message | undefined;
    },

    lastAssistantMessage(threadId: string): Message | undefined {
      return db
        .prepare(
          `SELECT id, thread_id, role, content, emotion, model, sentences, agent_id, source, mood, mood_intensity, mood_line, created_at
           FROM messages
           WHERE thread_id = ? AND role = 'assistant'
           ORDER BY created_at DESC
           LIMIT 1`,
        )
        .get(threadId) as Message | undefined;
    },

    addMessage(message: Message): void {
      db.prepare(
        `INSERT INTO messages (id, thread_id, role, content, emotion, model, sentences, agent_id, source, mood, mood_intensity, mood_line, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        message.id,
        message.thread_id,
        message.role,
        message.content,
        message.emotion,
        message.model,
        message.sentences,
        message.agent_id,
        message.source ?? "typed",
        message.mood ?? null,
        message.mood_intensity ?? null,
        message.mood_line ?? null,
        message.created_at,
      );
    },

    addUsageEvent(event: UsageEventInput): void {
      db.prepare(
        `INSERT INTO usage_events (
           id, created_at, kind, thread_id, message_id, agent_id, provider, model,
           ok, latency_ms, ttft_ms, input_tokens, output_tokens, chars, detail, meta
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        event.id,
        event.created_at,
        event.kind,
        event.thread_id,
        event.message_id,
        event.agent_id,
        event.provider,
        event.model,
        event.ok,
        event.latency_ms,
        event.ttft_ms,
        event.input_tokens,
        event.output_tokens,
        event.chars,
        event.detail,
        event.meta,
      );
    },

    listUsageEvents(args: { limit?: number; kind?: UsageKind | null; since?: string | null } = {}): UsageEvent[] {
      const limit = Math.min(Math.max(args.limit ?? 100, 1), 500);
      if (args.kind && args.since) {
        return db
          .prepare(
            `SELECT * FROM usage_events
             WHERE kind = ? AND created_at >= ?
             ORDER BY created_at DESC
             LIMIT ?`,
          )
          .all(args.kind, args.since, limit) as UsageEvent[];
      }
      if (args.kind) {
        return db
          .prepare(
            `SELECT * FROM usage_events
             WHERE kind = ?
             ORDER BY created_at DESC
             LIMIT ?`,
          )
          .all(args.kind, limit) as UsageEvent[];
      }
      if (args.since) {
        return db
          .prepare(
            `SELECT * FROM usage_events
             WHERE created_at >= ?
             ORDER BY created_at DESC
             LIMIT ?`,
          )
          .all(args.since, limit) as UsageEvent[];
      }
      return db
        .prepare(
          `SELECT * FROM usage_events
           ORDER BY created_at DESC
           LIMIT ?`,
        )
        .all(limit) as UsageEvent[];
    },

    close(): void {
      db.close();
    },
  };
}
