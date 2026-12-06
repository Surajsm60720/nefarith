import { secretEnvName } from "./registry.ts";
import type { SecretSource } from "./types.ts";

/**
 * Connector tokens, in memory only. The Mac app pushes them from its Keychain
 * (PUT /api/connectors/:id/secrets); without it, they come from the hub's
 * environment (NEF_CONNECTOR_<ID>_<KEY>). A pushed token wins over the
 * environment. Nothing here is ever written to disk, logged or returned by a
 * route: callers get set/missing and where it came from, and adapters get the
 * value through their context.
 */
export function createConnectorSecrets(env: NodeJS.ProcessEnv = process.env) {
  const pushed = new Map<string, string>();
  const slot = (id: string, key: string) => `${id}\u0000${key}`;
  const fromEnv = (id: string, key: string) => {
    const value = env[secretEnvName(id, key)]?.trim();
    return value ? value : undefined;
  };
  return {
    /** Set from the Mac app; null or "" clears what it pushed (the environment's still counts). */
    set(id: string, key: string, value: string | null): void {
      const clean = value?.trim();
      if (clean) pushed.set(slot(id, key), clean);
      else pushed.delete(slot(id, key));
    },
    /** For adapters only, through their context. */
    get(id: string, key: string): string | undefined {
      return pushed.get(slot(id, key)) ?? fromEnv(id, key);
    },
    source(id: string, key: string): SecretSource | null {
      if (pushed.has(slot(id, key))) return "mac";
      return fromEnv(id, key) ? "env" : null;
    },
    has(id: string, key: string): boolean {
      return pushed.has(slot(id, key)) || fromEnv(id, key) !== undefined;
    },
  };
}
export type ConnectorSecrets = ReturnType<typeof createConnectorSecrets>;
