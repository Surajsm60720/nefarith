import { z } from "zod";
import { withAliases } from "../params.ts";
import { clip } from "./http.ts";
import { NODE_QUERIES, RANGES, batteryStateWords, RANGE_POINTS, num, type PromGet, type RangeId } from "./prometheus-query.ts";

/**
 * `metrics`: any number on the homelab in plain words ("battery", "CPU temperature", "how full is
 * the disk", "network traffic"), without knowing metric names. Words are widened with synonyms
 * (battery → power_supply, temperature → temp/celsius/hwmon/thermal, disk → filesystem, …) and
 * matched against every metric name (`/api/v1/label/__name__/values`) and its help text
 * (`/api/v1/metadata`). The best few come back with their current values per series, and for the
 * common questions a worked-out answer comes first (disk used %, CPU busy %, network bytes/s, the
 * hottest sensor per chip, battery % with its charging state), so one call usually answers.
 *
 * Both Prometheus and Grafana (through its data source proxy) run it: it only needs a `PromGet`.
 */

const rangeIds = Object.keys(RANGES) as [RangeId, ...RangeId[]];

export const metricsInput = withAliases(
  z
    .object({
      query: z.string().trim().min(1).max(100),
      range: z.enum(rangeIds).optional(),
    })
    .strict(),
  { q: "query", search: "query", about: "query", words: "query", text: "query", name: "query", metric: "query", promql: "query", window: "range", period: "range", last: "range", duration: "range" },
);

/** Results are pretty-printed into a 4000 character cap at the gateway: stay under this. */
export const METRICS_BUDGET = 3400;
/** Metrics shown with values, at most. */
const MAX_METRICS = 4;
/** Series per metric (or per worked-out answer), at most; the largest values first. */
const MAX_SERIES_EACH = 6;
/** Shared labels shown per metric or answer, at most. */
const MAX_COMMON_LABELS = 6;
/** Names that also matched, listed without values. */
const MAX_ALSO = 6;

/** Words she'll use → name parts metrics use. The word itself always counts too. */
const SYNONYMS: [RegExp, string[]][] = [
  [/^(battery|batteries|batt|bat)$/, ["power_supply", "capacity", "battery"]],
  [/^(charge|charged|charging|charger|plugged|unplugged|mains|ac)$/, ["power_supply", "capacity", "online"]],
  [/^(power|watts?|wattage|energy|consumption)$/, ["power", "watt", "energy", "rapl"]],
  [/^(temperature|temperatures|temp|temps|hot|heat|thermal|warm|cool|cooling|celsius|degrees)$/, ["temp", "celsius", "thermal", "hwmon"]],
  [/^(fan|fans|rpm)$/, ["fan", "rpm"]],
  [/^(cpu|cpus|processor|cores?)$/, ["cpu"]],
  [/^(load|busy|usage|utilisation|utilization)$/, ["load", "cpu"]],
  [/^(memory|ram|mem)$/, ["memory", "mem"]],
  [/^swap$/, ["swap", "memory_swap"]],
  [/^(disk|disks|storage|space|full|free|drive|drives|filesystem|filesystems|ssd|hdd|nvme|volume|mount)$/, ["filesystem", "avail", "size", "disk"]],
  [/^(io|iops|reads?|writes?|written)$/, ["disk_read", "disk_written", "disk_io", "io"]],
  [/^(network|net|traffic|bandwidth|internet|download|downloads|upload|uploads|wifi|ethernet|throughput|interface)$/, ["network", "receive", "transmit", "bytes"]],
  [/^(uptime|boot|booted|reboot|rebooted|restarted)$/, ["boot_time", "time_seconds"]],
  [/^(container|containers|docker)$/, ["container"]],
  [/^(voltage|volts|volt)$/, ["volts", "voltage"]],
  [/^(clock|frequency|mhz|ghz|speed)$/, ["frequency", "hertz"]],
];

