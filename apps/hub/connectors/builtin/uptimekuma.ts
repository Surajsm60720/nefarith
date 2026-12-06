import { z } from "zod";
import type { AdapterContext, ConnectorAdapter } from "../types.ts";
import { ago, basicAuth, baseUrl, bodyReason, clip, duration, requestJson, requestText, type FetchLike } from "./http.ts";

/**
 * Uptime Kuma (id `uptimekuma`): which of the homelab's monitors are up, down, pending or in
 * maintenance, and what went down lately. Two ways in, both read-only GETs:
 *
 * - A public status page (`slug`, no sign-in): `/api/status-page/<slug>` (title, pinned
 *   incidents, maintenance, the monitors on the page) and `/api/status-page/heartbeat/<slug>`
 *   (the last 100 beats per monitor, uptime over 24 hours). Only the page's monitors, but with
 *   history: since when one is down, and recent downs.
 * - `/metrics` (`api_key`, basic auth with an empty username and the key as the password,
 *   https://github.com/louislam/uptime-kuma/wiki/Prometheus-API-Keys): every monitor's status, and in 2.x
 *   its uptime over a day, but no history.
 *
 * With both, `/metrics` gives the full list and the status page adds since when and incidents.
 * Shapes are from Uptime Kuma's source (server/routers/status-page-router.js, server/prometheus.js,
 * server/model/heartbeat.js): heartbeat `status` 0 down, 1 up, 2 pending, 3 maintenance; `time` in
 * UTC as "YYYY-MM-DD HH:mm:ss.SSS"; 1.x sends one pinned `incident`, 2.x an `incidents` list.
 */

export type MonitorState = "up" | "down" | "pending" | "maintenance";
const STATES: Record<number, MonitorState> = { 0: "down", 1: "up", 2: "pending", 3: "maintenance" };
export const stateOf = (code: unknown): MonitorState | null => (typeof code === "number" ? (STATES[code] ?? null) : null);

/** Kuma's UTC times ("2026-12-06 11:59:00.123", or ISO) as epoch ms; null when unreadable. */
export function kumaTime(text: unknown): number | null {
  if (typeof text !== "string" || !text.trim()) return null;
  const value = text.trim();
  const hasZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(value);
  const at = Date.parse(hasZone ? value.replace(" ", "T") : `${value.replace(" ", "T")}Z`);
  return Number.isFinite(at) ? at : null;
}

/** One `name{labels} value` line set from Prometheus's text format, for the metrics we read. */
export function parseMetrics(text: string, names: readonly string[]): { name: string; labels: Record<string, string>; value: number }[] {
  const wanted = new Set(names);
  const out: { name: string; labels: Record<string, string>; value: number }[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const match = /^([a-zA-Z_:][a-zA-Z0-9_:]*)(\{(.*)\})?\s+(\S+)/.exec(line);
    if (!match || !wanted.has(match[1]!)) continue;
    const labels: Record<string, string> = {};
    for (const pair of (match[3] ?? "").matchAll(/([a-zA-Z_][a-zA-Z0-9_]*)="((?:[^"\\]|\\.)*)"/g)) {
      labels[pair[1]!] = pair[2]!.replace(/\\(.)/g, (_, char: string) => (char === "n" ? "\n" : char));
    }
    const value = Number(match[4]);
    if (Number.isFinite(value)) out.push({ name: match[1]!, labels, value });
  }
  return out;
}

/** One monitor as both ways in see it. */
export type Monitor = {
  /** Uptime Kuma's monitor id, where it's known (a status page always; /metrics from 2.x). */
  id?: string;
  name: string;
  state: MonitorState | null;
  /** When it went into its current state (status page only). */
  sinceMs?: number;
  uptime24hPercent?: number;
  responseMs?: number;
  certDaysLeft?: number;
};

type Beat = { status?: unknown; time?: unknown; ping?: unknown };
type PageMonitor = { id?: unknown; name?: unknown; type?: unknown };
type Page = {
  config?: { title?: unknown; slug?: unknown };
  incident?: Incident | null;
  incidents?: Incident[];
  publicGroupList?: { name?: unknown; monitorList?: PageMonitor[] }[];
  maintenanceList?: { title?: unknown; description?: unknown }[];
};
type Incident = { title?: unknown; content?: unknown; style?: unknown; createdDate?: unknown; lastUpdatedDate?: unknown };
type Heartbeats = { heartbeatList?: Record<string, Beat[]>; uptimeList?: Record<string, unknown> };

const pct = (ratio: number) => Math.round(ratio * 1000) / 10;

