import { DatabaseSync } from "node:sqlite";
import Fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { queryInput } from "../connectors/builtin/prometheus-query.ts";
import { createNotifyCenter } from "./center.ts";
import { FILLING } from "./homelab-disk.ts";
import { homelabSources } from "./homelab.ts";
import { createNtfy } from "./ntfy.ts";
import { createNotifyStore } from "./store.ts";
import type { NotifyDeps } from "./types.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
type Read = { ok: true; result: unknown } | { ok: false; down: boolean; error: string };
const answers = (result: unknown): Read => ({ ok: true, result });
const silent: Read = { ok: false, down: true, error: "couldn't reach it (EHOSTUNREACH)" };
const refused: Read = { ok: false, down: true, error: "it answered 401: the token or password is wrong or expired" };

/** As uptimekuma.ts shapeStatus gives it. */
const kuma = (down: (string | [string, string])[], up: string[], more: { pending?: string[]; maintenance?: string[] } = {}) => {
  const { pending = [], maintenance = [] } = more;
  return answers({
    say: "",
    counts: { up: up.length, down: down.length, pending: pending.length, maintenance: maintenance.length, unknown: 0 },
    down: down.slice(0, 15).map((entry) => (typeof entry === "string" ? { name: entry } : { name: entry[0], for: entry[1] })),
    pending: pending.map((name) => ({ name })),
    maintenance,
    up: up.slice(0, 40),
  });
};
const alerts = (...list: { name: string; state?: string; instance?: string; summary?: string; since?: string }[]) => {
  const shaped = list.map((alert) => ({ state: "firing", ...alert }));
  return answers({ firing: shaped.filter((alert) => alert.state !== "pending").length, pending: 0, alerts: shaped });
};
const series = (...list: [Record<string, string>, number][]) => answers({ series: list.map(([labels, value]) => ({ labels, value })) });

type View = { id: string; name: string; enabled: boolean; status: string; auth: { kind: string }; accounts: { status: string }[]; lastError: string | null };
const view = (id: string, more: Partial<View> = {}): View => ({ id, name: id[0]!.toUpperCase() + id.slice(1), enabled: true, status: "ready", auth: { kind: "token" }, accounts: [], lastError: null, ...more });

const closers: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

async function setup() {
  let time = Date.parse("2026-12-26T12:00:00Z");
  const now = () => new Date(time);
  const database = new DatabaseSync(":memory:");
  const calls: { method: string; body: Record<string, unknown> | null }[] = [];
  const hub = { macApp: true, ntfyDown: false };
  const views = new Map<string, View>();
  const reads = new Map<string, Read | ((params: unknown) => Read)>();
  const ntfy = createNtfy({
    env: {},
    gapMs: 0,
    fetch: (async (_url: string, init: RequestInit) => {
      if (hub.ntfyDown) throw new TypeError("fetch failed");
      calls.push({ method: init.method!, body: init.body ? JSON.parse(String(init.body)) : null });
      return new Response("{}");
    }) as unknown as typeof fetch,
  });
  const start = async () => {
    const app = Fastify();
    const store = createNotifyStore(database);
    store.patch({ on: true });
    const center = createNotifyCenter({ store, ntfy, now, timeZone: () => "UTC" });
    const connectors = {
      view: (id: string) => views.get(id) ?? null,
      list: () => ({ connectors: [...views.values()] }),
      watch: async (id: string, action: string, params?: unknown): Promise<Read> => {
        const read = reads.get(`${id}.${action}`);
        return typeof read === "function" ? read(params) : (read ?? { ok: false, down: false, error: "not set up" });
      },
    };
    const deps = { app, center, now, db: { notify: store, connectors }, events: { sendNative: () => hub.macApp }, atMac: { is: false } } as unknown as NotifyDeps;
    const sources = new Map(homelabSources(deps).map((source) => [source.id, source]));
    await app.ready();
    closers.push(() => app.close());
    return { app, store, run: (id: string) => sources.get(id)!.run() };
  };
  let current = await start();
  const t = {
    calls,
    hub,
    views,
    reads,
    get store() {
      return current.store;
    },
    /** Messages sent now (not scheduled ones), as [text, rings]. */
    said: () => calls.filter((call) => call.body && !call.body.delay).map((call) => [call.body!.message, call.body!.priority === 4]),
    pass: (ms: number) => (time += ms),
    run: (id: string) => current.run(id),
    /** `count` looks, a minute apart. */
    async looks(count: number, id = "homelab") {
      for (let index = 0; index < count; index += 1) {
        time += MINUTE;
        await current.run(id);
      }
    },
    async power(state: string, headers: Record<string, string> = { "x-nef-client": "macos" }) {
      const response = await current.app.inject({ method: "POST", url: "/api/mac/notifications/power", payload: { state }, headers });
      // "awake" looks again in the background.
      await new Promise((resolve) => setTimeout(resolve, 5));
      return response;
    },
    close: () => current.app.close(),
    async restart() {
      await current.app.close();
      current = await start();
    },
  };
  return t;
}