const STOPWORDS = new Set(
  "a an and are at be can current currently do does for from give get going have how i in is it its last left level many me much my now of on or our please right server servers show tell the there this to up what whats which with you your percentage percent homelab lab machine machines box host value values hour hours day days minute minutes past over week weeks today since".split(" "),
);

/** Metrics about Prometheus, Go runtimes and exporters themselves: ranked down unless named. */
const SELF_METRICS = /^(go_|process_|promhttp_|prometheus_|scrape_|net_conntrack_|grafana_|prometheus$|up$)/;

export type Concept = "battery" | "temperature" | "disk" | "cpu" | "memory" | "network" | "uptime";

const CONCEPT_WORDS: [Concept, RegExp][] = [
  ["battery", /^(battery|batteries|batt|bat|charge|charged|charging|charger|plugged|unplugged)$/],
  ["temperature", /^(temperature|temperatures|temp|temps|hot|heat|thermal|warm|celsius|degrees)$/],
  ["disk", /^(disk|disks|storage|space|full|drive|drives|filesystem|filesystems|ssd|hdd|volume|mount)$/],
  ["cpu", /^(cpu|cpus|processor|busy|utilisation|utilization)$/],
  ["memory", /^(memory|ram|mem)$/],
  ["network", /^(network|net|traffic|bandwidth|internet|download|downloads|upload|uploads|wifi|ethernet|throughput)$/],
  ["uptime", /^(uptime|booted|reboot|rebooted|restarted)$/],
];

/** PromQL regexes are anchored: each pattern names the whole device. Linux bridges and veths, Docker, CNIs, and macOS's utun/awdl/llw/anpi/bridge/gif/stf/ap. */
const VIRTUAL_NICS =
  'device!~"lo.*|veth.*|docker.*|br-.*|virbr.*|cni.*|flannel.*|cali.*|vnet.*|tun.*|utun.*|awdl.*|llw.*|anpi.*|bridge.*|gif.*|stf.*|ap.*"';

/** Worked-out answers: for each, the first PromQL that returns data is used. */
const RECIPES: Record<Concept, { what: string; unit?: string; promql: string[] }[]> = {
  battery: [
    {
      what: "Battery charge, with its state when node_exporter reports one",
      unit: "%",
      promql: [
        'node_power_supply_capacity * on (instance, power_supply) group_left (status) node_power_supply_info{status!=""}',
        "node_power_supply_capacity",
      ],
    },
    { what: "Charger plugged in (1 yes, 0 no)", promql: ['node_power_supply_online{power_supply=~"AC.*|ADP.*|ACAD.*"}', "node_power_supply_online"] },
  ],
  temperature: [
    { what: "Hottest sensor per chip (coretemp, k10temp or zenpower is the CPU)", unit: "°C", promql: ["max by (instance, chip) (node_hwmon_temp_celsius)"] },
    { what: "Thermal zones (x86_pkg_temp is the CPU package)", unit: "°C", promql: ["max by (instance, type) (node_thermal_zone_temp)"] },
  ],
  disk: [{ what: "Disk used per mount", unit: "%", promql: [NODE_QUERIES.disk] }],
  cpu: [{ what: "CPU busy, averaged over 5 minutes", unit: "%", promql: [NODE_QUERIES.cpu] }],
  memory: [{ what: "Memory used", unit: "%", promql: [NODE_QUERIES.memory] }],
  network: [
    { what: "Received, averaged over 5 minutes", unit: "bytes/s", promql: [`sum by (instance, device) (rate(node_network_receive_bytes_total{${VIRTUAL_NICS}}[5m]))`] },
    { what: "Sent, averaged over 5 minutes", unit: "bytes/s", promql: [`sum by (instance, device) (rate(node_network_transmit_bytes_total{${VIRTUAL_NICS}}[5m]))`] },
  ],
  uptime: [{ what: "Up for", unit: "seconds", promql: [NODE_QUERIES.uptime] }],
};

