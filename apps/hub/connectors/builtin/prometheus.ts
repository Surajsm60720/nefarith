import { z } from "zod";
import type { AdapterContext, ConnectorAdapter } from "../types.ts";
import { ago, basicAuth, baseUrl, bodyReason, clip, duration, requestJson, type FetchLike } from "./http.ts";

/**
 * Prometheus (id `prometheus`): is the homelab OK. Firing alerts, targets that are down, and per
 * machine CPU, memory, disk and uptime from node_exporter metrics, plus any PromQL query. Reads
 * only the HTTP API (https://prometheus.io/docs/prometheus/latest/querying/api/): `/api/v1/query`,
 * `/api/v1/query_range`, `/api/v1/alerts`, `/api/v1/targets`, `/api/v1/status/buildinfo`.
 *
 * The query helpers take a `PromGet`, so Grafana runs the same queries through its data source
 * proxy.
 */

/** GET a Prometheus API path; resolves to the response's `data` (the API's `{status, data}` envelope unwrapped). */
export type PromGet = (path: string, params?: Record<string, string>) => Promise<unknown>;

export const RANGES = { "15m": 900, "1h": 3600, "3h": 10_800, "6h": 21_600, "12h": 43_200, "24h": 86_400, "7d": 604_800 } as const;
export type RangeId = keyof typeof RANGES;
/** About this many points per series in a range. */
export const RANGE_POINTS = 30;
/** At most this many series come back from `query`. */
export const MAX_SERIES = 20;
/** Asked of Prometheus (its `limit` parameter, ignored by versions without it) so a huge answer isn't sent at all. */
const SERVER_SERIES_LIMIT = 500;

export const queryInput = z
  .object({
    promql: z.string().trim().min(1).max(2000),
    range: z.enum(Object.keys(RANGES) as [RangeId, ...RangeId[]]).optional(),
  })
  .strict();

/** 4 significant digits; NaN and infinities as Prometheus writes them. */
export function num(raw: unknown): number | string | null {
  if (raw === null || raw === undefined) return null;
  const value = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(value)) return typeof raw === "string" ? raw : String(value);
  if (value === 0) return 0;
  return Number(value.toPrecision(4));
}

/** Labels without `__name__`, values clipped, at most 8. */
function labelsOf(metric: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!metric || typeof metric !== "object") return out;
  for (const [key, value] of Object.entries(metric as Record<string, unknown>)) {
    if (key === "__name__" || typeof value !== "string") continue;
    if (Object.keys(out).length >= 8) break;
    out[clip(key, 40)] = clip(value, 80);
  }
  return out;
}

type Sample = { metric?: Record<string, string>; value?: [number, string]; values?: [number, string][] };

/** The `data` of a query answer: `{resultType, result}`. */
function resultOf(data: unknown): { resultType: string; result: unknown } {
  const record = (data ?? {}) as { resultType?: unknown; result?: unknown };
  return { resultType: String(record.resultType ?? ""), result: record.result };
}

/** One series from an instant vector, by instance: `{instance: value}`. Non-finite values are left out. */
function byInstance(data: unknown): Map<string, { value: number; metric: Record<string, string> }> {
  const out = new Map<string, { value: number; metric: Record<string, string> }>();
  const { result } = resultOf(data);
  if (!Array.isArray(result)) return out;
  for (const sample of result as Sample[]) {
    const instance = sample.metric?.instance;
    const value = Number(sample.value?.[1]);
    if (!instance || !Number.isFinite(value)) continue;
    out.set(instance, { value, metric: sample.metric ?? {} });
  }
  return out;
}