/** The status page's monitors with their state from the latest beat, since when, and 24-hour uptime. */
export function pageMonitors(page: Page, beats: Heartbeats): Monitor[] {
  const out: Monitor[] = [];
  const seen = new Set<string>();
  for (const group of page.publicGroupList ?? []) {
    for (const monitor of group.monitorList ?? []) {
      const id = String(monitor.id ?? "");
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const list = Array.isArray(beats.heartbeatList?.[id]) ? beats.heartbeatList![id]! : [];
      const last = list.at(-1);
      const state = stateOf(last?.status);
      // Walk back while the state holds: the first beat of this run is when it began.
      let since: number | null = null;
      for (let index = list.length - 1; index >= 0 && stateOf(list[index]!.status) === state; index -= 1) since = kumaTime(list[index]!.time);
      const uptime = beats.uptimeList?.[`${id}_24`];
      out.push({
        id,
        name: clip(monitor.name, 80) || `monitor ${id}`,
        state,
        ...(since !== null && state ? { sinceMs: since } : {}),
        ...(typeof uptime === "number" && Number.isFinite(uptime) ? { uptime24hPercent: pct(uptime) } : {}),
        ...(typeof last?.ping === "number" ? { responseMs: Math.round(last.ping) } : {}),
      });
    }
  }
  return out;
}

const METRIC_NAMES = ["monitor_status", "monitor_uptime_ratio", "monitor_response_time", "monitor_cert_days_remaining"] as const;

/** Every monitor from `/metrics`, by id (2.x labels it) or else by name (1.x). */
export function metricMonitors(text: string): Monitor[] {
  const byKey = new Map<string, Monitor>();
  const rows = parseMetrics(text, METRIC_NAMES);
  const keyOf = (labels: Record<string, string>) => (labels.monitor_id ? `id:${labels.monitor_id}` : `name:${clip(labels.monitor_name, 80)}`);
  for (const row of rows) {
    const name = clip(row.labels.monitor_name, 80);
    if (!name && !row.labels.monitor_id) continue;
    if (row.name === "monitor_status") byKey.set(keyOf(row.labels), { ...(row.labels.monitor_id ? { id: clip(row.labels.monitor_id, 20) } : {}), name: name || `monitor ${row.labels.monitor_id}`, state: stateOf(row.value) });
  }
  for (const row of rows) {
    const monitor = byKey.get(keyOf(row.labels));
    if (!monitor) continue;
    if (row.name === "monitor_uptime_ratio" && (row.labels.window === "1d" || row.labels.window === "24h")) monitor.uptime24hPercent = pct(row.value);
    if (row.name === "monitor_response_time" && row.value >= 0) monitor.responseMs = Math.round(row.value);
    if (row.name === "monitor_cert_days_remaining") monitor.certDaysLeft = Math.round(row.value);
  }
  return [...byKey.values()];
}

/** Both lists as one: the full list from metrics, since when from the page; matched by id, else by name (1.x metrics have no id). */
export function mergeMonitors(fromMetrics: Monitor[] | null, fromPage: Monitor[] | null): Monitor[] {
  if (!fromMetrics) return fromPage ?? [];
  if (!fromPage) return fromMetrics;
  const pageById = new Map(fromPage.filter((monitor) => monitor.id).map((monitor) => [monitor.id!, monitor]));
  const pageByName = new Map(fromPage.map((monitor) => [monitor.name, monitor]));
  return fromMetrics.map((monitor) => {
    const seen = (monitor.id ? pageById.get(monitor.id) : undefined) ?? (monitor.id ? undefined : pageByName.get(monitor.name));
    if (!seen) return monitor;
    return {
      ...seen,
      ...monitor,
      ...(seen.sinceMs !== undefined && seen.state === monitor.state ? { sinceMs: seen.sinceMs } : { sinceMs: undefined }),
      uptime24hPercent: monitor.uptime24hPercent ?? seen.uptime24hPercent,
    };
  });
}

const RANK: Record<MonitorState, number> = { down: 0, pending: 1, maintenance: 2, up: 3 };

