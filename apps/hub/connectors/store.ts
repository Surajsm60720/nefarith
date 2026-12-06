import type { DatabaseSync } from "node:sqlite";
import type { AccountIdentity, AccountStatus, ConnectorAccount } from "./types.ts";

/**
 * What the hub keeps about connectors in SQLite: whether each is on, its
 * config (addresses, never tokens), and an audit row per call. Tokens never
 * land here (secrets.ts keeps them in memory).
 */

export type ConnectorRow = {
  id: string;
  enabled: boolean;
  /** Draft and write actions may run (off by default). */
  allowChanges: boolean;
  config: Record<string, string>;
  lastUsedAt: string | null;
  lastError: string | null;
};

export type ConnectorCall = {
  id: number;
  connector: string;
  action: string;
  params: unknown;
  ok: boolean;
  error: string | null;
  ms: number | null;
  threadId: string | null;
  agent: string | null;
  /** The account it was for, when it had one. */
  account: string | null;
  /** For drafts and writes: what it did (or would do), in one plain sentence. */
  summary: string | null;
  createdAt: string;
};

export type ConnectorCallInput = Omit<ConnectorCall, "id" | "createdAt" | "account" | "summary"> & { createdAt?: string; account?: string | null; summary?: string | null };

/** Param names whose values are never kept as given. */
const SECRET_NAME = /token|secret|password|passwd|api[_-]?key|auth|cookie|bearer|credential/i;
/** Values that look like a token whatever their name. */
const SECRET_VALUE = /^(?:sk-|ghp_|gho_|github_pat_|xox[abp]-|Bearer\s)|^[A-Za-z0-9_\-]{32,}$/;
const PARAMS_MAX = 2000;
/** The same shapes as SECRET_VALUE, found anywhere in a line of text. */
const SECRET_IN_TEXT = /\b(?:sk-|ghp_|gho_|github_pat_|xox[abp]-)[A-Za-z0-9_\-]*|\bBearer\s+[^\s"',;]+|[A-Za-z0-9_\-]{32,}/gi;
/** `name=value` pairs (query strings, form bodies) whose name says secret. */
const NAMED_VALUE = /([A-Za-z0-9_.\-]+)=([^&\s#"',;]+)/g;

/**
 * Error text as it may be kept, shown or said: the connector's own token values
 * are cut out first (as given and URL-encoded), then anything shaped like a
 * token, and the value of any `token=…`-style pair.
 */
export function redactText(text: string, secretValues: readonly (string | undefined)[] = []): string {
  let out = text;
  for (const value of secretValues) {
    if (!value || value.length < 4) continue;
    for (const form of new Set([value, encodeURIComponent(value)])) out = out.split(form).join("[hidden]");
  }
  out = out.replace(NAMED_VALUE, (match, name: string) => (SECRET_NAME.test(name) ? `${name}=[hidden]` : match));
  return out.replace(SECRET_IN_TEXT, "[hidden]");
}

/** Params as stored: anything that looks like a secret is hidden, and the whole is capped. */
export function redactParams(params: unknown): string {
  const seen = new WeakSet<object>();
  const walk = (value: unknown, name: string | null, depth: number): unknown => {
    if (name && SECRET_NAME.test(name)) return "[hidden]";
    if (typeof value === "string") return SECRET_VALUE.test(value.trim()) ? "[hidden]" : value.slice(0, 500);
    if (value === null || typeof value !== "object") return value;
    if (seen.has(value) || depth > 4) return "[…]";
    seen.add(value);
    if (Array.isArray(value)) return value.slice(0, 50).map((item) => walk(item, null, depth + 1));
    return Object.fromEntries(Object.entries(value).slice(0, 50).map(([key, item]) => [key, walk(item, key, depth + 1)]));
  };
  let text: string;
  try {
    text = JSON.stringify(walk(params ?? {}, null, 0)) ?? "{}";
  } catch {
    text = "{}";
  }
  return text.length > PARAMS_MAX ? JSON.stringify({ cut: text.slice(0, PARAMS_MAX) }) : text;
}

/** What a call that didn't answer in time is audited with (gateway.ts `reach`). */
export const TIMED_OUT_ERROR = "It didn't answer in time.";

export function createConnectorStore(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS connectors (
      id TEXT PRIMARY KEY,
      enabled INTEGER NOT NULL DEFAULT 0,
      config TEXT NOT NULL DEFAULT '{}',
      last_used_at TEXT,
      last_error TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS connector_calls (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      connector TEXT NOT NULL,
      action TEXT NOT NULL,
      params TEXT NOT NULL DEFAULT '{}',
      ok INTEGER NOT NULL,
      error TEXT,
      ms INTEGER,
      thread_id TEXT,
      agent TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS connector_calls_created ON connector_calls(created_at DESC);
    CREATE INDEX IF NOT EXISTS connector_calls_thread ON connector_calls(thread_id, id DESC);

    CREATE TABLE IF NOT EXISTS connector_accounts (
      connector TEXT NOT NULL,
      account TEXT NOT NULL,
      name TEXT NOT NULL,
      handle TEXT,
      email TEXT,
      avatar_url TEXT,
      connected_at TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'ready',
      PRIMARY KEY (connector, account)
    );
  `);
  // Columns added after the first version: kept data stays, the new column starts at its default.
  const columns = (table: string) => new Set((db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((row) => row.name));
  if (!columns("connectors").has("allow_changes")) db.exec(`ALTER TABLE connectors ADD COLUMN allow_changes INTEGER NOT NULL DEFAULT 0`);
  const callColumns = columns("connector_calls");
  if (!callColumns.has("account")) db.exec(`ALTER TABLE connector_calls ADD COLUMN account TEXT`);
  if (!callColumns.has("summary")) db.exec(`ALTER TABLE connector_calls ADD COLUMN summary TEXT`);

  const selectOne = db.prepare(`SELECT id, enabled, allow_changes, config, last_used_at, last_error FROM connectors WHERE id = ?`);
  const ensure = db.prepare(`INSERT INTO connectors (id, updated_at) VALUES (?, ?) ON CONFLICT(id) DO NOTHING`);
  const setEnabled = db.prepare(`UPDATE connectors SET enabled = ?, updated_at = ? WHERE id = ?`);
  const setAllowChanges = db.prepare(`UPDATE connectors SET allow_changes = ?, updated_at = ? WHERE id = ?`);
  const setConfig = db.prepare(`UPDATE connectors SET config = ?, updated_at = ? WHERE id = ?`);
  const setError = db.prepare(`UPDATE connectors SET last_error = ?, updated_at = ? WHERE id = ?`);
  const setUsed = db.prepare(`UPDATE connectors SET last_used_at = ?, updated_at = ? WHERE id = ?`);
  const insertCall = db.prepare(
    `INSERT INTO connector_calls (connector, action, params, ok, error, ms, thread_id, agent, account, summary, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const selectCalls = db.prepare(
    `SELECT id, connector, action, params, ok, error, ms, thread_id, agent, account, summary, created_at FROM connector_calls ORDER BY id DESC LIMIT ?`,
  );
  // Drafts and changes that ran in a chat (a summary, ok, no error), or may have (a change that timed out).
  const selectChangesRun = db.prepare(
    `SELECT connector, action, created_at FROM connector_calls
     WHERE thread_id = ? AND created_at >= ? AND summary IS NOT NULL
       AND ((ok = 1 AND error IS NULL) OR (ok = 0 AND (error = ? OR error LIKE '%may or may not have gone through%')))
     ORDER BY id DESC`,
  );
  const selectAccounts = db.prepare(
    `SELECT account, name, handle, email, avatar_url, connected_at, status FROM connector_accounts WHERE connector = ? ORDER BY connected_at, account`,
  );
  const upsertAccount = db.prepare(
    `INSERT INTO connector_accounts (connector, account, name, handle, email, avatar_url, connected_at, status) VALUES (?, ?, ?, ?, ?, ?, ?, 'ready')
     ON CONFLICT(connector, account) DO UPDATE SET name = excluded.name, handle = excluded.handle, email = excluded.email, avatar_url = excluded.avatar_url, status = 'ready'`,
  );
  const setAccountStatus = db.prepare(`UPDATE connector_accounts SET status = ? WHERE connector = ? AND account = ?`);
  const deleteAccount = db.prepare(`DELETE FROM connector_accounts WHERE connector = ? AND account = ?`);

  type Raw = { id: string; enabled: number; allow_changes: number; config: string; last_used_at: string | null; last_error: string | null };
  type RawAccount = { account: string; name: string; handle: string | null; email: string | null; avatar_url: string | null; connected_at: string; status: string };
  const parseConfig = (text: string): Record<string, string> => {
    try {
      const value = JSON.parse(text) as unknown;
      if (!value || typeof value !== "object" || Array.isArray(value)) return {};
      return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
    } catch {
      return {};
    }
  };
  const stamp = () => new Date().toISOString();
  const touch = (id: string) => ensure.run(id, stamp());

  return {
    /** A connector never touched reads as off, with no config. */
    get(id: string): ConnectorRow {
      const row = selectOne.get(id) as Raw | undefined;
      if (!row) return { id, enabled: false, allowChanges: false, config: {}, lastUsedAt: null, lastError: null };
      return {
        id,
        enabled: row.enabled === 1,
        allowChanges: row.allow_changes === 1,
        config: parseConfig(row.config),
        lastUsedAt: row.last_used_at,
        lastError: row.last_error,
      };
    },
    setAllowChanges(id: string, allow: boolean): void {
      touch(id);
      setAllowChanges.run(allow ? 1 : 0, stamp(), id);
    },
    /** Signed-in accounts, oldest first. Who they are, never a token. */
    accounts(connector: string): ConnectorAccount[] {
      return (selectAccounts.all(connector) as RawAccount[]).map((row) => ({
        account: row.account,
        name: row.name,
        handle: row.handle,
        email: row.email,
        avatarUrl: row.avatar_url,
        status: row.status === "needs_refresh" ? "needs_refresh" : "ready",
        connectedAt: row.connected_at,
      }));
    },
    /** A sign-in identified: kept (or its profile refreshed), and ready again. */
    saveAccount(connector: string, identity: AccountIdentity, at = stamp()): void {
      const cut = (value: string | undefined, max: number) => (value?.trim() ? value.trim().slice(0, max) : null);
      upsertAccount.run(
        connector,
        identity.account.slice(0, 200),
        cut(identity.name, 200) ?? identity.account.slice(0, 200),
        cut(identity.handle, 200),
        cut(identity.email, 320),
        cut(identity.avatarUrl, 2000),
        at,
      );
    },
    setAccountStatus(connector: string, account: string, status: AccountStatus): void {
      setAccountStatus.run(status, connector, account);
    },
    deleteAccount(connector: string, account: string): boolean {
      return Number(deleteAccount.run(connector, account).changes) > 0;
    },
    setEnabled(id: string, enabled: boolean): void {
      touch(id);
      setEnabled.run(enabled ? 1 : 0, stamp(), id);
    },
    setConfig(id: string, config: Record<string, string>): void {
      touch(id);
      setConfig.run(JSON.stringify(config), stamp(), id);
    },
    setLastError(id: string, error: string | null): void {
      touch(id);
      setError.run(error, stamp(), id);
    },
    markUsed(id: string, at = stamp()): void {
      touch(id);
      setUsed.run(at, stamp(), id);
    },
    /** One audit row. Params are redacted here; results are never stored. */
    logCall(call: ConnectorCallInput): void {
      insertCall.run(
        call.connector.slice(0, 64),
        call.action.slice(0, 64),
        redactParams(call.params),
        call.ok ? 1 : 0,
        call.error === null ? null : redactText(call.error),
        call.ms,
        call.threadId,
        call.agent,
        call.account ?? null,
        call.summary == null ? null : redactText(call.summary).slice(0, 500),
        call.createdAt ?? stamp(),
      );
    },
    /** Drafts and changes that ran (or may have) in a chat since `since` (ISO), newest first; the gateway drops reads. */
    changesRun(threadId: string, since: string): { connector: string; action: string; createdAt: string }[] {
      const rows = selectChangesRun.all(threadId, since, TIMED_OUT_ERROR) as { connector: string; action: string; created_at: string }[];
      return rows.map((row) => ({ connector: row.connector, action: row.action, createdAt: row.created_at }));
    },
    calls(limit = 50): ConnectorCall[] {
      const rows = selectCalls.all(Math.max(1, Math.min(500, limit))) as {
        id: number;
        connector: string;
        action: string;
        params: string;
        ok: number;
        error: string | null;
        ms: number | null;
        thread_id: string | null;
        agent: string | null;
        account: string | null;
        summary: string | null;
        created_at: string;
      }[];
      return rows.map((row) => {
        let params: unknown = {};
        try {
          params = JSON.parse(row.params);
        } catch {
          params = {};
        }
        return {
          id: row.id,
          connector: row.connector,
          action: row.action,
          params,
          ok: row.ok === 1,
          error: row.error,
          ms: row.ms,
          threadId: row.thread_id,
          agent: row.agent,
          account: row.account,
          summary: row.summary,
          createdAt: row.created_at,
        };
      });
    },
  };
}
export type ConnectorStore = ReturnType<typeof createConnectorStore>;
