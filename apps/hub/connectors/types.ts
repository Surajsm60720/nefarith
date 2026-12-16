import type { z } from "zod";

/**
 * Connectors (docs/apps/connectors.md): typed adapters that bring outside data
 * in. The hub's gateway is the only way a companion reaches one.
 */

/**
 * read: looks something up. draft: makes something you can still throw away (a mail draft,
 * clipboard text); runs when the owner's latest message asks for it. write: changes the owner's
 * data (add, edit, delete); never runs before the owner's clear yes (connector_confirm).
 */
export type ConnectorTier = "read" | "draft" | "write";

/**
 * What kind of change an action makes, matched against what the owner's latest message asks for
 * (consent.ts `changesAsked`): a draft needs "draft…", an add "add…", and so on.
 */
export type ChangeKind = "draft" | "add" | "edit" | "delete" | "undo";
/** The kinds a write action makes. "undo" is the hub's own (connector_undo), never a manifest's. */
export type WriteKind = "add" | "edit" | "delete";

/**
 * What a change touches, as the owner would name it: the event's title, its start on their clock
 * ("16:00") and its day ("2026-12-07"); an edit or delete names the event as it is now, an add the new
 * one. `today` is the owner's day now, for "today", "tomorrow" and "Friday". `set`: the new values it
 * writes (an add's place and notes; an edit's new title, place, notes or start; `moves` when the start
 * or all-day changes, with the new `clock`/`day` when they could be worked out). With "Ask me first" off,
 * a change runs straight away only when the owner's own words name it and say what it sets
 * (consent.ts `quickWhy`).
 */
export type ChangeTarget = {
  title?: string;
  clock?: string;
  day?: string;
  today?: string;
  set?: { title?: string; location?: string; notes?: string; moves?: boolean; clock?: string; day?: string };
  /** Details she filled in that the owner's words never mention (LifeOS: a repeat, a reminder, a cost, a length): never run on a go-ahead. */
  unsaid?: string[];
  /** Other words of what it sets (LifeOS: the game, the type, the category): a go-ahead message may hold these (consent.ts `goAheadClear`). */
  details?: string[];
};

/** How much a change touches: one event (or one occurrence), every repeat, or this one and every later one. */
type ChangeScope = "one" | "all" | "following";

/**
 * How to put a change back: the action and params that reverse it (run through every check, like any
 * change), and the read-back for that. `none` says why it can't be (a whole series, an add with no id).
 * `note`: what it can't put back exactly (notes it couldn't read, a repeat coming back as a one-off);
 * with "Ask me first" off, a change whose undo has a note is read back first.
 */
export type Undo = { action: string; params: unknown; summary: string; note?: string } | { none: string };

/**
 * What a write's look-up found: the read-back the owner hears, and the params to run with (re-checked).
 * `target`: the event as the owner would name it. `before`: the adapter's own copy of the event as it
 * was, handed back to its `undo` once the change has run. `scope`: how much it touches; anything wider
 * than one event is read back even with "Ask me first" off.
 */
export type Prepared = { summary: string; params?: unknown; target?: ChangeTarget; before?: unknown; scope?: ChangeScope };