/** "last hour", "past 24 hours", "this week", "today": the range they mean, when no range was sent. */
export function rangeFromWords(text: string): RangeId | undefined {
  const lower = text.toLowerCase();
  if (/\b(last|past)\s+(15|fifteen)\s*(m|mins?|minutes)\b/.test(lower)) return "15m";
  if (/\b(last|past)\s+(3|three)\s*(h|hrs?|hours)\b/.test(lower)) return "3h";
  if (/\b(last|past)\s+(6|six)\s*(h|hrs?|hours)\b/.test(lower)) return "6h";
  if (/\b(last|past)\s+(12|twelve)\s*(h|hrs?|hours)\b/.test(lower)) return "12h";
  if (/\b(last|past)\s+(24\s*(h|hrs?|hours)|day)\b|\btoday\b/.test(lower)) return "24h";
  if (/\b(last|past|this)\s+(7\s*days?|week)\b/.test(lower)) return "7d";
  if (/\b(last|past)\s+(1\s*h|hour|60\s*min(ute)?s)\b/.test(lower)) return "1h";
  return undefined;
}

/** Plain words → the words that count, each with the name parts it stands for. */
export function expandWords(text: string): { word: string; terms: string[] }[] {
  const words = text
    .toLowerCase()
    .split(/[^a-z0-9_]+/)
    .filter((word) => word.length >= 2 && !STOPWORDS.has(word));
  const seen = new Set<string>();
  const out: { word: string; terms: string[] }[] = [];
  for (const word of words) {
    if (seen.has(word)) continue;
    seen.add(word);
    const terms = new Set<string>([word.replace(/s$/, "").length >= 3 ? word.replace(/s$/, "") : word]);
    for (const [pattern, synonyms] of SYNONYMS) if (pattern.test(word)) for (const term of synonyms) terms.add(term);
    out.push({ word, terms: [...terms] });
  }
  return out.slice(0, 8);
}

export function conceptsOf(text: string): Concept[] {
  const words = text.toLowerCase().split(/[^a-z0-9_]+/);
  return CONCEPT_WORDS.filter(([, pattern]) => words.some((word) => pattern.test(word))).map(([concept]) => concept);
}

export type MetricInfo = { type?: string; help?: string; unit?: string };

/** How well a metric name (and its help) matches the words: 0 is no match. An exact name wins outright. */
export function scoreMetric(name: string, info: MetricInfo | undefined, words: { word: string; terms: string[] }[]): number {
  const lower = name.toLowerCase();
  const parts = `_${lower}_`;
  const help = (info?.help ?? "").toLowerCase();
  let score = 0;
  let matched = false;
  for (const { word, terms } of words) {
    if (lower === word) return 1000;
    let wordScore = 0;
    for (const term of terms) {
      if (parts.includes(`_${term}_`)) wordScore += term.includes("_") ? 5 : 3;
      else if (lower.includes(term)) wordScore += 2;
      else if (term.length >= 4 && help.includes(term.replace(/_/g, " "))) wordScore += 1;
    }
    if (wordScore) matched = true;
    score += wordScore;
  }
  if (!matched) return 0;
  if (/_(bucket|sum|count|created)$/.test(lower)) score -= 2;
  if (SELF_METRICS.test(lower) && !words.some(({ word }) => lower.startsWith(word))) score -= 3;
  if (lower.startsWith("node_")) score += 0.5;
  return score;
}

type Sample = { metric?: Record<string, string>; value?: [number, string]; values?: [number, string][] };

/** The labels that differ between series, as one short key per series; the ones they share apart. */
function splitLabels(samples: Sample[]): { common: Record<string, string>; keys: string[] } {
  const all = samples.map((sample) => {
    const labels: Record<string, string> = {};
    for (const [key, value] of Object.entries(sample.metric ?? {})) if (key !== "__name__" && key !== "job") labels[key] = value;
    return labels;
  });
  const common: Record<string, string> = {};
  const first = all[0] ?? {};
  for (const [key, value] of Object.entries(first)) {
    if (Object.keys(common).length >= MAX_COMMON_LABELS) break;
    if (all.every((labels) => labels[key] === value)) common[clip(key, 40)] = clip(value, 60);
  }
  const keys = all.map((labels) => {
    const varying = Object.entries(labels).filter(([key]) => !(key in common)).slice(0, 4);
    return varying.length ? clip(varying.map(([key, value]) => `${key}=${value}`).join(" "), 90) : "value";
  });
  return { common, keys };
}

