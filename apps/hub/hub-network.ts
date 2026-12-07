import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { networkInterfaces, type NetworkInterfaceInfo } from "node:os";

/**
 * Where a phone can reach this hub: the tailnet (MagicDNS name, then 100.x address), then the
 * LAN's private addresses, then this machine (useful only to a simulator on the same Mac). Each
 * becomes `http://<host>:<port>`; the pairing link lists them in that order and the phone tries
 * each. The phone listener itself is phone-access.ts.
 */

export type AddressKind = "tailscale" | "lan" | "local";
export type HubAddress = { kind: AddressKind; url: string };

const TAILSCALE_V4 = /^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}$/;
const PRIVATE_V4 = [/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/, /^192\.168\.\d{1,3}\.\d{1,3}$/, /^172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}$/];

export function addressKind(ip: string): "tailscale" | "lan" | null {
  if (TAILSCALE_V4.test(ip)) return "tailscale";
  if (PRIVATE_V4.some((range) => range.test(ip))) return "lan";
  return null;
}

/**
 * The addresses a phone may use, given which networks phone access is on for (phone-access.ts):
 * tailnet ones only with `tailnet`, LAN ones only with `lan`. 127.0.0.1 is always last.
 */
export function hubAddresses(args: {
  interfaces: NodeJS.Dict<NetworkInterfaceInfo[]>;
  /** The MagicDNS name, without the trailing dot. */
  dnsName: string | null;
  port: number;
  access: { tailnet: boolean; lan: boolean };
}): HubAddress[] {
  const tailscale: string[] = [];
  const lan: string[] = [];
  for (const entries of Object.values(args.interfaces)) {
    for (const entry of entries ?? []) {
      if (entry.internal || entry.family !== "IPv4") continue;
      const kind = addressKind(entry.address);
      if (kind === "tailscale") tailscale.push(entry.address);
      else if (kind === "lan") lan.push(entry.address);
    }
  }
  const out: HubAddress[] = [];
  const seen = new Set<string>();
  const add = (kind: AddressKind, host: string) => {
    const url = `http://${host}:${args.port}`;
    if (seen.has(url)) return;
    seen.add(url);
    out.push({ kind, url });
  };
  if (args.access.tailnet) {
    if (args.dnsName) add("tailscale", args.dnsName);
    for (const ip of tailscale) add("tailscale", ip);
  }
  if (args.access.lan) for (const ip of lan) add("lan", ip);
  add("local", "127.0.0.1");
  return out;
}

const TAILSCALE_CLIS = [
  "/usr/local/bin/tailscale",
  "/opt/homebrew/bin/tailscale",
  "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
];

export type RunCli = (file: string, args: string[], timeoutMs: number) => Promise<string>;

const runCli: RunCli = (file, args, timeoutMs) =>
  new Promise((resolve, reject) => {
    execFile(file, args, { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => (error ? reject(error) : resolve(stdout)));
  });

/** `Self.DNSName` from `tailscale status --json`, without the trailing dot. */
export function dnsNameFrom(json: string): string | null {
  try {
    const name = (JSON.parse(json) as { Self?: { DNSName?: unknown } }).Self?.DNSName;
    if (typeof name !== "string") return null;
    const trimmed = name.trim().replace(/\.$/, "").toLowerCase();
    return /^[a-z0-9.-]+$/.test(trimmed) && trimmed.includes(".") ? trimmed : null;
  } catch {
    return null;
  }
}

/**
 * This machine's MagicDNS name, asked of the Tailscale CLI (1.5 s at most) and kept for a minute.
 * Null when Tailscale isn't installed, isn't running, or doesn't answer: never an error.
 */
export function createTailscaleName(opts: { run?: RunCli; clis?: string[]; exists?: (path: string) => boolean; now?: () => number; ttlMs?: number; timeoutMs?: number } = {}) {
  const run = opts.run ?? runCli;
  const clis = opts.clis ?? TAILSCALE_CLIS;
  const exists = opts.exists ?? existsSync;
  const now = opts.now ?? Date.now;
  const ttlMs = opts.ttlMs ?? 60_000;
  const timeoutMs = opts.timeoutMs ?? 1_500;
  let cached: { at: number; value: string | null } | null = null;
  let pending: Promise<string | null> | null = null;

  async function lookUp(): Promise<string | null> {
    for (const cli of clis) {
      if (!exists(cli)) continue;
      try {
        const name = dnsNameFrom(await run(cli, ["status", "--json"], timeoutMs));
        if (name) return name;
      } catch {
        // Not running, logged out, or too slow: try the next, then do without.
      }
    }
    return null;
  }

  return (): Promise<string | null> => {
    if (cached && now() - cached.at < ttlMs) return Promise.resolve(cached.value);
    pending ??= lookUp()
      .catch(() => null)
      .then((value) => {
        cached = { at: now(), value };
        pending = null;
        return value;
      });
    return pending;
  };
}

export const systemInterfaces = (): NodeJS.Dict<NetworkInterfaceInfo[]> => networkInterfaces();
