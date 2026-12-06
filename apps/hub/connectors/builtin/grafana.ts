import { z } from "zod";
import type { AdapterContext, ConnectorAdapter } from "../types.ts";
import { ago, basicAuth, baseUrl, bodyReason, clip, requestJson, type FetchLike } from "./http.ts";
import { withAliases } from "../params.ts";
import { findPanels, panelsInput } from "./grafana-panels.ts";
import { findMetrics, metricsInput } from "./prometheus-metrics.ts";
import { queryInput, runQuery, shapeAlerts, unwrapProm, type PromGet } from "./prometheus.ts";

/**
 * Grafana (id `grafana`): what's alerting, where the dashboards are, what happened lately, and
 * metrics through Grafana's Prometheus data source, so Grafana credentials alone are enough.
 *
 * Requests (https://grafana.com/docs/grafana/latest/developers/http_api/):
 * - `GET /api/search?type=dash-db` for dashboards,
 * - `GET /api/annotations?from&to&limit` for recent events,
 * - `GET /api/prometheus/grafana/api/v1/alerts` for Grafana-managed alerts (in Grafana's alerting
 *   API spec, pkg/services/ngalert/api/tooling/post.json),
 * - `GET /api/datasources` to find the Prometheus data source, then
 *   `GET /api/datasources/proxy/uid/:uid/api/v1/query` (or `query_range`) through it,
 * - `GET /api/health` for the version in Check.
 * From Grafana 13 the `/api` routes are deprecated in favour of `/apis`; they keep working.
 */

export const dashboardsInput = withAliases(z.object({ query: z.string().trim().max(100).optional() }).strict(), {
  q: "query",
  search: "query",
  name: "query",
  title: "query",
});
export const recentInput = z.object({ hours: z.number().int().min(1).max(168).optional() }).strict();

export type GrafanaDeps = { fetch: FetchLike; now: () => number };
const realDeps: GrafanaDeps = { fetch: (url, init) => fetch(url, init), now: () => Date.now() };

export const NO_CREDENTIALS = "it needs a service account token, or a username and password";

/** A service account token (Bearer) wins over a Grafana user's basic auth. */
export function grafanaAuth(ctx: Pick<AdapterContext, "secret">): string {
  const token = ctx.secret("token")?.trim();
  if (token) return `Bearer ${token}`;
  const username = ctx.secret("username");
  const password = ctx.secret("password");
  if (username && password) return basicAuth(username, password);
  throw new Error(NO_CREDENTIALS);
}

export function grafanaError(status: number, body: unknown): Error {
  if (status === 401) return new Error("it answered 401: the token or password is wrong or expired");
  if (status === 403) return new Error("it answered 403: this account isn't allowed to read that (a Viewer role is enough for everything here)");
  const reason = bodyReason(body);
  return new Error(`it answered ${status}${reason ? `: ${reason}` : ""}`);
}

type GrafanaGet = (path: string, params?: Record<string, string | string[]>) => Promise<{ status: number; body: unknown }>;

function grafanaGet(deps: GrafanaDeps, ctx: AdapterContext): { base: string; get: GrafanaGet } {
  const base = baseUrl(ctx.config.url);
  const auth = grafanaAuth(ctx);
  const get: GrafanaGet = async (path, params) => {
    const url = new URL(base + path);
    for (const [key, value] of Object.entries(params ?? {})) {
      for (const one of Array.isArray(value) ? value : [value]) url.searchParams.append(key, one);
    }
    const { status, body } = await requestJson(deps.fetch, url.toString(), {
      method: "GET",
      headers: { Accept: "application/json", Authorization: auth },
      signal: ctx.signal,
    });
    return { status, body };
  };
  return { base, get };
}

/** GET that must succeed: 2xx gives the body, anything else becomes the error she's told. */
async function ok(get: GrafanaGet, path: string, params?: Record<string, string | string[]>): Promise<unknown> {
  const { status, body } = await get(path, params);
  if (status < 200 || status >= 300) throw grafanaError(status, body);
  return body;
}

type DataSource = { uid?: unknown; name?: unknown; type?: unknown; isDefault?: unknown };

/** The default Prometheus data source, else the first one. */
export function pickPrometheus(list: DataSource[]): { uid: string; name: string } | null {
  const proms = list.filter((source) => source.type === "prometheus" && typeof source.uid === "string" && source.uid);
  const chosen = proms.find((source) => source.isDefault === true) ?? proms[0];
  return chosen ? { uid: String(chosen.uid), name: clip(chosen.name, 60) } : null;
}

