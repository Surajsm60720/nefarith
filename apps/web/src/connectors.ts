/**
 * Connections in the page's Settings: services the companions can use (docs/apps/connectors.md).
 * GET /api/connectors lists them; PATCH turns one on or off and saves its config;
 * POST …/check tries it. Tokens never reach the page: only whether each one is set.
 * Every change, from anywhere, comes as a `connectors` event on /api/events.
 */

export type ConnectorStatus = "master_off" | "off" | "needs_secret" | "needs_config" | "error" | "ready";

/** `sendsWords`: a connector from a file's inputs whose words she chooses, sent to its host as they are. */
export type ConnectorAction = { id: string; tier: string; description: string; summary?: string; sendsWords?: string[] };

export type ConnectorSecret = {
  key: string;
  label: string;
  help: string;
  set: boolean;
  source: "mac" | "env" | null;
  envName: string;
  /** Doesn't block "ready" (a client secret some services don't need). */
  optional: boolean;
};

export type ConnectorCategory = "system" | "media" | "coding" | "homelab" | "mail" | "calendar" | "day" | "other";

/** How it's signed in to: nothing, a token set where the hub runs, or a sign-in the Mac app runs. */
export type ConnectorAuth =
  | { kind: "none" }
  | { kind: "token" }
  | { kind: "oauth"; provider: string; flow: string; multiAccount: boolean };

/** A signed-in account, as the hub identified it. Never a token. */
export type ConnectorAccount = {
  account: string;
  name: string;
  handle: string;
  email: string;
  /** http(s) only; empty otherwise. */
  avatarUrl: string;
  /** "ready" or "needs_refresh". */
  status: string;
  connectedAt: string | null;
};

export type ConnectorConfigField = {
  key: string;
  label: string;
  /** A folder is picked in the Mac app, never typed here. */
  type: "url" | "text" | "folder";
  placeholder: string;
  required: boolean;
  value: string;
  /** "saved" (set in the tab or the Mac app), "env" (the hub's environment) or null. */
  source: "saved" | "env" | null;
  envName: string;
};

/** Added from a manifest file in the Mac app: where it goes. */
export type ConnectorPlugin = {
  /** Where requests go: the file's host, or the host of the address typed in the Mac app ("" before). */
  host: string;
  /** The address is typed in the Mac app (something on the owner's network). */
  ownerTyped: boolean;
  installedAt: string | null;
};

/** Files: a folder picked in the Mac app. She reads in it, and writes only when `mode` is "write". */
export type ConnectorFolder = {
  id: string;
  name: string;
  path: string;
  mode: "read" | "write";
  /** Why it can't be used now (gone, moved, replaced by a link), else null. */
  problem: string | null;
};

/** What LifeOS answered about one change sent to it. */
export type SyncReceipt = { intentId: string; status: "applied" | "rejected"; reason: string; at: string | null; change: string | null };

/** LifeOS: its sync folder (picked in the Mac app), its last snapshot, and the changes sent to it. Never the data. */
export type ConnectorSync = {
  state: "no_folder" | "folder_problem" | "waiting" | "ready" | "newer" | "unreadable";
  folderName: string | null;
  problem: string | null;
  exportedAt: string | null;
  stale: boolean;
  pending: number;
  lastRejection: SyncReceipt | null;
  receipts: SyncReceipt[];
};

/** One tool of an MCP server: what it does, its kind from the server's hints, and the owner's picks. */
export type McpTool = {
  name: string;
  title: string;
  description: string;
  kind: "read" | "change";
  enabled: boolean;
  /** "auto": by its kind; "always": waits for a yes; "never": runs with no yes (set only in the Mac app). */
  ask: "auto" | "always" | "never";
};

/** An MCP server added in the Mac app (docs/apps/mcp.md). Never a secret value. */
export type ConnectorMcp = {
  transport: "stdio" | "http";
  /** The exact command it runs ("" for a server at an address). */
  commandLine: string;
  url: string;
  tools: McpTool[];
  resources: number;
  prompts: number;
  server: { name: string; version: string } | null;
  testedAt: string | null;
};