/** Uptime Kuma on, everything up, past the first two minutes. */
async function withKuma() {
  const t = await setup();
  t.views.set("uptimekuma", view("uptimekuma"));
  t.reads.set("uptimekuma.status", kuma([], ["Jellyfin", "Plex", "NAS", "Immich"]));
  await t.looks(3);
  return t;
}

describe("services", () => {
  it("tells after two looks, once, and says quietly when it's back", async () => {
    const t = await withKuma();
    t.reads.set("uptimekuma.status", kuma([["Jellyfin", "1 minute"]], ["Plex", "NAS"]));
    await t.looks(1);
    expect(t.said()).toEqual([]);
    t.reads.set("uptimekuma.status", kuma([["Jellyfin", "2 minutes"]], ["Plex", "NAS"]));
    await t.looks(1);
    await t.looks(12);
    expect(t.said()).toEqual([["Jellyfin's been down for 2 minutes. Everything else is up.", true]]);
    t.reads.set("uptimekuma.status", kuma([], ["Jellyfin", "Plex", "NAS"]));
    await t.looks(2);
    expect(t.said()[1]).toEqual(["Jellyfin's back up after 15 minutes.", false]);
    expect(t.said()).toHaveLength(2);
  });

  it("says nothing for one failed look, pending or maintenance", async () => {
    const t = await withKuma();
    t.reads.set("uptimekuma.status", kuma(["Plex"], ["Jellyfin"]));
    await t.looks(1);
    t.reads.set("uptimekuma.status", kuma([], ["Jellyfin"], { pending: ["Plex"], maintenance: ["NAS"] }));
    await t.looks(5);
    t.reads.set("uptimekuma.status", kuma(["Plex"], ["Jellyfin"]));
    await t.looks(1);
    expect(t.said()).toEqual([]);
  });

  it("makes one notice of several, also when they drop a look apart, and one of their return", async () => {
    const t = await withKuma();
    t.reads.set("uptimekuma.status", kuma(["Immich", "Jellyfin"], ["Plex", "NAS"]));
    await t.looks(1);
    t.reads.set("uptimekuma.status", kuma(["Immich", "Jellyfin", "NAS", "Plex"], []));
    await t.looks(3);
    expect(t.said()).toEqual([["4 services are down: Immich, Jellyfin, NAS and 1 more.", true]]);
    t.reads.set("uptimekuma.status", kuma(["Plex"], ["Immich", "Jellyfin", "NAS"]));
    await t.looks(2);
    expect(t.said()).toHaveLength(1);
    t.reads.set("uptimekuma.status", kuma([], ["Immich", "Jellyfin", "NAS", "Plex"]));
    await t.looks(1);
    expect(t.said()[1]).toEqual(["Immich, Jellyfin, NAS and 1 more are back up after 6 minutes.", false]);
  });

  it("remembers an outage across a restart, and ends it", async () => {
    const t = await withKuma();
    t.reads.set("uptimekuma.status", kuma(["Jellyfin"], ["Plex"]));
    await t.looks(2);
    await t.restart();
    await t.looks(5);
    expect(t.said()).toHaveLength(1);
    t.reads.set("uptimekuma.status", kuma([], ["Jellyfin", "Plex"]));
    await t.looks(1);
    expect(t.said()[1]).toEqual(["Jellyfin's back up after 7 minutes.", false]);
    expect(t.store.live("service:Jellyfin")).toBeNull();
    t.reads.set("uptimekuma.status", kuma(["Jellyfin"], ["Plex"]));
    await t.looks(2);
    expect(t.said()).toHaveLength(3);
  });

  it("ends in silence when it's no longer watched, and cleans up names", async () => {
    const t = await withKuma();
    t.reads.set("uptimekuma.status", kuma([`Bad\u0007\n${"x".repeat(75)}`], ["Plex"]));
    await t.looks(2);
    const [text] = t.said()[0]!;
    expect(text).not.toMatch(/[\u0000-\u001f]/);
    expect(String(text).length).toBeLessThan(110);
    t.reads.set("uptimekuma.status", kuma([], ["Plex"]));
    await t.looks(2);
    expect(t.said()).toHaveLength(1);
    expect(t.store.get("homelab:told:service")).toBeNull();
  });
});