/** Values per series: `{"chip=coretemp sensor=temp1": 36}`, or with a range `"last 36, min 34, max 41"`. Largest first, capped. */
export function shapeSeries(data: unknown, range: RangeId | undefined, cap = MAX_SERIES_EACH) {
  const result = (data as { result?: unknown } | null)?.result;
  const samples = Array.isArray(result) ? (result as Sample[]) : [];
  const rows = samples
    .map((sample) => {
      if (!range) {
        const value = Number(sample.value?.[1]);
        return { sample, sort: Number.isFinite(value) ? value : -Infinity, shown: num(sample.value?.[1]) as number | string | null };
      }
      const numbers = (sample.values ?? []).map(([, value]) => Number(value)).filter(Number.isFinite);
      if (!numbers.length) return { sample, sort: -Infinity, shown: null };
      const last = numbers.at(-1)!;
      return { sample, sort: last, shown: `last ${num(last)}, min ${num(Math.min(...numbers))}, max ${num(Math.max(...numbers))}` };
    })
    .filter((row) => row.shown !== null)
    .sort((a, b) => b.sort - a.sort);
  const shown = rows.slice(0, cap);
  const { common, keys } = splitLabels(shown.map((row) => row.sample));
  const values: Record<string, number | string | null> = {};
  shown.forEach((row, index) => {
    let key = keys[index]!;
    while (key in values) key = `${key} #${index}`;
    values[key] = row.shown;
  });
  return { total: rows.length, common, values };
}

/** One PromQL run as an instant query, or over a range at about 30 points. */
export function runFor(get: PromGet, promql: string, range: RangeId | undefined, now: number): Promise<unknown> {
  if (!range) return get("/api/v1/query", { query: promql, limit: "200" });
  const seconds = RANGES[range];
  const end = Math.floor(now / 1000);
  return get("/api/v1/query_range", {
    query: promql,
    start: String(end - seconds),
    end: String(end),
    step: String(Math.max(1, Math.round(seconds / RANGE_POINTS))),
    limit: "200",
  });
}

/** A histogram's or summary's parts (`_bucket`, `_sum`, `_count`) and a counter's `_total` carry their family's metadata. */
export const familyOf = (name: string) => name.replace(/_(bucket|sum|count|total)$/, "");
export function metaFor(meta: Map<string, MetricInfo>, name: string): MetricInfo | undefined {
  return meta.get(name) ?? meta.get(familyOf(name));
}

/** Shown as a per-second rate: a counter, or a `_total`/`_count`/`_sum` its own metadata doesn't call a gauge. */
export function isCounter(name: string, meta: Map<string, MetricInfo>): boolean {
  const own = meta.get(name)?.type;
  if (own === "gauge") return false;
  if (own === "counter") return true;
  if (/_(total|count|sum)$/.test(name)) return true;
  return meta.get(familyOf(name))?.type === "counter";
}

/** A selector for any metric name: classic ones bare, UTF-8 ones quoted (`{"my.metric"}`, Prometheus 3). */
export function selectorFor(name: string): string {
  return /^[a-zA-Z_:][a-zA-Z0-9_:]*$/.test(name) ? name : `{${JSON.stringify(name)}}`;
}

/** The shared labels, then one `value` for a single series or `values` by series (and how many there were in all). */
function valuesView(shaped: ReturnType<typeof shapeSeries>) {
  const keys = Object.keys(shaped.values);
  return {
    ...(Object.keys(shaped.common).length ? { labels: shaped.common } : {}),
    ...(keys.length === 1 && keys[0] === "value" ? { value: shaped.values.value ?? null } : { values: shaped.values }),
    ...(shaped.total > keys.length ? { series: shaped.total } : {}),
  };
}

