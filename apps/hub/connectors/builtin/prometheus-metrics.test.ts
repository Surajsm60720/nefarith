import assert from "node:assert/strict";
import { describe, it } from "vitest";
import type { AdapterContext } from "../types.ts";
import { createPrometheusConnector } from "./prometheus.ts";
import { METRICS_BUDGET, conceptsOf, expandWords, findMetrics, fitBudget, isCounter, metaFor, rangeFromWords, scoreMetric, selectorFor } from "./prometheus-metrics.ts";
import { NODE_QUERIES, batteryStateWords, type PromGet } from "./prometheus-query.ts";

/**
 * `metrics`: plain words to numbers, with a stubbed Prometheus. Fixtures are shaped like the HTTP
 * API's `/api/v1/label/__name__/values` (a list of names), `/api/v1/metadata` (name → [{type,
 * help, unit}]) and instant vectors; the names and labels are the owner's real node_exporter ones
 * (6 Dec), where "battery" should answer 76.
 */

const NOW = Date.parse("2026-12-06T12:00:00Z");
const T = NOW / 1000;
const ok = (data: unknown) => ({ status: "success", data });
const vector = (rows: [Record<string, string>, number | string][]) => ok({ resultType: "vector", result: rows.map(([metric, value]) => ({ metric, value: [T, String(value)] })) });
const HOST = { instance: "host.docker.internal:9100", job: "node" };

const NAMES = [
  "go_gc_duration_seconds",
  "node_boot_time_seconds",
  "node_cpu_seconds_total",
  "node_filesystem_avail_bytes",
  "node_filesystem_size_bytes",
  "node_hwmon_temp_celsius",
  "node_hwmon_temp_max_celsius",
  "node_network_receive_bytes_total",
  "node_power_supply_capacity",
  "node_power_supply_cyclecount",
  "node_power_supply_info",
  "node_power_supply_online",
  "process_cpu_seconds_total",
  "prometheus_http_requests_total",
  "up",
];
const META: Record<string, { type: string; help: string; unit: string }[]> = {
  node_power_supply_capacity: [{ type: "gauge", help: "capacity value of /sys/class/power_supply/<power_supply>.", unit: "" }],
  node_hwmon_temp_celsius: [{ type: "gauge", help: "Hardware monitor for temperature (input)", unit: "" }],
  node_network_receive_bytes_total: [{ type: "counter", help: "Network device statistic receive_bytes.", unit: "" }],
  go_gc_duration_seconds: [{ type: "summary", help: "A summary of the wall-time pause (stop-the-world) duration in garbage collection cycles.", unit: "" }],
};

const BATTERY_JOIN = 'node_power_supply_capacity * on (instance, power_supply) group_left (status) node_power_supply_info{status!=""}';
const ANSWERS: Record<string, unknown> = {
  [BATTERY_JOIN]: vector([[{ ...HOST, power_supply: "BAT0", status: "Discharging" }, 76]]),
  node_power_supply_capacity: vector([[{ __name__: "node_power_supply_capacity", ...HOST, power_supply: "BAT0" }, 76]]),
  'node_power_supply_online{power_supply=~"AC.*|ADP.*|ACAD.*"}': vector([[{ __name__: "node_power_supply_online", ...HOST, power_supply: "AC" }, 0]]),
  node_power_supply_online: vector([[{ ...HOST, power_supply: "AC" }, 0]]),
  'node_power_supply_info{status!=""}': vector([[{ ...HOST, power_supply: "BAT0", status: "Discharging" }, 1]]),
  "max by (instance, chip) (node_hwmon_temp_celsius)": vector([[{ instance: HOST.instance, chip: "platform_coretemp_0" }, 41], [{ instance: HOST.instance, chip: "nvme_nvme0" }, 31.85]]),
  node_hwmon_temp_celsius: vector(
    Array.from({ length: 20 }, (_, index) => [{ __name__: "node_hwmon_temp_celsius", ...HOST, chip: index < 6 ? "platform_coretemp_0" : "nvme_nvme0", sensor: `temp${index}` }, 30 + index] as [Record<string, string>, number]),
  ),
  "rate(node_network_receive_bytes_total[5m])": vector([[{ ...HOST, device: "wlp0s20f3" }, 1392.4], [{ ...HOST, device: "lo" }, 989.5]]),
  [NODE_QUERIES.uptime]: vector([[HOST, 86_400]]),
  [NODE_QUERIES.cpu]: vector([[{ instance: HOST.instance }, 2.3]]),
  [NODE_QUERIES.name]: vector([[{ __name__: "node_uname_info", ...HOST, nodename: "thinkpad" }, 1]]),
  [NODE_QUERIES.temperature]: vector([[{ instance: HOST.instance }, 42]]),
};

