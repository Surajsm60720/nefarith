import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "vitest";
import { createConnectors } from "../gateway.ts";
import { createConnectorSecrets } from "../secrets.ts";
import { createConnectorStore } from "../store.ts";
import type { AdapterContext } from "../types.ts";
import { createGrafanaConnector, grafanaConnector } from "./grafana.ts";

/**
 * Grafana with a stubbed fetch. Fixtures follow Grafana's HTTP API docs: search hits
 * (folder_dashboard_search), annotations (annotations), data sources (data_source), and the
 * alerting spec's Prometheus-compatible `/api/prometheus/grafana/api/v1/alerts` (AlertResponse).
 */

const NOW = Date.parse("2026-12-06T12:00:00Z");
const BASE = "http://192.168.1.20:3000";
const TOKEN = "glsa_fakeServiceAccountToken_0001";

const SEARCH = [
  { id: 1, uid: "nas01", title: "NAS overview", uri: "db/nas-overview", url: "/d/nas01/nas-overview", type: "dash-db", tags: ["nas"], isStarred: false, folderUid: "f1", folderTitle: "Homelab" },
  { id: 2, uid: "root01", title: "Home", uri: "db/home", url: "/d/root01/home", type: "dash-db", tags: [], isStarred: true },
];
const ANNOTATIONS = [
  { id: 10, dashboardUID: "nas01", panelId: 2, time: NOW - 8 * 3_600_000, timeEnd: NOW - 8 * 3_600_000, text: "Jellyfin restarted", tags: ["restart"] },
  { id: 11, alertId: 3, alertName: "NAS disk", newState: "alerting", prevState: "ok", time: NOW - 3_600_000, text: "", tags: [] },
];
const ALERTS = {
  status: "success",
  data: {
    alerts: [
      { labels: { alertname: "NAS disk", grafana_folder: "Homelab", severity: "critical" }, annotations: { summary: "Disk over 90%" }, state: "Alerting", activeAt: "2026-12-06T11:00:00Z", value: "" },
      { labels: { alertname: "Quiet one" }, annotations: {}, state: "Normal", activeAt: "0001-01-01T00:00:00Z", value: "" },
      { labels: { alertname: "Warming" }, annotations: {}, state: "Pending", activeAt: "2026-12-06T11:59:00Z", value: "" },
    ],
  },
};
const DATASOURCES = [
  { id: 1, uid: "loki1", name: "Loki", type: "loki", isDefault: false },
  { id: 2, uid: "prom-old", name: "Old Prom", type: "prometheus", isDefault: false },
  { id: 3, uid: "prom-main", name: "Prometheus", type: "prometheus", isDefault: true },
];
const UP = { status: "success", data: { resultType: "vector", result: [{ metric: { __name__: "up", instance: "nas:9100", job: "node" }, value: [NOW / 1000, "1"] }] } };

type Seen = { url: URL; headers: Record<string, string> };

function stub(routes: (url: URL) => { status?: number; body: unknown } | undefined) {
  const seen: Seen[] = [];
  const fetch = async (raw: string, init?: RequestInit) => {
    const url = new URL(raw);
    seen.push({ url, headers: (init?.headers ?? {}) as Record<string, string> });
    const answer = routes(url) ?? { status: 404, body: { message: "Not found" } };
    return new Response(JSON.stringify(answer.body), { status: answer.status ?? 200, headers: { "content-type": "application/json" } });
  };
  return { seen, adapter: createGrafanaConnector({ fetch, now: () => NOW }) };
}

const grafana = (url: URL) => {
  switch (url.pathname) {
    case "/api/health": return { body: { commit: "abc", database: "ok", version: "13.3.2" } };
    case "/api/search": return { body: SEARCH };
    case "/api/annotations": return { body: ANNOTATIONS };
    case "/api/prometheus/grafana/api/v1/alerts": return { body: ALERTS };
    case "/api/datasources": return { body: DATASOURCES };
    case "/api/datasources/proxy/uid/prom-main/api/v1/query": return { body: UP };
    default: return undefined;
  }
};

