import assert from "node:assert/strict";
import { describe, it } from "vitest";
import type { AdapterContext } from "../types.ts";
import { createGrafanaConnector } from "./grafana.ts";
import { allPanels, fillVariables, findPanels, variablesOf } from "./grafana-panels.ts";
import type { PromGet } from "./prometheus-query.ts";

/**
 * `panels` with a stubbed Grafana. The dashboard follows Grafana's dashboard JSON model (panels,
 * collapsed rows holding their own `panels`, `templating.list` with `current`) the way the Node
 * Exporter Full dashboard uses it: a data source variable, `$job` and `$node` in label matchers,
 * `$__rate_interval` in rates.
 */

const NOW = Date.parse("2026-12-06T12:00:00Z");
const T = NOW / 1000;
const BASE = "http://192.168.1.20:3000";

const NODE_FULL = {
  uid: "rYdddlPWk",
  title: "Node Exporter Full",
  templating: {
    list: [
      { name: "ds_prometheus", type: "datasource", current: { text: "Prometheus", value: "prom-main" } },
      { name: "job", type: "query", current: { text: "node", value: "node" } },
      { name: "node", type: "query", current: { text: "host.docker.internal:9100", value: "host.docker.internal:9100" } },
      { name: "diskdevices", type: "custom", multi: true, includeAll: true, current: { text: "All", value: "$__all" } },
    ],
  },
  panels: [
    {
      id: 20,
      type: "gauge",
      title: "CPU Busy",
      datasource: { type: "prometheus", uid: "${ds_prometheus}" },
      targets: [{ refId: "A", expr: '100 * (1 - avg(rate(node_cpu_seconds_total{mode="idle", instance="$node"}[$__rate_interval])))' }],
      fieldConfig: { defaults: { unit: "percent" } },
    },
    {
      id: 300,
      type: "row",
      title: "Hardware Misc",
      collapsed: true,
      panels: [
        {
          id: 301,
          type: "timeseries",
          title: "Battery capacity",
          datasource: { type: "prometheus", uid: "${ds_prometheus}" },
          targets: [
            { refId: "A", expr: 'node_power_supply_capacity{instance="$node",job="$job"}', legendFormat: "{{power_supply}}" },
            { refId: "B", expr: "node_power_supply_online", hide: true },
          ],
          fieldConfig: { defaults: { unit: "percent" } },
        },
        { id: 302, type: "logs", title: "Battery events", datasource: { type: "loki", uid: "loki1" }, targets: [{ refId: "A", expr: '{job="upower"}' }] },
      ],
    },
  ],
};

const vector = (rows: [Record<string, string>, string][]) => ({ status: "success", data: { resultType: "vector", result: rows.map(([metric, value]) => ({ metric, value: [T, value] })) } });

function stub() {
  const seen: URL[] = [];
  const fetch = async (raw: string) => {
    const url = new URL(raw);
    seen.push(url);
    let body: unknown;
    let status = 200;
    if (url.pathname === "/api/search") body = [{ uid: "rYdddlPWk", title: "Node Exporter Full", url: "/d/rYdddlPWk/node-exporter-full", type: "dash-db" }];
    else if (url.pathname === "/api/dashboards/uid/rYdddlPWk") body = { dashboard: NODE_FULL, meta: { url: "/d/rYdddlPWk/node-exporter-full" } };
    else if (url.pathname === "/api/datasources") body = [{ uid: "prom-main", name: "Prometheus", type: "prometheus", isDefault: true }];
    else if (url.pathname === "/api/datasources/proxy/uid/prom-main/api/v1/query") {
      const query = url.searchParams.get("query");
      body = query === 'node_power_supply_capacity{instance="host.docker.internal:9100",job="node"}'
        ? vector([[{ __name__: "node_power_supply_capacity", instance: "host.docker.internal:9100", job: "node", power_supply: "BAT0" }, "76"]])
        : vector([]);
    } else if (url.pathname === "/api/datasources/proxy/uid/prom-main/api/v1/label/__name__/values") body = { status: "success", data: ["node_power_supply_capacity"] };
    else if (url.pathname === "/api/datasources/proxy/uid/prom-main/api/v1/metadata") body = { status: "success", data: {} };
    else {
      status = 404;
      body = { message: "Not found" };
    }
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  };
  return { seen, adapter: createGrafanaConnector({ fetch, now: () => NOW }) };
}

const signal = new AbortController().signal;
const ctx: AdapterContext = { config: { url: BASE }, secret: (key) => (key === "token" ? "glsa_fake_0002" : undefined), secretFor: () => undefined, accounts: [], account: "default", signal };