describe("monitors", () => {
  async function all() {
    const t = await withKuma();
    for (const id of ["prometheus", "grafana"]) {
      t.views.set(id, view(id));
      t.reads.set(`${id}.alerts`, alerts());
    }
    await t.looks(1);
    return t;
  }

  it("tells when one stops answering, and quietly when it's back", async () => {
    const t = await all();
    t.reads.set("grafana.alerts", silent);
    await t.looks(1);
    expect(t.said()).toEqual([]);
    await t.looks(3);
    expect(t.said()).toEqual([["Grafana has stopped answering.", true]]);
    t.reads.set("grafana.alerts", alerts());
    await t.looks(1);
    expect(t.said()[1]).toEqual(["Grafana is answering again after 4 minutes.", false]);
  });

  it("says one thing when nothing answers", async () => {
    const t = await all();
    for (const read of ["uptimekuma.status", "prometheus.alerts", "grafana.alerts"]) t.reads.set(read, silent);
    await t.looks(6);
    await t.restart();
    await t.looks(6);
    expect(t.said()).toEqual([["I can't reach anything in your homelab. Either it's down, or the network between us is.", true]]);
    t.reads.set("uptimekuma.status", kuma([], ["Plex"]));
    t.reads.set("prometheus.alerts", alerts());
    t.reads.set("grafana.alerts", alerts());
    await t.looks(2);
    expect(t.said().slice(1)).toEqual([["I can reach the homelab again, after 12 minutes.", false]]);
  });

  it("doesn't count failures just after a wake", async () => {
    const t = await all();
    for (const read of ["uptimekuma.status", "prometheus.alerts", "grafana.alerts"]) t.reads.set(read, silent);
    await t.looks(1);
    t.pass(8 * HOUR);
    await t.looks(2);
    expect(t.said()).toEqual([]);
    // Still nothing well after waking: true now.
    await t.looks(2);
    expect(t.said()).toHaveLength(1);
  });

  it("doesn't take a refused token or a missing one for an outage", async () => {
    const t = await all();
    t.reads.set("grafana.alerts", refused);
    t.reads.set("prometheus.alerts", { ok: false, down: false, error: "Prometheus needs a token." });
    await t.looks(5);
    expect(t.said()).toEqual([]);
  });
});

