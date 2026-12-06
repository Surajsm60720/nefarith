import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "vitest";
import { createConnectors } from "../gateway.ts";
import { createConnectorSecrets } from "../secrets.ts";
import { createConnectorStore } from "../store.ts";
import type { AdapterContext } from "../types.ts";
import { NODE_QUERIES, NO_NODE_METRICS, createPrometheusConnector, prometheusConnector } from "./prometheus.ts";

/**
 * Prometheus with a stubbed fetch. Fixtures follow the shapes in Prometheus's HTTP API docs
 * (https://prometheus.io/docs/prometheus/latest/querying/api/): the `{status, data}` envelope,
 * vectors as `[unixSeconds, "value"]`, `/api/v1/alerts` and `/api/v1/targets` as documented.
 */

const NOW = Date.parse("2026-12-06T12:00:00Z");
const T = NOW / 1000;
const ok = (data: unknown) => ({ status: "success", data });
const vector = (rows: [Record<string, string>, number | string][]) => ok({ resultType: "vector", result: rows.map(([metric, value]) => ({ metric, value: [T, String(value)] })) });

const ALERTS = ok({
  alerts: [
    { labels: { alertname: "DiskFull", severity: "critical", instance: "nas:9100" }, annotations: { summary: "NAS disk over 90%" }, state: "firing", activeAt: "2026-12-06T11:20:00Z", value: "9.15e+01" },
    { labels: { alertname: "HighLoad", instance: "pi:9100" }, annotations: {}, state: "pending", activeAt: "2026-12-06T11:58:00Z", value: "4" },
  ],
});
const TARGETS = ok({
  activeTargets: [
    { labels: { instance: "nas:9100", job: "node" }, scrapePool: "node", health: "up", lastError: "", lastScrape: "2026-12-06T11:59:55Z" },
    { labels: { instance: "pi:9100", job: "node" }, scrapePool: "node", health: "up", lastError: "", lastScrape: "2026-12-06T11:59:55Z" },
    { labels: { instance: "printer:9100", job: "printer" }, scrapePool: "printer", health: "down", lastError: 'Get "http://printer:9100/metrics": dial tcp: connection refused', lastScrape: "2026-12-06T11:59:50Z" },
  ],
  droppedTargets: [],
});
const NODE_ANSWERS: Record<string, unknown> = {
  [NODE_QUERIES.uptime]: vector([[{ instance: "nas:9100", job: "node" }, 3 * 86_400 + 4 * 3600], [{ instance: "pi:9100", job: "node" }, 600]]),
  [NODE_QUERIES.cpu]: vector([[{ instance: "nas:9100" }, 12.345], [{ instance: "pi:9100" }, 80.01]]),
  [NODE_QUERIES.memory]: vector([[{ instance: "nas:9100" }, 41.27]]),
  [NODE_QUERIES.disk]: vector([
    [{ instance: "nas:9100", mountpoint: "/" }, 30],
    [{ instance: "nas:9100", mountpoint: "/mnt/tank" }, 91.5],
    [{ instance: "pi:9100", mountpoint: "/" }, "NaN"],
  ]),
  [NODE_QUERIES.name]: vector([[{ __name__: "node_uname_info", instance: "nas:9100", nodename: "nas" }, 1]]),
};

type Seen = { url: URL; headers: Record<string, string> };

function stub(routes: (url: URL) => { status?: number; body: unknown } | undefined) {
  const seen: Seen[] = [];
  const fetch = async (raw: string, init?: RequestInit) => {
    const url = new URL(raw);
    seen.push({ url, headers: (init?.headers ?? {}) as Record<string, string> });
    const answer = routes(url) ?? { status: 404, body: { status: "error", errorType: "not_found", error: "no route" } };
    return new Response(typeof answer.body === "string" ? answer.body : JSON.stringify(answer.body), { status: answer.status ?? 200, headers: { "content-type": "application/json" } });
  };
  return { seen, adapter: createPrometheusConnector({ fetch, now: () => NOW }) };
}

