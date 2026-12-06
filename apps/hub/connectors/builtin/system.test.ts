import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { createSystemConnector, parseBattery, systemConnector, systemOverview, uptimeWords, usedMemoryBytes, type SystemDeps } from "./system.ts";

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

describe("This Mac connector", () => {
  it("has a read-only manifest with no token", () => {
    const { manifest } = systemConnector;
    assert.equal(manifest.id, "system");
    assert.equal(manifest.name, "This Mac");
    assert.deepEqual(manifest.secrets, []);
    assert.deepEqual(manifest.config, []);
    assert.deepEqual(manifest.actions.map((action) => [action.id, action.tier]), [["overview", "read"]]);
    assert.equal(manifest.actions[0]!.input.safeParse({}).success, true);
    assert.equal(manifest.actions[0]!.input.safeParse({ path: "/" }).success, false);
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
    const ctx = { config: {}, secret: () => undefined, signal };
    assert.equal(((await adapter.invoke("overview", {}, ctx)) as { memory: { totalGB: number } }).memory.totalGB, 16);
    assert.deepEqual(await adapter.check!(ctx), { ok: true, detail: "123.5 GB free, up 3 days, 4 hours." });
    await assert.rejects(adapter.invoke("wipe", {}, ctx));
  });

  it("reads the real machine", async () => {
    const overview = (await systemConnector.invoke("overview", {}, { config: {}, secret: () => undefined, signal })) as { disk: { totalGB: number } };
    assert.ok(overview.disk.totalGB > 0);
  });
});