export type Connector = {
  id: string;
  name: string;
  blurb: string;
  enabled: boolean;
  status: ConnectorStatus;
  statusText: string;
  actions: ConnectorAction[];
  secrets: ConnectorSecret[];
  /** It has a token, so its address is set only in the Mac app or the hub's environment. */
  configNativeOnly: boolean;
  config: ConnectorConfigField[];
  lastUsedAt: string | null;
  lastError: string | null;
  category: ConnectorCategory;
  /** An SF Symbol name (for the Mac); the page picks its own glyph by category. */
  icon: string;
  docs: string;
  auth: ConnectorAuth;
  /** Drafts and changes may run. Turned on only in the Mac app. */
  allowChanges: boolean;
  /** Changes are read back and wait for a yes. On unless turned off in the Mac app; any client may turn it back on. */
  askFirst: boolean;
  accounts: ConnectorAccount[];
  /** Set when it was added from a manifest file; null for the built-ins. */
  plugin: ConnectorPlugin | null;
  /** Files: the folders picked in the Mac app; null for every other connector. */
  folders: ConnectorFolder[] | null;
  /** LifeOS: its sync folder and snapshot; null for every other connector. */
  sync: ConnectorSync | null;
  /** An MCP server; null for every other connector. */
  mcp: ConnectorMcp | null;
};

export type ConnectorMaster = { enabled: boolean; source: "default" | "setting" | "env" };

export type ConnectorList = { master: ConnectorMaster; connectors: Connector[] };

export type CheckResult = { ok: true; detail: string } | { ok: false; error: string };

export class ConnectorError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const STATUSES: readonly ConnectorStatus[] = ["master_off", "off", "needs_secret", "needs_config", "error", "ready"];

const str = (value: unknown) => (typeof value === "string" ? value : "");
const list = (value: unknown) => (Array.isArray(value) ? value : []);
const record = (value: unknown) => (value && typeof value === "object" ? (value as Record<string, unknown>) : null);

function readAction(raw: unknown): ConnectorAction | null {
  const r = record(raw);
  if (!r || typeof r.id !== "string" || !r.id) return null;
  const sends = list(r.sendsWords).filter((name): name is string => typeof name === "string" && Boolean(name));
  return { id: r.id, tier: str(r.tier) || "read", description: str(r.description), ...(sends.length ? { sendsWords: sends } : {}) };
}

/** "summary sends words she chooses (title) to en.wikipedia.org.", one per read that does; empty when none do. */
export function wordsSentLines(connector: Pick<Connector, "actions" | "plugin">): string[] {
  const host = connector.plugin?.host || "the address you type";
  return connector.actions
    .filter((action) => action.sendsWords?.length)
    .map((action) => `${action.id} sends words she chooses (${action.sendsWords!.map((name) => name.replace(/_/g, " ")).join(", ")}) to ${host}.`);
}

function readSecret(raw: unknown): ConnectorSecret | null {
  const r = record(raw);
  if (!r || typeof r.key !== "string" || !r.key) return null;
  return {
    key: r.key,
    label: str(r.label) || r.key,
    help: str(r.help),
    set: r.set === true,
    source: r.source === "mac" || r.source === "env" ? r.source : null,
    envName: str(r.envName),
    optional: r.optional === true,
  };
}

const CATEGORIES: readonly ConnectorCategory[] = ["system", "media", "coding", "homelab", "mail", "calendar", "day", "other"];

function readAuth(raw: unknown): ConnectorAuth {
  const r = record(raw);
  if (r?.kind === "oauth") return { kind: "oauth", provider: str(r.provider), flow: str(r.flow), multiAccount: r.multiAccount === true };
  if (r?.kind === "token") return { kind: "token" };
  return { kind: "none" };
}

