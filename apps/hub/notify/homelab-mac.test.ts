import { mkdtempSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadAgents } from "../agents.ts";
import { createAnthropic } from "../anthropic.ts";
import { createApp } from "../app.ts";
import { loadConfig } from "../config.ts";
import { openDb } from "../db.ts";
import { createSpeechCache } from "../speech-cache.ts";
import { createSwitchableVoice } from "../voice.ts";
import { createNotifyCenter } from "./center.ts";
import { macWatch } from "./homelab-mac.ts";
import { createWakeClock } from "./homelab-shared.ts";
import { createNtfy } from "./ntfy.ts";
import { createNotifyStore } from "./store.ts";
import type { NotifyDeps } from "./types.ts";

const MINUTE = 60_000;

/** On the watch's own timer, with the clock moved by hand. */
describe("the dead man's switch over time", () => {
  beforeEach(() => void vi.useFakeTimers({ now: Date.parse("2026-12-26T12:00:00Z"), toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout", "Date"] }));
  afterEach(() => void vi.useRealTimers());

  function setup(database = new DatabaseSync(":memory:")) {
    const hub = { macApp: true, ntfy: "up" as "up" | "down" | "stuck" };
    const calls: { method: string; url: string; body: Record<string, unknown> | null }[] = [];
    const ntfy = createNtfy({
      env: {},
      gapMs: 0,
      fetch: (async (url: string, init: RequestInit) => {
        if (hub.ntfy === "down") throw new TypeError("fetch failed");
        if (hub.ntfy === "stuck") return new Promise(() => {});
        calls.push({ method: init.method!, url, body: init.body ? JSON.parse(String(init.body)) : null });
        return new Response("{}");
      }) as unknown as typeof fetch,
    });
    const now = () => new Date();
    const store = createNotifyStore(database);
    store.patch({ on: true });
    const center = createNotifyCenter({ store, ntfy, now, timeZone: () => "UTC" });
    const app = Fastify();
    macWatch({ app, center, now, db: { notify: store }, events: { sendNative: () => hub.macApp }, atMac: { is: false } } as unknown as NotifyDeps, createWakeClock(now));
    const power = (state: string) => app.inject({ method: "POST", url: "/api/mac/notifications/power", payload: { state }, headers: { "x-nef-client": "macos" } });
    return { app, hub, calls, store, center, power, count: (method: string) => calls.filter((call) => call.method === method).length };
  }

  it("renews four times an hour, about 96 a day", async () => {
    const t = setup();
    await vi.advanceTimersByTimeAsync(24 * 60 * MINUTE);
    expect(t.count("POST")).toBeGreaterThanOrEqual(90);
    expect(t.count("POST")).toBeLessThanOrEqual(97);
    expect(t.count("DELETE")).toBe(0);
    await t.app.close();
  });

  it("stays disarmed while macOS wakes by itself in the night", async () => {
    const t = setup();
    await vi.advanceTimersByTimeAsync(MINUTE);
    await t.power("sleeping");
    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    expect([t.count("POST"), t.count("DELETE")]).toEqual([1, 1]);
    await t.power("awake");
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(t.count("POST")).toBe(2);
    await t.app.close();
  });

  it("tries a failed cancel again", async () => {
    const t = setup();
    await vi.advanceTimersByTimeAsync(MINUTE);
    t.hub.ntfy = "down";
    expect((await t.power("sleeping")).json()).toEqual({ ok: true, cleared: false });
    t.hub.ntfy = "up";
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(t.count("DELETE")).toBe(1);
    await t.app.close();
  });

  it("arms only with the Mac app there, and lets go when it leaves or the kind is turned off", async () => {
    const t = setup();
    t.hub.macApp = false;
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(t.calls).toHaveLength(0);
    t.hub.macApp = true;
    await vi.advanceTimersByTimeAsync(MINUTE);
    t.hub.macApp = false;
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect([t.count("POST"), t.count("DELETE")]).toEqual([1, 1]);
    t.hub.macApp = true;
    await vi.advanceTimersByTimeAsync(MINUTE);
    t.store.patch({ on: false });
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect([t.count("POST"), t.count("DELETE")]).toEqual([2, 2]);
    await t.app.close();
  });

  it("moves to a new address, leaving nothing at the old one", async () => {
    const t = setup();
    await vi.advanceTimersByTimeAsync(MINUTE);
    const old = t.store.config().topic;
    await t.center.renewTopic();
    await vi.advanceTimersByTimeAsync(2 * MINUTE);
    expect(t.calls[1]).toMatchObject({ method: "DELETE" });
    expect(t.calls[1]!.url).toContain(old);
    expect(t.calls[2]!.body!.topic).toBe(t.store.config().topic);
    await t.app.close();
  });

  it("closes in time when ntfy hangs", async () => {
    const t = setup();
    await vi.advanceTimersByTimeAsync(MINUTE);
    t.hub.ntfy = "stuck";
    let closed = false;
    void t.app.close().then(() => (closed = true));
    await vi.advanceTimersByTimeAsync(2000);
    expect(closed).toBe(true);
  });
});

describe("in the whole hub", () => {
  it("arms on the Mac app's own stream, and takes it back on a clean shutdown", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nef-power-"));
    const cfg = { ...loadConfig(), dataDir: dir, dbPath: join(dir, "test.sqlite") };
    const db = openDb(cfg);
    db.notify.patch({ on: true });
    const calls: string[] = [];
    const ntfy = createNtfy({ env: {}, gapMs: 0, fetch: (async (_url: string, init: RequestInit) => (calls.push(init.method!), new Response("{}"))) as unknown as typeof fetch });
    const app = await createApp({ cfg, db, anthropic: createAnthropic(cfg), voice: createSwitchableVoice(cfg), speechCache: createSpeechCache(), agents: loadAgents(cfg.root), notify: { ntfy, tickMs: 0 }, voiceStatusIntervalMs: 0 });
    const base = await app.listen({ port: 0, host: "127.0.0.1" });
    const headers = { "x-nef-client": "macos" };
    // Node's fetch adds sec-fetch-mode, which marks a browser: inject posts as the Mac app does.
    const awake = async () => {
      expect((await app.inject({ method: "POST", url: "/api/mac/notifications/power", payload: { state: "awake" }, headers })).statusCode).toBe(200);
      await new Promise((resolve) => setTimeout(resolve, 20));
    };
    const { get } = await import("node:http");
    try {
      await awake();
      expect(calls).toEqual([]);
      await new Promise<void>((resolve, reject) => get(`${base}/api/events`, { headers }, (response) => (response.resume(), response.on("error", () => undefined), resolve())).on("error", reject));
      await awake();
      expect(calls).toEqual(["POST"]);
    } finally {
      await app.close();
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
    expect(calls).toEqual(["POST", "DELETE"]);
  });
});