/**
 * Which Prometheus data source to query: the configured uid; else `GET /api/datasources` (needs
 * `datasources:read`, which a Viewer may not have); else the data sources the signed-in user's
 * front end is given (`/api/frontend/settings`, readable by any user).
 */
export async function findPrometheus(get: GrafanaGet, configured: string | undefined): Promise<{ uid: string; name: string }> {
  if (configured?.trim()) return { uid: configured.trim(), name: "configured" };
  const listed = await get("/api/datasources");
  if (listed.status >= 200 && listed.status < 300 && Array.isArray(listed.body)) {
    const found = pickPrometheus(listed.body as DataSource[]);
    if (found) return found;
    throw new Error("it has no Prometheus data source");
  }
  if (listed.status === 401) throw grafanaError(401, listed.body);
  const settings = await get("/api/frontend/settings");
  const sources = (settings.body as { datasources?: Record<string, DataSource> } | null)?.datasources;
  if (settings.status >= 200 && settings.status < 300 && sources && typeof sources === "object") {
    const found = pickPrometheus(Object.entries(sources).map(([name, source]) => ({ name, ...source })));
    if (found) return found;
    throw new Error("it has no Prometheus data source this account can see");
  }
  throw grafanaError(listed.status, listed.body);
}

/** Prometheus's API through Grafana's data source proxy. */
export function proxiedProm(get: GrafanaGet, uid: string): PromGet {
  return async (path, params) => {
    const { status, body } = await get(`/api/datasources/proxy/uid/${encodeURIComponent(uid)}${path}`, params);
    if (status === 401 || status === 403) throw grafanaError(status, body);
    return unwrapProm(status, body);
  };
}

type Hit = { uid?: unknown; title?: unknown; url?: unknown; folderTitle?: unknown; tags?: unknown };

export function shapeDashboards(body: unknown, base: string, query: string | undefined) {
  const hits = Array.isArray(body) ? (body as Hit[]) : [];
  return {
    ...(query ? { query } : {}),
    count: hits.length,
    dashboards: hits.slice(0, 20).map((hit) => ({
      title: clip(hit.title, 100),
      folder: clip(hit.folderTitle, 60) || "General",
      url: typeof hit.url === "string" && hit.url.startsWith("/") ? base + hit.url : null,
      ...(Array.isArray(hit.tags) && hit.tags.length ? { tags: hit.tags.slice(0, 5).map((tag) => clip(tag, 30)) } : {}),
    })),
  };
}

type Annotation = { time?: unknown; timeEnd?: unknown; text?: unknown; tags?: unknown; alertName?: unknown; newState?: unknown; dashboardUID?: unknown };

export function shapeAnnotations(body: unknown, hours: number, now: number) {
  const list = Array.isArray(body) ? (body as Annotation[]) : [];
  const sorted = [...list].sort((a, b) => Number(b.time ?? 0) - Number(a.time ?? 0));
  return {
    hours,
    count: list.length,
    events: sorted.slice(0, 20).map((note) => {
      const time = Number(note.time);
      const end = Number(note.timeEnd);
      return {
        when: Number.isFinite(time) ? new Date(time).toISOString() : null,
        ago: Number.isFinite(time) ? ago(time, now) : null,
        ...(Number.isFinite(end) && end > time ? { lastedMinutes: Math.round((end - time) / 60_000) } : {}),
        text: clip(note.text, 160) || clip(note.alertName, 100),
        ...(note.alertName ? { alert: clip(note.alertName, 80), state: clip(note.newState, 30) } : {}),
        ...(Array.isArray(note.tags) && note.tags.length ? { tags: note.tags.slice(0, 5).map((tag) => clip(tag, 30)) } : {}),
      };
    }),
  };
}