/** Any PromQL: an instant query, or a range reduced to about 30 points per series; at most 20 series. */
export async function runQuery(get: PromGet, promql: string, range: RangeId | undefined, now: number) {
  if (!range) {
    const data = await get("/api/v1/query", { query: promql, limit: String(SERVER_SERIES_LIMIT) });
    const { resultType, result } = resultOf(data);
    if (resultType === "scalar" || resultType === "string") {
      const pair = result as [number, string];
      return { promql, resultType, value: resultType === "scalar" ? num(pair?.[1]) : clip(pair?.[1], 200) };
    }
    const all = Array.isArray(result) ? (result as Sample[]) : [];
    return {
      promql,
      resultType,
      totalSeries: all.length >= SERVER_SERIES_LIMIT ? `${SERVER_SERIES_LIMIT}+` : all.length,
      ...(all.length > MAX_SERIES ? { note: `Only the first ${MAX_SERIES} series are shown.` } : {}),
      series: all.slice(0, MAX_SERIES).map((sample) => ({
        ...(sample.metric?.__name__ ? { metric: clip(sample.metric.__name__, 80) } : {}),
        labels: labelsOf(sample.metric),
        value: num(sample.value?.[1]),
      })),
    };
  }
  const seconds = RANGES[range];
  const end = Math.floor(now / 1000);
  const start = end - seconds;
  const step = Math.max(1, Math.round(seconds / RANGE_POINTS));
  const data = await get("/api/v1/query_range", {
    query: promql,
    start: String(start),
    end: String(end),
    step: String(step),
    limit: String(SERVER_SERIES_LIMIT),
  });
  const { result } = resultOf(data);
  const all = Array.isArray(result) ? (result as Sample[]) : [];
  return {
    promql,
    resultType: "matrix",
    range,
    from: new Date(start * 1000).toISOString(),
    stepSeconds: step,
    totalSeries: all.length >= SERVER_SERIES_LIMIT ? `${SERVER_SERIES_LIMIT}+` : all.length,
    ...(all.length > MAX_SERIES ? { note: `Only the first ${MAX_SERIES} series are shown.` } : {}),
    series: all.slice(0, MAX_SERIES).map((sample) => {
      const points = (sample.values ?? []).slice(-(RANGE_POINTS + 1));
      const numbers = points.map(([, value]) => Number(value)).filter(Number.isFinite);
      return {
        ...(sample.metric?.__name__ ? { metric: clip(sample.metric.__name__, 80) } : {}),
        labels: labelsOf(sample.metric),
        ...(numbers.length
          ? { min: num(Math.min(...numbers)), max: num(Math.max(...numbers)), last: num(numbers.at(-1)) }
          : {}),
        values: points.map(([, value]) => num(value)),
      };
    }),
  };
}

/** Linux node_exporter reports MemAvailable; the macOS one reports app memory, wired and compressed instead. */
export const NODE_QUERIES = {
  uptime: "node_time_seconds - node_boot_time_seconds",
  cpu: '100 * (1 - avg by (instance) (rate(node_cpu_seconds_total{mode="idle"}[5m])))',
  memory:
    "100 * (1 - node_memory_MemAvailable_bytes / node_memory_MemTotal_bytes)" +
    " or 100 * (node_memory_internal_bytes - node_memory_purgeable_bytes + node_memory_wired_bytes + node_memory_compressed_bytes) / node_memory_total_bytes",
  disk:
    '100 * (1 - node_filesystem_avail_bytes{fstype!~"tmpfs|ramfs|devtmpfs|overlay|squashfs|autofs|nullfs|nsfs|fuse.*"}' +
    ' / node_filesystem_size_bytes{fstype!~"tmpfs|ramfs|devtmpfs|overlay|squashfs|autofs|nullfs|nsfs|fuse.*"})',
  name: "node_uname_info",
} as const;

export const NO_NODE_METRICS =
  "No node_exporter metrics here (node_boot_time_seconds, node_cpu_seconds_total and the rest), so there's no CPU, memory, disk or uptime per machine. Running node_exporter on each machine and scraping it adds them.";

export type NodeStat = {
  instance: string;
  name?: string;
  up?: string;
  uptimeSeconds?: number;
  bootedAt?: string;
  cpuPercent?: number;
  memoryPercent?: number;
  disk?: { mount: string; usedPercent: number };
};

const pct = (value: number) => Math.round(value * 10) / 10;