/** "2 of 12 down: Jellyfin (20 minutes), NAS." / "All 12 up." */
export function shapeStatus(monitors: Monitor[], now: number, extra: { title?: string; incident?: ReturnType<typeof shapeIncident>; maintenance?: string[]; note?: string } = {}) {
  const counts = { up: 0, down: 0, pending: 0, maintenance: 0, unknown: 0 };
  for (const monitor of monitors) counts[monitor.state ?? "unknown"] += 1;
  const sorted = [...monitors].sort((a, b) => (a.state ? RANK[a.state] : 4) - (b.state ? RANK[b.state] : 4) || a.name.localeCompare(b.name));
  const view = (monitor: Monitor) => ({
    name: monitor.name,
    ...(monitor.sinceMs !== undefined ? { since: ago(monitor.sinceMs, now), for: duration((now - monitor.sinceMs) / 1000) } : {}),
    ...(monitor.uptime24hPercent !== undefined ? { uptime24hPercent: monitor.uptime24hPercent } : {}),
  });
  const down = sorted.filter((monitor) => monitor.state === "down");
  const total = monitors.length;
  const parts: string[] = [];
  if (!total) parts.push("No monitors to report.");
  else if (counts.down) {
    const names = down.slice(0, 4).map((monitor) => (monitor.sinceMs !== undefined ? `${monitor.name} (down ${duration((now - monitor.sinceMs) / 1000)})` : monitor.name));
    parts.push(`${counts.down} of ${total} down: ${names.join(", ")}${counts.down > 4 ? ", and more" : ""}.`);
  } else if (counts.up === total) parts.push(`All ${total} up.`);
  else parts.push(`${counts.up} of ${total} up, none down.`);
  if (counts.pending) parts.push(`${counts.pending} pending.`);
  if (counts.maintenance) parts.push(`${counts.maintenance} in maintenance.`);
  if (extra.incident) parts.push(`Incident: ${extra.incident.title}.`);
  const uptimes = monitors.map((monitor) => monitor.uptime24hPercent).filter((value): value is number => value !== undefined);
  const worst = monitors.filter((monitor) => monitor.uptime24hPercent !== undefined && monitor.uptime24hPercent < 99).sort((a, b) => a.uptime24hPercent! - b.uptime24hPercent!);
  return {
    ...(extra.title ? { page: extra.title } : {}),
    say: parts.join(" "),
    counts,
    down: down.slice(0, 15).map(view),
    pending: sorted.filter((monitor) => monitor.state === "pending").slice(0, 10).map(view),
    maintenance: sorted.filter((monitor) => monitor.state === "maintenance").slice(0, 10).map((monitor) => monitor.name),
    ...(uptimes.length ? { lowestUptime24h: worst.slice(0, 5).map((monitor) => ({ name: monitor.name, percent: monitor.uptime24hPercent! })) } : {}),
    up: sorted.filter((monitor) => monitor.state === "up").slice(0, 40).map((monitor) => monitor.name),
    ...(extra.incident ? { incident: extra.incident } : {}),
    ...(extra.maintenance?.length ? { maintenanceNow: extra.maintenance } : {}),
    ...(extra.note ? { note: extra.note } : {}),
  };
}

/** The newest pinned incident (1.x `incident`, 2.x `incidents`), short. */
export function shapeIncident(page: Page, now: number) {
  const list = [...(Array.isArray(page.incidents) ? page.incidents : []), ...(page.incident ? [page.incident] : [])];
  const newest = list.sort((a, b) => (kumaTime(b.createdDate) ?? 0) - (kumaTime(a.createdDate) ?? 0))[0];
  if (!newest) return undefined;
  return {
    title: clip(newest.title, 120) || "untitled",
    ...(clip(newest.content, 300) ? { text: clip(newest.content, 300) } : {}),
    ...(typeof newest.style === "string" ? { style: clip(newest.style, 20) } : {}),
    posted: ago(kumaTime(newest.createdDate), now),
    ...(newest.lastUpdatedDate ? { updated: ago(kumaTime(newest.lastUpdatedDate), now) } : {}),
  };
}

/** Times each page monitor went down in its last 100 beats, and when it came back, newest first. */
export function recentDowns(page: Page, beats: Heartbeats, now: number) {
  const names = new Map<string, string>();
  for (const group of page.publicGroupList ?? []) for (const monitor of group.monitorList ?? []) names.set(String(monitor.id ?? ""), clip(monitor.name, 80));
  const downs: { name: string; startMs: number; endMs: number | null }[] = [];
  for (const [id, list] of Object.entries(beats.heartbeatList ?? {})) {
    if (!Array.isArray(list)) continue;
    let open: { name: string; startMs: number; endMs: number | null } | null = null;
    for (const beat of list) {
      const state = stateOf(beat.status);
      const time = kumaTime(beat.time);
      if (time === null) continue;
      if (state === "down" && !open) open = { name: names.get(id) || `monitor ${id}`, startMs: time, endMs: null };
      else if (state === "up" && open) {
        open.endMs = time;
        downs.push(open);
        open = null;
      }
    }
    if (open) downs.push(open);
  }
  downs.sort((a, b) => b.startMs - a.startMs);
  return downs.slice(0, 10).map((down) => ({
    name: down.name,
    went: ago(down.startMs, now),
    ...(down.endMs === null ? { stillDown: true, for: duration((now - down.startMs) / 1000) } : { back: ago(down.endMs, now), lasted: duration((down.endMs - down.startMs) / 1000) }),
  }));
}