/** A picture address the page may load: http or https only. */
function safeImage(value: unknown): string {
  const url = str(value);
  return /^https?:\/\//i.test(url) ? url : "";
}

function readAccount(raw: unknown): ConnectorAccount | null {
  const r = record(raw);
  if (!r || typeof r.account !== "string" || !r.account) return null;
  return {
    account: r.account,
    name: str(r.name),
    handle: str(r.handle),
    email: str(r.email),
    avatarUrl: safeImage(r.avatarUrl),
    status: str(r.status) || "ready",
    connectedAt: str(r.connectedAt) || null,
  };
}

function readField(raw: unknown): ConnectorConfigField | null {
  const r = record(raw);
  if (!r || typeof r.key !== "string" || !r.key) return null;
  return {
    key: r.key,
    label: str(r.label) || r.key,
    type: r.type === "url" || r.type === "folder" ? r.type : "text",
    placeholder: str(r.placeholder),
    required: r.required === true,
    value: str(r.value),
    source: r.source === "saved" || r.source === "env" ? r.source : null,
    envName: str(r.envName),
  };
}

function readPlugin(raw: unknown): ConnectorPlugin | null {
  const r = record(raw);
  if (!r || typeof r.install !== "string") return null;
  return { host: str(r.host), ownerTyped: r.ownerTyped === true, installedAt: str(r.installedAt) || null };
}

const ASK_MODES: readonly McpTool["ask"][] = ["auto", "always", "never"];

function readMcpTool(raw: unknown): McpTool | null {
  const r = record(raw);
  if (!r || typeof r.name !== "string" || !r.name) return null;
  return {
    name: r.name,
    title: str(r.title),
    description: str(r.description),
    kind: r.kind === "read" ? "read" : "change",
    enabled: r.enabled === true,
    ask: ASK_MODES.includes(r.ask as McpTool["ask"]) ? (r.ask as McpTool["ask"]) : "auto",
  };
}

export function readMcp(raw: unknown): ConnectorMcp | null {
  const r = record(raw);
  if (!r || (r.transport !== "stdio" && r.transport !== "http")) return null;
  const server = record(r.server);
  return {
    transport: r.transport,
    commandLine: str(r.commandLine),
    url: str(r.url),
    tools: list(r.tools).flatMap((t) => readMcpTool(t) ?? []),
    resources: list(r.resources).length,
    prompts: list(r.prompts).length,
    server: server && typeof server.name === "string" ? { name: server.name, version: str(server.version) } : null,
    testedAt: str(r.testedAt) || null,
  };
}

function readFolder(raw: unknown): ConnectorFolder | null {
  const r = record(raw);
  if (!r || typeof r.id !== "string" || !r.id || typeof r.path !== "string") return null;
  return { id: r.id, name: str(r.name) || r.path, path: r.path, mode: r.mode === "write" ? "write" : "read", problem: str(r.problem) || null };
}

const SYNC_STATES: readonly ConnectorSync["state"][] = ["no_folder", "folder_problem", "waiting", "ready", "newer", "unreadable"];

function readReceipt(raw: unknown): SyncReceipt | null {
  const r = record(raw);
  if (!r || typeof r.intentId !== "string" || (r.status !== "applied" && r.status !== "rejected")) return null;
  return { intentId: r.intentId, status: r.status, reason: str(r.reason), at: str(r.at) || null, change: str(r.change) || null };
}

function readSync(raw: unknown): ConnectorSync | null {
  const r = record(raw);
  if (!r) return null;
  return {
    state: SYNC_STATES.includes(r.state as ConnectorSync["state"]) ? (r.state as ConnectorSync["state"]) : "waiting",
    folderName: str(r.folderName) || null,
    problem: str(r.problem) || null,
    exportedAt: str(r.exportedAt) || null,
    stale: r.stale === true,
    pending: typeof r.pending === "number" && Number.isFinite(r.pending) ? Math.max(0, Math.floor(r.pending)) : 0,
    lastRejection: readReceipt(r.lastRejection),
    receipts: list(r.receipts).flatMap((entry) => readReceipt(entry) ?? []),
  };
}