/** Per machine numbers from node_exporter; `null` when none of its metrics are there. */
export async function nodeStats(get: PromGet, now: number): Promise<NodeStat[] | null> {
  const run = (promql: string) => get("/api/v1/query", { query: promql, limit: String(SERVER_SERIES_LIMIT) }).catch(() => null);
  const [uptime, cpu, memory, disk, names] = await Promise.all([
    run(NODE_QUERIES.uptime),
    run(NODE_QUERIES.cpu),
    run(NODE_QUERIES.memory),
    run(NODE_QUERIES.disk),
    run(NODE_QUERIES.name),
  ]);
  const nodes = new Map<string, NodeStat>();
  const node = (instance: string) => {
    let entry = nodes.get(instance);
    if (!entry) nodes.set(instance, (entry = { instance: clip(instance, 80) }));
    return entry;
  };
  for (const [instance, { value }] of byInstance(uptime)) {
    const entry = node(instance);
    entry.uptimeSeconds = Math.round(value);
    entry.up = duration(value);
    entry.bootedAt = new Date(now - value * 1000).toISOString();
  }
  for (const [instance, { value }] of byInstance(cpu)) node(instance).cpuPercent = pct(value);
  for (const [instance, { value }] of byInstance(memory)) node(instance).memoryPercent = pct(value);
  // The fullest filesystem per machine.
  const { result: diskResult } = resultOf(disk);
  if (Array.isArray(diskResult)) {
    for (const sample of diskResult as Sample[]) {
      const instance = sample.metric?.instance;
      const value = Number(sample.value?.[1]);
      if (!instance || !Number.isFinite(value)) continue;
      const entry = node(instance);
      if (!entry.disk || value > entry.disk.usedPercent) entry.disk = { mount: clip(sample.metric?.mountpoint ?? "?", 60), usedPercent: pct(value) };
    }
  }
  if (!nodes.size) return null;
  for (const [instance, { metric }] of byInstance(names)) {
    const entry = nodes.get(instance);
    if (entry && metric.nodename) entry.name = clip(metric.nodename, 60);
  }
  return [...nodes.values()].sort((a, b) => (a.name ?? a.instance).localeCompare(b.name ?? b.instance)).slice(0, 20);
}

export type AlertView = { name: string; state: string; severity?: string; instance?: string; summary?: string; since?: string | null; value?: number | string | null };

/** Alerts from `/api/v1/alerts`-shaped data (`{alerts: [...]}`), firing first, then pending. `skipStates` drops e.g. Grafana's "Normal". */
export function shapeAlerts(data: unknown, now: number, skipStates: readonly string[] = ["inactive"]) {
  const list = Array.isArray((data as { alerts?: unknown })?.alerts) ? ((data as { alerts: unknown[] }).alerts as Record<string, unknown>[]) : [];
  const skip = new Set(skipStates.map((state) => state.toLowerCase()));
  const kept = list.filter((alert) => !skip.has(String(alert.state ?? "").toLowerCase().split(" ")[0]!));
  const rank = (state: string) => (/^(firing|alerting)/i.test(state) ? 0 : /^pending/i.test(state) ? 1 : 2);
  kept.sort((a, b) => rank(String(a.state)) - rank(String(b.state)) || String(a.activeAt ?? "").localeCompare(String(b.activeAt ?? "")));
  const alerts: AlertView[] = kept.slice(0, MAX_SERIES).map((alert) => {
    const labels = (alert.labels ?? {}) as Record<string, string>;
    const annotations = (alert.annotations ?? {}) as Record<string, string>;
    const summary = clip(annotations.summary ?? annotations.description ?? annotations.message ?? "", 160);
    return {
      name: clip(labels.alertname ?? "unnamed", 80),
      state: clip(String(alert.state ?? ""), 30),
      ...(labels.severity ? { severity: clip(labels.severity, 20) } : {}),
      ...(labels.instance ? { instance: clip(labels.instance, 80) } : {}),
      ...(summary ? { summary } : {}),
      since: ago(typeof alert.activeAt === "string" ? alert.activeAt : null, now),
      ...(alert.value !== undefined && alert.value !== "" ? { value: num(alert.value) } : {}),
    };
  });
  const firing = kept.filter((alert) => rank(String(alert.state)) === 0).length;
  const pending = kept.filter((alert) => rank(String(alert.state)) === 1).length;
  return { firing, pending, ...(kept.length > alerts.length ? { shown: alerts.length } : {}), alerts };
}

type Target = { labels?: Record<string, string>; scrapePool?: string; health?: string; lastError?: string; lastScrape?: string };

