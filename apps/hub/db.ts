import { createNotifyStore } from "./notify/store.ts";
import { createSettingsStore, settingsEnvFrom } from "./settings.ts";
import { privateDir, privateFiles, sqliteFiles } from "./file-modes.ts";
import { resolve } from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import type { Config } from "./config.ts";
import { createGlossStore } from "./gloss.ts";
import { createMemoryStore } from "./memory-store.ts";
import { createNoteStore } from "./note-store.ts";
import { createConnectors } from "./connectors/gateway.ts";
import { BUILTIN_CONNECTORS } from "./connectors/registry.ts";
import { createConnectorSecrets } from "./connectors/secrets.ts";
import { createConnectorStore } from "./connectors/store.ts";
import type { ConnectorAdapter } from "./connectors/types.ts";
import type { ManifestFetch } from "./connectors/manifest.ts";
import { createReminderStore } from "./reminders.ts";
import { createHeldSaves } from "./held-saves.ts";
import { createDeviceStore } from "./devices.ts";
import type { UsageEventInput, UsageKind } from "./usage.ts";

export type Thread = {
  id: string;
  title: string;
  /** Unused since 9 Dec 2026 (it picked the deeper model); kept so older chats read the same. */
  long_session: number;
  active_agent_id: string;
  voice_locale: string;
  created_at: string;
  updated_at: string;
  /** 1 once the owner named the chat; the first message no longer sets the title. */
  title_set?: number;
  /** 1 for a roundtable: all five are present and answer together (roundtable.ts). */
  roundtable?: number;
};

/** A chat as the Past chats list shows it. */
export type ThreadSummary = Thread & {
  /** The newest message, or when the chat was made if it has none. */
  last_active_at: string;
  message_count: number;
};

/** How much of a chat's newest message the Chats list gets, and how many reply moods. */
const PREVIEW_CHARS = 120;
const MOOD_STRIP = 12;

/** A chat's last line and mood strip for the Chats list (`threadPreviews`, GET /api/threads). */
type ThreadPreview = {
  preview: string;
  preview_role: Message["role"];
  preview_agent_id: string | null;
  /** The last up-to-12 replies' moods, oldest first. */
  moods: (string | null)[];
};