export type ConnectorAction = {
  id: string;
  tier: ConnectorTier;
  /** What it returns (or does), for her. */
  description: string;
  /** Params schema; an empty object when there are none. */
  input: z.ZodType;
  /** A write's kind of change; left out, it's read from the id (add/create → add, delete/remove → delete, else edit). Drafts are "draft". */
  change?: WriteKind;
  /**
   * Inputs whose words she chooses and that go to the service as they are (a file's free-text params).
   * In a turn that already read outside data, a connector from a file won't send them (gateway.ts).
   */
  sendsWords?: readonly string[];
  /**
   * Every value she gives goes out as it is (an open-world MCP tool, or any tool of a server at an address):
   * like `sendsWords`, but for every value, at any depth, under any key (gateway.ts `valuesIn`).
   */
  sendsAll?: boolean;
  /** One plain sentence saying what a draft or write will do, read back before it runs. Gets the parsed params. */
  summary?(params: unknown): string;
  /**
   * A write that touches something already there (an edit, a delete): looks it up before the change
   * is read back, and says what will really happen from what it found ("Delete “Team sync” on Wed
   * 10 Dec 10:00–10:30."). Throws plain words to refuse (not found, the name doesn't match). Used
   * instead of `summary`.
   */
  prepare?(params: unknown, ctx: AdapterContext): Promise<Prepared>;
  /** A write with no look-up (an add): what it touches, from its params. */
  target?(params: unknown): ChangeTarget;
  /**
   * A write that ran: how to put it back, from what ran (`params`), what came back (`result`: an add's
   * new id) and what `prepare` found before (`before`). Left out, or null: it can't be undone.
   */
  undo?(run: { params: unknown; result: unknown; before?: unknown }): Undo | null;
  /**
   * Before it runs: why it couldn't be undone, or null when it can (an add, whose undo needs the id it
   * comes back with). Left out, the hub tries `undo` with no result.
   */
  undoable?(run: { params: unknown; before?: unknown }): string | null;
  /**
   * The other kinds of request that also ask for this one (Files' edit: "add milk to shopping.md" asks for
   * an add, and appending is how it's done). Its own kind always counts.
   */
  asks?: readonly WriteKind[];
  /** Always read back and waits for a yes, whatever "Ask me first" says (a file edit). */
  alwaysAsk?: boolean;
  /**
   * A change whose kind can't be read from the owner's words (an MCP server's tool): taken whatever kind
   * of change their message asks for, or none. Only with `alwaysAsk`: the read-back and their yes are the consent.
   */
  anyAsk?: boolean;
  /**
   * Only the hub's undo runs it (it puts back a change that ran: removes a file Files added, restores an
   * edited one). She can't call it, and it's never listed.
   */
  undoOnly?: boolean;
  /**
   * It reads the owner's own text (a file): the rest of the turn is treated as having read words anyone
   * could have written, so changes elsewhere wait for a yes and can't go to an address only that text named.
   */
  readsText?: boolean;
  /** Param names whose values never reach the audit (a file's new text). */
  auditHide?: readonly string[];
  /** The audit row's summary for a read (path and size, never contents), from its params and result. */
  audit?(params: unknown, result: unknown): string;
  /** The read-back as kept in the audit: what it would write left out. */
  auditSummary?(summary: string): string;
  /** About how much of its result she gets (RESULT_CAP when left out): a file's page is bigger. */
  resultCap?: number;
  /**
   * Where a draft or change really goes, when its params don't say it all (Gmail's reply goes to the
   * original's sender): looked up before it runs in a turn that read outside text, and checked like `to`.
   */
  recipients?(params: unknown, ctx: AdapterContext): Promise<string[]>;
  /**
   * Why the owner's own words don't cover this change (a long text they never gave), or null. Checked
   * after the kind they asked for, before the look-up.
   */
  ownerCheck?(params: unknown, ownerWords: readonly string[]): string | null;
  /** How long its read-back may be (240 characters when left out): a file edit says its whole new text. */
  readBackMax?: number;
};

export type ConnectorSecret = {
  key: string;
  label: string;
  help: string;
  /** Doesn't block "ready"; only a set optional secret makes config native-only. */
  optional?: boolean;
};
/**
 * `folder`: a folder on this Mac (LifeOS's sync folder). Only the Mac app sets it (never a page, a phone or the
 * hub's environment), and it's held to Files' folder rules (`checkNewFolder`): kept as its real path.
 */
type ConfigFieldType = "url" | "text" | "folder";
export type ConnectorConfigField = { key: string; label: string; type: ConfigFieldType; placeholder?: string; required: boolean };

/** "other": connectors added from a manifest file. */
export type ConnectorCategory = "system" | "day" | "media" | "coding" | "homelab" | "mail" | "calendar" | "other";

/**
 * A connector added from a manifest file (manifest.ts): where it came from and where it goes, shown
 * in Settings and kept with it.
 */