const homelab = (url: URL) => {
  if (url.pathname.endsWith("/api/v1/alerts")) return { body: ALERTS };
  if (url.pathname.endsWith("/api/v1/targets")) return { body: TARGETS };
  if (url.pathname.endsWith("/api/v1/status/buildinfo")) return { body: ok({ version: "3.16.0" }) };
  if (url.pathname.endsWith("/api/v1/query")) return { body: NODE_ANSWERS[url.searchParams.get("query") ?? ""] ?? vector([]) };
  return undefined;
};

const signal = new AbortController().signal;
function ctxOf(secrets: Record<string, string> = {}, url = "http://192.168.1.20:9090"): AdapterContext {
  return { config: { url }, secret: (key) => secrets[key], secretFor: () => undefined, accounts: [], account: "default", signal };
}

describe("Prometheus connector", () => {
  it("has a read-only homelab manifest with optional sign-in", () => {
    const { manifest } = prometheusConnector;
    assert.equal(manifest.id, "prometheus");
    assert.equal(manifest.category, "homelab");
    assert.equal(manifest.docs, "prometheus.md");
    assert.deepEqual(manifest.auth, { kind: "token" });
    assert.deepEqual(manifest.secrets.map((secret) => [secret.key, secret.optional]), [["token", true], ["username", true], ["password", true]]);
    assert.deepEqual(manifest.config.map((field) => [field.key, field.type, field.required]), [["url", "url", true]]);
    assert.deepEqual(manifest.actions.map((action) => [action.id, action.tier]), [["health", "read"], ["alerts", "read"], ["targets_down", "read"], ["uptime", "read"], ["metrics", "read"], ["query", "read"]]);
    const query = manifest.actions.find((action) => action.id === "query")!.input;
    assert.equal(query.safeParse({ promql: "up" }).success, true);
    assert.equal(query.safeParse({ promql: "up", range: "6h" }).success, true);
    assert.equal(query.safeParse({ promql: "" }).success, false);
    assert.equal(query.safeParse({ promql: "up", range: "1y" }).success, false);
    assert.equal(query.safeParse({ promql: "x".repeat(2001) }).success, false);
    assert.equal(query.safeParse({ promql: "up", url: "http://elsewhere" }).success, false);
    // The names she reaches for first are taken as promql (a live chat, 6 Dec, sent "query" twice).
    assert.deepEqual(query.safeParse({ query: "node_power_supply_capacity" }).data, { promql: "node_power_supply_capacity" });
    assert.deepEqual(query.safeParse({ expr: "up", window: "1h" }).data, { promql: "up", range: "1h" });
    assert.equal(query.safeParse({ promql: "up", query: "up" }).success, false);
    const metrics = manifest.actions.find((action) => action.id === "metrics")!;
    assert.match(metrics.description, /Call this first for any number in plain words/);
    assert.deepEqual(metrics.input.safeParse({ query: "battery", range: "1h" }).data, { query: "battery", range: "1h" });
    assert.deepEqual(metrics.input.safeParse({ search: "battery" }).data, { query: "battery" });
    assert.equal(metrics.input.safeParse({}).success, false);
  });

  it("answers health: alerts, targets down, and each machine", async () => {
    const { adapter } = stub(homelab);
    const result = (await adapter.invoke("health", {}, ctxOf())) as Record<string, any>;
    assert.equal(result.summary, "1 alert firing, 1 of 3 targets down");
    assert.equal(result.alerts.firing, 1);
    assert.equal(result.alerts.pending, 1);
    assert.equal(result.alerts.list[0].name, "DiskFull");
    assert.equal(result.alerts.list[0].since, "40 minutes ago");
    assert.deepEqual(result.targets.down.map((target: { instance: string }) => target.instance), ["printer:9100"]);
    assert.deepEqual(result.machines, [
      { instance: "nas:9100", up: "3 days, 4 hours", cpuPercent: 12.3, memoryPercent: 41.3, disk: { mount: "/mnt/tank", usedPercent: 91.5 }, name: "nas" },
      { instance: "pi:9100", up: "10 minutes", cpuPercent: 80 },
    ]);
    assert.equal("machinesNote" in result, false);
  });

  it("says plainly when node_exporter metrics are missing", async () => {
    const { adapter } = stub((url) => (url.pathname.endsWith("/api/v1/query") ? { body: vector([]) } : homelab(url)));
    const result = (await adapter.invoke("health", {}, ctxOf())) as Record<string, unknown>;
    assert.equal(result.machines, null);
    assert.equal(result.machinesNote, NO_NODE_METRICS);
    assert.deepEqual(await adapter.invoke("uptime", {}, ctxOf()), { machines: [], note: NO_NODE_METRICS });
  });

  it("lists alerts, targets down, and uptime longest first", async () => {
    const { adapter } = stub(homelab);
    const alerts = (await adapter.invoke("alerts", {}, ctxOf())) as { firing: number; alerts: { name: string; state: string; value: number }[] };
    assert.deepEqual(alerts.alerts.map((alert) => [alert.name, alert.state]), [["DiskFull", "firing"], ["HighLoad", "pending"]]);
    assert.equal(alerts.alerts[0]!.value, 91.5);
    const down = (await adapter.invoke("targets_down", {}, ctxOf())) as { total: number; up: number; down: { job: string; error: string; lastTried: string }[] };
    assert.equal(down.total, 3);
    assert.equal(down.up, 2);
    assert.equal(down.down[0]!.job, "printer");
    assert.match(down.down[0]!.error, /connection refused/);
    assert.equal(down.down[0]!.lastTried, "just now");
    const uptime = (await adapter.invoke("uptime", {}, ctxOf())) as { machines: { instance: string; up: string; bootedAt: string }[] };
    assert.deepEqual(uptime.machines.map((machine) => [machine.instance, machine.up]), [["nas:9100", "3 days, 4 hours"], ["pi:9100", "10 minutes"]]);
    assert.equal(uptime.machines[1]!.bootedAt, "2026-12-06T11:50:00.000Z");
  });

  it("caps an instant query at 20 series", async () => {
    const many = vector(Array.from({ length: 25 }, (_, index) => [{ __name__: "up", instance: `host${index}:9100`, job: "node" }, 1] as [Record<string, string>, number]));
    const { adapter, seen } = stub((url) => (url.pathname === "/api/v1/query" ? { body: many } : undefined));
    const result = (await adapter.invoke("query", { promql: "up" }, ctxOf())) as { totalSeries: number; note: string; series: { metric: string; labels: Record<string, string>; value: number }[] };
    assert.equal(result.totalSeries, 25);
    assert.equal(result.series.length, 20);
    assert.match(result.note, /first 20/);
    assert.deepEqual(result.series[0], { metric: "up", labels: { instance: "host0:9100", job: "node" }, value: 1 });
    assert.equal(seen[0]!.url.searchParams.get("query"), "up");
    // Scalars too.
    const scalar = stub(() => ({ body: ok({ resultType: "scalar", result: [T, "42.123456"] }) }));
    assert.deepEqual(await scalar.adapter.invoke("query", { promql: "scalar(42.123456)" }, ctxOf()), { promql: "scalar(42.123456)", resultType: "scalar", value: 42.12 });
  });

  it("reduces a range to about 30 points per series", async () => {
    const values = Array.from({ length: 31 }, (_, index) => [T - 3600 + index * 120, String(index)] as [number, string]);
    const matrix = ok({ resultType: "matrix", result: [{ metric: { instance: "nas:9100" }, values }] });
    const { adapter, seen } = stub((url) => (url.pathname === "/api/v1/query_range" ? { body: matrix } : undefined));
    const result = (await adapter.invoke("query", { promql: "node_load1", range: "1h" }, ctxOf())) as Record<string, any>;
    const params = seen[0]!.url.searchParams;
    assert.equal(params.get("step"), "120");
    assert.equal(Number(params.get("end")) - Number(params.get("start")), 3600);
    assert.equal(result.stepSeconds, 120);
    assert.equal(result.series[0].values.length, 31);
    assert.deepEqual([result.series[0].min, result.series[0].max, result.series[0].last], [0, 30, 30]);
  });

  it("sends no sign-in by default, basic auth with a username, and a bearer token over both", async () => {
    const { adapter, seen } = stub(homelab);
    await adapter.invoke("alerts", {}, ctxOf());
    await adapter.invoke("alerts", {}, ctxOf({ username: "nef", password: "pa:ss" }));
    await adapter.invoke("alerts", {}, ctxOf({ username: "nef", password: "pa:ss", token: "fake-proxy-token-1" }));
    assert.equal(seen[0]!.headers.Authorization, undefined);
    assert.equal(seen[1]!.headers.Authorization, `Basic ${Buffer.from("nef:pa:ss").toString("base64")}`);
    assert.equal(seen[2]!.headers.Authorization, "Bearer fake-proxy-token-1");
  });

  it("keeps a path prefix and drops a trailing slash", async () => {
    const { adapter, seen } = stub((url) => (url.pathname === "/prom/api/v1/alerts" ? { body: ALERTS } : undefined));
    await adapter.invoke("alerts", {}, ctxOf({}, "https://lab.example/prom/"));
    assert.equal(seen[0]!.url.toString(), "https://lab.example/prom/api/v1/alerts");
  });

  it("fails plainly on a refused sign-in, a bad query and a page that isn't Prometheus", async () => {
    const refused = stub(() => ({ status: 401, body: "Unauthorized" }));
    await assert.rejects(refused.adapter.invoke("alerts", {}, ctxOf()), /answered 401: the sign-in is wrong or missing/);
    const bad = stub(() => ({ status: 400, body: { status: "error", errorType: "bad_data", error: 'invalid parameter "query": parse error' } }));
    await assert.rejects(bad.adapter.invoke("query", { promql: "up{" }, ctxOf()), /answered 400: invalid parameter "query": parse error/);
    const html = stub(() => ({ body: "<html>Grafana</html>" }));
    await assert.rejects(html.adapter.invoke("alerts", {}, ctxOf()), /wasn't a Prometheus API answer/);
    await assert.rejects(prometheusConnector.invoke("alerts", {}, ctxOf({}, "")), /no address/);
    await assert.rejects(prometheusConnector.invoke("alerts", {}, ctxOf({}, "ftp://x")), /must start with http/);
  });

  it("checks with the version and targets", async () => {
    const { adapter } = stub(homelab);
    assert.deepEqual(await adapter.check!(ctxOf()), { ok: true, detail: "Prometheus 3.16.0: 2 of 3 targets up." });
  });

  it("runs through the gateway: refused while off, read once on", async () => {
    const { adapter, seen } = stub(homelab);
    const raw = new DatabaseSync(":memory:");
    const connectors = createConnectors({
      store: createConnectorStore(raw),
      secrets: createConnectorSecrets({}),
      adapters: [adapter],
      env: {},
      master: () => ({ enabled: true, source: "default" }),
    });
    const off = await connectors.invoke({ connector: "prometheus", action: "health" });
    assert.equal(off.ok, false);
    assert.match(off.content, /Prometheus is off/);
    connectors.patch("prometheus", { enabled: true }, { native: true });
    assert.equal(connectors.view("prometheus")!.status, "needs_config");
    connectors.patch("prometheus", { config: { url: "http://192.168.1.20:9090" } }, { native: true });
    assert.equal(connectors.view("prometheus")!.status, "ready");
    // No secret set: its address can still be set from a page.
    assert.equal(connectors.view("prometheus")!.configNativeOnly, false);
    const on = await connectors.invoke({ connector: "prometheus", action: "uptime" });
    assert.equal(on.ok, true);
    assert.match(on.content, /3 days, 4 hours/);
    assert.equal(seen.length > 0, true);
  });
});