describe("alerts", () => {
  async function both() {
    const t = await setup();
    for (const id of ["prometheus", "grafana"]) {
      t.views.set(id, view(id));
      t.reads.set(`${id}.alerts`, alerts());
    }
    await t.looks(3);
    return t;
  }

  it("tells a firing one once, whoever reports it, and when it stops", async () => {
    const t = await both();
    t.reads.set("prometheus.alerts", alerts({ name: "HighCpu", instance: "nas:9100", summary: "CPU over 90%", since: "5 minutes ago" }, { name: "Slow", state: "pending" }, { name: "Watchdog" }));
    t.reads.set("grafana.alerts", alerts({ name: "HighCpu", state: "Alerting" }));
    await t.looks(3);
    // Prometheus is away for a while: Grafana's copy is still the same alert.
    t.reads.set("prometheus.alerts", { ok: false, down: false, error: "" });
    await t.looks(2);
    expect(t.said()).toEqual([["An alert is firing: HighCpu on nas. CPU over 90%.", true]]);
    t.reads.set("prometheus.alerts", alerts());
    t.reads.set("grafana.alerts", alerts());
    await t.looks(1);
    expect(t.said()).toHaveLength(1);
    await t.looks(1);
    expect(t.said()[1]).toEqual(["HighCpu on nas has stopped firing after 11 minutes.", false]);
  });

  it("names several at once in one notice", async () => {
    const t = await both();
    t.reads.set("prometheus.alerts", alerts({ name: "HostDown", instance: "a:1" }, { name: "HostDown", instance: "b:1" }));
    await t.looks(1);
    expect(t.said()).toEqual([["2 alerts are firing: HostDown on a and HostDown on b.", true]]);
  });
});

describe("disks", () => {
  const labels = { instance: "10.0.0.2:9100", device: "/dev/sda1", mountpoint: "/data" };

  it("asks one query the connector takes", () => {
    expect(queryInput.safeParse({ promql: FILLING }).success).toBe(true);
  });

  it("tells a filling disk once, and again only after it had room", async () => {
    const t = await setup();
    t.views.set("prometheus", view("prometheus"));
    let filling = true;
    let free = 12;
    t.reads.set("prometheus.query", (params) => {
      const { promql } = params as { promql: string };
      if (promql === FILLING) return filling ? series([labels, free], [{ ...labels, mountpoint: "/data/again" }, free]) : series();
      if (promql.includes("node_uname_info")) return series([{ instance: labels.instance, nodename: "nas" }, 1]);
      expect(promql).toContain('mountpoint="/data"');
      return series([{}, free]);
    });
    const look = async () => {
      await t.run("disk");
      t.pass(6 * HOUR);
    };
    await look();
    // Flaps around the line: nothing new.
    filling = false;
    free = 21;
    await look();
    filling = true;
    free = 19;
    await look();
    expect(t.said()).toEqual([["/data on nas is 88% full, and at this rate it fills up within 5 days.", false]]);
    filling = false;
    free = 60;
    await look();
    expect(t.said()[1]).toEqual(["There's room again on /data on nas.", false]);
  });

  it("looks a few times a day, sooner after a failed read", async () => {
    const t = await setup();
    t.views.set("prometheus", view("prometheus"));
    let asked = 0;
    let read: Read = silent;
    t.reads.set("prometheus.query", () => ((asked += 1), read));
    await t.run("disk");
    t.pass(10 * MINUTE);
    read = series();
    await t.run("disk");
    expect(asked).toBe(2);
    t.pass(10 * MINUTE);
    await t.run("disk");
    expect(asked).toBe(2);
  });

  it("watches this Mac's own disk without flapping", async () => {
    const t = await setup();
    t.views.set("system", view("system"));
    for (const freeGB of [18, 26, 24, 80]) {
      t.reads.set("system.overview", answers({ disk: { path: "home", freeGB, totalGB: 460 } }));
      await t.run("disk");
      t.pass(6 * HOUR);
    }
    expect(t.said().map(([text]) => text)).toEqual(["Your Mac's disk is nearly full: 18 GB left of 460.", "Your Mac's disk has room again: 80 GB free."]);
  });
});