export type PluginInfo = {
  /**
   * A fresh id per install. The Mac app keeps this file's tokens and address under it
   * (`<id>~<install>`), so a later file with the same id never gets them.
   */
  install: string;
  /** The fixed address from the file ("https://en.wikipedia.org"), or "" when the owner types it. */
  address: string;
  /** Where requests and tokens go: the fixed host, or the typed address' host once there is one ("" before). */
  host: string;
  /** The owner types the address in the Mac app (an address on their network). */
  ownerTyped: boolean;
  installedAt: string;
};

export type ConnectorAuth =
  | { kind: "none" }
  /** Secrets typed by hand in the Mac app (or set in the hub's environment). */
  | { kind: "token" }
  | {
      kind: "oauth";
      provider: "anilist" | "mal" | "github" | "google";
      flow: "pkce" | "implicit" | "device" | "loopback";
      scopes: string[];
      multiAccount: boolean;
    };

export type ConnectorManifest = {
  /** Stable, lowercase: "system", "anilist", "github". */
  id: string;
  name: string;
  /** One plain line for Settings › Connections. */
  blurb: string;
  kind: "builtin" | "mcp" | "plugin";
  version: number;
  category: ConnectorCategory;
  /** SF Symbol name for the Mac; the web maps it to its own icon set. */
  icon: string;
  /** Its page under docs/connectors/, e.g. "anilist.md". */
  docs: string;
  auth: ConnectorAuth;
  actions: ConnectorAction[];
  /** Env name derived: NEF_CONNECTOR_<ID>_<KEY>, upper-cased. */
  secrets: ConnectorSecret[];
  /**
   * Optional secrets that work as alternatives: ready needs at least one group with every key set
   * (Grafana: a token, or a username and password). Left out, optional secrets never block ready.
   */
  secretsOneOf?: string[][];
  config: ConnectorConfigField[];
  /** Set for a connector added from a manifest file (`kind: "plugin"`). */
  plugin?: PluginInfo;
  /** Works in the folders the owner picked in the Mac app (Files): the gateway hands them over as `ctx.files`. */
  usesFolders?: boolean;
};

/** A folder the owner picked in the Mac app: read in it, or also write. `path` is its real path, as checked then. */
export type FolderMode = "read" | "write";
export type FileFolder = { id: string; path: string; name: string; mode: FolderMode; addedAt: string };

/** What Files gets: the folders, where edit backups go, and what's never touched even inside a folder. */
export type FilesAccess = {
  folders: readonly FileFolder[];
  /** Where an edited file's copy is kept for undo; null when this hub keeps none (edits refuse). */
  backupDir: string | null;
  /** Real paths never read or written (the repo, the hub's data and database, its logs). */
  protect: readonly string[];
  /** The owner's home folder (its real path): ~/Library is never touched. */
  home: string;
  /** The most one read may return now (what's left of this reply's Files budget); a page when left out. */
  pageMax?: number;
};

/** A signed-in account as the hub keeps it: who, never a token. */
export type AccountStatus = "ready" | "needs_refresh";
export type ConnectorAccount = {
  account: string;
  name: string;
  handle: string | null;
  email: string | null;
  avatarUrl: string | null;
  status: AccountStatus;
  connectedAt: string;
};

/** What identify() says about the account whose tokens just arrived. */
export type AccountIdentity = { account: string; name: string; handle?: string; email?: string; avatarUrl?: string };

export type AdapterContext = {
  config: Record<string, string>;
  /**
   * A secret for the account this call is for (`account`), else the connector-wide one (account
   * `default`: a client secret, a hand-typed token, or the environment).
   */
  secret(key: string): string | undefined;
  /** The account this call is for: the one asked for, or the only one. Undefined when there are several and none was named. */
  account?: string;
  /** Every signed-in account (none for a connector without sign-in). */
  accounts: ConnectorAccount[];
  /** A secret for a given account, for adapters that read across all of them. */
  secretFor(account: string, key: string): string | undefined;
  signal: AbortSignal;
  /** Files only (`usesFolders`): the folders the owner picked and the hub's limits. */
  files?: FilesAccess;
  /**
   * For `prepare` only: the chat and companion the change comes from (LifeOS keeps a new event's answers per chat),
   * and the owner's own words behind the request (LifeOS checks a value she picked, like the game, against them).
   */
  conversation?: { threadId: string | null; agent: string | null; ownerWords?: readonly string[] };
};

