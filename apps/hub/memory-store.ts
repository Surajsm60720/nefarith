import type { DatabaseSync } from "node:sqlite";
import { nameMemoryFor } from "./address.ts";
import type { AgentId } from "./agents.ts";
import { DEFAULT_SHORT_NAMES, shortNameMemory } from "./cast-names.ts";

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
  /** What a companion's correction replaced, until the next edit; Undo puts it back. */
  previous_content: string | null;
  corrected_at: string | null;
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

/**
 * A search box's words, each of which must be found: words of three characters or more as an FTS5
 * query (the trigram index matches them anywhere, AND-ed), shorter ones ("tv", 「卵」, 「パン」) as
 * substrings the caller matches with LIKE, since the trigram index never holds them. Small English
 * words ("the", "and") are skipped while anything else is left. Null when nothing is left to look for.
 */
export function searchTerms(text: string, maxTerms = 8): { fts: string | null; short: string[] } | null {
  const words = [...new Set(text.toLowerCase().split(/[\s,、，。.;:!?！？()[\]{}「」『』"“”]+/u).filter(Boolean))];
  const kept = words.filter((word) => !STOPWORDS.has(word));
  const picked = (kept.length ? kept : words).slice(0, maxTerms);
  if (!picked.length) return null;
  const long = picked.filter((word) => [...word].length >= 3);
  const short = picked.filter((word) => [...word].length < 3);
  return { fts: long.length ? long.map((word) => `"${word.replace(/"/g, '""')}"`).join(" AND ") : null, short };
}

/** A LIKE pattern for a substring, with `\` as the escape. */
export function likePattern(term: string): string {
  return `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/** Preference keys the prompt suggests. Near misses ("music.like", "Food Avoids") collapse onto these. */
const SUGGESTED_KEYS = [
  "name",
  "pronouns",
  "music.likes",
  "music.avoid",
  "food.likes",
  "food.avoid",
  "schedule.sleep",
  "language",
] as const;

/**
 * Keys that collect several rows: likes and avoids add up ("loves chicken"
 * never retires "loves non-vegetarian food"). Every other key holds one value
 * (name, pronouns, schedule.sleep, wake.<id>, name.<id>, language) and a new one replaces it.
 */
export function isListKey(key: string | null | undefined): boolean {
  if (!key) return false;
  return (LIST_KEY_SEGMENTS as readonly string[]).includes(key.slice(key.lastIndexOf(".") + 1));
}
/**
 * The last part of a key that collects rows, singular or plural: a second
 * allergy never archives the first.
 */
const LIST_KEY_SEGMENTS = [
  ...["like", "dislike", "hate", "love", "favorite", "favourite", "avoid"].flatMap((word) => [word, `${word}s`]),
  "allergy",
  "allergies",
];
/** The same rule in SQL, for the unique index that only single-valued keys get. */
const SINGLE_KEY_SQL = `key IS NOT NULL AND ${LIST_KEY_SEGMENTS.map((segment) => `key <> '${segment}' AND key NOT LIKE '%.${segment}'`).join(" AND ")}`;

/** Cast nicknames a model may write in a `wake.<id>` or `name.<id>` key. */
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
  if (segments[0] === "name" && segments.length === 2) {
    return `name.${WAKE_ALIASES[segments[1]!] ?? segments[1]}`;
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
 * stays out of turns and reaches clients only through `listWithMessages`.
 */
const COLUMNS = `id, content, kind, status, COALESCE(key, pending_key) AS key, agent_id, thread_id, created_at, updated_at, previous_content, corrected_at`;
const M_COLUMNS = `m.id, m.content, m.kind, m.status, COALESCE(m.key, m.pending_key) AS key, m.agent_id, m.thread_id, m.created_at, m.updated_at, m.previous_content, m.corrected_at`;

type MemoryInput = {
  content: string;
  kind?: MemoryKind;
  status?: "active" | "proposed";
  key?: string | null;
  agentId?: string | null;
  threadId?: string | null;
  /** The reply that wrote it; lets a spoken "yes" find the proposal it answers. */
  messageId?: string | null;
  /**
   * Who is writing. A companion's line never revives an archived or
   * completed row; the owner (panel, or their own "remember") can.
   */
  origin?: "owner" | "companion";
  now: string;
};

export type SaveResult = {
  memory: Memory;
  /** Landed on a row that already existed (same words, or same key); its kind may differ from what was asked. */
  existing: boolean;
  /** What held this preference key before, when the write replaced it. */
  replaced: { id: number; content: string } | null;
  /** The row's status before this write, when it landed on one that existed. */
  before?: MemoryStatus;
};

/** Same words for dedup: case, outer spaces and closing punctuation don't count. */
export function normalizeContent(content: string): string {
  return content.toLowerCase().replace(/\s+/g, " ").trim().replace(/[\s.!?。！？]+$/u, "");
}

/*
 * A line's gist, for catching a near-duplicate under the same list key: on
 * 3 Dec Nef saved "The owner does not like fish much." and Yuri, chiming in,
 * "The owner does not like fish much (I do not like fish much)." The owner's
 * own words glued on in brackets or quotes, intensifiers and contractions
 * don't count; negation does ("likes fish" is never "does not like fish").
 */
const GIST_STOP = new Set(
  "the a an and or of to in on at for with by is are was were be been being am does do did doesn has have had really very much just so quite truly owner owner's owners they them their theirs it its that this these those".split(" "),
);
const CJK_ONLY = /^[\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー・、]+$/u;
const FIRST_PERSON = /(?:^|[^\p{L}'])(?:i|i'm|i've|i'd|i'll|my|me|mine)(?![\p{L}'])/iu;
/** Brackets and quotes: "(I do not like fish much)", “I hate fish”, (魚). */
const ASIDE = /\s*(?:\(([^()\n]*)\)|（([^（）\n]*)）|"([^"\n]*)"|“([^”\n]*)”)/gu;

function gistWords(text: string): string[] {
  return (
    text
      .toLowerCase()
      .replace(/[’‘]/g, "'")
      .replace(/\b(can)'t\b/g, "$1 not")
      .replace(/\bwon't\b/g, "will not")
      .replace(/n't\b/g, " not")
      .match(/[\p{L}\p{N}][\p{L}\p{N}'-]*/gu) ?? []
  )
    .map((word) => word.replace(/'s$/, ""))
    .filter((word) => !GIST_STOP.has(word))
    // "loves" and "love", "allergies" and "allergy": one word.
    .map((word) => (word.length > 3 ? word.replace(/(?:ies)$/, "y").replace(/(?<!s)s$/, "") : word));
}

/**
 * The owner's own words glued onto a line: an aside that only says again
 * what the sentence says ("(I do not like fish much)", "(I love it)"). A
 * Japanese gloss (魚) is theirs too, but stays when `keepGloss` is set: in
 * Japanese it's how the line names what they said. A title ("My Way") or a
 * detail ("(classical)") says something new and stays.
 */
function isOwnersAside(inner: string, rest: string, keepGloss: boolean): boolean {
  if (!inner.trim()) return true;
  if (CJK_ONLY.test(inner)) return !keepGloss;
  const outside = new Set(gistWords(rest));
  const words = gistWords(inner).filter((word) => !FIRST_PERSON.test(word));
  return words.length > 0 && words.every((word) => outside.has(word));
}

/** The line without the owner's words glued on: "The owner does not like fish much (I do not like fish much)." → "The owner does not like fish much." */
export function withoutOwnersAside(content: string): string {
  const rest = content.replace(ASIDE, " ");
  const out = content
    .replace(ASIDE, (match, a, b, c, d) => (isOwnersAside(a ?? b ?? c ?? d ?? "", rest, true) ? "" : match))
    .replace(/\s+([.,!?;:。、！？])/g, "$1")
    .replace(/\s{2,}/g, " ")
    .trim();
  return /[\p{L}\p{N}]/u.test(out) ? out : content.trim();
}

/** Two lines say the same thing: the same words, asides and intensifiers aside. */
export function sameGist(a: string, b: string): boolean {
  const gist = (text: string) => {
    const rest = text.replace(ASIDE, " ");
    const kept = text.replace(ASIDE, (match, x, y, z, w) => (isOwnersAside(x ?? y ?? z ?? w ?? "", rest, false) ? " " : match));
    return [...new Set(gistWords(kept))].sort().join(" ");
  };
  const left = gist(a);
  return left.length > 0 && left === gist(b);
}

type MemoryPatch = {
  content?: string;
  kind?: MemoryKind;
  key?: string | null;
  status?: "active" | "completed" | "archived";
};

export type MemoryUpdateResult =
  | { ok: true; memory: Memory }
  | { ok: false; error: "not-found" | "key-taken" | "not-proposed" | "not-task" | "not-open" }
  | { ok: false; error: "bad-name"; why: string };

/** A write that can't be kept as asked (a short name that isn't one); the message says why. */
export class MemoryRejected extends Error {}

const RECALL_CAPS = { preferences: 12, tasks: 8, matches: 5, developments: 2 } as const;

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
  ensureColumn(db, "previous_content", "previous_content TEXT");
  ensureColumn(db, "corrected_at", "corrected_at TEXT");
  db.exec(`
    UPDATE memories SET updated_at = created_at WHERE updated_at IS NULL;
    DROP INDEX IF EXISTS memories_key;
    DROP INDEX IF EXISTS memories_single_key;
    CREATE UNIQUE INDEX IF NOT EXISTS memories_single_key_v2 ON memories(key) WHERE ${SINGLE_KEY_SQL};
    CREATE INDEX IF NOT EXISTS memories_key_lookup ON memories(key) WHERE key IS NOT NULL;
    CREATE INDEX IF NOT EXISTS memories_kind_status ON memories(kind, status, updated_at DESC);
    CREATE INDEX IF NOT EXISTS memories_message ON memories(message_id) WHERE message_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS memories_proposed ON memories(status) WHERE status = 'proposed';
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

  /** An active or proposed row under this list key that says the same thing (`sameGist`). */
  const nearDuplicate = (key: string, content: string): { id: number; status: MemoryStatus; key: string | null } | undefined =>
    (
      db
        .prepare(`SELECT id, status, key, content FROM memories WHERE (key = ? OR pending_key = ?) AND status IN ('active', 'proposed') ORDER BY id`)
        .all(key, key) as { id: number; status: MemoryStatus; key: string | null; content: string }[]
    ).find((row) => sameGist(row.content, content));

  let depth = 0;
  /** Run `fn` atomically; nested calls join the outer transaction. */
  function tx<T>(fn: () => T): T {
    if (depth > 0) return fn();
    db.exec("BEGIN IMMEDIATE");
    depth += 1;
    try {
      const result = fn();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    } finally {
      depth -= 1;
    }
  }

  /**
   * Make a row active; it takes its pending key, retiring whatever held that
   * key before. Returns the retired holder.
   */
  function activate(id: number, now: string): { id: number; content: string } | null {
    return tx(() => {
      const row = db.prepare(`SELECT pending_key FROM memories WHERE id = ?`).get(id) as { pending_key: string | null };
      let replaced: { id: number; content: string } | null = null;
      if (row.pending_key && isListKey(row.pending_key)) {
        // A like or an avoid joins the others under its key.
        db.prepare(`UPDATE memories SET key = pending_key, pending_key = NULL, kind = 'preference' WHERE id = ?`).run(id);
      } else if (row.pending_key) {
        const holder = db
          .prepare(`SELECT id, content FROM memories WHERE key = ? AND id != ?`)
          .get(row.pending_key, id) as { id: number; content: string } | undefined;
        if (holder) {
          replaced = { id: holder.id, content: holder.content };
          db.prepare(`UPDATE memories SET key = NULL, pending_key = NULL, status = 'archived', updated_at = ? WHERE id = ?`).run(
            now,
            holder.id,
          );
        }
        db.prepare(`UPDATE memories SET key = pending_key, pending_key = NULL, kind = 'preference' WHERE id = ?`).run(id);
      }
      db.prepare(`UPDATE memories SET status = 'active', updated_at = ? WHERE id = ?`).run(now, id);
      return replaced;
    });
  }

  const store = {
    /**
     * Save a memory. The same words (case, spacing and closing punctuation
     * aside) land on the existing row, promoted to active if this write is
     * active. An active preference with a single-valued key replaces whatever
     * holds that key; a like or an avoid (`isListKey`) is added alongside.
     * A proposal never touches an active row: it waits with its key on the
     * side until accepted. A companion never revives an archived or
     * completed row.
     */
    save(args: MemoryInput): SaveResult {
      return tx(() => {
        const status = args.status ?? "active";
        const origin = args.origin ?? "owner";
        const key = normalizeMemoryKey(args.key);
        // A short name is kept in one shape, "Calls Capella “Elle”", or not at all.
        const named = nameMemoryFor(key, args.content);
        if (named && !named.ok) throw new MemoryRejected(named.why);
        const content = (named?.content ?? args.content).trim().slice(0, 500);
        const kind: MemoryKind = key ? "preference" : (args.kind ?? "fact");
        const existing = db
          .prepare(
            `SELECT id, status, key FROM memories WHERE rtrim(lower(trim(content)), '.!?。！？ ') = ? ORDER BY id LIMIT 1`,
          )
          .get(normalizeContent(content)) as { id: number; status: MemoryStatus; key: string | null } | undefined ??
          // A like or an avoid that says the same as one already under its key lands on that one.
          (key && isListKey(key) ? nearDuplicate(key, content) : undefined);
        if (existing) {
          let replaced: SaveResult["replaced"] = null;
          const closed = existing.status === "archived" || existing.status === "completed";
          if (status === "active" && existing.status !== "active" && !(closed && origin === "companion")) {
            if (key && existing.key !== key) {
              db.prepare(`UPDATE memories SET key = NULL, pending_key = ? WHERE id = ?`).run(key, existing.id);
            }
            replaced = activate(existing.id, args.now);
          } else if (status === "active" && existing.status === "active" && key && existing.key !== key) {
            // Same words as an unkeyed fact: it becomes the preference under this key.
            db.prepare(`UPDATE memories SET key = NULL, pending_key = ? WHERE id = ?`).run(key, existing.id);
            replaced = activate(existing.id, args.now);
          } else if (status === "proposed" && existing.status === "proposed" && args.messageId) {
            // Asked again: the newest ask is the one a "yes" answers.
            db.prepare(`UPDATE memories SET message_id = ? WHERE id = ?`).run(args.messageId, existing.id);
          }
          return { memory: get(existing.id)!, existing: true, replaced, before: existing.status };
        }
        const keyHolder = key && !isListKey(key) ? idForKey(key) : null;
        if (key && keyHolder != null && status === "active") {
          const before = get(keyHolder)!;
          db.prepare(
            `UPDATE memories SET content = ?, kind = 'preference', status = 'active', agent_id = ?, thread_id = ?,
             message_id = ?, updated_at = ?, previous_content = NULL, corrected_at = NULL WHERE id = ?`,
          ).run(content, args.agentId ?? null, args.threadId ?? null, args.messageId ?? null, args.now, keyHolder);
          return { memory: get(keyHolder)!, existing: true, replaced: { id: before.id, content: before.content } };
        }
        const result = db
          .prepare(
            `INSERT INTO memories (content, kind, status, key, pending_key, agent_id, thread_id, message_id, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            content,
            kind,
            status,
            key && status === "active" ? key : null,
            key && status === "proposed" ? key : null,
            args.agentId ?? null,
            args.threadId ?? null,
            args.messageId ?? null,
            args.now,
            args.now,
          );
        return { memory: get(Number(result.lastInsertRowid))!, existing: false, replaced: null };
      });
    },

    /** `save`, for callers that only need the row. */
    add(args: MemoryInput): Memory {
      return this.save(args).memory;
    },

    get,

    remove(id: number): boolean {
      return db.prepare(`DELETE FROM memories WHERE id = ?`).run(id).changes > 0;
    },

    /** The owner's active `wake.<id>` preferences: their own phrases for calling each companion. */
    wakePhrases(): { key: string; content: string }[] {
      return db
        .prepare(`SELECT key, content FROM memories WHERE status = 'active' AND key LIKE 'wake.%' ORDER BY id`)
        .all() as { key: string; content: string }[];
    },

    /** The owner's active `name.<id>` preferences: what they call each companion ("Calls Capella “Elle”"). */
    shortNames(): { key: string; content: string }[] {
      return db
        .prepare(`SELECT key, content FROM memories WHERE status = 'active' AND key LIKE 'name.%' ORDER BY id`)
        .all() as { key: string; content: string }[];
    },

    /** How many proposals wait for the owner's OK (the Mac's menu bar badge). */
    countProposed(): number {
      return (db.prepare(`SELECT COUNT(*) AS n FROM memories WHERE status = 'proposed'`).get() as { n: number }).n;
    },

    /** Newest first. Without a status, everything except archived. */
    /** As `list`, each row with `message_id`: the reply that wrote it (null when the owner did), for GET /api/memories. */
    listWithMessages(args: { kind?: MemoryKind; status?: MemoryStatus; limit?: number } = {}): (Memory & { message_id: string | null })[] {
      const rows = this.list(args);
      if (!rows.length) return [];
      const found = new Map(
        (db.prepare(`SELECT id, message_id FROM memories WHERE id IN (${rows.map(() => "?").join(", ")})`).all(...rows.map((row) => row.id)) as { id: number; message_id: string | null }[]).map((row) => [row.id, row.message_id]),
      );
      return rows.map((row) => ({ ...row, message_id: found.get(row.id) ?? null }));
    },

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

    /**
     * Owner edit from the Memory panel. Setting `active` on a proposal accepts
     * it; `completed` is only for an open task; archiving lets go of any key.
     */
    update(id: number, patch: MemoryPatch, now: string): MemoryUpdateResult {
      return tx(() => {
        const current = db
          .prepare(`SELECT kind, status, key, pending_key FROM memories WHERE id = ?`)
          .get(id) as { kind: MemoryKind; status: MemoryStatus; key: string | null; pending_key: string | null } | undefined;
        if (!current) return { ok: false, error: "not-found" } as const;
        const kind = patch.kind ?? current.kind;
        if (patch.status === "completed" && current.status !== "completed") {
          if (kind !== "task") return { ok: false, error: "not-task" } as const;
          if (current.status !== "active") return { ok: false, error: "not-open" } as const;
        }
        // A proposal keeps its key on the side; accepting it below claims the key.
        const proposed = current.status === "proposed";
        let key = patch.key !== undefined ? normalizeMemoryKey(patch.key) : (current.key ?? current.pending_key);
        if (kind !== "preference" || patch.status === "archived") key = null;
        if (key && !proposed && !isListKey(key)) {
          const holder = idForKey(key);
          if (holder != null && holder !== id) return { ok: false, error: "key-taken" } as const;
        }
        let content = patch.content;
        const named = key ? nameMemoryFor(key, content ?? get(id)!.content) : null;
        if (named && !named.ok) return { ok: false, error: "bad-name", why: named.why } as const;
        if (named && (content !== undefined || key !== current.key)) content = named.content;
        // Any edit by the owner settles a companion's correction: nothing left to undo.
        db.prepare(
          `UPDATE memories SET content = COALESCE(?, content), kind = ?, key = ?, pending_key = ?, updated_at = ?,
           previous_content = NULL, corrected_at = NULL WHERE id = ?`,
        ).run(content?.trim().slice(0, 500) ?? null, kind, proposed ? null : key, proposed ? key : null, now, id);
        if (patch.status === "active" && current.status === "proposed") activate(id, now);
        else if (patch.status) db.prepare(`UPDATE memories SET status = ? WHERE id = ?`).run(patch.status, id);
        return { ok: true, memory: get(id)! } as const;
      });
    },

    accept(id: number, now: string): MemoryUpdateResult {
      return tx(() => {
        const memory = get(id);
        if (!memory) return { ok: false, error: "not-found" } as const;
        if (memory.status !== "proposed") return { ok: false, error: "not-proposed" } as const;
        activate(id, now);
        return { ok: true, memory: get(id)! } as const;
      });
    },

    reject(id: number, now: string): MemoryUpdateResult {
      const memory = get(id);
      if (!memory) return { ok: false, error: "not-found" };
      if (memory.status !== "proposed") return { ok: false, error: "not-proposed" };
      db.prepare(`UPDATE memories SET status = 'archived', pending_key = NULL, updated_at = ? WHERE id = ?`).run(now, id);
      return { ok: true, memory: get(id)! };
    },

    /** Close an open task. Anything that isn't an active task is left alone. */
    completeTask(id: number, now: string): Memory | null {
      const changed = db
        .prepare(`UPDATE memories SET status = 'completed', updated_at = ? WHERE id = ? AND kind = 'task' AND status = 'active'`)
        .run(now, id).changes;
      return changed ? get(id) : null;
    },

    /**
     * A companion's correction, after the owner said a memory was wrong. Only
     * an active row changes, only its words: kind, key and status stay.
     * Proposed, completed and archived rows are left alone.
     */
    correct(id: number, content: string, now: string): { memory: Memory; before: string } | null {
      return tx(() => {
        const current = get(id);
        let next = content.trim().slice(0, 500);
        if (!current || current.status !== "active" || !next) return null;
        const named = nameMemoryFor(current.key, next);
        if (named && !named.ok) return null;
        if (named) next = named.content;
        if (normalizeContent(current.content) === normalizeContent(next)) return null;
        db.prepare(
          `UPDATE memories SET content = ?, previous_content = ?, corrected_at = ?, updated_at = ? WHERE id = ? AND status = 'active'`,
        ).run(next, current.content, now, now, id);
        return { memory: get(id)!, before: current.content };
      });
    },

    /** Put back what a companion's correction replaced. Null when there is nothing to undo. */
    undoCorrection(id: number, now: string): Memory | null {
      return tx(() => {
        const current = get(id);
        if (!current || current.previous_content == null || current.status !== "active") return null;
        db.prepare(
          `UPDATE memories SET content = previous_content, previous_content = NULL, corrected_at = NULL, updated_at = ? WHERE id = ?`,
        ).run(now, id);
        return get(id);
      });
    },

    /** A reply that wrote memories was never stored: let go of its id so nothing points at a missing message. */
    detachMessage(messageId: string): number {
      return Number(db.prepare(`UPDATE memories SET message_id = NULL WHERE message_id = ?`).run(messageId).changes);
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
     * rows are never recalled. `keep` (reply-shape.ts `memoryKeeper`) picks which of the rows added to
     * every turn (preferences, open tasks, newest developments) come along; the search's matches and
     * `include` always do.
     */
    recallForTurn(text: string, args: { include?: number[]; keep?: (memory: Memory) => boolean } = {}): Memory[] {
      const out = new Map<number, Memory>();
      const put = (rows: Memory[]) => {
        for (const row of rows) if (!out.has(row.id)) out.set(row.id, row);
      };
      const always = (rows: Memory[]) => put(args.keep ? rows.filter(args.keep) : rows);
      // The cast's names reach the prompts through the roster; they'd only crowd out the owner's own preferences here.
      always(
        db
          .prepare(
            `SELECT ${COLUMNS} FROM memories WHERE kind = 'preference' AND status = 'active' AND (key IS NULL OR key NOT LIKE 'name.%')
             ORDER BY updated_at DESC, id DESC LIMIT ?`,
          )
          .all(RECALL_CAPS.preferences) as Memory[],
      );
      always(active("task", RECALL_CAPS.tasks));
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
      always(active("development", RECALL_CAPS.developments));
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

  /**
   * Every companion keeps a `name.<id>` memory, so Memory shows what the owner
   * calls each one: the default ("Calls Capella “Ellie”") until they pick
   * another. Off until `ensureShortNames` turns it on (the hub at startup);
   * from then on an archived or deleted one comes back as the default. Never
   * touches one that's active.
   */
  let seeding = false;
  const seedNames = (now: string) => {
    if (!seeding) return;
    for (const id of Object.keys(DEFAULT_SHORT_NAMES) as AgentId[]) {
      const key = `name.${id}`;
      const held = db
        .prepare(`SELECT 1 FROM memories WHERE (key = ? AND status = 'active') OR (pending_key = ? AND status = 'proposed') LIMIT 1`)
        .get(key, key);
      if (held) continue;
      try {
        store.save({ content: shortNameMemory(id, DEFAULT_SHORT_NAMES[id]), kind: "preference", key, status: "active", origin: "owner", now });
      } catch (error) {
        // Another companion already goes by her default (an older name saved before the editors checked): leave it be.
        if (!(error instanceof MemoryRejected)) throw error;
      }
    }
  };
  const update = store.update.bind(store);
  const remove = store.remove.bind(store);
  const reject = store.reject.bind(store);
  return Object.assign(store, {
    update(id: number, patch: MemoryPatch, now: string): MemoryUpdateResult {
      const result = update(id, patch, now);
      seedNames(now);
      return result;
    },
    remove(id: number): boolean {
      const removed = remove(id);
      seedNames(new Date().toISOString());
      return removed;
    },
    reject(id: number, now: string): MemoryUpdateResult {
      const result = reject(id, now);
      seedNames(now);
      return result;
    },
    /** Turn on the `name.<id>` memories (see `seedNames`) and add any missing now. */
    ensureShortNames(now: string): void {
      seeding = true;
      seedNames(now);
    },
  });
}

export type MemoryStore = ReturnType<typeof createMemoryStore>;