/** One connector as the hub returns it, or null when it isn't one. */
export function readConnector(raw: unknown): Connector | null {
  const r = record(raw);
  if (!r || typeof r.id !== "string" || !r.id) return null;
  // PATCH may wrap it: { connector: {...} }.
  if (r.connector && !r.name) return readConnector(r.connector);
  const status = STATUSES.includes(r.status as ConnectorStatus) ? (r.status as ConnectorStatus) : r.enabled === true ? "ready" : "off";
  return {
    id: r.id,
    name: str(r.name) || r.id,
    blurb: str(r.blurb),
    enabled: r.enabled === true,
    status,
    statusText: str(r.statusText),
    actions: list(r.actions).flatMap((a) => readAction(a) ?? []),
    secrets: list(r.secrets).flatMap((s) => readSecret(s) ?? []),
    // An older hub doesn't say; a connector with a token is treated as locked either way.
    configNativeOnly: r.configNativeOnly === true || list(r.secrets).length > 0,
    config: list(r.config).flatMap((f) => readField(f) ?? []),
    lastUsedAt: str(r.lastUsedAt) || null,
    lastError: str(r.lastError) || null,
    category: CATEGORIES.includes(r.category as ConnectorCategory) ? (r.category as ConnectorCategory) : r.category === undefined ? "system" : "other",
    icon: str(r.icon),
    docs: str(r.docs),
    auth: readAuth(r.auth),
    allowChanges: r.allowChanges === true,
    askFirst: r.askFirst !== false,
    accounts: list(r.accounts).flatMap((a) => readAccount(a) ?? []),
    plugin: readPlugin(r.plugin),
    folders: Array.isArray(r.folders) ? r.folders.flatMap((f) => readFolder(f) ?? []) : null,
    sync: readSync(r.sync),
    mcp: readMcp(r.mcp),
  };
}

/** The list from GET /api/connectors; unknown shapes give an empty list rather than throwing. */
export function readConnectorList(body: unknown): ConnectorList {
  const b = record(body) ?? {};
  const m = record(b.master);
  const master: ConnectorMaster = {
    enabled: m ? m.enabled !== false : true,
    source: m?.source === "setting" || m?.source === "env" ? m.source : "default",
  };
  return { master, connectors: list(b.connectors).flatMap((c) => readConnector(c) ?? []) };
}

export function readCheck(body: unknown): CheckResult {
  const b = record(body) ?? {};
  if (b.ok === true) return { ok: true, detail: str(b.detail) };
  return { ok: false, error: str(b.error) || "It didn't answer." };
}

const sentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);

export function connectorErrorText(error: unknown): string {
  if (error instanceof ConnectorError) {
    if (error.status === 0) return "Can't reach Nefarith. Check it's running, then try again.";
    if (error.message) return sentence(error.message);
    if (error.status === 404) return "This hub doesn't have connectors yet. Update it and restart it.";
    return `Something went wrong (${error.status}). Try again.`;
  }
  return "Something went wrong. Try again.";
}

async function request(path: string, init?: RequestInit): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(path, {
      cache: "no-store",
      ...init,
      headers: init?.body ? { "content-type": "application/json" } : undefined,
    });
  } catch {
    throw new ConnectorError(0, "");
  }
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    // A 404 from a route that exists (an unknown connector) carries its own words.
    throw new ConnectorError(res.status, typeof body.error === "string" ? body.error : typeof body.message === "string" ? body.message : "");
  }
  return body;
}

export async function loadConnectors(): Promise<ConnectorList> {
  return readConnectorList(await request("/api/connectors"));
}