describe("Grafana panels: the number on the graph the owner sees", () => {
  it("opens collapsed rows and reads the saved variables", () => {
    assert.deepEqual(allPanels(NODE_FULL as never).map((panel) => panel.title), ["CPU Busy", "Battery capacity", "Battery events"]);
    const variables = variablesOf(NODE_FULL as never);
    assert.deepEqual(variables.get("node"), { values: ["host.docker.internal:9100"], all: false, regex: false });
    assert.deepEqual(variables.get("diskdevices"), { values: [], all: true, regex: true });
  });

  it("fills variables the way Grafana would", () => {
    const variables = variablesOf(NODE_FULL as never);
    variables.set("hosts", { values: ["10.0.0.1:9100", "b.lan:9100"], all: false, regex: true });
    variables.set("plain", { values: ['C:\\disk "x"'], all: false, regex: false });
    assert.equal(fillVariables('node_load1{instance="$node",job="${job}"}', variables), 'node_load1{instance="host.docker.internal:9100",job="node"}');
    assert.equal(fillVariables('rate(x{device=~"$diskdevices"}[$__rate_interval])', variables), 'rate(x{device=~".+"}[5m])');
    // All excluded leaves only series without the label, as Grafana's every-value exclusion does.
    assert.equal(fillVariables('x{device!~"$diskdevices"}', variables), 'x{device!~".+"}');
    // Multi-value: regex-escaped, then escaped for the PromQL string (a single backslash is a parse error).
    assert.equal(fillVariables('up{instance=~"$hosts"}', variables), String.raw`up{instance=~"10\\.0\\.0\\.1:9100|b\\.lan:9100"}`);
    assert.equal(fillVariables('up{instance!~"$hosts"}', variables), String.raw`up{instance!~"10\\.0\\.0\\.1:9100|b\\.lan:9100"}`);
    // A plain variable: no regex escaping, only the string's.
    assert.equal(fillVariables('x{path="$plain"}', variables), String.raw`x{path="C:\\disk \"x\""}`);
    assert.equal(fillVariables('label_replace(x, "p", "$plain", "", "")', variables), String.raw`label_replace(x, "p", "C:\\disk \"x\"", "", "")`);
    // Nothing saved: the matcher matches anything, positive or negative.
    assert.equal(fillVariables('up{instance="[[missing]]"}', variables), 'up{instance=~".*"}');
    assert.equal(fillVariables('up{instance!="$missing"}', variables), 'up{instance=~".*"}');
    assert.equal(fillVariables("sum(rate(x[${__interval}]))", variables), "sum(rate(x[1m]))");
    assert.equal(fillVariables("increase(x[$__range])", variables, "24h"), "increase(x[24h])");
    assert.equal(fillVariables("increase(x[$__range])", variables), "increase(x[1h])");
    // A custom all value is used as given.
    variables.set("custom", { values: [], all: true, regex: true, allValue: "nas.*" });
    assert.equal(fillVariables('up{instance=~"$custom"}', variables), 'up{instance=~"nas.*"}');
  });

  it("finds the battery panel and runs its query through the panel's data source", async () => {
    const { adapter, seen } = stub();
    const result = (await adapter.invoke("panels", { query: "battery" }, ctx)) as Record<string, any>;
    assert.equal(result.dashboardsRead, 1);
    const battery = result.panels[0];
    assert.equal(battery.panel, "Battery capacity");
    assert.equal(battery.dashboard, "Node Exporter Full");
    assert.equal(battery.url, `${BASE}/d/rYdddlPWk/node-exporter-full?viewPanel=301`);
    assert.equal(battery.unit, "percent");
    // The hidden query isn't run.
    assert.equal(battery.queries.length, 1);
    assert.equal(battery.queries[0].value, 76);
    assert.equal(battery.queries[0].legend, "{{power_supply}}");
    assert.deepEqual(battery.queries[0].labels, { instance: "host.docker.internal:9100", power_supply: "BAT0" });
    // The logs panel matches too, but isn't Prometheus.
    const logs = result.panels.find((panel: { panel: string }) => panel.panel === "Battery events");
    assert.match(logs.queries[0].note, /Not a Prometheus query \(loki\)/);
    assert.ok(!result.panels.some((panel: { panel: string }) => panel.panel === "CPU Busy"));
    // The uid came from the dashboard's data source variable: no data source listing needed.
    assert.ok(!seen.some((url) => url.pathname === "/api/datasources"));
  });

  it("takes a title alias, and says so when no panel matches", async () => {
    const { adapter } = stub();
    const none = (await adapter.invoke("panels", { title: "espresso" }, ctx)) as Record<string, any>;
    assert.deepEqual(none.panels, []);
    assert.match(none.hint, /No panel title matched/);
  });

  it("runs metrics through Grafana's Prometheus data source", async () => {
    const { adapter } = stub();
    const result = (await adapter.invoke("metrics", { query: "battery" }, ctx)) as Record<string, any>;
    assert.equal(result.dataSource, "Prometheus");
    assert.equal(result.metrics[0].name, "node_power_supply_capacity");
  });

  it("falls back to the default data source only when the panel's own is gone or refused, not on a bad query", async () => {
    const dashboard = (uid: string) => ({
      title: "D",
      panels: [{ id: 1, type: "stat", title: "Battery", datasource: { type: "prometheus", uid }, targets: [{ refId: "A", expr: "node_power_supply_capacity" }] }],
    });
    const run = async (uid: string, failure: string) => {
      const asked: (string | undefined)[] = [];
      const result = await findPanels(
        {
          base: BASE,
          now: NOW,
          getJson: async (path) => (path === "/api/search" ? [{ uid: "d1" }] : { dashboard: dashboard(uid) }),
          prom: async (wanted) => {
            asked.push(wanted);
            const get: PromGet = async () => {
              if (wanted) throw new Error(failure);
              return { resultType: "vector", result: [{ metric: {}, value: [T, "76"] }] };
            };
            return get;
          },
        },
        "battery",
        undefined,
      );
      return { asked, query: (result.panels as any[])[0].queries[0] };
    };
    const gone = await run("old-prom", "it answered 404");
    assert.deepEqual(gone.asked, ["old-prom", undefined]);
    assert.equal(gone.query.value, 76);
    const bad = await run("prom-main", 'it answered 400: invalid parameter "query": 1:5: parse error');
    assert.deepEqual(bad.asked, ["prom-main"]);
    assert.match(bad.query.note, /parse error/);
  });
});