/** One line, at most PREVIEW_CHARS, cut at a word with an ellipsis. */
function previewText(content: string): string {
  const flat = content.replace(/\s+/g, " ").trim();
  if (flat.length <= PREVIEW_CHARS) return flat;
  const cut = flat.slice(0, PREVIEW_CHARS - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > PREVIEW_CHARS * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** A chat found by search (`searchThreads`): the newest matching message rides along. */
export type ThreadSearchHit = Thread & {
  last_active_at: string;
  title_match: number;
  message_id: string | null;
  message_content: string | null;
  message_role: "user" | "assistant" | null;
  message_agent_id: string | null;
  message_at: string | null;
  hits: number;
};

/** What a purge removed: whole chats and the messages in them. */
type Purged = { threadIds: string[]; messageIds: string[] };

/** How the owner's words arrived. Assistant replies keep the default. */
type MessageSource = "typed" | "voice";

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
  /** How the companion felt as she answered (apps/hub/mood.ts). Null for the owner and older replies. */
  mood?: string | null;
  /** 0–1, with `mood`. */
  mood_intensity?: number | null;
  /** Her mood line as she wrote it ("happy 0.6"), when she wrote one. Replayed in her history; `mood` may differ (an override). */
  mood_line?: string | null;
  /** The owner's message she looked at their screen or them for (capture.ts); never the picture itself. */
  look?: "screen" | "camera" | null;
  /** 1 for a reply the owner cut off (interrupt.ts): its content is only what they heard. */
  cut_off?: number;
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

const THREAD_COLUMNS =
  "t.id, t.title, t.long_session, t.active_agent_id, t.voice_locale, t.created_at, t.updated_at, t.title_set, t.roundtable";

const unique = (ids: string[]) => [...new Set(ids)];

/**
 * `connectorAdapters`: the connectors this hub has (tests and throwaway hubs add made-up ones); the built-in ones by default.
 * `manifestFetch`: how connectors from manifest files reach their service (tests stand in for it); the fetch guard by default.
 */
/** Distinct statements kept compiled; past it the one used longest ago goes (SQL built per call, like an IN list, stays bounded). */
const STATEMENTS_KEPT = 300;

/**
 * `db.prepare` keeps what it compiles, by its SQL: a turn asks the same ~75 questions, and compiling
 * one costs ~25 times running it (9 µs against 0.3 µs). Statements here are only ever run to the end
 * at once (`get`, `all`, `run`; nothing holds an `iterate`), so handing out the same one is safe.
 */
function keepStatements(db: DatabaseSync): void {
  const compile = db.prepare.bind(db);
  const kept = new Map<string, StatementSync>();
  db.prepare = ((sql: string) => {
    let statement = kept.get(sql);
    if (statement) {
      kept.delete(sql);
    } else {
      statement = compile(sql);
      if (kept.size >= STATEMENTS_KEPT) kept.delete(kept.keys().next().value!);
    }
    kept.set(sql, statement);
    return statement;
  }) as DatabaseSync["prepare"];
}

/**
 * `read`'s answer, read again only after this connection wrote something (`total_changes()`). For
 * questions asked many times a turn whose answer rarely changes, like the owner's names for the cast.
 * Every write the hub makes goes through this one connection.
 */
function writeCount(db: DatabaseSync): number {
  return (db.prepare("SELECT total_changes() AS n").get() as { n: number }).n;
}

function untilWrite<T>(db: DatabaseSync, read: () => T): () => T {
  let seen = -1;
  let value: T;
  return () => {
    const changes = writeCount(db);
    if (changes !== seen) {
      value = read();
      seen = changes;
    }
    return value;
  };
}

export function openDb(cfg: Config, opts: { connectorAdapters?: readonly ConnectorAdapter[]; manifestFetch?: ManifestFetch } = {}) {
  // The owner's alone (file-modes.ts): the folder 0700, the database and its WAL/SHM files 0600.
  privateDir(cfg.dataDir);
  const db = new DatabaseSync(cfg.dbPath);
  keepStatements(db);
  db.exec("PRAGMA journal_mode = WAL;");
  privateFiles(sqliteFiles(cfg.dbPath));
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
  ensureColumn(db, "messages", "look", "look TEXT");
  // Unused since the lock and voice recognition were removed (11 Dec); kept so existing rows stay as they are.
  ensureColumn(db, "messages", "is_private", "is_private INTEGER NOT NULL DEFAULT 1");
  ensureColumn(db, "messages", "from_guest", "from_guest INTEGER NOT NULL DEFAULT 0");
  // A reply the owner cut off by talking over her (interrupt.ts).
  ensureColumn(db, "messages", "cut_off", "cut_off INTEGER NOT NULL DEFAULT 0");
  // The lock and voice recognition were removed (11 Dec); their tables go, with the passcode and voice samples.
  db.exec(`
    DROP TABLE IF EXISTS voice_samples;
    DROP TABLE IF EXISTS voice_profiles;
    DROP TABLE IF EXISTS lock_state;
  `);
  ensureColumn(db, "threads", "active_agent_id", "active_agent_id TEXT NOT NULL DEFAULT 'nef'");
  ensureColumn(db, "threads", "voice_locale", "voice_locale TEXT NOT NULL DEFAULT 'en'");
  ensureColumn(db, "threads", "title_set", "title_set INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "threads", "roundtable", "roundtable INTEGER NOT NULL DEFAULT 0");
  // Usage detail for the cost study (9 Dec 2026): cache tokens, characters in, seconds of audio.
  ensureColumn(db, "usage_events", "cache_read_tokens", "cache_read_tokens INTEGER");
  ensureColumn(db, "usage_events", "cache_write_tokens", "cache_write_tokens INTEGER");
  ensureColumn(db, "usage_events", "cache_write_1h_tokens", "cache_write_1h_tokens INTEGER");
  ensureColumn(db, "usage_events", "chars_in", "chars_in INTEGER");
  ensureColumn(db, "usage_events", "audio_ms", "audio_ms INTEGER");
  // Set when the owner deletes a chat; the row stays for the undo window, then is purged.
  ensureColumn(db, "threads", "deleted_at", "deleted_at TEXT");
  db.exec(`UPDATE threads SET active_agent_id = 'nef' WHERE active_agent_id IS NULL OR active_agent_id = ''`);
  db.exec(`UPDATE threads SET voice_locale = 'en' WHERE voice_locale IS NULL OR voice_locale = ''`);

  const memory = createMemoryStore(db);
  /** English for Japanese lines: display only, never read into a model turn. */
  const glosses = createGlossStore(db);
  /** "Remind me to…": pending, fired, done and cancelled reminders (reminders.ts). */
  const reminders = createReminderStore(db);
  /** The owner's notes, word for word: the Notes tab and the note tools (note-store.ts). */
  const notes = createNoteStore(db);
  const settings = createSettingsStore(db, settingsEnvFrom(process.env));
  /** Phones and browsers linked to this hub, by token hash (devices.ts), and the hub's own id. */
  const devices = createDeviceStore(db);
  /** Outside services she can read from, through the hub's gateway (connectors/). Tokens stay in memory. */
  const connectors = createConnectors({
    store: createConnectorStore(db),
    secrets: createConnectorSecrets(process.env),
    adapters: opts.connectorAdapters ?? BUILTIN_CONNECTORS,
    ...(opts.manifestFetch ? { manifestFetch: opts.manifestFetch } : {}),
    // Files never reads or writes the repo, the hub's data or its database; edited files' copies wait here for undo.
    files: { backupDir: resolve(cfg.dataDir, "file-backups"), protect: [cfg.root, cfg.dataDir, cfg.dbPath] },
    // MCP servers on this Mac each run in a folder of their own under the data folder (docs/apps/mcp.md).
    mcpDir: resolve(cfg.dataDir, "mcp"),
    devices: { name: (id) => devices.get(id)?.name ?? null, linked: (id) => devices.linked(id) },
    master: () => {
      const { value, source } = settings.resolve().connectors;
      return { enabled: value === "on", source: source === "owner" ? "setting" : source };
    },
  });

  function inTransaction<T>(work: () => T): T {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  const store = {
    memory,
    glosses,
    reminders,
    notes,
    settings,
    connectors,
    devices,
    /** Notes and reminders asked for in a turn that read a file or the screen, waiting for the owner's yes (held-saves.ts). */
    heldSaves: createHeldSaves(),
    /** What the phone is told, and the owner's choices about it (notify/). */
    notify: createNotifyStore(db),
    /** Run `work` as one transaction: all of it lands or none of it. Not nestable. */
    inTransaction,
    /** `read`, asked again only after a write (`untilWrite`). */
    untilWrite: <T>(read: () => T) => untilWrite(db, read),
    /** Rows this hub has written since it opened the database: unchanged means nothing changed. */
    writeCount: () => writeCount(db),

    /**
     * Each visible chat's id and last activity, for reading other chats' state each turn
     * (`riskElsewhere`): from the messages index, without counting every message like `listThreads`.
     */
    threadActivity(): { id: string; last_active_at: string }[] {
      return db
        .prepare(
          `SELECT t.id, COALESCE((SELECT MAX(m.created_at) FROM messages m WHERE m.thread_id = t.id), t.created_at) AS last_active_at
           FROM threads t
           WHERE t.deleted_at IS NULL`,
        )
        .all() as { id: string; last_active_at: string }[];
    },

    /** Chats the owner can see, newest activity first. Deleted ones never show. */
    listThreads(): ThreadSummary[] {
      return db
        .prepare(
          `SELECT ${THREAD_COLUMNS},
             COALESCE(MAX(m.created_at), t.created_at) AS last_active_at,
             COUNT(m.id) AS message_count
           FROM threads t LEFT JOIN messages m ON m.thread_id = t.id
           WHERE t.deleted_at IS NULL
           GROUP BY t.id
           ORDER BY t.updated_at DESC`,
        )
        .all() as ThreadSummary[];
    },

    /**
     * For the Chats list, in one query: each chat's newest message (cut to `PREVIEW_CHARS`, its role and
     * companion) and the moods of its last `MOOD_STRIP` replies, oldest first (null where a reply had none).
     * Chats with no messages are left out.
     */
    threadPreviews(): Map<string, ThreadPreview> {
      const rows = db
        .prepare(
          `WITH ranked AS (
             SELECT m.thread_id, m.role, m.agent_id, m.content, m.mood, m.created_at, m.rowid AS r,
                    ROW_NUMBER() OVER (PARTITION BY m.thread_id ORDER BY m.created_at DESC, m.rowid DESC) AS n,
                    ROW_NUMBER() OVER (PARTITION BY m.thread_id, m.role ORDER BY m.created_at DESC, m.rowid DESC) AS nr
             FROM messages m JOIN threads t ON t.id = m.thread_id
             WHERE t.deleted_at IS NULL
           )
           SELECT thread_id, role, agent_id, mood, n, nr,
                  CASE WHEN n = 1 THEN substr(content, 1, ?) END AS content
           FROM ranked
           WHERE n = 1 OR (role = 'assistant' AND nr <= ?)
           ORDER BY thread_id, created_at ASC, r ASC`,
        )
        .all(PREVIEW_CHARS * 2, MOOD_STRIP) as { thread_id: string; role: Message["role"]; agent_id: string | null; mood: string | null; n: number; nr: number; content: string | null }[];
      const previews = new Map<string, ThreadPreview>();
      for (const row of rows) {
        let entry = previews.get(row.thread_id);
        if (!entry) {
          entry = { preview: "", preview_role: row.role, preview_agent_id: null, moods: [] };
          previews.set(row.thread_id, entry);
        }
        if (row.n === 1) {
          entry.preview = previewText(row.content ?? "");
          entry.preview_role = row.role;
          entry.preview_agent_id = row.agent_id;
        }
        if (row.role === "assistant" && row.nr <= MOOD_STRIP) entry.moods.push(row.mood ?? null);
      }
      return previews;
    },

    /**
     * Chats whose title or messages contain `query` (case-insensitive for ASCII), title matches
     * first, then newest activity. Each carries its newest matching message and how many matched.
     */
    searchThreads(query: string, limit = 50): ThreadSearchHit[] {
      const like = `%${query.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
      return db
        .prepare(
          `WITH hits AS (
             SELECT m.thread_id, m.id, m.content, m.role, m.agent_id, m.created_at,
                    ROW_NUMBER() OVER (PARTITION BY m.thread_id ORDER BY m.created_at DESC, m.rowid DESC) AS n,
                    COUNT(*) OVER (PARTITION BY m.thread_id) AS hits
             FROM messages m
             WHERE m.content LIKE ? ESCAPE '\\'
           )
           SELECT ${THREAD_COLUMNS},
             COALESCE((SELECT MAX(created_at) FROM messages WHERE thread_id = t.id), t.created_at) AS last_active_at,
             (t.title LIKE ? ESCAPE '\\') AS title_match,
             h.id AS message_id, h.content AS message_content, h.role AS message_role,
             h.agent_id AS message_agent_id, h.created_at AS message_at, COALESCE(h.hits, 0) AS hits
           FROM threads t LEFT JOIN hits h ON h.thread_id = t.id AND h.n = 1
           WHERE t.deleted_at IS NULL AND (t.title LIKE ? ESCAPE '\\' OR h.id IS NOT NULL)
           ORDER BY title_match DESC, COALESCE(h.created_at, t.updated_at) DESC
           LIMIT ?`,
        )
        .all(like, like, like, limit) as ThreadSearchHit[];
    },

    /** A live chat; a deleted one (even inside its undo window) reads as missing. */
    getThread(id: string): Thread | undefined {
      return db.prepare(`SELECT ${THREAD_COLUMNS} FROM threads t WHERE t.id = ? AND t.deleted_at IS NULL`).get(id) as
        | Thread
        | undefined;
    },

    /** Any chat still in the database, deleted or not, with when it was deleted. */
    findThread(id: string): (Thread & { deleted_at: string | null }) | undefined {
      return db.prepare(`SELECT ${THREAD_COLUMNS}, t.deleted_at FROM threads t WHERE t.id = ?`).get(id) as
        | (Thread & { deleted_at: string | null })
        | undefined;
    },

    /** `voiceLocale`: the house reply language's start for a new chat (settings.ts `newThreadLocale`). */
    createThread(id: string, title: string, now: string, activeAgentId = "nef", voiceLocale: "en" | "jp" = "en", roundtable = false): Thread {
      db.prepare(
        `INSERT INTO threads (id, title, long_session, active_agent_id, voice_locale, created_at, updated_at, roundtable)
         VALUES (?, ?, 0, ?, ?, ?, ?, ?)`,
      ).run(id, title, activeAgentId, voiceLocale, now, now, roundtable ? 1 : 0);
      return this.getThread(id)!;
    },

    /**
     * What the model replies in every roundtable cost since `since` (ISO), from their usage events'
     * estimates; a reply with no estimate counts as `unpriced` (roundtable.ts).
     */
    roundtableSpendSince(since: string, unpriced: number): number {
      const row = db
        .prepare(
          `SELECT COALESCE(SUM(COALESCE(
               CASE WHEN json_valid(u.meta) THEN json_extract(u.meta, '$.estimatedUsd') END, ?)), 0) AS usd
           FROM usage_events u JOIN threads t ON t.id = u.thread_id
           WHERE t.roundtable = 1 AND (u.kind = 'llm' OR (u.kind = 'error' AND u.model IS NOT NULL)) AND u.created_at >= ?`,
        )
        .get(unpriced, since) as { usd: number | null } | undefined;
      return Number(row?.usd ?? 0);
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

    /** The owner's name for a chat. Doesn't move it in the list. */
    renameThread(id: string, title: string): Thread | undefined {
      const result = db
        .prepare(`UPDATE threads SET title = ?, title_set = 1 WHERE id = ? AND deleted_at IS NULL`)
        .run(title, id);
      if (result.changes === 0) return undefined;
      return this.getThread(id);
    },

    /** Live chats whose last activity is before `cutoff` (ISO). */
    threadIdsInactiveSince(cutoff: string): string[] {
      const rows = db
        .prepare(
          `SELECT t.id FROM threads t LEFT JOIN messages m ON m.thread_id = t.id
           WHERE t.deleted_at IS NULL
           GROUP BY t.id
           HAVING COALESCE(MAX(m.created_at), t.created_at) < ?`,
        )
        .all(cutoff) as { id: string }[];
      return rows.map((row) => row.id);
    },

    /** Mark chats deleted. Returns the ids that were live and now aren't. */
    softDeleteThreads(ids: string[], now: string): string[] {
      return inTransaction(() => {
        const mark = db.prepare(`UPDATE threads SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL`);
        return unique(ids).filter((id) => mark.run(now, id).changes > 0);
      });
    },

    /** Chats waiting out their undo window, oldest deletion first. */
    listDeletedThreads(): { id: string; title: string; deleted_at: string }[] {
      return db
        .prepare(`SELECT id, title, deleted_at FROM threads WHERE deleted_at IS NOT NULL ORDER BY deleted_at ASC, id ASC`)
        .all() as { id: string; title: string; deleted_at: string }[];
    },

    /** Every message id in these chats, deleted or not. */
    messageIdsIn(threadIds: string[]): string[] {
      const of = db.prepare(`SELECT id FROM messages WHERE thread_id = ?`);
      return unique(threadIds).flatMap((id) => (of.all(id) as { id: string }[]).map((row) => row.id));
    },

    /** Bring deleted chats back while they are still in their undo window. Returns the ids restored. */
    restoreThreads(ids: string[]): string[] {
      return inTransaction(() => {
        const unmark = db.prepare(`UPDATE threads SET deleted_at = NULL WHERE id = ? AND deleted_at IS NOT NULL`);
        return unique(ids).filter((id) => unmark.run(id).changes > 0);
      });
    },

    /**
     * Remove chats deleted at or before `before` (all deleted chats when omitted):
     * their messages, glosses and gloss failures go, and so do memory proposals
     * from them nobody answered. Saved memories stay (they belong to the house)
     * with their link to the chat and message cleared. Usage
     * events stay untouched, thread and message ids included, so cost history
     * still adds up.
     */
    purgeDeletedThreads(before?: string): Purged {
      return inTransaction(() => {
        const threads = (
          before
            ? db.prepare(`SELECT id FROM threads WHERE deleted_at IS NOT NULL AND deleted_at <= ?`).all(before)
            : db.prepare(`SELECT id FROM threads WHERE deleted_at IS NOT NULL`).all()
        ) as { id: string }[];
        const purged: Purged = { threadIds: [], messageIds: [] };
        const messagesOf = db.prepare(`SELECT id FROM messages WHERE thread_id = ?`);
        // A proposal from this chat can never be answered now; accepted memories stay, unlinked.
        const dropProposals = db.prepare(
          `DELETE FROM memories WHERE status = 'proposed'
             AND (thread_id = ? OR message_id IN (SELECT id FROM messages WHERE thread_id = ?))`,
        );
        const unlinkMemories = db.prepare(`UPDATE memories SET thread_id = NULL WHERE thread_id = ?`);
        const unlinkMemoryMessages = db.prepare(
          `UPDATE memories SET message_id = NULL WHERE message_id IN (SELECT id FROM messages WHERE thread_id = ?)`,
        );
        const dropGlosses = db.prepare(`DELETE FROM glosses WHERE message_id IN (SELECT id FROM messages WHERE thread_id = ?)`);
        const dropGlossFailures = db.prepare(
          `DELETE FROM gloss_failures WHERE message_id IN (SELECT id FROM messages WHERE thread_id = ?)`,
        );
        const dropMessages = db.prepare(`DELETE FROM messages WHERE thread_id = ?`);
        const dropThread = db.prepare(`DELETE FROM threads WHERE id = ?`);
        for (const { id } of threads) {
          purged.messageIds.push(...(messagesOf.all(id) as { id: string }[]).map((row) => row.id));
          dropProposals.run(id, id);
          unlinkMemories.run(id);
          unlinkMemoryMessages.run(id);
          dropGlosses.run(id);
          dropGlossFailures.run(id);
          dropMessages.run(id);
          dropThread.run(id);
          purged.threadIds.push(id);
        }
        return purged;
      });
    },

    touchThread(id: string, now: string, title?: string): void {
      if (title) {
        // An owner-set name wins over the first-message title.
        db.prepare(`UPDATE threads SET updated_at = ?, title = CASE WHEN title_set = 1 THEN title ELSE ? END WHERE id = ?`).run(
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
          `SELECT id, thread_id, role, content, emotion, model, sentences, agent_id, source, mood, mood_intensity, mood_line, look, cut_off, created_at
           FROM messages
           WHERE thread_id = ?
           ORDER BY created_at ASC`,
        )
        .all(threadId) as Message[];
    },

    getMessage(id: string): Message | undefined {
      return db
        .prepare(
          `SELECT id, thread_id, role, content, emotion, model, sentences, agent_id, source, mood, mood_intensity, mood_line, look, cut_off, created_at
           FROM messages
           WHERE id = ? AND thread_id IN (SELECT id FROM threads WHERE deleted_at IS NULL)`,
        )
        .get(id) as Message | undefined;
    },

    /** The chat's newest message (listMessages' last), without reading the rest. */
    lastMessage(threadId: string): Message | undefined {
      return db
        .prepare(
          `SELECT id, thread_id, role, content, emotion, model, sentences, agent_id, source, mood, mood_intensity, mood_line, look, cut_off, created_at
           FROM messages
           WHERE thread_id = ?
           ORDER BY created_at DESC, rowid DESC
           LIMIT 1`,
        )
        .get(threadId) as Message | undefined;
    },

    lastAssistantMessage(threadId: string): Message | undefined {
      return db
        .prepare(
          `SELECT id, thread_id, role, content, emotion, model, sentences, agent_id, source, mood, mood_intensity, mood_line, look, cut_off, created_at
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

    /** A reply the owner cut off keeps only what they heard (interrupt.ts). */
    cutMessage(id: string, content: string, sentences: string | null): void {
      db.prepare(`UPDATE messages SET content = ?, sentences = ?, cut_off = 1 WHERE id = ?`).run(content, sentences, id);
      // A gloss of the whole reply would show words they never heard.
      db.prepare(`DELETE FROM glosses WHERE message_id = ?`).run(id);
      db.prepare(`DELETE FROM gloss_failures WHERE message_id = ?`).run(id);
    },

    /**
     * Removes replies nobody heard (an interruption before they were said). Memories they proposed
     * are dropped (the question was never heard); kept ones stay, unlinked.
     */
    deleteMessages(ids: string[]): void {
      if (!ids.length) return;
      inTransaction(() => {
        for (const id of ids) {
          db.prepare(`DELETE FROM memories WHERE status = 'proposed' AND message_id = ?`).run(id);
          db.prepare(`UPDATE memories SET message_id = NULL WHERE message_id = ?`).run(id);
          db.prepare(`DELETE FROM messages WHERE id = ?`).run(id);
        }
      });
    },

    /** She looked at the screen or through the camera for this owner's message (capture.ts): the chat keeps that, not the picture. */
    markLook(messageId: string, look: "screen" | "camera"): void {
      db.prepare(`UPDATE messages SET look = ? WHERE id = ? AND role = 'user'`).run(look, messageId);
    },

    addUsageEvent(event: UsageEventInput): void {
      db.prepare(
        `INSERT INTO usage_events (
           id, created_at, kind, thread_id, message_id, agent_id, provider, model,
           ok, latency_ms, ttft_ms, input_tokens, output_tokens, chars, detail, meta,
           cache_read_tokens, cache_write_tokens, cache_write_1h_tokens, chars_in, audio_ms
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
        event.cache_read_tokens ?? null,
        event.cache_write_tokens ?? null,
        event.cache_write_1h_tokens ?? null,
        event.chars_in ?? null,
        event.audio_ms ?? null,
      );
    },

    /**
     * Every event from `from` up to (not including) `to`, oldest first: what a Logs range totals over.
     * Capped well above a busy quarter, so a runaway can't take the hub down.
     */
    usageBetween(from: string, to: string, max = 250_000): UsageEvent[] {
      return db
        .prepare(`SELECT * FROM usage_events WHERE created_at >= ? AND created_at < ? ORDER BY created_at ASC LIMIT ?`)
        .all(from, to, max) as UsageEvent[];
    },

    /**
     * One page of events in a range, newest first: `before` (an event's created_at and id) continues
     * from the end of the last page. `kinds` narrows to those kinds.
     */
    usagePage(args: { from: string; to: string; kinds?: readonly string[]; limit: number; before?: { created_at: string; id: string } | null }): UsageEvent[] {
      const where = ["created_at >= ?", "created_at < ?"];
      const params: (string | number)[] = [args.from, args.to];
      if (args.kinds?.length) {
        where.push(`kind IN (${args.kinds.map(() => "?").join(", ")})`);
        params.push(...args.kinds);
      }
      if (args.before) {
        where.push("(created_at < ? OR (created_at = ? AND id < ?))");
        params.push(args.before.created_at, args.before.created_at, args.before.id);
      }
      params.push(Math.min(Math.max(args.limit, 1), 501)); // 500 a page, plus one to tell whether there's another
      return db
        .prepare(`SELECT * FROM usage_events WHERE ${where.join(" AND ")} ORDER BY created_at DESC, id DESC LIMIT ?`)
        .all(...params) as UsageEvent[];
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
      // MCP servers this hub started stop with it.
      connectors.killChildren();
      void connectors.shutdown();
      db.close();
    },
  };

  // Chats deleted before a restart are purged by the app on start, each when its
  // own undo window ends (see createApp), so a restart never ends Undo early.
  return store;
}