type MetricView = {
  name: string;
  help?: string;
  unit?: string;
  type?: string;
  promql: string;
  labels?: Record<string, string>;
  value?: number | string | null;
  values?: Record<string, number | string | null>;
  series?: number;
  error?: string;
};

type AnswerView = { what: string; unit?: string; promql: string; labels?: Record<string, string>; value?: number | string | null; values?: Record<string, number | string | null>; series?: number };

const size = (value: unknown) => JSON.stringify(value, null, 2).length;
const reason = (error: unknown) => clip(error instanceof Error ? error.message : String(error), 120);

/** The metadata answer (`{name: [{type, help, unit}]}`) as one entry per name. */
function metadataOf(data: unknown): Map<string, MetricInfo> {
  const out = new Map<string, MetricInfo>();
  if (!data || typeof data !== "object") return out;
  for (const [name, list] of Object.entries(data as Record<string, unknown>)) {
    const first = Array.isArray(list) ? (list[0] as Record<string, unknown> | undefined) : undefined;
    if (first) out.set(name, { type: typeof first.type === "string" ? first.type : undefined, help: typeof first.help === "string" ? first.help : undefined, unit: typeof first.unit === "string" ? first.unit : undefined });
  }
  return out;
}

/** Metric names by prefix (`node_`, `go_`), most first: what's there when nothing matched. */
function prefixes(names: string[]): Record<string, number> {
  const counts = new Map<string, number>();
  for (const name of names) {
    const prefix = name.includes("_") ? `${name.split("_")[0]}_` : name;
    counts.set(prefix, (counts.get(prefix) ?? 0) + 1);
  }
  return Object.fromEntries([...counts].sort((a, b) => b[1] - a[1]).slice(0, 10));
}

