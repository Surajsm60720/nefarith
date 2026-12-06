import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "vitest";
import { createConnectors } from "../gateway.ts";
import { createConnectorSecrets } from "../secrets.ts";
import { createConnectorStore } from "../store.ts";
import type { AdapterContext } from "../types.ts";
import { NEEDS_A_WAY_IN, createUptimeKumaConnector, kumaTime, parseMetrics, slugOf, uptimeKumaConnector } from "./uptimekuma.ts";

/**
 * Uptime Kuma with a stubbed fetch. Fixtures follow Uptime Kuma's source
 * (server/routers/status-page-router.js, server/model/heartbeat.js, server/prometheus.js):
 * `/api/status-page/:slug` → {config, incident (1.x) | incidents (2.x), publicGroupList,
 * maintenanceList}; `/api/status-page/heartbeat/:slug` → {heartbeatList: {id: [{status, time,
 * msg, ping}]}, uptimeList: {"id_24": ratio}}, times UTC "YYYY-MM-DD HH:mm:ss.SSS", status 0 down,
 * 1 up, 2 pending, 3 maintenance; `/metrics` in Prometheus text format, basic auth with the key as
 * the password. An unknown slug answers 404 {ok: false, msg: "Status Page Not Found"} (seen on the
 * owner's instance).
 */

const NOW = Date.parse("2026-12-06T12:00:00Z");
const beat = (status: number, time: string, ping: number | null = 20) => ({ status, time, msg: "", ping });

const PAGE = {
  config: { slug: "homelab", title: "Homelab", description: null, published: true },
  incident: { id: 1, style: "warning", title: "NAS disk swap", content: "Replacing a disk, Jellyfin may stutter.", pin: true, createdDate: "2026-12-06 10:00:00", lastUpdatedDate: "2026-12-06 11:00:00" },
  publicGroupList: [
    {
      id: 1,
      name: "Services",
      weight: 1,
      monitorList: [
        { id: 1, name: "Jellyfin", type: "http" },
        { id: 2, name: "NAS", type: "ping" },
        { id: 3, name: "Pi-hole", type: "dns" },
      ],
    },
    { id: 2, name: "Backups", weight: 2, monitorList: [{ id: 4, name: "Backup job", type: "push" }] },
  ],
  maintenanceList: [{ id: 1, title: "Router firmware", description: "", strategy: "single", active: true }],
};
const BEATS = {
  heartbeatList: {
    "1": [beat(1, "2026-12-06 11:00:00.000"), beat(0, "2026-12-06 11:40:00.000", null), beat(0, "2026-12-06 11:59:00.000", null)],
    "2": [beat(1, "2026-12-06 09:00:00"), beat(0, "2026-12-06 09:30:00"), beat(0, "2026-12-06 09:35:00"), beat(1, "2026-12-06 09:50:00"), beat(1, "2026-12-06 11:59:00")],
    "3": [beat(1, "2026-12-06 11:58:00"), beat(1, "2026-12-06 11:59:00", 4)],
    "4": [beat(1, "2026-12-06 11:00:00"), beat(2, "2026-12-06 11:55:00")],
  },
  uptimeList: { "1_24": 0.9722, "2_24": 0.9896, "3_24": 1, "4_24": 0.999 },
};
const V2_PAGE = { ...PAGE, incident: undefined, incidents: [{ ...PAGE.incident, title: "Older", createdDate: "2026-12-05 08:00:00" }, { ...PAGE.incident, title: "Power cut", createdDate: "2026-12-06T11:30:00.000Z" }] };