/** Targets that are down, with their last scrape error; counts of the rest. */
export function shapeTargets(data: unknown, now: number) {
  const active = Array.isArray((data as { activeTargets?: unknown })?.activeTargets) ? ((data as { activeTargets: Target[] }).activeTargets) : [];
  const down = active.filter((target) => target.health === "down");
  return {
    total: active.length,
    up: active.filter((target) => target.health === "up").length,
    downCount: down.length,
    down: down.slice(0, MAX_SERIES).map((target) => ({
      job: clip(target.labels?.job ?? target.scrapePool ?? "", 60),
      instance: clip(target.labels?.instance ?? "", 80),
      error: clip(target.lastError ?? "", 160),
      lastTried: ago(target.lastScrape ?? null, now),
    })),
  };
}

const settledError = (result: PromiseSettledResult<unknown>) => (result.status === "rejected" ? (result.reason instanceof Error ? result.reason.message : String(result.reason)) : null);

/** One answer to "is everything OK": alerts, targets down, and per machine numbers. */
export async function health(get: PromGet, now: number) {
  const [alerts, targets, nodes] = await Promise.allSettled([get("/api/v1/alerts"), get("/api/v1/targets", { state: "active" }), nodeStats(get, now)]);
  if (alerts.status === "rejected" && targets.status === "rejected") throw alerts.reason;
  const shapedAlerts = alerts.status === "fulfilled" ? shapeAlerts(alerts.value, now) : null;
  const shapedTargets = targets.status === "fulfilled" ? shapeTargets(targets.value, now) : null;
  const nodeList = nodes.status === "fulfilled" ? nodes.value : null;
  const parts: string[] = [];
  if (shapedAlerts) parts.push(shapedAlerts.firing ? `${shapedAlerts.firing} alert${shapedAlerts.firing === 1 ? "" : "s"} firing` : "no alerts firing");
  if (shapedTargets) parts.push(shapedTargets.downCount ? `${shapedTargets.downCount} of ${shapedTargets.total} targets down` : `all ${shapedTargets.total} targets up`);
  return {
    summary: parts.join(", "),
    alerts: shapedAlerts ? { firing: shapedAlerts.firing, pending: shapedAlerts.pending, list: shapedAlerts.alerts.slice(0, 10) } : { error: settledError(alerts) },
    targets: shapedTargets ? { total: shapedTargets.total, up: shapedTargets.up, down: shapedTargets.down.slice(0, 10) } : { error: settledError(targets) },
    machines: nodeList ? nodeList.map(({ bootedAt: _bootedAt, uptimeSeconds: _seconds, ...rest }) => rest) : null,
    ...(nodeList ? {} : { machinesNote: NO_NODE_METRICS }),
  };
}

/** Uptime per machine, longest first. */
export async function uptime(get: PromGet, now: number) {
  const nodes = await nodeStats(get, now);
  if (!nodes) return { machines: [], note: NO_NODE_METRICS };
  const withUptime = nodes.filter((entry) => entry.uptimeSeconds !== undefined);
  if (!withUptime.length) return { machines: [], note: "node_exporter is there, but node_boot_time_seconds or node_time_seconds isn't, so uptime can't be worked out." };
  return {
    machines: withUptime
      .sort((a, b) => b.uptimeSeconds! - a.uptimeSeconds!)
      .map((entry) => ({ instance: entry.instance, ...(entry.name ? { name: entry.name } : {}), up: entry.up!, bootedAt: entry.bootedAt! })),
  };
}

/** What a 4xx/5xx from the Prometheus API (or a proxy in front of it) means, in a few words. */
export function promError(status: number, body: unknown): Error {
  if (status === 401 || status === 403) return new Error(`it answered ${status}: the sign-in is wrong or missing`);
  const reason = bodyReason(body);
  return new Error(`it answered ${status}${reason ? `: ${reason}` : ""}`);
}

/** Unwraps `{status: "success", data}`; an error envelope becomes its error text. */
export function unwrapProm(status: number, body: unknown): unknown {
  const record = (body ?? {}) as { status?: unknown; data?: unknown; error?: unknown };
  if (status < 200 || status >= 300 || record.status === "error") throw promError(status >= 200 && status < 300 ? 422 : status, body);
  if (record.status !== "success") throw new Error("the answer wasn't a Prometheus API answer (is the address right, with its port?)");
  return record.data;
}

export type PrometheusDeps = { fetch: FetchLike; now: () => number };
const realDeps: PrometheusDeps = { fetch: (url, init) => fetch(url, init), now: () => Date.now() };