export type CheckResult = { ok: true; detail?: string } | { ok: false; error: string };

/**
 * Thrown by an adapter when the service says the access token is no longer good (a 401): the hub
 * marks the account `needs_refresh` and asks the Mac app for a fresh one. `account` defaults to the
 * call's account.
 */
export class NeedsRefresh extends Error {
  readonly account: string | undefined;
  constructor(account?: string, message = "The sign-in needs renewing.") {
    super(message);
    this.name = "NeedsRefresh";
    this.account = account;
  }
}

/**
 * A connector that reads a folder another app keeps in sync (LifeOS): what Settings shows about it. Never the
 * data itself. `state`: no folder picked; the folder can't be used (`problem`); nothing in it yet; a snapshot
 * that's read; one in a newer format than this hub knows; or one that couldn't be read (`problem`).
 */
export type SyncState = "no_folder" | "folder_problem" | "waiting" | "ready" | "newer" | "unreadable";
export type SyncReceipt = { intentId: string; status: "applied" | "rejected"; reason: string; at: string | null; change: string | null };
export type ConnectorSync = {
  state: SyncState;
  /** The folder's own name (its last part), and its path. */
  folderName: string | null;
  folder: string | null;
  problem: string | null;
  /** When the other app last wrote its snapshot (ISO), and whether that's over a week ago. */
  exportedAt: string | null;
  stale: boolean;
  /** Changes written for the other app that it hasn't picked up yet. */
  pending: number;
  /** The newest change it turned down, and why. */
  lastRejection: SyncReceipt | null;
  /** What it did with the latest changes, newest first (a few). */
  receipts: SyncReceipt[];
};

/** One line for her turn context, from a connector: its own words, and words from its data (wrapped as outside data). */
export type ContextNote = { before: string; data: string; after: string };

export type ConnectorAdapter = {
  manifest: ConnectorManifest;
  /**
   * A folder-synced connector (LifeOS): looks at its folder again (async, never blocking), so `syncStatus` and
   * `contextNote` can answer from what it found. Called before GET /api/connectors.
   */
  refreshStatus?(config: Record<string, string>): Promise<void>;
  /** What Settings shows about its folder, from what was last looked at. No I/O. */
  syncStatus?(config: Record<string, string>): ConnectorSync;
  /** A line for her turn context while it's ready (LifeOS: the values an event can take). No I/O. */
  contextNote?(config: Record<string, string>): ContextNote | null;
  /** Optional live check ("Check" button): reach the service, verify the token. */
  check?(ctx: AdapterContext): Promise<CheckResult>;
  /** Who the tokens just pushed belong to. Called once per new account; `ctx.account` is a temporary slot. */
  identify?(ctx: AdapterContext): Promise<AccountIdentity>;
  /**
   * Runs one action. A draft may return `{ clipboard: string, … }`: the hub copies that text on the
   * Mac (or the page does, in a browser).
   */
  invoke(action: string, params: unknown, ctx: AdapterContext): Promise<unknown>;
};

/** In order of precedence. */
const CONNECTOR_STATUSES = ["master_off", "off", "needs_secret", "needs_config", "error", "ready"] as const;
export type ConnectorStatus = (typeof CONNECTOR_STATUSES)[number];

export type SecretSource = "mac" | "env";
type ConfigSource = "saved" | "env";
export type MasterSource = "default" | "setting" | "env";