const METRICS = `# HELP monitor_cert_days_remaining The number of days remaining until the certificate expires
# TYPE monitor_cert_days_remaining gauge
monitor_cert_days_remaining{monitor_id="1",monitor_name="Jellyfin",monitor_type="http",monitor_url="https://jelly.lab",monitor_hostname="null",monitor_port="null"} 41
# HELP monitor_uptime_ratio Uptime ratio calculated over sliding window specified by the 'window' label. (0.0 - 1.0)
# TYPE monitor_uptime_ratio gauge
monitor_uptime_ratio{monitor_id="1",monitor_name="Jellyfin",monitor_type="http",monitor_url="https://jelly.lab",monitor_hostname="null",monitor_port="null",window="1d"} 0.97
monitor_uptime_ratio{monitor_id="1",monitor_name="Jellyfin",monitor_type="http",monitor_url="https://jelly.lab",monitor_hostname="null",monitor_port="null",window="30d"} 0.999
monitor_uptime_ratio{monitor_id="5",monitor_name="Grafana \\"main\\"",monitor_type="http",monitor_url="http://grafana.lab",monitor_hostname="null",monitor_port="null",window="1d"} 1
# HELP monitor_response_time Monitor Response Time (ms)
# TYPE monitor_response_time gauge
monitor_response_time{monitor_id="1",monitor_name="Jellyfin",monitor_type="http",monitor_url="https://jelly.lab",monitor_hostname="null",monitor_port="null"} -1
monitor_response_time{monitor_id="5",monitor_name="Grafana \\"main\\"",monitor_type="http",monitor_url="http://grafana.lab",monitor_hostname="null",monitor_port="null"} 35
# HELP monitor_status Monitor Status (1 = UP, 0= DOWN, 2= PENDING, 3= MAINTENANCE)
# TYPE monitor_status gauge
monitor_status{monitor_id="1",monitor_name="Jellyfin",monitor_type="http",monitor_url="https://jelly.lab",monitor_hostname="null",monitor_port="null"} 0
monitor_status{monitor_id="2",monitor_name="NAS",monitor_type="ping",monitor_url="",monitor_hostname="nas.lab",monitor_port="null"} 1
monitor_status{monitor_id="3",monitor_name="Pi-hole",monitor_type="dns",monitor_url="",monitor_hostname="pihole.lab",monitor_port="53"} 1
monitor_status{monitor_id="4",monitor_name="Backup job",monitor_type="push",monitor_url="",monitor_hostname="null",monitor_port="null"} 2
monitor_status{monitor_id="5",monitor_name="Grafana \\"main\\"",monitor_type="http",monitor_url="http://grafana.lab",monitor_hostname="null",monitor_port="null"} 1
monitor_status{monitor_id="6",monitor_name="Printer",monitor_type="ping",monitor_url="",monitor_hostname="printer.lab",monitor_port="null"} 3
# HELP process_cpu_user_seconds_total Total user CPU time spent in seconds.
process_cpu_user_seconds_total 12.5
`;

type Seen = { url: URL; headers: Record<string, string> };
function stub(routes: (url: URL, headers: Record<string, string>) => { status?: number; body: unknown } | undefined) {
  const seen: Seen[] = [];
  const fetch = async (raw: string, init?: RequestInit) => {
    const url = new URL(raw);
    const headers = (init?.headers ?? {}) as Record<string, string>;
    assert.equal(init?.method, "GET");
    seen.push({ url, headers });
    const answer = routes(url, headers) ?? { status: 404, body: { ok: false, msg: "Status Page Not Found" } };
    return new Response(typeof answer.body === "string" ? answer.body : JSON.stringify(answer.body), { status: answer.status ?? 200 });
  };
  return { seen, adapter: createUptimeKumaConnector({ fetch, now: () => NOW }) };
}

const KEY = "uk1_fake-key-for-tests";
const kuma = (page: unknown = PAGE) => (url: URL, headers: Record<string, string>) => {
  if (url.pathname === "/api/status-page/homelab") return { body: page };
  if (url.pathname === "/api/status-page/heartbeat/homelab") return { body: BEATS };
  if (url.pathname === "/metrics") return headers.Authorization === `Basic ${Buffer.from(`:${KEY}`).toString("base64")}` ? { body: METRICS } : { status: 401, body: "" };
  return undefined;
};

const signal = new AbortController().signal;
function ctxOf(config: Record<string, string> = { url: "http://100.75.221.109:3001", slug: "homelab" }, secrets: Record<string, string> = {}): AdapterContext {
  return { config, secret: (key) => secrets[key], secretFor: () => undefined, accounts: [], account: "default", signal };
}
type Answer = Record<string, any>;