async function patch(id: string, body: { enabled?: boolean; config?: Record<string, string>; askFirst?: true }): Promise<Connector | null> {
  return readConnector(await request(`/api/connectors/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(body) }));
}

export const setConnectorEnabled = (id: string, enabled: boolean) => patch(id, { enabled });

/** Turns "Ask me first" back on. Turning it off is only in the Mac app; the hub refuses it from here. */
export const askFirstAgain = (id: string) => patch(id, { askFirst: true });

export const saveConnectorConfig = (id: string, key: string, value: string) => patch(id, { config: { [key]: value } });

/** Removes a connector added from a file. Adding one happens only in the Mac app. */
export async function removeConnector(id: string): Promise<void> {
  await request(`/api/connectors/${encodeURIComponent(id)}`, { method: "DELETE" });
}

/** Files: she can't reach this folder any more (its files stay). Adding one happens only in the Mac app. */
export async function removeFolder(id: string): Promise<void> {
  await request(`/api/connectors/files/folders/${encodeURIComponent(id)}`, { method: "DELETE" });
}

/**
 * Runs (or reaches) a saved MCP server and lists its tools again. Adding and editing one are the Mac app's;
 * the hub refuses them from a page.
 */
export async function testMcpServer(id: string): Promise<CheckResult> {
  try {
    const body = record(await request(`/api/connectors/mcp/${encodeURIComponent(id)}/test`, { method: "POST", body: "{}" })) ?? {};
    const count = list(body.tools).length;
    return { ok: true, detail: `${count} tool${count === 1 ? "" : "s"} found.` };
  } catch (err) {
    return { ok: false, error: connectorErrorText(err) };
  }
}

/** A tool on or off, or "auto"/"always" for how it asks ("never" is only set in the Mac app). */
export async function setMcpTool(id: string, tool: string, body: { enabled?: boolean; ask?: "auto" | "always" }): Promise<Connector | null> {
  return readConnector(await request(`/api/connectors/mcp/${encodeURIComponent(id)}/tools`, { method: "PATCH", body: JSON.stringify({ tool, ...body }) }));
}

export async function checkConnector(id: string): Promise<CheckResult> {
  try {
    return readCheck(await request(`/api/connectors/${encodeURIComponent(id)}/check`, { method: "POST", body: "{}" }));
  } catch (err) {
    return { ok: false, error: connectorErrorText(err) };
  }
}

/** The master switch is a shared setting, like `bridges`. */
export async function setConnectorsMaster(on: boolean): Promise<void> {
  await request("/api/settings", { method: "PATCH", body: JSON.stringify({ connectors: on ? "on" : "off" }) });
}

/** How the status line reads: on, needs something, broken, or off. */
export type StatusTone = "on" | "warn" | "bad" | "off";

export function statusTone(status: ConnectorStatus): StatusTone {
  if (status === "ready") return "on";
  if (status === "needs_secret" || status === "needs_config") return "warn";
  if (status === "error") return "bad";
  return "off";
}

const STATUS_TEXT: Record<ConnectorStatus, string> = {
  master_off: "Connectors are turned off.",
  off: "Off.",
  needs_secret: "Needs a token.",
  needs_config: "Needs its address.",
  error: "Something went wrong.",
  ready: "On.",
};

/**
 * The row's status line. With every connector turned off at the top, the banner says so once;
 * each row says only whether it's on for when they come back.
 */
export function statusLine(connector: Pick<Connector, "status" | "statusText" | "enabled">): string {
  if (connector.status === "master_off") return connector.enabled ? "On once connectors are turned back on." : "Off.";
  return connector.statusText || STATUS_TEXT[connector.status];
}

/** What a missing or set token row says, and what it offers. */
export function tokenState(
  secret: ConnectorSecret,
  native: boolean,
  /** A connector from a file takes its tokens only from the Mac app, never the hub's environment. */
  fromFile = false,
): { text: string; action: "add" | null; env: string | null } {
  if (secret.set) {
    const from = secret.source === "mac" ? " in the Mac app" : secret.source === "env" && secret.envName ? ` from ${secret.envName}` : "";
    return { text: `Added${from}.`, action: null, env: null };
  }
  if (native) return { text: "Not added yet.", action: "add", env: null };
  if (fromFile) return { text: "Not added yet. Add it in the Mac app.", action: null, env: null };
  return { text: "Not added yet.", action: null, env: secret.envName || null };
}

/**
 * A locked config field (a connector with a token): what it reads, and where it's changed.
 * In the Mac app that's its Settings; in a browser, the hub's environment.
 */
export function lockedField(
  field: ConnectorConfigField,
  native: boolean,
  /** A connector from a file takes its address only from the Mac app, never the hub's environment. */
  fromFile = false,
): { text: string; action: "mac" | null; note: string | null; env: string | null } {
  const text = field.value || "Not set yet.";
  if (native) {
    const note = field.source === "env" && field.envName ? `From ${field.envName} on the hub.` : null;
    return { text, action: "mac", note, env: null };
  }
  if (fromFile) return { text, action: null, note: "Set in the Mac app.", env: null };
  if (field.source === "saved") return { text, action: null, note: "Set in the Mac app.", env: null };
  if (field.source === "env") return { text, action: null, note: field.envName ? `From ${field.envName}.` : null, env: null };
  return { text, action: null, note: null, env: field.envName || null };
}

/** The last error worth showing on its own line: not when the status line already says it. */
export function lastErrorLine(connector: Pick<Connector, "status" | "statusText" | "lastError">): string | null {
  if (!connector.lastError) return null;
  if (connector.status === "error" && connector.statusText.trim() === connector.lastError.trim()) return null;
  return connector.lastError;
}

/**
 * LifeOS on the page: its folder (picked in the Mac app), its last snapshot, what's waiting and what LifeOS
 * last turned down. `when` words a time ("Today, 14:05"). `warn` lines say something is wrong.
 */
export function syncLines(sync: ConnectorSync, when: (iso: string) => string): { text: string; warn: boolean }[] {
  const lines: { text: string; warn: boolean }[] = [];
  if (sync.state === "no_folder") return [{ text: "Pick the folder LifeOS syncs to in the Mac app.", warn: true }];
  if (sync.state === "folder_problem") lines.push({ text: sync.problem ?? "Its folder can't be read. Pick it again in the Mac app.", warn: true });
  else lines.push({ text: `Folder: ${sync.folderName ?? "chosen"}, chosen in the Mac app.`, warn: false });
  if (sync.state === "waiting") lines.push({ text: "Waiting for the first snapshot. Open LifeOS with sync on.", warn: false });
  if (sync.state === "newer") lines.push({ text: "LifeOS's snapshot is a newer format than this Nefarith. Update Nefarith to read it.", warn: true });
  if (sync.state === "unreadable") lines.push({ text: sync.problem ?? "Its snapshot couldn't be read.", warn: true });
  if (sync.state === "ready" && sync.exportedAt) {
    const at = when(sync.exportedAt);
    lines.push(
      sync.stale
        ? { text: `Snapshot from ${at || "a while ago"}: over a week old. Open LifeOS to send a fresh one.`, warn: true }
        : { text: `Snapshot from ${at || "earlier"}.`, warn: false },
    );
  }
  if (sync.pending > 0) lines.push({ text: `${sync.pending} ${sync.pending === 1 ? "change" : "changes"} waiting for LifeOS to open.`, warn: false });
  if (sync.lastRejection) {
    const reason = sync.lastRejection.reason.trim();
    lines.push({ text: reason ? `LifeOS rejected the last change: ${reason}` : "LifeOS rejected the last change.", warn: true });
  }
  return lines;
}

/** What she can look up: the read actions. */
export function readActions(connector: Pick<Connector, "actions">): ConnectorAction[] {
  return connector.actions.filter((action) => action.tier === "read");
}

/** What she can change: drafts and writes. */
export function changeActions(connector: Pick<Connector, "actions">): ConnectorAction[] {
  return connector.actions.filter((action) => action.tier === "draft" || action.tier === "write");
}

/**
 * Setup steps shown on a connector's row, by id: short and numbered; the full version is its
 * docs page. The Mac app shows its own (ConnectorPage.setupSteps); these are for a browser,
 * where tokens and the current location come from the Mac app or the hub's environment.
 */
export const SETUP_STEPS: Readonly<Record<string, readonly string[]>> = {
  files: [
    "Folders are added in the Mac app, under Settings › Connections › Files: one for reading, or one for writing.",
    "Turn Files on here or there.",
    "To let her add or edit text files, turn on Allow changes in the Mac app. Edits are always read back first.",
  ],
  lifeos: [
    "On your iPhone, open LifeOS Settings › Nefarith and turn sync on.",
    "In the Mac app, under Settings › Connections › LifeOS, pick the folder LifeOS syncs to.",
    "Turn LifeOS on here or there. She answers from the last snapshot LifeOS wrote.",
    "To let her send events to LifeOS, turn on Allow changes in the Mac app. Each one is read back first.",
  ],
  weather: [
    "Add your places below, separated by semicolons: Home = Pune, India; Office = Mumbai.",
    "Press Check to see where each one was found.",
    "Where you are right now comes from the Mac app (Use My Location). Without it, she uses the first place.",
  ],
  uptimekuma: [
    "Type Uptime Kuma's address, with its port: http://192.168.1.20:3001.",
    "In Uptime Kuma, open Status Pages, make a new page, add your monitors and save. Its slug is the end of its address (/status/homelab). Type it below.",
    "Or, to read every monitor: make a key under Settings › API Keys and set it where the hub runs.",
    "Press Check.",
  ],
};

export const CATEGORY_TITLES: Record<ConnectorCategory, string> = {
  system: "System",
  media: "Media",
  coding: "Coding",
  homelab: "Homelab",
  mail: "Mail",
  calendar: "Calendar",
  day: "Day",
  other: "Other",
};

/** The connectors grouped by kind, groups in a fixed order, each in the hub's order. */
export function groupConnectors(connectors: Connector[]): { category: ConnectorCategory; connectors: Connector[] }[] {
  return CATEGORIES.flatMap((category) => {
    const group = connectors.filter((c) => c.category === category);
    return group.length ? [{ category, connectors: group }] : [];
  });
}

/** An account's name, else its handle or email, else its id. */
export function accountTitle(account: ConnectorAccount): string {
  return account.name || (account.handle ? `@${account.handle.replace(/^@/, "")}` : "") || account.email || account.account;
}

/** The line under the name: @handle or the email, when it says something the name doesn't. */
export function accountDetail(account: ConnectorAccount): string {
  const detail = account.handle ? `@${account.handle.replace(/^@/, "")}` : account.email;
  return detail && detail !== accountTitle(account) ? detail : "";
}

/** One or two letters for when there's no picture. */
export function accountInitials(account: ConnectorAccount): string {
  const words = accountTitle(account).split(/[\s._@-]+/).filter(Boolean);
  return (
    words
      .slice(0, 2)
      .map((w) => w[0]!)
      .join("")
      .toUpperCase() || "?"
  );
}

/** The text of a turn's `{ type: "clipboard", text }` action, or null when it isn't one. */
export function clipboardText(action: unknown): string | null {
  const a = record(action);
  if (!a || a.type !== "clipboard" || typeof a.text !== "string" || !a.text.trim()) return null;
  return a.text.slice(0, 100_000);
}

/** The `connectors` event on /api/events: which one changed, or "master". */
export function parseConnectorsEvent(data: string): { changed: string } | null {
  try {
    const raw = JSON.parse(data) as { changed?: unknown };
    if (typeof raw.changed === "string" && raw.changed) return { changed: raw.changed };
  } catch {
    // Not one of ours.
  }
  return null;
}
