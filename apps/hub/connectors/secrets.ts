import { secretEnvName } from "./registry.ts";
import type { SecretSource } from "./types.ts";

/** The one implicit account of a connector without sign-in, and where connector-wide secrets live. */
export const DEFAULT_ACCOUNT = "default";

/**
 * Connector tokens, in memory only, keyed per account. The Mac app pushes them
 * from its Keychain (PUT /api/connectors/:id/accounts/:account/secrets, or the
 * old /secrets route for account `default`); without it, account `default`'s
 * come from the hub's environment (NEF_CONNECTOR_<ID>_<KEY>). A pushed token
 * wins over the environment. Nothing here is ever written to disk, logged or
 * returned by a route: callers get set/missing and where it came from, and
 * adapters get the value through their context.
 *
 * Each account's access-token expiry (`expires_at`, ISO) sits beside them: not
 * a secret, but it goes when the account does.
 */
export function createConnectorSecrets(env: NodeJS.ProcessEnv = process.env) {
  const pushed = new Map<string, string>();
  const expiries = new Map<string, string>();
  /** Connectors from a manifest file: their tokens come only from the Mac app, never the environment. */
  const noEnv = new Set<string>();
  const slot = (id: string, account: string, key: string) => `${id}\u0000${account}\u0000${key}`;
  const accountPrefix = (id: string, account: string) => `${id}\u0000${account}\u0000`;
  const fromEnv = (id: string, account: string, key: string) => {
    if (account !== DEFAULT_ACCOUNT || noEnv.has(id)) return undefined;
    const value = env[secretEnvName(id, key)]?.trim();
    return value ? value : undefined;
  };
  return {
    /** A connector whose tokens never come from the environment (one added from a file). */
    skipEnv(id: string): void {
      noEnv.add(id);
    },
    /** Every token for a connector, any account, goes (a connector from a file was removed). */
    dropConnector(id: string): void {
      const prefix = `${id}\u0000`;
      for (const name of [...pushed.keys()]) if (name.startsWith(prefix)) pushed.delete(name);
      for (const name of [...expiries.keys()]) if (name.startsWith(prefix)) expiries.delete(name);
    },
    /** Set from the Mac app; null or "" clears what it pushed (the environment's still counts). */
    set(id: string, key: string, value: string | null, account = DEFAULT_ACCOUNT): void {
      const clean = value?.trim();
      if (clean) pushed.set(slot(id, account, key), clean);
      else pushed.delete(slot(id, account, key));
    },
    /** For adapters only, through their context. */
    get(id: string, key: string, account = DEFAULT_ACCOUNT): string | undefined {
      return pushed.get(slot(id, account, key)) ?? fromEnv(id, account, key);
    },
    source(id: string, key: string, account = DEFAULT_ACCOUNT): SecretSource | null {
      if (pushed.has(slot(id, account, key))) return "mac";
      return fromEnv(id, account, key) ? "env" : null;
    },
    has(id: string, key: string, account = DEFAULT_ACCOUNT): boolean {
      return pushed.has(slot(id, account, key)) || fromEnv(id, account, key) !== undefined;
    },
    /** When the account's access token runs out (ISO), as the Mac app pushed it. */
    setExpiry(id: string, account: string, iso: string | null): void {
      if (iso) expiries.set(accountPrefix(id, account), iso);
      else expiries.delete(accountPrefix(id, account));
    },
    expiry(id: string, account: string): string | undefined {
      return expiries.get(accountPrefix(id, account));
    },
    /** Sign out: everything pushed for that account goes (the environment stays). */
    dropAccount(id: string, account: string): void {
      const prefix = accountPrefix(id, account);
      for (const name of [...pushed.keys()]) if (name.startsWith(prefix)) pushed.delete(name);
      expiries.delete(prefix);
    },
    /** A fresh sign-in's tokens, moved from their temporary slot to the account identify() named. */
    moveAccount(id: string, from: string, to: string): void {
      if (from === to) return;
      const prefix = accountPrefix(id, from);
      for (const [name, value] of [...pushed.entries()]) {
        if (!name.startsWith(prefix)) continue;
        pushed.delete(name);
        pushed.set(slot(id, to, name.slice(prefix.length)), value);
      }
      const expiry = expiries.get(prefix);
      expiries.delete(prefix);
      if (expiry) expiries.set(accountPrefix(id, to), expiry);
      else expiries.delete(accountPrefix(id, to));
    },
    /** Every value this connector holds (any account, and its environment), to cut out of error text. */
    values(id: string, keys: readonly string[]): string[] {
      const out: string[] = [];
      const prefix = `${id}\u0000`;
      for (const [name, value] of pushed) if (name.startsWith(prefix)) out.push(value);
      for (const key of keys) {
        const value = fromEnv(id, DEFAULT_ACCOUNT, key);
        if (value) out.push(value);
      }
      return out;
    },
  };
}
export type ConnectorSecrets = ReturnType<typeof createConnectorSecrets>;