describe("Uptime Kuma connector", () => {
  it("has a read-only homelab manifest: address, optional slug, optional API key", () => {
    const { manifest } = uptimeKumaConnector;
    assert.equal(manifest.id, "uptimekuma");
    assert.equal(manifest.category, "homelab");
    assert.equal(manifest.docs, "uptimekuma.md");
    assert.deepEqual(manifest.auth, { kind: "token" });
    assert.deepEqual(manifest.secrets.map((secret) => [secret.key, secret.optional]), [["api_key", true]]);
    assert.deepEqual(manifest.config.map((field) => [field.key, field.type, field.required]), [["url", "url", true], ["slug", "text", false]]);
    assert.deepEqual(manifest.actions.map((action) => [action.id, action.tier]), [["status", "read"], ["incidents", "read"]]);
  });

  it("reads Kuma's times, slugs and metrics text", () => {
    assert.equal(kumaTime("2026-12-06 11:59:00.123"), Date.parse("2026-12-06T11:59:00.123Z"));
    assert.equal(kumaTime("2026-12-06T11:30:00.000Z"), Date.parse("2026-12-06T11:30:00.000Z"));
    assert.equal(kumaTime("nope"), null);
    assert.equal(slugOf("http://lab:3001/status/HomeLab/"), "homelab");
    assert.equal(slugOf(" homelab "), "homelab");
    const rows = parseMetrics(METRICS, ["monitor_status"]);
    assert.equal(rows.length, 6);
    assert.equal(rows[4]!.labels.monitor_name, 'Grafana "main"');
  });

  it("answers status from a status page: down since when, pending, maintenance, uptime, the incident", async () => {
    const { adapter, seen } = stub(kuma());
    const result = (await adapter.invoke("status", {}, ctxOf())) as Answer;
    assert.equal(result.page, "Homelab");
    assert.equal(result.say, "1 of 4 down: Jellyfin (down 20 minutes). 1 pending. Incident: NAS disk swap.");
    assert.deepEqual(result.counts, { up: 2, down: 1, pending: 1, maintenance: 0, unknown: 0 });
    assert.deepEqual(result.down, [{ name: "Jellyfin", since: "20 minutes ago", for: "20 minutes", uptime24hPercent: 97.2 }]);
    assert.deepEqual(result.pending.map((monitor: { name: string }) => monitor.name), ["Backup job"]);
    assert.deepEqual(result.lowestUptime24h, [{ name: "Jellyfin", percent: 97.2 }, { name: "NAS", percent: 99 }].filter((row) => row.percent < 99));
    assert.deepEqual(result.up, ["NAS", "Pi-hole"]);
    assert.equal(result.incident.title, "NAS disk swap");
    assert.equal(result.incident.posted, "2 hours ago");
    assert.deepEqual(result.maintenanceNow, ["Router firmware"]);
    // No key: /metrics is never asked, and nothing carries an Authorization header.
    assert.equal(seen.some((entry) => entry.url.pathname === "/metrics"), false);
    assert.equal(seen.every((entry) => !entry.headers.Authorization), true);
  });

  it("answers incidents: the current incident and recent downs, newest first", async () => {
    const { adapter } = stub(kuma());
    const result = (await adapter.invoke("incidents", {}, ctxOf())) as Answer;
    assert.equal(result.say, "Incident: NAS disk swap. Last down: Jellyfin, 20 minutes ago, still down.");
    assert.deepEqual(result.recentDowns, [
      { name: "Jellyfin", went: "20 minutes ago", stillDown: true, for: "20 minutes" },
      { name: "NAS", went: "2 hours, 30 minutes ago", back: "2 hours, 10 minutes ago", lasted: "20 minutes" },
    ]);
    assert.deepEqual(result.downNow, ["Jellyfin"]);
  });

  it("takes 2.x's incidents list (newest first) as well as 1.x's single incident", async () => {
    const { adapter } = stub(kuma(V2_PAGE));
    const result = (await adapter.invoke("status", {}, ctxOf())) as Answer;
    assert.equal(result.incident.title, "Power cut");
    assert.equal(result.incident.posted, "30 minutes ago");
  });

  it("reads every monitor from /metrics with the API key as the basic-auth password", async () => {
    const { adapter, seen } = stub(kuma());
    const result = (await adapter.invoke("status", {}, ctxOf({ url: "http://100.75.221.109:3001/" }, { api_key: KEY }))) as Answer;
    assert.equal(result.say, "1 of 6 down: Jellyfin. 1 pending. 1 in maintenance.");
    assert.deepEqual(result.maintenance, ["Printer"]);
    assert.deepEqual(result.up, ['Grafana "main"', "NAS", "Pi-hole"]);
    assert.deepEqual(result.down, [{ name: "Jellyfin", uptime24hPercent: 97 }]);
    assert.match(result.note, /no since-when or incident history/);
    assert.equal(seen[0]!.url.toString(), "http://100.75.221.109:3001/metrics");
    const incidents = (await adapter.invoke("incidents", {}, ctxOf({ url: "http://100.75.221.109:3001" }, { api_key: KEY }))) as Answer;
    assert.deepEqual(incidents, { say: "Down now: Jellyfin.", downNow: ["Jellyfin"], note: "History needs a status page: add its slug to see recent downs and incidents." });
  });

  it("with both, lists every monitor and keeps since-when from the page", async () => {
    const { adapter } = stub(kuma());
    const result = (await adapter.invoke("status", {}, ctxOf(undefined, { api_key: KEY }))) as Answer;
    assert.equal(result.counts.up + result.counts.down + result.counts.pending + result.counts.maintenance, 6);
    assert.deepEqual(result.down, [{ name: "Jellyfin", since: "20 minutes ago", for: "20 minutes", uptime24hPercent: 97 }]);
    assert.equal(result.note, undefined);
    // A refused key still answers from the page, and says why.
    const refused = (await adapter.invoke("status", {}, ctxOf(undefined, { api_key: "wrong" }))) as Answer;
    assert.equal(refused.counts.down, 1);
    assert.match(refused.note, /\/metrics failed: it answered 401: the API key was refused/);
  });

  it("matches page and metrics monitors by id, so two monitors with one name stay apart", async () => {
    const twins = {
      ...PAGE,
      publicGroupList: [{ id: 1, name: "Services", weight: 1, monitorList: [{ id: 1, name: "Web", type: "http" }, { id: 2, name: "Web", type: "http" }] }],
      maintenanceList: [],
    };
    const beats = { heartbeatList: { "1": [beat(1, "2026-12-06 11:59:00")], "2": [beat(0, "2026-12-06 11:50:00"), beat(0, "2026-12-06 11:59:00")] }, uptimeList: { "1_24": 1, "2_24": 0.5 } };
    const metrics = ['monitor_status{monitor_id="1",monitor_name="Web"} 1', 'monitor_status{monitor_id="2",monitor_name="Web"} 0', 'monitor_status{monitor_id="3",monitor_name="Web"} 1'].join("\n");
    const { adapter } = stub((url) => {
      if (url.pathname === "/api/status-page/homelab") return { body: twins };
      if (url.pathname === "/api/status-page/heartbeat/homelab") return { body: beats };
      if (url.pathname === "/metrics") return { body: metrics };
      return undefined;
    });
    const result = (await adapter.invoke("status", {}, ctxOf(undefined, { api_key: KEY }))) as Answer;
    assert.deepEqual(result.counts, { up: 2, down: 1, pending: 0, maintenance: 0, unknown: 0 });
    assert.deepEqual(result.down, [{ name: "Web", since: "10 minutes ago", for: "10 minutes", uptime24hPercent: 50 }]);
  });

  it("says what to set up when there's no way in, and plainly when the slug or key is wrong", async () => {
    const { adapter, seen } = stub(kuma());
    await assert.rejects(adapter.invoke("status", {}, ctxOf({ url: "http://100.75.221.109:3001" })), new RegExp(NEEDS_A_WAY_IN.slice(0, 40)));
    assert.equal(seen.length, 0);
    await assert.rejects(adapter.invoke("status", {}, ctxOf({ url: "http://100.75.221.109:3001", slug: "default" })), /there's no status page "default" on it/);
    await assert.rejects(adapter.invoke("status", {}, ctxOf({ url: "http://100.75.221.109:3001" }, { api_key: "wrong" })), /the API key was refused/);
    await assert.rejects(adapter.invoke("status", {}, ctxOf({ url: "http://100.75.221.109:3001", slug: "home lab!" })), /letters, digits and dashes/);
    const html = stub(() => ({ body: "<html>dashboard</html>" }));
    await assert.rejects(html.adapter.invoke("status", {}, ctxOf()), /wasn't an Uptime Kuma status page/);
    await assert.rejects(html.adapter.invoke("status", {}, ctxOf({ url: "http://x:3001" }, { api_key: KEY })), /didn't look like Uptime Kuma's metrics/);
  });

  it("checks with the page title and the count", async () => {
    const { adapter } = stub(kuma());
    assert.deepEqual(await adapter.check!(ctxOf()), { ok: true, detail: "Homelab: 1 of 4 down: Jellyfin (down 20 minutes). 1 pending." });
  });

  it("runs through the gateway: off, then its address from a page, then native-only once a key is set", async () => {
    const { adapter } = stub(kuma());
    const secrets = createConnectorSecrets({});
    const connectors = createConnectors({ store: createConnectorStore(new DatabaseSync(":memory:")), secrets, adapters: [adapter], env: {}, master: () => ({ enabled: true, source: "default" }) });
    const off = await connectors.invoke({ connector: "uptimekuma", action: "status" });
    assert.equal(off.ok, false);
    assert.match(off.content, /Uptime Kuma is off/);
    connectors.patch("uptimekuma", { enabled: true });
    assert.equal(connectors.view("uptimekuma")!.status, "needs_config");
    assert.equal(connectors.patch("uptimekuma", { config: { url: "http://100.75.221.109:3001", slug: "homelab" } }).ok, true);
    assert.equal(connectors.view("uptimekuma")!.status, "ready");
    const on = await connectors.invoke({ connector: "uptimekuma", action: "status" });
    assert.equal(on.ok, true);
    assert.match(on.content, /1 of 4 down: Jellyfin/);
    connectors.setSecrets("uptimekuma", { api_key: KEY });
    assert.equal(connectors.view("uptimekuma")!.configNativeOnly, true);
    const fromPage = connectors.patch("uptimekuma", { config: { url: "http://elsewhere:3001" } });
    assert.equal(fromPage.ok, false);
    // The key never shows up in what she's told.
    const withKey = await connectors.invoke({ connector: "uptimekuma", action: "status" });
    assert.equal(withKey.content.includes(KEY), false);
  });
});
