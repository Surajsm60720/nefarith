import { execFile } from "node:child_process";
import { statfs } from "node:fs/promises";
import os from "node:os";
import { z } from "zod";
import type { ConnectorAdapter } from "../types.ts";

/**
 * "System Analyzer" (id `system`): disk, memory, battery, uptime and load of
 * the machine the hub runs on, and what's using it. No token, no network. The
 * battery comes from `pmset -g batt` and the busiest processes from `ps`, each
 * run with fixed arguments (never a shell); a machine without a battery just
 * leaves it out.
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
  /** `ps -Ac -o pid=,pcpu=,rss=,comm=` output: one process per line. Throws when ps can't run. */
  processes?: (signal: AbortSignal) => Promise<string>;
};

/** `partOfMacOS`: the program lives in macOS's own folders (/System, /usr, /sbin, /bin) and is Apple's. */
export type TopProcess = { name: string; pid: number; cpuPercent: number; memoryMB: number; partOfMacOS?: true };
/** `byMemory` comes too when no `by` was asked for: she often calls it without params, for either question. */
export type TopProcesses = { by: "cpu" | "memory"; processes: TopProcess[]; byMemory?: TopProcess[] };

export const topProcessesInput = z
  .object({
    by: z.enum(["cpu", "memory"]).optional(),
    limit: z.number().int().min(1).max(15).optional(),
  })
  .strict();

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

/**
 * Every process: pid, CPU %, resident memory (KB), and its executable's path, with no headers. The path
 * (not just the name) tells macOS's own services from other programs. Fixed arguments, no shell.
 */
const PS_ARGS = ["-A", "-o", "pid=,pcpu=,rss=,comm="] as const;

/** macOS's own folders: anything run from here is part of macOS (/usr/local is not). */
const MACOS_PATH = /^\/(System|sbin|bin)\/|^\/usr\/(?!local\/)/;
const MACOS_NAMES = new Set(["kernel_task", "launchd"]);

function ps(signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile("/bin/ps", [...PS_ARGS], { timeout: 5000, signal, encoding: "utf8", maxBuffer: 4 * 1024 * 1024 }, (error, stdout) =>
      error ? reject(new Error("ps couldn't list the processes")) : resolve(stdout),
    );
  });
}

/**
 * `ps` lines ("  412  12.5  204800 Safari") read defensively: a line that doesn't fit is skipped,
 * a decimal comma is read as a point, names lose control characters and are capped.
 */
export function parseProcesses(output: string): TopProcess[] {
  const out: TopProcess[] = [];
  for (const line of output.split("\n")) {
    const match = /^\s*(\d+)\s+(\d+(?:[.,]\d+)?)\s+(\d+)\s+(.+?)\s*$/.exec(line);
    if (!match) continue;
    const pid = Number(match[1]);
    const cpu = Number(match[2]!.replace(",", "."));
    const rssKB = Number(match[3]);
    const path = match[4]!.replace(/[\u0000-\u001f\u007f\p{Cf}]/gu, "").trim();
    const name = (path.split("/").pop() ?? "").trim().slice(0, 80);
    if (!Number.isSafeInteger(pid) || !Number.isFinite(cpu) || !Number.isFinite(rssKB) || !name) continue;
    const ofMacOS = MACOS_PATH.test(path) || (!path.includes("/") && MACOS_NAMES.has(name));
    out.push({ name, pid, cpuPercent: round1(cpu), memoryMB: round1(rssKB / 1024), ...(ofMacOS ? { partOfMacOS: true as const } : {}) });
  }
  return out;
}

/** The busiest processes by CPU (default) or memory, the other one breaking ties. */
export function topProcesses(output: string, by: "cpu" | "memory" = "cpu", limit = 8): TopProcesses {
  const all = parseProcesses(output);
  const key = (entry: TopProcess) => (by === "cpu" ? [entry.cpuPercent, entry.memoryMB] : [entry.memoryMB, entry.cpuPercent]);
  all.sort((a, b) => {
    const [a1, a2] = key(a);
    const [b1, b2] = key(b);
    return b1! - a1! || b2! - a2! || a.pid - b.pid;
  });
  return { by, processes: all.slice(0, Math.max(1, Math.min(15, limit))) };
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
  processes: ps,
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
      name: "System Analyzer",
      blurb: "Checks your disk storage, memory, battery and what's using your Mac.",
      kind: "builtin",
      version: 2,
      category: "system",
      icon: "gauge.with.dots.needle.33percent",
      docs: "system.md",
      auth: { kind: "none" },
      actions: [
        {
          id: "overview",
          tier: "read",
          description: "Free and total disk space, memory in use, battery level and whether it's charging, uptime and load.",
          input: z.object({}).strict(),
        },
        {
          id: "top_processes",
          tier: "read",
          description:
            'The busiest processes right now, with their CPU and memory use (a snapshot; a short spike can look large). partOfMacOS marks Apple\'s own system services: say they belong to macOS, never that they look suspicious. Inputs: by ("cpu" or "memory"), limit (1–15).',
          input: topProcessesInput,
        },
      ],
      secrets: [],
      config: [],
    },
    async check(ctx) {
      const overview = await systemOverview(deps, ctx.signal);
      return { ok: true, detail: `${overview.disk.freeGB} GB free, up ${overview.uptime}.` };
    },
    async invoke(action, params, ctx) {
      if (action === "overview") return systemOverview(deps, ctx.signal);
      if (action === "top_processes") {
        const { by, limit } = topProcessesInput.parse(params ?? {});
        if (!deps.processes) throw new Error("ps isn't available here");
        const output = await deps.processes(ctx.signal);
        if (by) return topProcesses(output, by, limit ?? 8);
        // Nothing asked for: the busiest by CPU, and by memory beside it.
        return { ...topProcesses(output, "cpu", limit ?? 8), byMemory: topProcesses(output, "memory", limit ?? 8).processes };
      }
      throw new Error(`no action "${action}"`);
    },
  };
}

export const systemConnector = createSystemConnector();
