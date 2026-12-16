import type { DatabaseSync } from "node:sqlite";
import type { AccountIdentity, AccountStatus, ConnectorAccount } from "./types.ts";

/**
 * What the hub keeps about connectors in SQLite: whether each is on, its
 * config (addresses, never tokens), and an audit row per call. Tokens never
 * land here (secrets.ts keeps them in memory).
 */

type ConnectorRow = {
  id: string;
  enabled: boolean;
  /** Draft and write actions may run (off by default). */
  allowChanges: boolean;
  /** A write is read back and waits for the owner's yes (on by default; off only from the Mac app). */
  askFirst: boolean;
  config: Record<string, string>;
  lastUsedAt: string | null;
  lastError: string | null;
};

type ConnectorCall = {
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

type ConnectorCallInput = Omit<ConnectorCall, "id" | "createdAt" | "account" | "summary"> & {
  createdAt?: string;
  account?: string | null;
  summary?: string | null;
  /** Param names kept out of the audit row (an undo's re-add carries the event's notes: `["notes"]`). */
  hide?: readonly string[];
};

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
export function redactParams(params: unknown, hide: readonly string[] = []): string {
  const seen = new WeakSet<object>();
  const walk = (value: unknown, name: string | null, depth: number): unknown => {
    if (name && SECRET_NAME.test(name)) return "[hidden]";
    if (name && hide.includes(name) && value !== "" && value != null) return "[hidden]";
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

/** How long a change's undo row is kept: past "undo"'s 30 minutes, with room for a slow chat. */
const UNDO_KEEP_MS = 2 * 60 * 60_000;
/** How many removed installs are remembered for the Mac app to clear their tokens. */
const REMOVED_KEPT = 200;

/** One change that ran, with how to put it back (`undo` JSON: the reversing action and params, or why it can't be). */
/** What a linked device asked for and the Mac app hasn't confirmed: switching on, allowing changes, settings. */
export type HeldConnectorChange = { enabled?: true; allowChanges?: true; config?: Record<string, string> };

export type UndoRow = {
  id: number;
  threadId: string;
  /** The changes that ran together (one reply's, or one yes's): "undo" puts back the whole batch. */
  batch: string;
  connector: string;
  account: string | null;
  agent: string | null;
  /** The change's own read-back ("Delete “Gym” on Mon 7 Dec 19:00–20:00, in Google Calendar."). */
  summary: string;
  undo: unknown;
  createdAt: string;
};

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

    CREATE TABLE IF NOT EXISTS connector_pending (
      id TEXT PRIMARY KEY,
      thread_id TEXT,
      data TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS connector_undo (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      thread_id TEXT NOT NULL,
      batch TEXT NOT NULL,
      connector TEXT NOT NULL,
      account TEXT,
      agent TEXT,
      summary TEXT NOT NULL,
      undo TEXT NOT NULL,
      created_at TEXT NOT NULL,
      undone_at TEXT
    );

    CREATE INDEX IF NOT EXISTS connector_undo_thread ON connector_undo(thread_id, id DESC);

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

    CREATE TABLE IF NOT EXISTS connector_manifests (
      id TEXT PRIMARY KEY,
      install TEXT NOT NULL,
      manifest TEXT NOT NULL,
      installed_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS connector_mcp (
      id TEXT PRIMARY KEY,
      install TEXT NOT NULL,
      config TEXT NOT NULL,
      installed_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS connector_removed (
      install TEXT PRIMARY KEY,
      id TEXT NOT NULL,
      removed_at TEXT NOT NULL
    );

    -- A linked device's request to switch a connector on, let it change things, or change its settings:
    -- held until the Mac app confirms it (gateway.ts patch). One per connector; a newer one replaces it.
    CREATE TABLE IF NOT EXISTS connector_holds (
      id TEXT PRIMARY KEY,
      device TEXT,
      body TEXT NOT NULL,
      held_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS connector_folders (
      id TEXT PRIMARY KEY,
      path TEXT NOT NULL UNIQUE,
      mode TEXT NOT NULL CHECK (mode IN ('read', 'write')),
      added_at TEXT NOT NULL
    );
  `);
  // Columns added after the first version: kept data stays, the new column starts at its default.
  const columns = (table: string) => new Set((db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((row) => row.name));
  const connectorColumns = columns("connectors");
  if (!connectorColumns.has("allow_changes")) db.exec(`ALTER TABLE connectors ADD COLUMN allow_changes INTEGER NOT NULL DEFAULT 0`);
  if (!connectorColumns.has("ask_first")) db.exec(`ALTER TABLE connectors ADD COLUMN ask_first INTEGER NOT NULL DEFAULT 1`);
  const callColumns = columns("connector_calls");
  if (!callColumns.has("account")) db.exec(`ALTER TABLE connector_calls ADD COLUMN account TEXT`);
  if (!callColumns.has("summary")) db.exec(`ALTER TABLE connector_calls ADD COLUMN summary TEXT`);
  // Which linked device (devices.ts id) added a manifest or saved an MCP server's address, if one did:
  // unlinking that device switches them off (gateway.ts `deviceRemoved`).
  for (const table of ["connector_manifests", "connector_mcp"]) {
    if (!columns(table).has("added_by_device")) db.exec(`ALTER TABLE ${table} ADD COLUMN added_by_device TEXT`);
  }

  const selectOne = db.prepare(`SELECT id, enabled, allow_changes, ask_first, config, last_used_at, last_error FROM connectors WHERE id = ?`);
  const ensure = db.prepare(`INSERT INTO connectors (id, updated_at) VALUES (?, ?) ON CONFLICT(id) DO NOTHING`);
  const setEnabled = db.prepare(`UPDATE connectors SET enabled = ?, updated_at = ? WHERE id = ?`);
  const setAllowChanges = db.prepare(`UPDATE connectors SET allow_changes = ?, updated_at = ? WHERE id = ?`);
  const setAskFirst = db.prepare(`UPDATE connectors SET ask_first = ?, updated_at = ? WHERE id = ?`);
  const upsertPending = db.prepare(
    `INSERT INTO connector_pending (id, thread_id, data, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data`,
  );
  const deletePending = db.prepare(`DELETE FROM connector_pending WHERE id = ?`);
  const selectPending = db.prepare(`SELECT id, data FROM connector_pending ORDER BY created_at, id`);
  const deletePendingBefore = db.prepare(`DELETE FROM connector_pending WHERE created_at < ?`);
  const insertUndo = db.prepare(
    `INSERT INTO connector_undo (thread_id, batch, connector, account, agent, summary, undo, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  // The newest batch in a chat since a moment (undone or not: "undo" twice doesn't reach further back).
  const selectLastBatch = db.prepare(`SELECT batch FROM connector_undo WHERE thread_id = ? AND created_at >= ? AND batch != ? ORDER BY id DESC LIMIT 1`);
  const selectBatch = db.prepare(
    `SELECT id, thread_id, batch, connector, account, agent, summary, undo, created_at FROM connector_undo WHERE thread_id = ? AND batch = ? AND undone_at IS NULL ORDER BY id`,
  );
  const setUndone = db.prepare(`UPDATE connector_undo SET undone_at = ? WHERE id = ?`);
  // What it takes to put a change back (an event's notes, say) isn't kept past the time "undo" can reach.
  const pruneUndo = db.prepare(`DELETE FROM connector_undo WHERE created_at < ?`);
  // At start too: a hub that was off for hours doesn't keep last week's notes.
  pruneUndo.run(new Date(Date.now() - UNDO_KEEP_MS).toISOString());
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
  const selectManifests = db.prepare(`SELECT id, install, manifest, installed_at FROM connector_manifests ORDER BY installed_at, id`);
  const insertManifest = db.prepare(`INSERT INTO connector_manifests (id, install, manifest, installed_at) VALUES (?, ?, ?, ?)`);
  const deleteManifest = db.prepare(`DELETE FROM connector_manifests WHERE id = ?`);
  const installOf = db.prepare(`SELECT install FROM connector_manifests WHERE id = ? UNION ALL SELECT install FROM connector_mcp WHERE id = ?`);
  const selectMcp = db.prepare(`SELECT id, install, config, installed_at FROM connector_mcp ORDER BY installed_at, id`);
  const upsertMcp = db.prepare(
    `INSERT INTO connector_mcp (id, install, config, installed_at) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET config = excluded.config`,
  );
  const deleteMcp = db.prepare(`DELETE FROM connector_mcp WHERE id = ?`);
  const setManifestDevice = db.prepare(`UPDATE connector_manifests SET added_by_device = ? WHERE id = ?`);
  const setMcpDevice = db.prepare(`UPDATE connector_mcp SET added_by_device = ? WHERE id = ?`);
  const deviceOf = db.prepare(`SELECT added_by_device AS device FROM connector_manifests WHERE id = ? UNION ALL SELECT added_by_device FROM connector_mcp WHERE id = ?`);
  const addedByDevice = db.prepare(
    `SELECT id FROM connector_manifests WHERE added_by_device = ? UNION SELECT id FROM connector_mcp WHERE added_by_device = ? ORDER BY id`,
  );
  const insertRemoved = db.prepare(`INSERT OR REPLACE INTO connector_removed (install, id, removed_at) VALUES (?, ?, ?)`);
  const trimRemoved = db.prepare(`DELETE FROM connector_removed WHERE install NOT IN (SELECT install FROM connector_removed ORDER BY removed_at DESC, install LIMIT ${REMOVED_KEPT})`);
  const selectRemoved = db.prepare(`SELECT id, install, removed_at FROM connector_removed ORDER BY removed_at DESC, install`);
  const deleteRow = db.prepare(`DELETE FROM connectors WHERE id = ?`);
  const upsertHold = db.prepare(
    `INSERT INTO connector_holds (id, device, body, held_at) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET device = excluded.device, body = excluded.body, held_at = excluded.held_at`,
  );
  const selectHold = db.prepare(`SELECT device, body, held_at FROM connector_holds WHERE id = ?`);
  const deleteHold = db.prepare(`DELETE FROM connector_holds WHERE id = ?`);
  const holdsByDevice = db.prepare(`SELECT id FROM connector_holds WHERE device = ? ORDER BY id`);
  const deleteAccounts = db.prepare(`DELETE FROM connector_accounts WHERE connector = ?`);
  const selectFolders = db.prepare(`SELECT id, path, mode, added_at FROM connector_folders ORDER BY added_at, id`);
  const upsertFolder = db.prepare(
    `INSERT INTO connector_folders (id, path, mode, added_at) VALUES (?, ?, ?, ?) ON CONFLICT(path) DO UPDATE SET mode = excluded.mode`,
  );
  const deleteFolder = db.prepare(`DELETE FROM connector_folders WHERE id = ?`);

  type Raw = { id: string; enabled: number; allow_changes: number; ask_first: number; config: string; last_used_at: string | null; last_error: string | null };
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
    /** Records the linked device that added (or last re-addressed) a manifest or MCP server; null when the Mac app did. */
    setAddedBy(id: string, device: string | null): void {
      setManifestDevice.run(device, id);
      setMcpDevice.run(device, id);
    },

    /** The linked device that added a manifest or MCP server, or null. */
    addedBy(id: string): string | null {
      const row = deviceOf.get(id, id) as { device: string | null } | undefined;
      return row?.device ?? null;
    },

    /** Manifests and MCP servers a linked device added. */
    addedByDevice(device: string): string[] {
      return (addedByDevice.all(device, device) as { id: string }[]).map((row) => row.id);
    },

    /** Holds a linked device's change to a connector for the Mac app's Confirm, replacing one held before. */
    hold(id: string, device: string | null, body: HeldConnectorChange, at: string): void {
      upsertHold.run(id, device, JSON.stringify(body), at);
    },

    /** The change held for a connector, or null. */
    held(id: string): { device: string | null; body: HeldConnectorChange; at: string } | null {
      const row = selectHold.get(id) as { device: string | null; body: string; held_at: string } | undefined;
      if (!row) return null;
      try {
        return { device: row.device, body: JSON.parse(row.body) as HeldConnectorChange, at: row.held_at };
      } catch {
        return null;
      }
    },

    /** Drops a connector's held change. True when there was one. */
    dropHold(id: string): boolean {
      return deleteHold.run(id).changes > 0;
    },

    /** Connectors with a change a linked device left waiting. */
    heldByDevice(device: string): string[] {
      return (holdsByDevice.all(device) as { id: string }[]).map((row) => row.id);
    },

    /** A connector never touched reads as off, with no config. */
    get(id: string): ConnectorRow {
      const row = selectOne.get(id) as Raw | undefined;
      if (!row) return { id, enabled: false, allowChanges: false, askFirst: true, config: {}, lastUsedAt: null, lastError: null };
      return {
        id,
        enabled: row.enabled === 1,
        allowChanges: row.allow_changes === 1,
        askFirst: row.ask_first !== 0,
        config: parseConfig(row.config),
        lastUsedAt: row.last_used_at,
        lastError: row.last_error,
      };
    },
    setAllowChanges(id: string, allow: boolean): void {
      touch(id);
      setAllowChanges.run(allow ? 1 : 0, stamp(), id);
    },
    setAskFirst(id: string, askFirst: boolean): void {
      touch(id);
      setAskFirst.run(askFirst ? 1 : 0, stamp(), id);
    },
    /**
     * A change waiting for the owner's yes, kept so a hub restart between the read-back and the yes
     * doesn't lose it (6 Dec: the hub restarted 65 s after a read-back; "yes go ahead" found nothing).
     * `data` is the gateway's own record (params as the read-back found them; never a token).
     */
    savePending(id: string, threadId: string | null, data: unknown, createdAtMs: number): void {
      upsertPending.run(id, threadId, JSON.stringify(data), Math.round(createdAtMs));
    },
    deletePending(id: string): void {
      deletePending.run(id);
    },
    /** Every kept pending change made at or after `sinceMs` (older ones are cleared here), oldest first. */
    loadPending(sinceMs: number): { id: string; data: unknown }[] {
      deletePendingBefore.run(Math.round(sinceMs));
      return (selectPending.all() as { id: string; data: string }[]).flatMap((row) => {
        try {
          return [{ id: row.id, data: JSON.parse(row.data) as unknown }];
        } catch {
          deletePending.run(row.id);
          return [];
        }
      });
    },
    /** A change that ran, with how to put it back. */
    logUndo(row: Omit<UndoRow, "id" | "createdAt"> & { createdAt?: string }): void {
      pruneUndo.run(new Date(Date.now() - UNDO_KEEP_MS).toISOString());
      insertUndo.run(
        row.threadId,
        row.batch.slice(0, 200),
        row.connector.slice(0, 64),
        row.account,
        row.agent,
        redactText(row.summary).slice(0, 500),
        JSON.stringify(row.undo ?? null),
        row.createdAt ?? stamp(),
      );
    },
    /**
     * The newest batch of changes that ran in a chat since `since` (ISO): what of it isn't undone yet, in
     * the order they ran. `found` is false when no batch ran then; an empty `rows` with `found` means it's
     * all undone already. `except`: a batch left out (the reply asking for the undo, which may have run
     * changes of its own: "undo" reaches the batch before it).
     */
    lastUndoBatch(threadId: string, since: string, except = ""): { found: boolean; rows: UndoRow[] } {
      pruneUndo.run(new Date(Date.now() - UNDO_KEEP_MS).toISOString());
      const last = selectLastBatch.get(threadId, since, except) as { batch: string } | undefined;
      if (!last) return { found: false, rows: [] };
      const rows = selectBatch.all(threadId, last.batch) as {
        id: number; thread_id: string; batch: string; connector: string; account: string | null; agent: string | null; summary: string; undo: string; created_at: string;
      }[];
      return { found: true, rows: rows.map((row) => {
        let undo: unknown = null;
        try {
          undo = JSON.parse(row.undo);
        } catch {
          undo = null;
        }
        return { id: row.id, threadId: row.thread_id, batch: row.batch, connector: row.connector, account: row.account, agent: row.agent, summary: row.summary, undo, createdAt: row.created_at };
      }) };
    },
    markUndone(id: number, at = stamp()): void {
      setUndone.run(at, id);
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
    /** Connectors added from manifest files, as their text was checked when added (oldest first). */
    manifests(): { id: string; install: string; manifest: string; installedAt: string }[] {
      return (selectManifests.all() as { id: string; install: string; manifest: string; installed_at: string }[]).map((row) => ({
        id: row.id,
        install: row.install,
        manifest: row.manifest,
        installedAt: row.installed_at,
      }));
    },
    /** Installs of files that were removed, newest first (the last REMOVED_KEPT): the Mac app deletes their kept tokens. */
    removedInstalls(): { id: string; install: string; removedAt: string }[] {
      return (selectRemoved.all() as { id: string; install: string; removed_at: string }[]).map((row) => ({ id: row.id, install: row.install, removedAt: row.removed_at }));
    },
    /** MCP servers the owner added (docs/apps/mcp.md), as kept: their config as JSON, never a secret value (oldest first). */
    mcpServers(): { id: string; install: string; config: string; installedAt: string }[] {
      return (selectMcp.all() as { id: string; install: string; config: string; installed_at: string }[]).map((row) => ({
        id: row.id,
        install: row.install,
        config: row.config,
        installedAt: row.installed_at,
      }));
    },
    /** Adds an MCP server, or keeps its new config (its install and when it was added stay). */
    saveMcpServer(id: string, install: string, config: string, installedAt = stamp()): void {
      upsertMcp.run(id, install, config, installedAt);
    },
    saveManifest(id: string, install: string, manifest: string, installedAt = stamp()): void {
      insertManifest.run(id, install, manifest, installedAt);
    },
    /**
     * A connector from a file is removed: its file, its switch and config, and any accounts go, so a
     * file added later under the same id starts off with nothing. Audit rows stay.
     */
    forget(id: string): void {
      db.exec("BEGIN IMMEDIATE");
      try {
        // Its install is remembered as removed, so the Mac app knows which kept tokens to delete.
        const row = installOf.get(id, id) as { install: string } | undefined;
        if (row) {
          insertRemoved.run(row.install, id, stamp());
          trimRemoved.run();
        }
        deleteManifest.run(id);
        deleteMcp.run(id);
        deleteRow.run(id);
        deleteAccounts.run(id);
        deleteHold.run(id);
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    /** Folders the owner picked for Files (real paths, as checked when added), oldest first. */
    folders(): { id: string; path: string; mode: "read" | "write"; addedAt: string }[] {
      return (selectFolders.all() as { id: string; path: string; mode: string; added_at: string }[]).map((row) => ({
        id: row.id,
        path: row.path,
        mode: row.mode === "write" ? "write" : "read",
        addedAt: row.added_at,
      }));
    },
    /** A folder picked again keeps its id and takes the new mode. */
    saveFolder(id: string, path: string, mode: "read" | "write", addedAt = stamp()): void {
      upsertFolder.run(id, path, mode, addedAt);
    },
    deleteFolder(id: string): boolean {
      return Number(deleteFolder.run(id).changes) > 0;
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
        redactParams(call.params, call.hide),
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
