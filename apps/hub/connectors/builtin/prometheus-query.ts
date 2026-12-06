import { z } from "zod";
import { withAliases } from "../params.ts";
import { clip } from "./http.ts";

/**
 * The Prometheus query API as Prometheus and Grafana's data source proxy both serve it: a `PromGet`,
 * PromQL runs (instant, or a range reduced to about 30 points), and the node_exporter queries.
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
export const SERVER_SERIES_LIMIT = 500;

/** `promql`; she often writes `query` or `expr` (Grafana's name for it), so those are taken too. */
export const queryInput = withAliases(
  z
    .object({
      promql: z.string().trim().min(1).max(2000),
      range: z.enum(Object.keys(RANGES) as [RangeId, ...RangeId[]]).optional(),
    })
    .strict(),
  { query: "promql", expr: "promql", expression: "promql", q: "promql", window: "range", period: "range", last: "range", duration: "range" },
);

/** 4 significant digits; NaN and infinities as Prometheus writes them. */
export function num(raw: unknown): number | string | null {
  if (raw === null || raw === undefined) return null;
  const value = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(value)) return typeof raw === "string" ? raw : String(value);
  if (value === 0) return 0;
  return Number(value.toPrecision(4));
}

/** Labels without `__name__`, values clipped, at most 8. */
export function labelsOf(metric: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!metric || typeof metric !== "object") return out;
  for (const [key, value] of Object.entries(metric as Record<string, unknown>)) {
    if (key === "__name__" || typeof value !== "string") continue;
    if (Object.keys(out).length >= 8) break;
    out[clip(key, 40)] = clip(value, 80);
  }
  return out;
}

export type Sample = { metric?: Record<string, string>; value?: [number, string]; values?: [number, string][] };

/** The `data` of a query answer: `{resultType, result}`. */
export function resultOf(data: unknown): { resultType: string; result: unknown } {
  const record = (data ?? {}) as { resultType?: unknown; result?: unknown };
  return { resultType: String(record.resultType ?? ""), result: record.result };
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

/**
 * Linux's power_supply status in plain words. "Not charging" is the confusing one: the charger is
 * plugged in but the battery is held where it is (a charge limit, or already full enough).
 */
export function batteryStateWords(status: string): string {
  switch (status.trim().toLowerCase()) {
    case "charging": return "Charging";
    case "discharging": return "Discharging (running on battery)";
    case "full": return "Full (plugged in)";
    case "not charging": return "Not charging (plugged in, held at its charge limit)";
    case "unknown": return "Unknown";
    default: return status;
  }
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
  /** Laptops and UPS-less mini PCs: charge per battery, and its state (Charging, Discharging…) where node_exporter has it. */
  battery: "node_power_supply_capacity",
  batteryState: 'node_power_supply_info{status!=""}',
  /** The hottest hardware sensor, else the hottest thermal zone. */
  temperature: "max by (instance) (node_hwmon_temp_celsius) or max by (instance) (node_thermal_zone_temp)",
} as const;