function stub(answers: Record<string, unknown> = ANSWERS, names: unknown = NAMES) {
  const seen: URL[] = [];
  const fetch = async (raw: string) => {
    const url = new URL(raw);
    seen.push(url);
    let body: unknown;
    if (url.pathname === "/api/v1/label/__name__/values") body = ok(names);
    else if (url.pathname === "/api/v1/metadata") body = ok(META);
    else if (url.pathname === "/api/v1/query" || url.pathname === "/api/v1/query_range") body = answers[url.searchParams.get("query") ?? ""] ?? vector([]);
    else if (url.pathname.endsWith("/alerts")) body = ok({ alerts: [] });
    else if (url.pathname.endsWith("/targets")) body = ok({ activeTargets: [{ labels: HOST, health: "up" }] });
    else return new Response("{}", { status: 404 });
    if (url.pathname === "/api/v1/query_range") {
      const data = (body as { data: { result: { metric: unknown; value: [number, string] }[] } }).data;
      body = ok({ resultType: "matrix", result: data.result.map((row) => ({ metric: row.metric, values: [[T - 60, "70"], [T, row.value[1]]] })) });
    }
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  };
  return { seen, adapter: createPrometheusConnector({ fetch, now: () => NOW }) };
}

const signal = new AbortController().signal;
const ctx: AdapterContext = { config: { url: "http://100.75.221.109:9090" }, secret: () => undefined, secretFor: () => undefined, accounts: [], account: "default", signal };
type Result = Record<string, any>;

