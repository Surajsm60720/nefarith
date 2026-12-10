import assert from "node:assert/strict";
import { describe, it } from "vitest";
import type { AdapterContext } from "../types.ts";
import { createSystemConnector, parseBattery, parseProcesses, systemConnector, systemOverview, topProcesses, uptimeWords, usedMemoryBytes, type SystemDeps } from "./system.ts";

const GB = 1024 ** 3;
const fake = (battery: string | null | Error): SystemDeps => ({
  home: () => "/Users/someone",
  statfs: async () => ({ bsize: 4096, blocks: (500 * GB) / 4096, bavail: (123.45 * GB) / 4096 }),
  totalmem: () => 16 * GB,
  freemem: () => 4 * GB,
  uptime: () => 3 * 86_400 + 4 * 3600 + 120,
  loadavg: () => [1.234, 2.5, 3],
  battery: async () => {
    if (battery instanceof Error) throw battery;
    return battery;
  },
});
const signal = new AbortController().signal;
const ctxOf = (): AdapterContext => ({ config: {}, secret: () => undefined, secretFor: () => undefined, accounts: [], account: "default", signal });

/** Real `ps -A -o pid=,pcpu=,rss=,comm=` shapes (full paths), plus lines it must skip. */
const PS_FIXTURE = [
  "    1   0.8  23120 launchd",
  "  412  12,5 204800 /Applications/Safari.app/Contents/MacOS/Safari",
  "  990  45.0 1048576 /Applications/Google Chrome.app/Contents/Frameworks/Google Chrome Framework.framework/Helpers/Google Chrome Helper (Renderer).app/Contents/MacOS/Google Chrome Helper (Renderer)",
  "  991   3.2 3145728 /System/Library/PrivateFrameworks/SkyLight.framework/Resources/WindowServer",
  "  992   0.0     16 zsh",
  "garbage line",
  "  993   abc  100 broken",
  "",
  "  994   7.0  51200 name\u200bwith\u0007hidden",
].join("\n");