/** Plain words → worked-out answers and the best matching metrics with their values. */
export async function findMetrics(get: PromGet, query: string, sentRange: RangeId | undefined, now: number, head: Record<string, unknown> = {}) {
  const range = sentRange ?? rangeFromWords(query);
  const words = expandWords(query);
  const concepts = conceptsOf(query);
  const [namesData, metaData] = await Promise.all([get("/api/v1/label/__name__/values"), get("/api/v1/metadata", { limit_per_metric: "1" }).catch(() => null)]);
  const names = Array.isArray(namesData) ? namesData.filter((name): name is string => typeof name === "string") : [];
  const meta = metadataOf(metaData);

  const ranked = names
    .map((name) => ({ name, score: scoreMetric(name, metaFor(meta, name), words) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.name.length - b.name.length || a.name.localeCompare(b.name));
  // Histograms and summaries have no single value: their parts (_bucket, _sum, _count) are names of their own.
  const withValues = ranked
    .filter(({ name }) => !name.endsWith("_bucket") && !["histogram", "summary", "gaugehistogram"].includes(meta.get(name)?.type ?? ""))
    .slice(0, MAX_METRICS);

  const recipes = concepts.flatMap((concept) => RECIPES[concept]);
  const [answers, metrics] = await Promise.all([
    Promise.all(
      recipes.map(async (recipe): Promise<AnswerView | null> => {
        for (const promql of recipe.promql) {
          const data = await runFor(get, promql, range, now).catch(() => null);
          const shaped = shapeSeries(data, range);
          if (shaped.total) {
            if (shaped.common.status) shaped.common.status = batteryStateWords(shaped.common.status);
            return {
              what: recipe.what,
              ...(recipe.unit ? { unit: recipe.unit } : {}),
              promql,
              ...valuesView(shaped),
            };
          }
        }
        return null;
      }),
    ),
    Promise.all(
      withValues.map(async ({ name }): Promise<MetricView> => {
        const info = metaFor(meta, name);
        const counter = isCounter(name, meta);
        const promql = counter ? `rate(${selectorFor(name)}[5m])` : selectorFor(name);
        const head = {
          name: clip(name, 100),
          ...(info?.help ? { help: clip(info.help, 110) } : {}),
          ...(info?.unit ? { unit: clip(info.unit, 20) } : {}),
          ...(counter ? { type: "counter, shown per second" } : {}),
          promql,
        };
        try {
          const shaped = shapeSeries(await runFor(get, promql, range, now), range);
          return { ...head, ...valuesView(shaped) };
        } catch (error) {
          return { ...head, error: reason(error) };
        }
      }),
    ),
  ]);

  const found = answers.filter((answer): answer is AnswerView => answer !== null);
  const shownNames = new Set(metrics.map((metric) => metric.name));
  const also = ranked
    .filter(({ name }) => !shownNames.has(name))
    .slice(0, MAX_ALSO)
    .map(({ name }) => clip(name, 80));
  const result: Record<string, unknown> = {
    ...head,
    query: clip(query, 100),
    ...(range ? { range } : {}),
    ...(found.length ? { answers: found } : {}),
    metrics,
    ...(also.length ? { alsoMatched: also } : {}),
  };
  if (!ranked.length && !found.length) {
    result.note = `No metric name matched those words. There are ${names.length} metrics; by prefix: ${Object.entries(prefixes(names))
      .map(([prefix, count]) => `${prefix} ${count}`)
      .join(", ")}. Try other words, or a name part like "node_hwmon".`;
  } else {
    result.next = 'For one metric over time call query with {"promql": <a promql above>, "range": "1h"}.';
  }
  return fitBudget(result);
}

/** Trims the result until it fits the gateway's cap pretty-printed: fewer metrics, then fewer series. */
export function fitBudget<T extends Record<string, unknown>>(result: T, budget = METRICS_BUDGET): T {
  const out = { ...result } as Record<string, unknown>;
  const metrics = Array.isArray(out.metrics) ? [...(out.metrics as MetricView[])] : [];
  const answers = Array.isArray(out.answers) ? [...(out.answers as AnswerView[])] : [];
  const sync = () => {
    out.metrics = metrics;
    if (answers.length) out.answers = answers;
  };
  sync();
  // With worked-out answers, the raw metrics are the extra: drop them first (their names stay listed).
  while (size(out) > budget && metrics.length > (answers.length ? 0 : 1)) {
    const dropped = metrics.pop()!;
    out.alsoMatched = [dropped.name, ...((out.alsoMatched as string[] | undefined) ?? [])].slice(0, MAX_ALSO + MAX_METRICS);
    sync();
  }
  for (let cap = MAX_SERIES_EACH - 1; size(out) > budget && cap >= 1; cap -= 1) {
    for (const entry of [...answers, ...metrics]) {
      if (!entry.values) continue;
      const keys = Object.keys(entry.values);
      if (keys.length <= cap) continue;
      entry.values = Object.fromEntries(keys.slice(0, cap).map((key) => [key, entry.values![key]!]));
      entry.series = Math.max(entry.series ?? 0, keys.length);
    }
    sync();
  }
  for (const entry of metrics) if (size(out) > budget && entry.help) delete entry.help;
  // Last resorts, in order: the raw metrics, the PromQL behind each answer, then the trailing answers.
  while (size(out) > budget && metrics.length) {
    const dropped = metrics.pop()!;
    out.alsoMatched = [dropped.name, ...((out.alsoMatched as string[] | undefined) ?? [])].slice(0, MAX_ALSO + MAX_METRICS);
    sync();
  }
  for (const entry of [...answers].reverse()) if (size(out) > budget) delete (entry as Partial<AnswerView>).promql;
  while (size(out) > budget && answers.length > 1) {
    answers.pop();
    out.note = "Some answers were left out to fit: ask about one thing at a time for the rest.";
    sync();
  }
  if (size(out) > budget) delete out.alsoMatched;
  return out as T;
}
