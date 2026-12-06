import { systemConnector } from "./builtin/system.ts";
import type { ConnectorAdapter, ConnectorManifest, ConnectorStatus } from "./types.ts";

/** Every built-in connector. Add one here and the tab, the Mac token fields, the turn context and the tools pick it up. */
export const BUILTIN_CONNECTORS: readonly ConnectorAdapter[] = Object.freeze([systemConnector]);

/** Adapters by id, listed in a stable order (by id). */
export function createRegistry(adapters: readonly ConnectorAdapter[]) {
  const byId = new Map<string, ConnectorAdapter>();
  for (const adapter of adapters) {
    const id = adapter.manifest.id;
    if (!/^[a-z][a-z0-9]*$/.test(id)) throw new Error(`connector id "${id}" must be lowercase letters and digits`);
    if (byId.has(id)) throw new Error(`connector "${id}" is registered twice`);
    byId.set(id, adapter);
  }
  const ordered = [...byId.values()].sort((a, b) => a.manifest.id.localeCompare(b.manifest.id));
  return {
    get: (id: string) => byId.get(id),
    list: () => ordered,
  };
}
export type Registry = ReturnType<typeof createRegistry>;

/** NEF_CONNECTOR_<ID>_<KEY>, upper-cased. */
export function secretEnvName(connectorId: string, key: string): string {
  return `NEF_CONNECTOR_${connectorId}_${key}`.toUpperCase().replace(/[^A-Z0-9_]/g, "_");
}

/** One connector's status, in the contract's order of precedence. */
export function connectorStatus(args: {
  master: boolean;
  enabled: boolean;
  manifest: Pick<ConnectorManifest, "secrets" | "config">;
  hasSecret: (key: string) => boolean;
  config: Record<string, string>;
  lastError: string | null;
}): ConnectorStatus {
  if (!args.master) return "master_off";
  if (!args.enabled) return "off";
  if (args.manifest.secrets.some((secret) => !args.hasSecret(secret.key))) return "needs_secret";
  if (args.manifest.config.some((field) => field.required && !args.config[field.key]?.trim())) return "needs_config";
  if (args.lastError) return "error";
  return "ready";
}

/** The text for the UI and for her. */
export function statusText(status: ConnectorStatus, lastError: string | null): string {
  switch (status) {
    case "master_off": return "Connectors are turned off.";
    case "off": return "Off.";
    case "needs_secret": return "Needs a token.";
    case "needs_config": return "Needs its address.";
    case "error": return oneLine(lastError ?? "It failed.");
    case "ready": return "On.";
  }
}

/** First line, trimmed and capped: errors are shown and said, never dumped. */
export function oneLine(text: string, max = 200): string {
  const line = text.split(/\r?\n/).map((part) => part.trim()).find(Boolean) ?? "";
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}
