import { z } from "zod";
import { withAliases } from "../params.ts";
import { clip } from "./http.ts";
import { expandWords, rangeFromWords, runFor, shapeSeries } from "./prometheus-metrics.ts";
import { RANGES, type PromGet, type RangeId } from "./prometheus-query.ts";

/**
 * `panels`: the graph the owner sees. Finds panels by title (and query) across the dashboards
 * (`GET /api/search?type=dash-db`, then `GET /api/dashboards/uid/:uid` for each), fills in the
 * dashboard's variables as currently saved (`$node`, `$job`, `$__rate_interval`, …), and runs each
 * Prometheus query through the data source proxy, so she reads the same number as the panel.
 * Dashboard JSON model: https://grafana.com/docs/grafana/latest/dashboards/build-dashboards/view-dashboard-json-model/
 */

const rangeIds = Object.keys(RANGES) as [RangeId, ...RangeId[]];

export const panelsInput = withAliases(
  z
    .object({
      query: z.string().trim().min(1).max(100),
      range: z.enum(rangeIds).optional(),
    })
    .strict(),
  { q: "query", search: "query", title: "query", panel: "query", name: "query", about: "query", words: "query", window: "range", period: "range", last: "range", duration: "range" },
);

/** Dashboards read per call, at most (their JSON can be large). */
export const MAX_DASHBOARDS = 20;
/** Panels whose queries are run. */
const MAX_PANELS = 3;
/** Queries run per panel. */
const MAX_TARGETS = 3;
/** Series per query. */
const MAX_SERIES_EACH = 6;
const BUDGET = 3400;

/** A dashboard variable as saved: its values, whether All is chosen, and whether Grafana regex-escapes it (multi or include-all). */
export type Variable = { values: string[]; all: boolean; regex: boolean; allValue?: string };
type Datasource = string | { type?: unknown; uid?: unknown } | null | undefined;
type Target = { expr?: unknown; refId?: unknown; hide?: unknown; datasource?: Datasource; legendFormat?: unknown };
type Panel = {
  id?: unknown;
  title?: unknown;
  type?: unknown;
  datasource?: Datasource;
  targets?: Target[];
  panels?: Panel[];
  libraryPanel?: unknown;
  fieldConfig?: { defaults?: { unit?: unknown } };
};
type Dashboard = { title?: unknown; uid?: unknown; panels?: Panel[]; rows?: { panels?: Panel[] }[]; templating?: { list?: { name?: unknown; type?: unknown; multi?: unknown; includeAll?: unknown; allValue?: unknown; current?: { value?: unknown; text?: unknown } }[] } };

/** Every panel, rows opened (collapsed rows keep theirs in `panels`; old dashboards use `rows`). */
export function allPanels(dashboard: Dashboard): Panel[] {
  const out: Panel[] = [];
  const walk = (list: Panel[] | undefined) => {
    for (const panel of list ?? []) {
      if (panel.type !== "row") out.push(panel);
      walk(panel.panels);
    }
  };
  walk(dashboard.panels);
  for (const row of dashboard.rows ?? []) walk(row.panels);
  return out;
}

/** The dashboard's variables as currently saved: `$__all` (or "All") is every value. */
export function variablesOf(dashboard: Dashboard): Map<string, Variable> {
  const out = new Map<string, Variable>();
  for (const variable of dashboard.templating?.list ?? []) {
    if (typeof variable.name !== "string") continue;
    const raw = variable.current?.value;
    const values = (Array.isArray(raw) ? raw : raw === undefined || raw === null ? [] : [raw]).map(String).filter((value) => value !== "");
    const all = values.some((value) => value === "$__all" || value === "All");
    const allValue = typeof variable.allValue === "string" && variable.allValue ? variable.allValue : undefined;
    out.set(variable.name, { values: all ? [] : values, all, regex: variable.multi === true || variable.includeAll === true, ...(allValue ? { allValue } : {}) });
  }
  return out;
}

/** Grafana's own variables: fixed intervals, and the range asked for (1h when none). */
function builtins(range: RangeId | undefined): Record<string, string> {
  const seconds = RANGES[range ?? "1h"];
  return {
    __rate_interval: "5m",
    __interval: "1m",
    __interval_ms: "60000",
    __range: range ?? "1h",
    __range_s: String(seconds),
    __range_ms: String(seconds * 1000),
  };
}

/** Regex metacharacters escaped, as Grafana does for a multi-value or include-all variable. */
export const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Safe inside a PromQL double-quoted string: backslashes and quotes escaped. */
export const promString = (value: string) => value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
const NAME = String.raw`(?:\$\{(\w+)(?::[^}]*)?\}|\$(\w+)|\[\[(\w+)(?::[^\]]*)?\]\])`;

/**
 * PromQL with the dashboard's variables filled in. In a label matcher, several values (or All)
 * become a regex match; a variable with no saved value matches anything. Elsewhere the first value
 * is used. Grafana's own `$__rate_interval` and friends get fixed stand-ins.
 */