/** The Authorization header: a bearer token (a proxy in front) wins over basic auth (Prometheus's own web config). */
export function prometheusAuth(ctx: Pick<AdapterContext, "secret">): string | undefined {
  const token = ctx.secret("token")?.trim();
  if (token) return `Bearer ${token}`;
  const username = ctx.secret("username");
  if (username) return basicAuth(username, ctx.secret("password") ?? "");
  return undefined;
}

export function prometheusGet(deps: PrometheusDeps, ctx: AdapterContext): PromGet {
  const base = baseUrl(ctx.config.url);
  const auth = prometheusAuth(ctx);
  return async (path, params) => {
    const url = new URL(base + path);
    for (const [key, value] of Object.entries(params ?? {})) url.searchParams.set(key, value);
    const { status, body } = await requestJson(deps.fetch, url.toString(), {
      method: "GET",
      headers: { Accept: "application/json", ...(auth ? { Authorization: auth } : {}) },
      signal: ctx.signal,
    });
    return unwrapProm(status, body);
  };
}

export function createPrometheusConnector(deps: PrometheusDeps = realDeps): ConnectorAdapter {
  return {
    manifest: {
      id: "prometheus",
      name: "Prometheus",
      blurb: "Is the homelab OK: firing alerts, targets that are down, and CPU, memory, disk and uptime per machine.",
      kind: "builtin",
      version: 1,
      category: "homelab",
      icon: "server.rack",
      docs: "prometheus.md",
      auth: { kind: "token" },
      actions: [
        {
          id: "health",
          tier: "read",
          description:
            "One call for \"is everything OK?\" or \"how long has it been up, is anything down?\": firing alerts, targets that are down, and per machine uptime, CPU %, memory % and fullest disk (from node_exporter; `machinesNote` says when those metrics aren't there).",
          input: z.object({}).strict(),
        },
        { id: "alerts", tier: "read", description: "Alerts firing or pending: name, severity, instance, summary, how long.", input: z.object({}).strict() },
        { id: "targets_down", tier: "read", description: "Scrape targets that are down (job, instance, last error), and how many are up.", input: z.object({}).strict() },
        { id: "uptime", tier: "read", description: "How long each machine has been up and when it booted, longest first (node_exporter).", input: z.object({}).strict() },
        {
          id: "query",
          tier: "read",
          description:
            'Any PromQL. params {"promql": "...", "range"?: "15m"|"1h"|"3h"|"6h"|"12h"|"24h"|"7d"}: without range the current value per series; with one about 30 points per series plus min, max and last. At most 20 series.',
          input: queryInput,
        },
      ],
      secrets: [
        { key: "token", label: "Bearer token", help: "Only if a reverse proxy in front of Prometheus asks for one.", optional: true },
        { key: "username", label: "Username", help: "Only if Prometheus (its web config) or a proxy uses basic auth.", optional: true },
        { key: "password", label: "Password", help: "Goes with the username.", optional: true },
      ],
      config: [{ key: "url", label: "Address", type: "url", placeholder: "http://192.168.1.20:9090", required: true }],
    },
    async check(ctx) {
      const get = prometheusGet(deps, ctx);
      const build = (await get("/api/v1/status/buildinfo")) as { version?: unknown } | null;
      const targets = shapeTargets(await get("/api/v1/targets", { state: "active" }), deps.now());
      const version = typeof build?.version === "string" ? ` ${clip(build.version, 30)}` : "";
      return { ok: true, detail: `Prometheus${version}: ${targets.up} of ${targets.total} targets up.` };
    },
    async invoke(action, params, ctx) {
      const get = prometheusGet(deps, ctx);
      const now = deps.now();
      switch (action) {
        case "health":
          return health(get, now);
        case "alerts":
          return shapeAlerts(await get("/api/v1/alerts"), now);
        case "targets_down":
          return shapeTargets(await get("/api/v1/targets", { state: "active" }), now);
        case "uptime":
          return uptime(get, now);
        case "query": {
          const { promql, range } = queryInput.parse(params ?? {});
          return runQuery(get, promql, range, now);
        }
        default:
          throw new Error(`no action "${action}"`);
      }
    },
  };
}

export const prometheusConnector = createPrometheusConnector();