describe("connector sign-ins", () => {
  const gmail = (status: string) => view("gmail", { auth: { kind: "oauth" }, accounts: [{ status }] });

  it("waits ten minutes with the Mac app there, and ends in silence", async () => {
    const t = await setup();
    t.views.set("gmail", gmail("needs_refresh"));
    t.hub.macApp = false;
    await t.looks(30, "connector");
    t.hub.macApp = true;
    await t.looks(10, "connector");
    expect(t.said()).toEqual([]);
    await t.looks(3, "connector");
    expect(t.said()).toEqual([["Gmail needs you to sign in again. It's in the Mac app, under Settings › Connections.", true]]);
    expect(t.calls[0]!.body!.click).toBe("nefarith://connector/gmail");
    await t.restart();
    await t.looks(15, "connector");
    t.views.set("gmail", gmail("ready"));
    await t.looks(3, "connector");
    expect(t.said()).toHaveLength(1);
    expect(t.store.live("connector:gmail")).toBeNull();
  });

  it("isn't troubled by a renewal, a service that didn't answer, or one never set up", async () => {
    const t = await setup();
    t.views.set("github", view("github", { status: "error", lastError: "It didn't answer in time." }));
    t.views.set("grafana", view("grafana", { status: "needs_secret" }));
    for (let index = 0; index < 5; index += 1) {
      t.views.set("gmail", gmail("needs_refresh"));
      await t.looks(5, "connector");
      t.views.set("gmail", gmail("ready"));
      await t.looks(1, "connector");
    }
    expect(t.said()).toEqual([]);
  });

  it("tells a refused homelab token, found by the minute's own read, once across a restart", async () => {
    const t = await setup();
    t.views.set("grafana", view("grafana"));
    t.reads.set("grafana.alerts", refused);
    const both = async (count: number) => {
      for (let index = 0; index < count; index += 1) {
        await t.looks(1);
        await t.run("connector");
      }
    };
    await both(14);
    expect(t.said()).toEqual([["Grafana turned down its token. It needs a new one in the Mac app, under Settings › Connections.", true]]);
    await t.restart();
    await t.run("connector");
    await both(14);
    expect(t.said()).toHaveLength(1);
    t.reads.set("grafana.alerts", alerts());
    await both(1);
    expect(t.store.live("connector:grafana")).toBeNull();
  });

  it("makes one notice of several that lost their tokens", async () => {
    const t = await setup();
    t.views.set("github", view("github"));
    t.views.set("gmail", gmail("ready"));
    await t.looks(1, "connector");
    t.views.set("github", view("github", { status: "needs_secret" }));
    t.views.set("gmail", gmail("needs_refresh"));
    await t.looks(14, "connector");
    expect(t.said()).toEqual([["Github and Gmail need you to sign in again or add a new token, in the Mac app under Settings › Connections.", true]]);
  });
});

describe("the Mac itself", () => {
  const scheduled = (t: Awaited<ReturnType<typeof setup>>) => t.calls.filter((call) => call.body?.delay);
  const cancelled = (t: Awaited<ReturnType<typeof setup>>) => t.calls.filter((call) => call.method === "DELETE");

  it("arms, and disarms through sleep until it's really awake", async () => {
    const t = await setup();
    await t.power("awake");
    expect(scheduled(t)).toHaveLength(1);
    expect(scheduled(t)[0]!.body).toMatchObject({ sequence_id: "mac", delay: String(Date.parse("2026-12-26T12:30:00Z") / 1000), priority: 4 });
    expect((await t.power("sleeping")).json()).toEqual({ ok: true, cleared: true });
    expect(cancelled(t)).toHaveLength(1);
    expect(t.store.get("scheduled:mac")).toBeNull();
    t.pass(HOUR);
    await t.power("awake");
    expect(scheduled(t)).toHaveLength(2);
  });

  it("is only the Mac app's to call", async () => {
    const t = await setup();
    expect((await t.power("sleeping", {})).statusCode).toBe(403);
    expect((await t.power("sleeping", { "x-nef-client": "macos", origin: "http://127.0.0.1:5173" })).statusCode).toBe(403);
    expect((await t.power("napping")).statusCode).toBe(400);
  });

  it("takes it back when the hub closes, without waiting for a dead network", async () => {
    const t = await setup();
    await t.power("awake");
    await t.close();
    expect(cancelled(t)).toHaveLength(1);
  });
});