export function createGrafanaConnector(deps: GrafanaDeps = realDeps): ConnectorAdapter {
  return {
    manifest: {
      id: "grafana",
      name: "Grafana",
      blurb: "Grafana's alerts, links to your dashboards, recent events, the number on any panel, and metrics through its Prometheus data source.",
      kind: "builtin",
      version: 1,
      category: "homelab",
      icon: "chart.xyaxis.line",
      docs: "grafana.md",
      auth: { kind: "token" },
      actions: [
        { id: "alerts", tier: "read", description: "Grafana-managed alerts that are firing or pending: name, state, severity, summary, how long.", input: z.object({}).strict() },
        {
          id: "dashboards",
          tier: "read",
          description: 'Dashboards (title, folder, link). params {"query"?: part of a name}. Open a link with the usual open-URL action if they ask.',
          input: dashboardsInput,
        },
        {
          id: "panels",
          tier: "read",
          description:
            'The graph the owner sees: panels whose title matches plain words ("battery", "CPU temp", "disk"), across all dashboards, each with its queries run now (dashboard variables as saved) so you read the same number. params {"query": "battery", "range"?: "15m"|"1h"|"3h"|"6h"|"12h"|"24h"|"7d"}. When they mention a graph or dashboard, call this first.',
          input: panelsInput,
        },
        {
          id: "metrics",
          tier: "read",
          description:
            'Any number in plain words ("battery", "CPU temperature", "how full is the disk", "network traffic") through Grafana\'s Prometheus data source; no metric names needed. params {"query": "battery", "range"?: "1h"…}. Worked-out answers for common questions, then the best matching metrics with current values per series.',
          input: metricsInput,
        },
        { id: "recent", tier: "read", description: 'Annotations (deploys, restarts, alert changes) newest first. params {"hours"?: 1–168, default 24}.', input: recentInput },
        {
          id: "query",
          tier: "read",
          description:
            'PromQL through Grafana\'s Prometheus data source, when you already have a metric name (metrics or panels give them). params {"promql": "...", "range"?: "15m"|"1h"|"3h"|"6h"|"12h"|"24h"|"7d"}; at most 20 series, a range about 30 points each.',
          input: queryInput,
        },
      ],
      secrets: [
        { key: "token", label: "Service account token", help: "A Grafana service account with the Viewer role. Or use a username and password instead.", optional: true },
        { key: "username", label: "Username", help: "A Grafana user, instead of a token (basic auth).", optional: true },
        { key: "password", label: "Password", help: "Goes with the username.", optional: true },
      ],
      secretsOneOf: [["token"], ["username", "password"]],
      config: [
        { key: "url", label: "Address", type: "url", placeholder: "http://192.168.1.20:3000", required: true },
        { key: "prometheus_uid", label: "Prometheus data source UID", type: "text", placeholder: "Found by itself; set only if it can't list data sources", required: false },
      ],
    },
    async check(ctx) {
      const { get } = grafanaGet(deps, ctx);
      const health = (await get("/api/health")).body as { version?: unknown } | null;
      await ok(get, "/api/search", { limit: "1" });
      const version = typeof health?.version === "string" ? ` ${clip(health.version, 30)}` : "";
      return { ok: true, detail: `Grafana${version}: signed in.` };
    },
    async invoke(action, params, ctx) {
      const { base, get } = grafanaGet(deps, ctx);
      const now = deps.now();
      switch (action) {
        case "alerts": {
          const { status, body } = await get("/api/prometheus/grafana/api/v1/alerts");
          if (status === 401 || status === 403) throw grafanaError(status, body);
          return shapeAlerts(unwrapProm(status, body), now, ["normal", "inactive"]);
        }
        case "dashboards": {
          const { query } = dashboardsInput.parse(params ?? {});
          const body = await ok(get, "/api/search", { type: "dash-db", limit: "20", ...(query ? { query } : {}) });
          return shapeDashboards(body, base, query);
        }
        case "recent": {
          const { hours = 24 } = recentInput.parse(params ?? {});
          const body = await ok(get, "/api/annotations", { from: String(now - hours * 3_600_000), to: String(now), limit: "50" });
          return shapeAnnotations(body, hours, now);
        }
        case "panels": {
          const { query, range } = panelsInput.parse(params ?? {});
          let fallback: Promise<PromGet> | undefined;
          return findPanels(
            {
              base,
              now,
              getJson: (path, query) => ok(get, path, query),
              prom: async (uid) => {
                if (uid) return proxiedProm(get, uid);
                fallback ??= findPrometheus(get, ctx.config.prometheus_uid).then((source) => proxiedProm(get, source.uid));
                return fallback;
              },
            },
            query,
            range,
          );
        }
        case "metrics": {
          const { query, range } = metricsInput.parse(params ?? {});
          const source = await findPrometheus(get, ctx.config.prometheus_uid);
          // dataSource goes in before the budget is applied, so the whole answer fits.
          return findMetrics(proxiedProm(get, source.uid), query, range, now, { dataSource: source.name });
        }
        case "query": {
          const { promql, range } = queryInput.parse(params ?? {});
          const source = await findPrometheus(get, ctx.config.prometheus_uid);
          return { dataSource: source.name, ...(await runQuery(proxiedProm(get, source.uid), promql, range, now)) };
        }
        default:
          throw new Error(`no action "${action}"`);
      }
    },
  };
}

export const grafanaConnector = createGrafanaConnector();