/** One connector as GET /api/connectors shows it. Never a token. */
export type ConnectorView = {
  id: string;
  name: string;
  blurb: string;
  kind: ConnectorManifest["kind"];
  category: ConnectorCategory;
  icon: string;
  docs: string;
  auth: ConnectorAuth;
  enabled: boolean;
  /** Draft and write actions may run (write still only after the owner's yes, unless `askFirst` is off). */
  allowChanges: boolean;
  /**
   * "Ask me first" (default on): a write is read back and waits for the owner's yes. Off (set in the Mac
   * app only), a change their latest message asks for, naming it, runs straight away.
   */
  askFirst: boolean;
  status: ConnectorStatus;
  statusText: string;
  /**
   * `summary` is `description` for people: no parameter notes, "you" for the owner (Settings pages).
   * `alwaysAsk`: read back and waits for a yes even with Ask me first off.
   */
  actions: { id: string; tier: ConnectorTier; description: string; summary: string; sendsWords?: string[]; alwaysAsk?: boolean }[];
  /** Connector-wide secrets (account `default`): set or missing, never the value. */
  secrets: { key: string; label: string; help: string; optional: boolean; set: boolean; source: SecretSource | null; envName: string }[];
  /** Signed-in accounts; empty for a connector without sign-in (its one implicit account is `default`). */
  accounts: ConnectorAccount[];
  /** It holds a token, so only the Mac app (or the hub's environment) sets its config. */
  configNativeOnly: boolean;
  config: {
    key: string;
    label: string;
    type: ConfigFieldType;
    placeholder?: string;
    required: boolean;
    value: string;
    /** "saved" (set in the tab or the Mac app), "env" (NEF_CONNECTOR_<ID>_<KEY>) or null. */
    source: ConfigSource | null;
    envName: string;
    /** A linked phone can't change this one: a sign-in's setup, or the address a token is sent to. */
    macOnly: boolean;
  }[];
  lastUsedAt: string | null;
  lastError: string | null;
  /** Added from a manifest file: where it goes. Absent for the built-ins. */
  plugin?: PluginInfo;
  /**
   * Files: the folders the owner picked (added only in the Mac app; any client may remove one). `problem`
   * says why one can't be used now (gone, moved, replaced by a link), else null.
   */
  folders?: { id: string; name: string; path: string; mode: FolderMode; addedAt: string; problem: string | null }[];
  /** LifeOS: its sync folder, the last snapshot, and what became of the changes sent to it. */
  sync?: ConnectorSync;
  /** An MCP server (docs/apps/mcp.md): how it's reached, and every tool it listed with the owner's picks. */
  mcp?: McpView;
  /** Added (or, for an MCP server, last re-addressed) from a linked phone: its device id. Switched off when that phone is unlinked. */
  addedByDevice?: string;
  /**
   * What a linked device asked for and the Mac app hasn't confirmed (switching it on, letting her make
   * changes, settings): nothing of it applies until then. `at` goes back with the Confirm.
   */
  held?: { enabled?: true; allowChanges?: true; config?: Record<string, string>; device: string | null; deviceName: string | null; at: string };
};

/** One tool of an MCP server as Settings shows it. `action`: the id she calls it by. */
export type McpToolView = {
  name: string;
  action: string;
  title: string;
  description: string;
  /** From the server's hints: read-only, or a change (no hints count as a change). */
  kind: "read" | "change";
  destructive: boolean;
  hinted: boolean;
  enabled: boolean;
  /** "auto": by its kind; "always": read back and wait for a yes; "never": runs with no yes. */
  ask: "auto" | "always" | "never";
  /** How it runs now, from its kind and `ask`. */
  tier: ConnectorTier;
  /** What it takes, short. */
  params: string;
};

export type McpView = {
  transport: "stdio" | "http";
  command: string;
  args: string[];
  /** The exact command that runs, quoted as a shell would show it ("" for a server at an address). */
  commandLine: string;
  url: string;
  /** Names only; their values are secrets (see `secrets`). */
  env: string[];
  headers: string[];
  tools: McpToolView[];
  resources: string[];
  prompts: string[];
  /** The server's own name and version, from the last Test. */
  server: { name: string; version: string } | null;
  /** When the tools were last listed; null before the first Test. */
  testedAt: string | null;
  /** Its process (or session) is open now. */
  running: boolean;
  /** Saved from the paired phone (added, or its address changed), and when; null once the Mac app saves it. */
  changedBy: "phone" | null;
  changedAt: string | null;
};

export type ConnectorsView = {
  master: { enabled: boolean; source: MasterSource };
  connectors: ConnectorView[];
  /** Files removed from this hub, by install (newest first): the Mac app deletes the tokens it kept for them. */
  removed?: { id: string; install: string; removedAt: string }[];
  /** This hub's id (devices.ts), so the Mac app acts on `removed` only for installs it saw on this hub. */
  hub?: string;
};
