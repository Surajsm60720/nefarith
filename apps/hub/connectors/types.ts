import type { z } from "zod";

/**
 * Connectors (docs/apps/connectors.md): typed adapters that bring outside data
 * in. The hub's gateway is the only way a companion reaches one.
 */

/** Only `read` runs for now; the others wait for the confirm spine. */
export type ConnectorTier = "read" | "draft" | "write-local" | "outward";

export type ConnectorAction = {
  id: string;
  tier: ConnectorTier;
  /** What it returns, for her. */
  description: string;
  /** Params schema; an empty object when there are none. */
  input: z.ZodType;
};

export type ConnectorSecret = { key: string; label: string; help: string };
export type ConnectorConfigField = { key: string; label: string; type: "url" | "text"; placeholder?: string; required: boolean };

export type ConnectorManifest = {
  /** Stable, lowercase: "system", "anilist", "github". */
  id: string;
  name: string;
  /** One plain line for Settings › Connections. */
  blurb: string;
  kind: "builtin" | "mcp" | "plugin";
  version: number;
  actions: ConnectorAction[];
  /** Env name derived: NEF_CONNECTOR_<ID>_<KEY>, upper-cased. */
  secrets: ConnectorSecret[];
  config: ConnectorConfigField[];
};

export type AdapterContext = {
  config: Record<string, string>;
  secret(key: string): string | undefined;
  signal: AbortSignal;
};

export type CheckResult = { ok: true; detail?: string } | { ok: false; error: string };

export type ConnectorAdapter = {
  manifest: ConnectorManifest;
  /** Optional live check ("Check" button): reach the service, verify the token. */
  check?(ctx: AdapterContext): Promise<CheckResult>;
  invoke(action: string, params: unknown, ctx: AdapterContext): Promise<unknown>;
};

/** In order of precedence. */
export const CONNECTOR_STATUSES = ["master_off", "off", "needs_secret", "needs_config", "error", "ready"] as const;
export type ConnectorStatus = (typeof CONNECTOR_STATUSES)[number];

export type SecretSource = "mac" | "env";
export type ConfigSource = "saved" | "env";
export type MasterSource = "default" | "setting" | "env";

/** One connector as GET /api/connectors shows it. Never a token. */
export type ConnectorView = {
  id: string;
  name: string;
  blurb: string;
  kind: ConnectorManifest["kind"];
  enabled: boolean;
  status: ConnectorStatus;
  statusText: string;
  actions: { id: string; tier: ConnectorTier; description: string }[];
  secrets: { key: string; label: string; help: string; set: boolean; source: SecretSource | null; envName: string }[];
  /** It holds a token, so only the Mac app (or the hub's environment) sets its config. */
  configNativeOnly: boolean;
  config: {
    key: string;
    label: string;
    type: "url" | "text";
    placeholder?: string;
    required: boolean;
    value: string;
    /** "saved" (set in the tab or the Mac app), "env" (NEF_CONNECTOR_<ID>_<KEY>) or null. */
    source: ConfigSource | null;
    envName: string;
  }[];
  lastUsedAt: string | null;
  lastError: string | null;
};

export type ConnectorsView = {
  master: { enabled: boolean; source: MasterSource };
  connectors: ConnectorView[];
};