export function fillVariables(expr: string, variables: Map<string, Variable>, range?: RangeId): string {
  const fixed = builtins(range);
  const matcher = new RegExp(String.raw`([a-zA-Z_]\w*)\s*(=~|!~|!=|=)\s*"${NAME}"`, "g");
  let out = expr.replace(matcher, (whole, label: string, op: string, a?: string, b?: string, c?: string) => {
    const name = a ?? b ?? c ?? "";
    if (name in fixed) return whole;
    const variable = variables.get(name);
    const negative = op.startsWith("!");
    // All: its custom all value when it has one; else every value, which excluded leaves nothing that has the label.
    if (variable?.all) {
      if (variable.allValue) return `${label}${negative ? "!~" : "=~"}"${promString(variable.allValue)}"`;
      return negative ? `${label}!~".+"` : `${label}=~".+"`;
    }
    // Nothing saved: the matcher is left out in effect (matches any value, or none).
    if (!variable || !variable.values.length) return `${label}=~".*"`;
    if (!variable.regex) {
      // A plain variable: its value as written, only made safe for the string.
      return `${label}${op}"${promString(variable.values[0]!)}"`;
    }
    const pattern = variable.values.map(escapeRegex).join("|");
    return `${label}${negative ? "!~" : "=~"}"${promString(pattern)}"`;
  });
  out = out.replace(new RegExp(NAME, "g"), (whole, a?: string, b?: string, c?: string) => {
    const name = a ?? b ?? c ?? "";
    if (name in fixed) return fixed[name]!;
    const variable = variables.get(name);
    if (!variable) return whole;
    if (variable.all) return variable.allValue ? promString(variable.allValue) : ".+";
    if (!variable.values.length) return whole;
    return promString(variable.regex ? variable.values.map(escapeRegex).join("|") : variable.values[0]!);
  });
  return out;
}

/** How well a panel matches the words: its title counts most, its queries a little. */
export function scorePanel(title: string, exprs: string[], words: { word: string; terms: string[] }[]): number {
  const lowerTitle = title.toLowerCase();
  const lowerExpr = exprs.join(" ").toLowerCase();
  let score = 0;
  for (const { word, terms } of words) {
    let wordScore = 0;
    if (lowerTitle.includes(word)) wordScore = 4;
    else if (terms.some((term) => lowerTitle.includes(term.replace(/_/g, " ")) || lowerTitle.includes(term))) wordScore = 2;
    if (terms.some((term) => lowerExpr.includes(term))) wordScore += 1;
    score += wordScore;
  }
  return score;
}

type Found = { dashboard: Dashboard; url: string | null; panel: Panel; score: number };

const datasourceType = (source: Datasource) => (source && typeof source === "object" && typeof source.type === "string" ? source.type : undefined);
const datasourceUid = (source: Datasource, variables: Map<string, Variable>, range: RangeId | undefined) => {
  const raw = source && typeof source === "object" ? (typeof source.uid === "string" ? source.uid : "") : "";
  if (!raw || raw.startsWith("-- ")) return undefined;
  const filled = fillVariables(raw, variables, range);
  return filled.includes("$") ? undefined : filled;
};

export type PanelDeps = {
  /** GET a Grafana API path that must succeed. */
  getJson(path: string, params?: Record<string, string>): Promise<unknown>;
  /** Prometheus through the proxy for a data source uid; undefined is the default Prometheus data source. */
  prom(uid: string | undefined): Promise<PromGet>;
  base: string;
  now: number;
};

const size = (value: unknown) => JSON.stringify(value, null, 2).length;