describe("System Analyzer connector", () => {
  it("has a read-only manifest with no token", () => {
    const { manifest } = systemConnector;
    assert.equal(manifest.id, "system");
    assert.equal(manifest.name, "System Analyzer");
    assert.equal(manifest.blurb, "Checks your disk storage, memory, battery and what's using your Mac.");
    assert.equal(manifest.category, "system");
    assert.equal(manifest.docs, "system.md");
    assert.deepEqual(manifest.auth, { kind: "none" });
    assert.ok(manifest.icon);
    assert.deepEqual(manifest.secrets, []);
    assert.deepEqual(manifest.config, []);
    assert.deepEqual(manifest.actions.map((action) => [action.id, action.tier]), [["overview", "read"], ["top_processes", "read"]]);
    assert.equal(manifest.actions[0]!.input.safeParse({}).success, true);
    assert.equal(manifest.actions[0]!.input.safeParse({ path: "/" }).success, false);
    const top = manifest.actions[1]!.input;
    assert.equal(top.safeParse({}).success, true);
    assert.equal(top.safeParse({ by: "memory", limit: 15 }).success, true);
    assert.equal(top.safeParse({ limit: 0 }).success, false);
    assert.equal(top.safeParse({ limit: 16 }).success, false);
    assert.equal(top.safeParse({ by: "disk" }).success, false);
    assert.equal(top.safeParse({ command: "rm -rf /" }).success, false);
  });

  it("reads ps output defensively", () => {
    const all = parseProcesses(PS_FIXTURE);
    assert.deepEqual(all.map((entry) => entry.pid), [1, 412, 990, 991, 992, 994]);
    assert.deepEqual(all[1], { name: "Safari", pid: 412, cpuPercent: 12.5, memoryMB: 200 });
    assert.equal(all[2]!.name, "Google Chrome Helper (Renderer)");
    assert.equal(all[5]!.name, "namewithhidden");
    assert.deepEqual(parseProcesses(""), []);
    assert.equal(parseProcesses(`  5 1.0 10 ${"x".repeat(300)}`)[0]!.name.length, 80);
  });

  it("marks macOS's own services by where they live, not by name", () => {
    const parsed = parseProcesses(
      ["90735 87.0 20480 /usr/libexec/frauddefensed", "  77  1.0 2048 /usr/local/bin/frauddefensed", "  78  1.0 2048 /Users/me/bin/WindowServer", "   1  0.8 23120 /sbin/launchd", "   0  9.0 1024 kernel_task"].join("\n"),
    );
    assert.deepEqual(parsed.map((entry) => [entry.name, entry.partOfMacOS ?? false]), [
      ["frauddefensed", true],
      ["frauddefensed", false],
      ["WindowServer", false],
      ["launchd", true],
      ["kernel_task", true],
    ]);
  });

  it("ranks the busiest processes by CPU or memory", () => {
    assert.deepEqual(topProcesses(PS_FIXTURE).processes.map((entry) => entry.name).slice(0, 3), ["Google Chrome Helper (Renderer)", "Safari", "namewithhidden"]);
    const byMemory = topProcesses(PS_FIXTURE, "memory", 2);
    assert.equal(byMemory.by, "memory");
    assert.deepEqual(byMemory.processes, [
      { name: "WindowServer", pid: 991, cpuPercent: 3.2, memoryMB: 3072, partOfMacOS: true },
      { name: "Google Chrome Helper (Renderer)", pid: 990, cpuPercent: 45, memoryMB: 1024 },
    ]);
    assert.equal(topProcesses(PS_FIXTURE, "cpu", 8).processes.length, 6);
  });

  it("runs top_processes through its deps, and fails plainly without ps", async () => {
    const seen: AbortSignal[] = [];
    const adapter = createSystemConnector({ ...fake(null), processes: async (given) => (seen.push(given), PS_FIXTURE) });
    const result = (await adapter.invoke("top_processes", { by: "memory", limit: 1 }, ctxOf())) as { processes: { pid: number }[] };
    assert.deepEqual(result.processes.map((entry) => entry.pid), [991]);
    assert.equal(seen[0], signal);
    // Nothing asked for: by CPU, and by memory beside it.
    const both = (await adapter.invoke("top_processes", { limit: 2 }, ctxOf())) as { by: string; processes: { pid: number }[]; byMemory: { pid: number }[] };
    assert.equal(both.by, "cpu");
    assert.deepEqual(both.processes.map((entry) => entry.pid), [990, 412]);
    assert.deepEqual(both.byMemory.map((entry) => entry.pid), [991, 990]);
    assert.equal("byMemory" in result, false);
    await assert.rejects(createSystemConnector(fake(null)).invoke("top_processes", {}, ctxOf()), /ps isn't available/);
    const failing = createSystemConnector({ ...fake(null), processes: async () => { throw new Error("ps couldn't list the processes"); } });
    await assert.rejects(failing.invoke("top_processes", {}, ctxOf()), /ps couldn't/);
  });

  it("reads disk, memory, uptime, load and battery", async () => {
    const overview = await systemOverview(fake("Now drawing from 'AC Power'\n -InternalBattery-0 (id=1)\t87%; charging; 1:02 remaining present: true"), signal);
    assert.deepEqual(overview, {
      disk: { path: "home", freeGB: 123.5, totalGB: 500 },
      memory: { usedGB: 12, totalGB: 16 },
      uptime: "3 days, 4 hours",
      uptimeSeconds: 273_720,
      loadAverage: { "1m": 1.23, "5m": 2.5, "15m": 3 },
      battery: { percent: 87, charging: true, state: "charging" },
    });
  });

  it("leaves the battery out when there's none or pmset fails", async () => {
    assert.equal("battery" in (await systemOverview(fake(null), signal)), false);
    assert.equal("battery" in (await systemOverview(fake(new Error("no pmset")), signal)), false);
    assert.equal("battery" in (await systemOverview(fake("Now drawing from 'AC Power'"), signal)), false);
  });

  it("reads pmset's battery states", () => {
    assert.deepEqual(parseBattery("'Battery Power'\n -InternalBattery-0\t42%; discharging; 3:10 remaining"), { percent: 42, charging: false, state: "discharging" });
    assert.deepEqual(parseBattery("'AC Power'\n -InternalBattery-0\t100%; charged; 0:00 remaining"), { percent: 100, charging: false, state: "charged" });
    assert.deepEqual(parseBattery("'AC Power'\n -InternalBattery-0\t80%; AC attached; not charging"), { percent: 80, charging: false, state: "ac attached" });
  });

  it("counts memory like Activity Monitor, not the file cache", async () => {
    const out = "Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free:      51525.\nPages wired down:      165566.\nPages purgeable:      1012.\nFile-backed pages:      408037.\nAnonymous pages:      556816.\nPages occupied by compressor:      355518.\n";
    assert.equal(usedMemoryBytes(out), (556816 - 1012 + 165566 + 355518) * 16384);
    assert.equal(usedMemoryBytes("garbage"), null);
    assert.equal(usedMemoryBytes(null), null);
    const withVm = { ...fake(null), vmStat: async () => out };
    assert.equal((await systemOverview(withVm, signal)).memory.usedGB, 16.4);
    const broken = { ...fake(null), vmStat: async () => { throw new Error("no vm_stat"); } };
    assert.equal((await systemOverview(broken, signal)).memory.usedGB, 12);
  });

  it("words the uptime", () => {
    assert.equal(uptimeWords(59), "0 minutes");
    assert.equal(uptimeWords(3600), "1 hour");
    assert.equal(uptimeWords(3660), "1 hour, 1 minute");
    assert.equal(uptimeWords(86_400), "1 day");
  });

  it("invokes overview, checks, and refuses other actions", async () => {
    const adapter = createSystemConnector(fake(null));
    const ctx = ctxOf();
    assert.equal(((await adapter.invoke("overview", {}, ctx)) as { memory: { totalGB: number } }).memory.totalGB, 16);
    assert.deepEqual(await adapter.check!(ctx), { ok: true, detail: "123.5 GB free, up 3 days, 4 hours." });
    await assert.rejects(adapter.invoke("wipe", {}, ctx));
  });

  it("reads the real machine", async () => {
    const overview = (await systemConnector.invoke("overview", {}, ctxOf())) as { disk: { totalGB: number } };
    assert.ok(overview.disk.totalGB > 0);
    if (process.platform === "darwin") {
      const top = (await systemConnector.invoke("top_processes", { limit: 3 }, ctxOf())) as { processes: { pid: number; name: string }[] };
      assert.equal(top.processes.length, 3);
      assert.ok(top.processes.every((entry) => entry.pid > 0 && entry.name));
    }
  });
});