const signal = new AbortController().signal;
function ctxOf(secrets: Record<string, string> = { token: TOKEN }, config: Record<string, string> = { url: BASE }): AdapterContext {
  return { config, secret: (key) => secrets[key], secretFor: () => undefined, accounts: [], account: "default", signal };
}

describe("Grafana connector", () => {
  it("has a read-only homelab manifest: a token or a username and password", () => {
    const { manifest } = grafanaConnector;
    assert.equal(manifest.id, "grafana");
    assert.equal(manifest.category, "homelab");
    assert.equal(manifest.docs, "grafana.md");
    assert.deepEqual(manifest.auth, { kind: "token" });
    assert.deepEqual(manifest.secrets.map((secret) => [secret.key, secret.optional]), [["token", true], ["username", true], ["password", true]]);
    assert.deepEqual(manifest.secretsOneOf, [["token"], ["username", "password"]]);
    assert.deepEqual(manifest.config.map((field) => [field.key, field.required]), [["url", true], ["prometheus_uid", false]]);
    assert.deepEqual(manifest.actions.map((action) => [action.id, action.tier]), [["alerts", "read"], ["dashboards", "read"], ["panels", "read"], ["metrics", "read"], ["recent", "read"], ["query", "read"]]);
    const recent = manifest.actions.find((action) => action.id === "recent")!.input;
    assert.equal(recent.safeParse({ hours: 6 }).success, true);
    assert.equal(recent.safeParse({ hours: 0 }).success, false);
    assert.equal(recent.safeParse({ hours: 500 }).success, false);
  });

  it("lists firing and pending alerts, not normal ones", async () => {
    const { adapter, seen } = stub(grafana);
    const result = (await adapter.invoke("alerts", {}, ctxOf())) as { firing: number; pending: number; alerts: { name: string; state: string; since: string; summary?: string }[] };
    assert.deepEqual(result.alerts.map((alert) => [alert.name, alert.state]), [["NAS disk", "Alerting"], ["Warming", "Pending"]]);
    assert.equal(result.firing, 1);
    assert.equal(result.pending, 1);
    assert.equal(result.alerts[0]!.since, "1 hour ago");
    assert.equal(result.alerts[0]!.summary, "Disk over 90%");
    assert.equal(seen[0]!.headers.Authorization, `Bearer ${TOKEN}`);
  });

  it("finds dashboards with full links", async () => {
    const { adapter, seen } = stub(grafana);
    const result = (await adapter.invoke("dashboards", { query: "nas" }, ctxOf())) as { dashboards: { title: string; folder: string; url: string }[] };
    assert.deepEqual(result.dashboards[0], { title: "NAS overview", folder: "Homelab", url: `${BASE}/d/nas01/nas-overview`, tags: ["nas"] });
    assert.equal(result.dashboards[1]!.folder, "General");
    const params = seen[0]!.url.searchParams;
    assert.equal(params.get("type"), "dash-db");
    assert.equal(params.get("query"), "nas");
    assert.equal(params.get("limit"), "20");
  });

  it("reads recent annotations, newest first", async () => {
    const { adapter, seen } = stub(grafana);
    const result = (await adapter.invoke("recent", { hours: 12 }, ctxOf())) as { events: { text: string; ago: string; alert?: string; state?: string }[] };
    assert.deepEqual(result.events.map((event) => [event.text, event.ago]), [["NAS disk", "1 hour ago"], ["Jellyfin restarted", "8 hours ago"]]);
    assert.equal(result.events[0]!.state, "alerting");
    const params = seen[0]!.url.searchParams;
    assert.equal(Number(params.get("to")) - Number(params.get("from")), 12 * 3_600_000);
  });

  it("queries Prometheus through the data source proxy, finding the default one", async () => {
    const { adapter, seen } = stub(grafana);
    const result = (await adapter.invoke("query", { promql: "up" }, ctxOf())) as { dataSource: string; series: { value: number }[] };
    assert.equal(result.dataSource, "Prometheus");
    assert.equal(result.series[0]!.value, 1);
    assert.deepEqual(seen.map((entry) => entry.url.pathname), ["/api/datasources", "/api/datasources/proxy/uid/prom-main/api/v1/query"]);
    assert.equal(seen[1]!.url.searchParams.get("query"), "up");
  });

  it("falls back to the front end's data sources when a Viewer can't list them, or uses the configured uid", async () => {
    const viewer = stub((url) => {
      if (url.pathname === "/api/datasources") return { status: 403, body: { message: "You'll need additional permissions" } };
      if (url.pathname === "/api/frontend/settings") return { body: { datasources: { Prometheus: { type: "prometheus", uid: "prom-main", isDefault: true } } } };
      return grafana(url);
    });
    assert.equal(((await viewer.adapter.invoke("query", { promql: "up" }, ctxOf())) as { series: unknown[] }).series.length, 1);
    const configured = stub(grafana);
    await configured.adapter.invoke("query", { promql: "up" }, ctxOf({ token: TOKEN }, { url: BASE, prometheus_uid: "prom-main" }));
    assert.deepEqual(configured.seen.map((entry) => entry.url.pathname), ["/api/datasources/proxy/uid/prom-main/api/v1/query"]);
    const none = stub((url) => (url.pathname === "/api/datasources" ? { body: [DATASOURCES[0]] } : undefined));
    await assert.rejects(none.adapter.invoke("query", { promql: "up" }, ctxOf()), /no Prometheus data source/);
  });

  it("uses basic auth with a Grafana user, a token over it, and refuses with neither", async () => {
    const { adapter, seen } = stub(grafana);
    await adapter.invoke("dashboards", {}, ctxOf({ username: "owner", password: "secret-pass" }));
    assert.equal(seen[0]!.headers.Authorization, `Basic ${Buffer.from("owner:secret-pass").toString("base64")}`);
    await adapter.invoke("dashboards", {}, ctxOf({ username: "owner", password: "secret-pass", token: TOKEN }));
    assert.equal(seen[1]!.headers.Authorization, `Bearer ${TOKEN}`);
    await assert.rejects(adapter.invoke("dashboards", {}, ctxOf({ username: "owner" })), /needs a service account token, or a username and password/);
    assert.equal(seen.length, 2);
  });

  it("words 401 and 403", async () => {
    const expired = stub(() => ({ status: 401, body: { message: "invalid API key" } }));
    await assert.rejects(expired.adapter.invoke("dashboards", {}, ctxOf()), /401: the token or password is wrong or expired/);
    const forbidden = stub(() => ({ status: 403, body: { message: "Permission denied" } }));
    await assert.rejects(forbidden.adapter.invoke("alerts", {}, ctxOf()), /403: this account isn't allowed/);
  });

  it("checks with the version", async () => {
    const { adapter } = stub(grafana);
    assert.deepEqual(await adapter.check!(ctxOf()), { ok: true, detail: "Grafana 13.3.2: signed in." });
  });

  it("needs a token or a username and password before it's ready", async () => {
    const { adapter } = stub(grafana);
    const secrets = createConnectorSecrets({});
    const connectors = createConnectors({
      store: createConnectorStore(new DatabaseSync(":memory:")),
      secrets,
      adapters: [adapter],
      env: {},
      master: () => ({ enabled: true, source: "default" }),
    });
    connectors.patch("grafana", { enabled: true, config: { url: BASE } }, { native: true });
    assert.equal(connectors.view("grafana")!.status, "needs_secret");
    const refused = await connectors.invoke({ connector: "grafana", action: "alerts" });
    assert.match(refused.content, /Grafana needs a token/);
    connectors.setSecrets("grafana", { username: "owner" });
    assert.equal(connectors.view("grafana")!.status, "needs_secret");
    connectors.setSecrets("grafana", { password: "secret-pass" });
    assert.equal(connectors.view("grafana")!.status, "ready");
    connectors.setSecrets("grafana", { username: null, password: null, token: TOKEN });
    assert.equal(connectors.view("grafana")!.status, "ready");
    const read = await connectors.invoke({ connector: "grafana", action: "dashboards", params: {} });
    assert.equal(read.ok, true);
    assert.match(read.content, /NAS overview/);
    assert.doesNotMatch(read.content, new RegExp(TOKEN));
  });
});
