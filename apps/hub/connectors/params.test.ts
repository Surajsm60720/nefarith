import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "vitest";
import { z } from "zod";
import { createPrometheusConnector } from "./builtin/prometheus.ts";
import { createConnectors } from "./gateway.ts";
import { correctedParams, paramsHint, paramsShape, withAliases } from "./params.ts";
import { createConnectorSecrets } from "./secrets.ts";
import { createConnectorStore } from "./store.ts";
import type { ConnectorAdapter } from "./types.ts";

const promql = withAliases(z.object({ promql: z.string().min(1), range: z.enum(["1h", "6h"]).optional() }).strict(), { query: "promql", expr: "promql" });

describe("action params: aliases and the hint after a miss", () => {
  it("moves an alias onto the real key, only when the real key isn't sent too", () => {
    assert.deepEqual(promql.parse({ query: "up" }), { promql: "up" });
    assert.deepEqual(promql.parse({ expr: "up", range: "1h" }), { promql: "up", range: "1h" });
    assert.equal(promql.safeParse({ promql: "up", query: "x" }).success, false);
    assert.equal(promql.safeParse(undefined).success, false);
  });

  it("describes what an action takes", () => {
    assert.equal(paramsShape(promql), '{"promql": string, "range"?: "1h"|"6h"}');
    assert.equal(paramsShape(z.object({ hours: z.number().int().min(1).max(168).optional() }).strict()), '{"hours"?: 1–168}');
    assert.equal(paramsShape(z.object({}).strict()), "no params");
  });

  it("corrects one stray key onto the one missing key, when that fits", () => {
    assert.deepEqual(correctedParams(promql, { metric: "node_power_supply_capacity" }), { promql: "node_power_supply_capacity" });
    assert.deepEqual(correctedParams(promql, { metric: "up", range: "1h" }), { promql: "up", range: "1h" });
    assert.equal(correctedParams(promql, { metric: 5 }), null);
    assert.equal(correctedParams(promql, { a: "x", b: "y" }), null);
    assert.equal(paramsHint(promql, { metric: "up" }), 'It takes {"promql": string, "range"?: "1h"|"6h"}; send {"promql":"up"} instead.');
    assert.equal(paramsHint(promql, {}), 'It takes {"promql": string, "range"?: "1h"|"6h"}.');
    // A draft or a change gets the shape only, never a guessed correction.
    assert.equal(paramsHint(promql, { metric: "up" }, false), 'It takes {"promql": string, "range"?: "1h"|"6h"}.');
  });

  it("puts the hint in the gateway's refusal so she can retry in the same turn", async () => {
    const fetch = async () => new Response("{}", { status: 404 });
    const adapter: ConnectorAdapter = createPrometheusConnector({ fetch, now: () => 0 });
    const connectors = createConnectors({
      store: createConnectorStore(new DatabaseSync(":memory:")),
      secrets: createConnectorSecrets({}),
      adapters: [adapter],
      env: {},
      master: () => ({ enabled: true, source: "default" }),
    });
    connectors.patch("prometheus", { enabled: true, config: { url: "http://192.168.1.20:9090" } }, { native: true });
    const stray = await connectors.invoke({ connector: "prometheus", action: "query", params: { metric_name: "node_power_supply_capacity" } });
    assert.equal(stray.ok, false);
    assert.match(stray.content, /^That didn't fit Prometheus's query: /);
    assert.match(stray.content, /It takes \{"promql": string, "range"\?: "15m"\|"1h"\|"3h"\|"6h"\|"12h"\|"24h"\|"7d"\}; send \{"promql":"node_power_supply_capacity"\} instead\.$/);
    const empty = await connectors.invoke({ connector: "prometheus", action: "metrics", params: {} });
    assert.match(empty.content, /It takes \{"query": string, "range"\?: /);
    // What used to fail (6 Dec) now runs: "query" is taken as promql.
    const aliased = await connectors.invoke({ connector: "prometheus", action: "query", params: { query: "node_power_supply_capacity" } });
    assert.doesNotMatch(aliased.content, /didn't fit/);
  });
});
