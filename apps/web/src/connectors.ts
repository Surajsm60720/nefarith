/**
 * The Connectors tab: services the companions can read from (docs/apps/connectors.md).
 * GET /api/connectors lists them; PATCH turns one on or off and saves its config;
 * POST …/check tries it. Tokens never reach the page: only whether each one is set.
 * Every change, from anywhere, comes as a `connectors` event on /api/events.
 */

export type ConnectorStatus = "master_off" | "off" | "needs_secret" | "needs_config" | "error" | "ready";

export type ConnectorAction = { id: string; tier: string; description: string };

export type ConnectorSecret = {
  key: string;
  label: string;
  help: string;
  set: boolean;
  source: "mac" | "env" | null;
  envName: string;
};

export type ConnectorConfigField = {
  key: string;
  label: string;
  type: "url" | "text";
  placeholder: string;
  required: boolean;
  value: string;
  /** "saved" (set in the tab or the Mac app), "env" (the hub's environment) or null. */
  source: "saved" | "env" | null;
  envName: string;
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
  return { id: r.id, tier: str(r.tier) || "read", description: str(r.description) };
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
  };
}

function readField(raw: unknown): ConnectorConfigField | null {
  const r = record(raw);
  if (!r || typeof r.key !== "string" || !r.key) return null;
  return {
    key: r.key,
    label: str(r.label) || r.key,
    type: r.type === "url" ? "url" : "text",
    placeholder: str(r.placeholder),
    required: r.required === true,
    value: str(r.value),
    source: r.source === "saved" || r.source === "env" ? r.source : null,
    envName: str(r.envName),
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

async function patch(id: string, body: { enabled?: boolean; config?: Record<string, string> }): Promise<Connector | null> {
  return readConnector(await request(`/api/connectors/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(body) }));
}

export const setConnectorEnabled = (id: string, enabled: boolean) => patch(id, { enabled });

export const saveConnectorConfig = (id: string, key: string, value: string) => patch(id, { config: { [key]: value } });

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
): { text: string; action: "add" | null; env: string | null } {
  if (secret.set) {
    const from = secret.source === "mac" ? " in the Mac app" : secret.source === "env" && secret.envName ? ` from ${secret.envName}` : "";
    return { text: `Added${from}.`, action: null, env: null };
  }
  if (native) return { text: "Not added yet.", action: "add", env: null };
  return { text: "Not added yet.", action: null, env: secret.envName || null };
}

/**
 * A locked config field (a connector with a token): what it reads, and where it's changed.
 * In the Mac app that's its Settings; in a browser, the hub's environment.
 */
export function lockedField(
  field: ConnectorConfigField,
  native: boolean,
): { text: string; action: "mac" | null; note: string | null; env: string | null } {
  const text = field.value || "Not set yet.";
  if (native) {
    const note = field.source === "env" && field.envName ? `From ${field.envName} on the hub.` : null;
    return { text, action: "mac", note, env: null };
  }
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

/** What she can look up: read actions only (M2 runs nothing else). */
export function readActions(connector: Pick<Connector, "actions">): ConnectorAction[] {
  return connector.actions.filter((action) => action.tier === "read");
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
