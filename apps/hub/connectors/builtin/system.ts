import { execFile } from "node:child_process";
import { statfs } from "node:fs/promises";
import os from "node:os";
import { z } from "zod";
import type { ConnectorAdapter } from "../types.ts";

/**
 * "This Mac": disk, memory, battery, uptime and load of the machine the hub
 * runs on. No token, no network. The battery comes from `pmset -g batt`, run
 * with fixed arguments (never a shell); a machine without one just leaves it out.
 */

export type SystemOverview = {
  disk: { path: "home"; freeGB: number; totalGB: number };
  memory: { usedGB: number; totalGB: number };
  uptime: string;
  uptimeSeconds: number;
  loadAverage: { "1m": number; "5m": number; "15m": number };
  battery?: { percent: number; charging: boolean; state: string };
};

export type SystemDeps = {
  home: () => string;
  statfs: (path: string) => Promise<{ bsize: number; blocks: number; bavail: number }>;
  totalmem: () => number;
  freemem: () => number;
  uptime: () => number;
  loadavg: () => number[];
  /** `pmset -g batt` output, or null when there's none. */
  battery: (signal: AbortSignal) => Promise<string | null>;
  /** `vm_stat` output, or null off macOS or on failure. */
  vmStat?: (signal: AbortSignal) => Promise<string | null>;
};

const GB = 1024 ** 3;
const round1 = (value: number) => Math.round(value * 10) / 10;
const round2 = (value: number) => Math.round(value * 100) / 100;

function pmset(signal: AbortSignal): Promise<string | null> {
  if (process.platform !== "darwin") return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile("/usr/bin/pmset", ["-g", "batt"], { timeout: 3000, signal, encoding: "utf8" }, (error, stdout) => resolve(error ? null : stdout));
  });
}

function vmStat(signal: AbortSignal): Promise<string | null> {
  if (process.platform !== "darwin") return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile("/usr/bin/vm_stat", [], { timeout: 3000, signal, encoding: "utf8" }, (error, stdout) => resolve(error ? null : stdout));
  });
}

/**
 * Memory in use the way Activity Monitor counts it: app memory (anonymous
 * pages less purgeable), wired, and compressed. `total - freemem` would count
 * the file cache too, which macOS hands back the moment anything needs it.
 */
export function usedMemoryBytes(output: string | null): number | null {
  if (!output) return null;
  const pageSize = Number(/page size of (\d+) bytes/.exec(output)?.[1]);
  const pages = (label: string) => Number(new RegExp(`^${label}:\\s+(\\d+)`, "m").exec(output)?.[1]);
  const anonymous = pages("Anonymous pages");
  const purgeable = pages("Pages purgeable") || 0;
  const wired = pages("Pages wired down");
  const compressed = pages("Pages occupied by compressor") || 0;
  if (!pageSize || !Number.isFinite(anonymous) || !Number.isFinite(wired)) return null;
  return (Math.max(0, anonymous - purgeable) + wired + compressed) * pageSize;
}

const realDeps: SystemDeps = {
  home: () => os.homedir(),
  statfs: async (path) => {
    const stats = await statfs(path);
    return { bsize: Number(stats.bsize), blocks: Number(stats.blocks), bavail: Number(stats.bavail) };
  },
  totalmem: () => os.totalmem(),
  freemem: () => os.freemem(),
  uptime: () => os.uptime(),
  loadavg: () => os.loadavg(),
  battery: pmset,
  vmStat,
};

/** "3 days, 4 hours", "2 hours, 5 minutes", "12 minutes". */
export function uptimeWords(seconds: number): string {
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const unit = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
  if (days) return hours ? `${unit(days, "day")}, ${unit(hours, "hour")}` : unit(days, "day");
  if (hours) return minutes ? `${unit(hours, "hour")}, ${unit(minutes, "minute")}` : unit(hours, "hour");
  return unit(minutes, "minute");
}

/** The battery line of `pmset -g batt` ("…\t87%; charging; 1:02 remaining…"), or null with no battery. */
export function parseBattery(output: string | null): SystemOverview["battery"] | null {
  if (!output) return null;
  const match = /(\d{1,3})%;\s*([^;\n]+)/.exec(output);
  if (!match) return null;
  const percent = Math.min(100, Number(match[1]));
  const state = match[2]!.trim().toLowerCase();
  const onPower = /'AC Power'/.test(output);
  // "charged" and "AC attached; not charging" are on power but not charging.
  const charging = state === "charging" || (state === "finishing charge" && onPower);
  return { percent, charging, state };
}

export async function systemOverview(deps: SystemDeps, signal: AbortSignal): Promise<SystemOverview> {
  const disk = await deps.statfs(deps.home());
  const total = deps.totalmem();
  const uptimeSeconds = Math.round(deps.uptime());
  const [one = 0, five = 0, fifteen = 0] = deps.loadavg();
  let battery: SystemOverview["battery"] | null = null;
  try {
    battery = parseBattery(await deps.battery(signal));
  } catch {
    battery = null;
  }
  let used: number | null = null;
  try {
    used = usedMemoryBytes((await deps.vmStat?.(signal)) ?? null);
  } catch {
    used = null;
  }
  return {
    disk: { path: "home", freeGB: round1((disk.bavail * disk.bsize) / GB), totalGB: round1((disk.blocks * disk.bsize) / GB) },
    memory: { usedGB: round1((used ?? total - deps.freemem()) / GB), totalGB: round1(total / GB) },
    uptime: uptimeWords(uptimeSeconds),
    uptimeSeconds,
    loadAverage: { "1m": round2(one), "5m": round2(five), "15m": round2(fifteen) },
    ...(battery ? { battery } : {}),
  };
}

export function createSystemConnector(deps: SystemDeps = realDeps): ConnectorAdapter {
  return {
    manifest: {
      id: "system",
      name: "This Mac",
      blurb: "Disk space, memory, battery and uptime of the Mac the hub runs on.",
      kind: "builtin",
      version: 1,
      actions: [
        {
          id: "overview",
          tier: "read",
          description: "Free and total disk space, memory in use, battery level and whether it's charging, uptime and load.",
          input: z.object({}).strict(),
        },
      ],
      secrets: [],
      config: [],
    },
    async check(ctx) {
      const overview = await systemOverview(deps, ctx.signal);
      return { ok: true, detail: `${overview.disk.freeGB} GB free, up ${overview.uptime}.` };
    },
    async invoke(action, _params, ctx) {
      if (action !== "overview") throw new Error(`no action "${action}"`);
      return systemOverview(deps, ctx.signal);
    },
  };
}

export const systemConnector = createSystemConnector();