export const NEEDS_A_WAY_IN =
  "Uptime Kuma needs a status page slug or an API key before it can be read. In Uptime Kuma, make a status page with your monitors on it and put its slug here, or make an API key under Settings › API Keys";

export type UptimeKumaDeps = { fetch: FetchLike; now: () => number };
const realDeps: UptimeKumaDeps = { fetch: (url, init) => fetch(url, init), now: () => Date.now() };

/** A status page slug as typed: "homelab", or pasted as ".../status/homelab". */
export function slugOf(raw: string | undefined): string {
  const value = (raw ?? "").trim().replace(/\/+$/, "");
  const tail = value.split("/").pop() ?? "";
  return tail.toLowerCase();
}

function reader(deps: UptimeKumaDeps, ctx: AdapterContext) {
  const base = baseUrl(ctx.config.url);
  const slug = slugOf(ctx.config.slug);
  const key = ctx.secret("api_key")?.trim();
  if (slug && !/^[a-z0-9-]{1,100}$/.test(slug)) throw new Error("the status page slug can only have letters, digits and dashes");

  async function json(path: string): Promise<unknown> {
    const { status, body } = await requestJson(deps.fetch, base + path, { method: "GET", headers: { Accept: "application/json" }, signal: ctx.signal });
    const message = bodyReason(body) || clip((body as { msg?: unknown })?.msg, 160);
    if (status === 404 || /not found/i.test(message)) throw new Error(`there's no status page "${slug}" on it (the slug is the end of the page's address, /status/<slug>)`);
    if (status < 200 || status >= 300) throw new Error(`it answered ${status}${message ? `: ${message}` : ""}`);
    if ((body as { ok?: unknown })?.ok === false) throw new Error(message || "it said no");
    return body;
  }

  return {
    slug,
    hasKey: Boolean(key),
    async page(): Promise<{ page: Page; beats: Heartbeats }> {
      const [page, beats] = await Promise.all([json(`/api/status-page/${slug}`), json(`/api/status-page/heartbeat/${slug}`)]);
      if (!page || typeof page !== "object" || !("publicGroupList" in page)) throw new Error("the answer wasn't an Uptime Kuma status page (is the address right, with its port?)");
      return { page: page as Page, beats: (beats ?? {}) as Heartbeats };
    },
    async metrics(): Promise<Monitor[]> {
      const { status, text } = await requestText(deps.fetch, `${base}/metrics`, {
        method: "GET",
        headers: { Accept: "text/plain", Authorization: basicAuth("", key ?? "") },
        signal: ctx.signal,
      });
      if (status === 401 || status === 403) throw new Error(`it answered ${status}: the API key was refused (is it active, and not expired?)`);
      if (status < 200 || status >= 300) throw new Error(`it answered ${status} for /metrics`);
      if (!/monitor_status/.test(text) && !/^# (HELP|TYPE) /m.test(text)) throw new Error("/metrics didn't look like Uptime Kuma's metrics (is the address right, with its port?)");
      return metricMonitors(text);
    },
  };
}

type Read = { monitors: Monitor[]; page?: Page; beats?: Heartbeats; note?: string };

/** What both ways in give, together. One failing is kept as a note when the other worked. */
async function readAll(deps: UptimeKumaDeps, ctx: AdapterContext): Promise<Read> {
  const kuma = reader(deps, ctx);
  if (!kuma.slug && !kuma.hasKey) throw new Error(NEEDS_A_WAY_IN);
  const [fromMetrics, fromPage] = await Promise.allSettled([kuma.hasKey ? kuma.metrics() : Promise.resolve(null), kuma.slug ? kuma.page() : Promise.resolve(null)]);
  if (fromMetrics.status === "rejected" && (fromPage.status === "rejected" || !kuma.slug)) throw fromMetrics.reason;
  if (fromPage.status === "rejected" && !kuma.hasKey) throw fromPage.reason;
  const metrics = fromMetrics.status === "fulfilled" ? fromMetrics.value : null;
  const page = fromPage.status === "fulfilled" ? fromPage.value : null;
  const failed = (result: PromiseSettledResult<unknown>) => (result.status === "rejected" ? (result.reason instanceof Error ? result.reason.message : String(result.reason)) : "");
  const note =
    fromMetrics.status === "rejected"
      ? `Only the status page was read; /metrics failed: ${failed(fromMetrics)}.`
      : fromPage.status === "rejected"
        ? `Only /metrics was read (no since-when or incidents); the status page failed: ${failed(fromPage)}.`
        : !page
          ? "From /metrics: no since-when or incident history (a status page adds them)."
          : undefined;
  return {
    monitors: mergeMonitors(metrics, page ? pageMonitors(page.page, page.beats) : null),
    ...(page ? { page: page.page, beats: page.beats } : {}),
    ...(note ? { note } : {}),
  };
}

const maintenanceTitles = (page: Page | undefined) => (page?.maintenanceList ?? []).map((entry) => clip(entry.title, 100)).filter(Boolean).slice(0, 5);

export function createUptimeKumaConnector(deps: UptimeKumaDeps = realDeps): ConnectorAdapter {
  return {
    manifest: {
      id: "uptimekuma",
      name: "Uptime Kuma",
      blurb: "Which of your services are up or down, since when, and what went down lately.",
      kind: "builtin",
      version: 1,
      category: "homelab",
      icon: "waveform.path.ecg",
      docs: "uptimekuma.md",
      auth: { kind: "token" },
      actions: [
        {
          id: "status",
          tier: "read",
          description:
            "For \"is everything up?\": how many monitors are up, down, pending or in maintenance; which are down and for how long; uptime over 24 hours; any pinned incident. `say` is one sentence to say.",
          input: z.object({}).strict(),
        },
        {
          id: "incidents",
          tier: "read",
          description: "What went wrong lately: the current incident, maintenance now, and recent downs per monitor (when, how long, whether it's back).",
          input: z.object({}).strict(),
        },
      ],
      secrets: [
        {
          key: "api_key",
          label: "API key",
          help: "Reads /metrics, every monitor. Make one in Uptime Kuma under Settings › API Keys. Not needed with a status page.",
          optional: true,
        },
      ],
      config: [
        { key: "url", label: "Address", type: "url", placeholder: "http://192.168.1.20:3001", required: true },
        { key: "slug", label: "Status page slug", type: "text", placeholder: "homelab", required: false },
      ],
    },
    async check(ctx) {
      const read = await readAll(deps, ctx);
      const status = shapeStatus(read.monitors, deps.now());
      const title = read.page?.config?.title ? `${clip(read.page.config.title, 60)}: ` : "";
      return { ok: true, detail: `${title}${status.say}${read.note ? ` ${read.note}` : ""}` };
    },
    async invoke(action, _params, ctx) {
      const now = deps.now();
      const read = await readAll(deps, ctx);
      switch (action) {
        case "status":
          return shapeStatus(read.monitors, now, {
            ...(read.page?.config?.title ? { title: clip(read.page.config.title, 80) } : {}),
            ...(read.page ? { incident: shapeIncident(read.page, now), maintenance: maintenanceTitles(read.page) } : {}),
            ...(read.note ? { note: read.note } : {}),
          });
        case "incidents": {
          const downNow = read.monitors.filter((monitor) => monitor.state === "down").map((monitor) => monitor.name);
          if (!read.page || !read.beats) {
            return {
              say: downNow.length ? `Down now: ${downNow.slice(0, 5).join(", ")}.` : "Nothing is down now.",
              downNow: downNow.slice(0, 15),
              note: "History needs a status page: add its slug to see recent downs and incidents.",
            };
          }
          const incident = shapeIncident(read.page, now);
          const downs = recentDowns(read.page, read.beats, now);
          const latest = downs[0];
          const parts = [
            incident ? `Incident: ${incident.title}.` : "",
            latest ? `Last down: ${latest.name}, ${latest.went}${"stillDown" in latest ? ", still down" : `, back after ${latest.lasted}`}.` : "No downs in the recent beats.",
          ].filter(Boolean);
          return {
            say: parts.join(" "),
            ...(incident ? { incident } : {}),
            ...(maintenanceTitles(read.page).length ? { maintenanceNow: maintenanceTitles(read.page) } : {}),
            downNow: downNow.slice(0, 15),
            recentDowns: downs,
            ...(read.note ? { note: read.note } : {}),
          };
        }
        default:
          throw new Error(`no action "${action}"`);
      }
    },
  };
}

export const uptimeKumaConnector = createUptimeKumaConnector();