describe("Prometheus metrics: plain words to numbers", () => {
  it("widens words with synonyms and drops filler", () => {
    const words = expandWords("current battery percentage of my homelab server");
    assert.deepEqual(words.map((entry) => entry.word), ["battery"]);
    assert.ok(words[0]!.terms.includes("power_supply"));
    assert.ok(expandWords("CPU temperature").some((entry) => entry.terms.includes("hwmon")));
    assert.deepEqual(conceptsOf("how full is the disk"), ["disk"]);
    assert.deepEqual(conceptsOf("network traffic last hour"), ["network"]);
  });

  it("ranks the metric that is the answer first, and Prometheus's own metrics down", () => {
    const battery = expandWords("battery");
    const capacity = scoreMetric("node_power_supply_capacity", undefined, battery);
    assert.ok(capacity > scoreMetric("node_power_supply_online", undefined, battery));
    assert.equal(scoreMetric("node_cpu_seconds_total", undefined, battery), 0);
    const cpu = expandWords("cpu");
    assert.ok(scoreMetric("node_cpu_seconds_total", undefined, cpu) > scoreMetric("process_cpu_seconds_total", undefined, cpu));
    // An exact name always wins.
    assert.equal(scoreMetric("node_power_supply_online", undefined, expandWords("node_power_supply_online")), 1000);
  });

  it("answers \"battery\" with 76 and its state in one call", async () => {
    const { adapter } = stub();
    const result = (await adapter.invoke("metrics", { query: "battery percentage of my homelab server" }, ctx)) as Result;
    assert.equal(result.answers[0].value, 76);
    assert.equal(result.answers[0].unit, "%");
    assert.deepEqual(result.answers[0].labels, { instance: "host.docker.internal:9100", power_supply: "BAT0", status: "Discharging (running on battery)" });
    assert.equal(result.answers[1].what, "Charger plugged in (1 yes, 0 no)");
    assert.equal(result.answers[1].value, 0);
    assert.equal(result.metrics[0].name, "node_power_supply_capacity");
    assert.equal(result.metrics[0].value, 76);
    assert.match(result.metrics[0].help, /capacity value/);
    // job is noise; instance moves to the shared labels.
    assert.equal(result.metrics[0].labels.job, undefined);
    assert.match(result.next, /query/);
  });

  it("works with the same words she'd send to query", async () => {
    const { adapter } = stub();
    const result = (await adapter.invoke("metrics", { promql: "node_power_supply_capacity" }, ctx)) as Result;
    assert.equal(result.metrics[0].name, "node_power_supply_capacity");
    assert.equal(result.metrics[0].value, 76);
  });

  it("shows a counter per second, and many series largest first, capped", async () => {
    const { adapter } = stub();
    const network = (await adapter.invoke("metrics", { query: "network" }, ctx)) as Result;
    const receive = network.metrics.find((metric: { name: string }) => metric.name === "node_network_receive_bytes_total");
    assert.equal(receive.promql, "rate(node_network_receive_bytes_total[5m])");
    assert.equal(receive.type, "counter, shown per second");
    assert.deepEqual(receive.values, { "device=wlp0s20f3": 1392, "device=lo": 989.5 });
    const temperature = (await adapter.invoke("metrics", { query: "CPU temperature" }, ctx)) as Result;
    assert.deepEqual(temperature.answers[0].values, { "chip=platform_coretemp_0": 41, "chip=nvme_nvme0": 31.85 });
    const sensors = temperature.metrics.find((metric: { name: string }) => metric.name === "node_hwmon_temp_celsius");
    assert.equal(sensors.series, 20);
    assert.equal(Object.keys(sensors.values).length, 6);
    assert.equal(Object.values(sensors.values)[0], 49);
    assert.ok(JSON.stringify(temperature, null, 2).length <= METRICS_BUDGET);
  });

  it("gives last, min and max over a range", async () => {
    const { adapter, seen } = stub();
    const result = (await adapter.invoke("metrics", { query: "battery", range: "1h" }, ctx)) as Result;
    assert.equal(result.range, "1h");
    assert.equal(result.answers[0].value, "last 76, min 70, max 76");
    const ranged = seen.find((url) => url.pathname === "/api/v1/query_range")!;
    assert.equal(Number(ranged.searchParams.get("end")) - Number(ranged.searchParams.get("start")), 3600);
    // Said in words, without a range param.
    const worded = (await adapter.invoke("metrics", { query: "battery over the past day" }, ctx)) as Result;
    assert.equal(worded.range, "24h");
    assert.equal(rangeFromWords("network traffic last hour"), "1h");
    assert.equal(rangeFromWords("this week"), "7d");
    assert.equal(rangeFromWords("battery now"), undefined);
  });

  it("says what's there when nothing matches", async () => {
    const { adapter } = stub();
    const result = (await adapter.invoke("metrics", { query: "espresso machine" }, ctx)) as Result;
    assert.deepEqual(result.metrics, []);
    assert.match(result.note, /No metric name matched/);
    assert.match(result.note, /node_ 11/);
  });

  it("keeps a big answer under the gateway's cap", () => {
    const values = Object.fromEntries(Array.from({ length: 6 }, (_, index) => [`chip=a-very-long-chip-name-${index} sensor=temp${index}`, index]));
    const metrics = Array.from({ length: 4 }, (_, index) => ({ name: `node_metric_${index}`, help: "h".repeat(110), promql: `node_metric_${index}`, values: { ...values } }));
    const answers = [{ what: "x", promql: "y", values: { ...values } }];
    const fitted = fitBudget({ query: "q", answers, metrics, alsoMatched: [] as string[] }, 1500);
    assert.ok(JSON.stringify(fitted, null, 2).length <= 1500);
    assert.ok((fitted.alsoMatched as string[]).includes("node_metric_3"));
  });

  it("adds battery and the hottest sensor to health", async () => {
    const { adapter } = stub();
    const result = (await adapter.invoke("health", {}, ctx)) as Result;
    assert.deepEqual(result.machines, [{ instance: "host.docker.internal:9100", up: "1 day", cpuPercent: 2.3, battery: { percent: 76, state: "Discharging (running on battery)" }, hottestCelsius: 42, name: "thinkpad" }]);
  });

  it("says what Linux's battery states mean", () => {
    assert.equal(batteryStateWords("Not charging"), "Not charging (plugged in, held at its charge limit)");
    assert.equal(batteryStateWords("Charging"), "Charging");
    assert.equal(batteryStateWords("Weird"), "Weird");
  });

  it("reads a family's metadata for its parts and shows _count, _sum and _total as rates", () => {
    const meta = new Map([
      ["http_request_duration_seconds", { type: "histogram", help: "Request latency." }],
      ["queue_total", { type: "gauge", help: "Items queued, despite the name." }],
      ["jobs", { type: "counter", help: "Jobs run." }],
    ]);
    assert.equal(metaFor(meta, "http_request_duration_seconds_count")?.help, "Request latency.");
    assert.equal(isCounter("http_request_duration_seconds_count", meta), true);
    assert.equal(isCounter("http_request_duration_seconds_sum", meta), true);
    assert.equal(isCounter("queue_total", meta), false);
    assert.equal(isCounter("jobs_total", meta), true);
    assert.equal(isCounter("node_power_supply_capacity", meta), false);
  });

  it("quotes UTF-8 metric names", () => {
    assert.equal(selectorFor("node_load1"), "node_load1");
    assert.equal(selectorFor("http.server.duration"), '{"http.server.duration"}');
  });

  it("leaves virtual interfaces out of network answers, anchored", async () => {
    const seen: string[] = [];
    const get: PromGet = async (path, params) => {
      if (path === "/api/v1/label/__name__/values") return ["node_network_receive_bytes_total"];
      if (path === "/api/v1/metadata") return {};
      seen.push(params?.query ?? "");
      return { resultType: "vector", result: [] };
    };
    await findMetrics(get, "network", undefined, NOW);
    const recipe = seen.find((query) => query.startsWith("sum by (instance, device) (rate(node_network_receive"))!;
    assert.match(recipe, /device!~"lo\.\*\|veth\.\*/);
    for (const name of ["utun.*", "awdl.*", "llw.*", "anpi.*", "bridge.*", "gif.*", "stf.*", "ap.*"]) assert.ok(recipe.includes(`|${name}`), name);
  });

  it("fits every concept at once under the cap, answers trimmed last", async () => {
    // Every recipe answers, each with many long-labelled series.
    const many = (prefix: string) =>
      ok({ resultType: "vector", result: Array.from({ length: 12 }, (_, index) => ({ metric: { instance: `a-rather-long-host-name-${index}.home.lan:9100`, device: `${prefix}${index}`, mountpoint: `/srv/storage/volume-${index}`, chip: `chip-${index}`, type: `zone-${index}`, power_supply: `BAT${index}` }, value: [T, String(index)] })) });
    const get: PromGet = async (path, params) => {
      if (path === "/api/v1/label/__name__/values") return NAMES;
      if (path === "/api/v1/metadata") return META;
      return (many(String(params?.query).slice(0, 4)) as { data: unknown }).data;
    };
    const result = await findMetrics(get, "battery temperature disk cpu memory network uptime", undefined, NOW, { dataSource: "Prometheus" });
    assert.ok(JSON.stringify(result, null, 2).length <= METRICS_BUDGET, String(JSON.stringify(result, null, 2).length));
    assert.equal(result.dataSource, "Prometheus");
    assert.ok((result.answers as unknown[]).length >= 1);
  });
});