/** Plain words → the matching panels, each with its queries run now. */
export async function findPanels(deps: PanelDeps, query: string, sentRange: RangeId | undefined) {
  const range = sentRange ?? rangeFromWords(query);
  const words = expandWords(query);
  const hits = (await deps.getJson("/api/search", { type: "dash-db", limit: "100" })) as { uid?: unknown; url?: unknown }[] | null;
  const list = (Array.isArray(hits) ? hits : []).filter((hit) => typeof hit.uid === "string").slice(0, MAX_DASHBOARDS);
  const dashboards: { dashboard: Dashboard; url: string | null }[] = [];
  // A few at a time: some homelabs have dozens.
  for (let index = 0; index < list.length; index += 5) {
    const batch = await Promise.all(
      list.slice(index, index + 5).map(async (hit) => {
        const body = (await deps.getJson(`/api/dashboards/uid/${encodeURIComponent(String(hit.uid))}`).catch(() => null)) as { dashboard?: Dashboard; meta?: { url?: unknown } } | null;
        if (!body?.dashboard) return null;
        const path = typeof body.meta?.url === "string" ? body.meta.url : typeof hit.url === "string" ? hit.url : "";
        return { dashboard: body.dashboard, url: path.startsWith("/") ? deps.base + path : null };
      }),
    );
    for (const entry of batch) if (entry) dashboards.push(entry);
  }

  const found: Found[] = [];
  for (const { dashboard, url } of dashboards) {
    for (const panel of allPanels(dashboard)) {
      const exprs = (panel.targets ?? []).map((target) => (typeof target.expr === "string" ? target.expr : ""));
      const score = scorePanel(typeof panel.title === "string" ? panel.title : "", exprs, words);
      if (score > 0) found.push({ dashboard, url, panel, score });
    }
  }
  found.sort((a, b) => b.score - a.score);
  const best = found.length ? found[0]!.score : 0;
  // Only panels about as good as the best: a title match beats a panel that merely queries a similar metric.
  const top = found.filter((entry) => entry.score >= Math.max(1, best - 2)).slice(0, MAX_PANELS);

  const panels = await Promise.all(top.map((entry) => runPanel(deps, entry, range)));
  const others = found
    .filter((entry) => !top.includes(entry))
    .slice(0, 6)
    .map((entry) => `${clip(entry.panel.title, 60)} (${clip(entry.dashboard.title, 40)})`);
  const result: Record<string, unknown> = {
    query: clip(query, 100),
    ...(range ? { range } : {}),
    dashboardsRead: dashboards.length,
    ...(list.length < (Array.isArray(hits) ? hits.length : 0) ? { note: `Only the first ${MAX_DASHBOARDS} dashboards were read.` } : {}),
    panels,
    ...(others.length ? { alsoMatched: others } : {}),
  };
  if (!panels.length) result.hint = 'No panel title matched. Try other words, or prometheus/grafana "metrics" with the same words.';
  // Fewer panels, then fewer series, until it fits.
  while (size(result) > BUDGET && panels.length > 1) panels.pop();
  for (let cap = MAX_SERIES_EACH - 1; size(result) > BUDGET && cap >= 1; cap -= 1) {
    for (const panel of panels) {
      for (const query of panel.queries) {
        if (!query.values) continue;
        const keys = Object.keys(query.values);
        if (keys.length > cap) {
          query.values = Object.fromEntries(keys.slice(0, cap).map((key) => [key, query.values![key]!]));
          query.series = Math.max(query.series ?? 0, keys.length);
        }
      }
    }
  }
  // Last resorts: the other matches, then long PromQL shortened, then fewer queries per panel.
  if (size(result) > BUDGET) delete result.alsoMatched;
  for (const panel of panels) for (const query of panel.queries) if (size(result) > BUDGET) query.promql = clip(query.promql, 100);
  for (const panel of panels) while (size(result) > BUDGET && panel.queries.length > 1) panel.queries.pop();
  return result;
}

type QueryView = {
  promql: string;
  legend?: string;
  labels?: Record<string, string>;
  value?: number | string | null;
  values?: Record<string, number | string | null>;
  series?: number;
  note?: string;
};

async function runPanel(deps: PanelDeps, { dashboard, url, panel }: Found, range: RangeId | undefined) {
  const variables = variablesOf(dashboard);
  const head = {
    dashboard: clip(dashboard.title, 80),
    panel: clip(panel.title, 80),
    ...(url ? { url: typeof panel.id === "number" ? `${url}?viewPanel=${panel.id}` : url } : {}),
    ...(typeof panel.fieldConfig?.defaults?.unit === "string" && panel.fieldConfig.defaults.unit ? { unit: clip(panel.fieldConfig.defaults.unit, 20) } : {}),
  };
  if (panel.libraryPanel && !panel.targets?.length) return { ...head, queries: [] as QueryView[], note: "A library panel: its queries live elsewhere." };
  const targets = (panel.targets ?? []).filter((target) => typeof target.expr === "string" && target.expr.trim() && target.hide !== true).slice(0, MAX_TARGETS);
  const queries = await Promise.all(
    targets.map(async (target): Promise<QueryView> => {
      const source = target.datasource ?? panel.datasource;
      const promql = fillVariables(String(target.expr), variables, range);
      const legend = typeof target.legendFormat === "string" && target.legendFormat && target.legendFormat !== "__auto" ? { legend: clip(target.legendFormat, 60) } : {};
      const type = datasourceType(source);
      if (type && type !== "prometheus") return { promql: clip(promql, 300), ...legend, note: `Not a Prometheus query (${clip(type, 30)}).` };
      const uid = datasourceUid(source, variables, range);
      try {
        let data: unknown;
        try {
          data = await runFor(await deps.prom(uid), promql, range, deps.now);
        } catch (error) {
          // Only when the panel's data source itself is the problem (gone, or not this account's): try the default one.
          // A query Prometheus rejects (400, 422) fails as it is.
          if (!uid || !/answered 40[134]\b/.test(String((error as Error)?.message))) throw error;
          data = await runFor(await deps.prom(undefined), promql, range, deps.now);
        }
        const shaped = shapeSeries(data, range, MAX_SERIES_EACH);
        const keys = Object.keys(shaped.values);
        return {
          promql: clip(promql, 300),
          ...legend,
          ...(Object.keys(shaped.common).length ? { labels: shaped.common } : {}),
          ...(keys.length === 1 && keys[0] === "value" ? { value: shaped.values.value ?? null } : { values: shaped.values }),
          ...(shaped.total > keys.length ? { series: shaped.total } : {}),
          ...(shaped.total ? {} : { note: "No data right now." }),
        };
      } catch (error) {
        return { promql: clip(promql, 300), ...legend, note: clip(error instanceof Error ? error.message : String(error), 120) };
      }
    }),
  );
  return { ...head, queries };
}
