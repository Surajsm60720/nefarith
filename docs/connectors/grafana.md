---
title: Grafana
id: grafana
status: available
category: Homelab
token: service account token (Viewer), or a Grafana username and password
since: 2026-12-06
actions:
  - alerts
  - dashboards
  - panels
  - metrics
  - recent
  - query
---

# Grafana

Grafana's alerts, links to your dashboards, the number on any panel you look at, recent events such as deploys and restarts, and metrics through Grafana's Prometheus data source, so Grafana credentials alone are enough.

Reference: [service accounts](https://grafana.com/docs/grafana/latest/administration/service-accounts/), [search API](https://grafana.com/docs/grafana/latest/developers/http_api/folder_dashboard_search/), [annotations API](https://grafana.com/docs/grafana/latest/developers/http_api/annotations/), [data source API and proxy](https://grafana.com/docs/grafana/latest/developers/http_api/data_source/), [alerting API spec](https://github.com/grafana/grafana/blob/main/pkg/services/ngalert/api/tooling/post.json), [HTTP API and the move to `/apis`](https://grafana.com/docs/grafana/latest/developers/http_api/).

[Prometheus](prometheus.md) reads Prometheus directly. Grafana says what's alerting, where to look, and can run the same queries when Grafana is the only thing you can reach.

## What you can ask

| You say | She says something like |
| --- | --- |
| "Is Grafana alerting on anything?" | "One alert: NAS disk over 90%, firing for an hour." |
| "Open the NAS dashboard." | She finds its link, then opens it in your browser. |
| "Did anything restart overnight?" | "Jellyfin restarted 8 hours ago. Nothing else." |
| "What does the battery graph say?" | She finds the "Battery" panel on Node Exporter Full and reads its number: "76%." |
| "What's the CPU temperature?" | She looks it up in plain words through Grafana's Prometheus data source. |
| "What's the load on the homeserver?" | She queries `node_load1` through Grafana's Prometheus data source. |

Opening a dashboard uses Nefarith's existing ability to open links on your Mac. The connector only finds the link.

## What it reads

### `alerts`

Grafana-managed alert instances that are firing (`Alerting`) or `Pending`, firing first; `Normal` ones are left out. Each: `name`, `state`, `severity`, `instance`, `summary`, `since`. Up to 20, with `firing` and `pending` counts.

### `dashboards`

Input: optionally `query`, part of a dashboard's name (`search`, `q`, `name` and `title` are taken as it). To read a number off a dashboard, `panels` does it in one call.

Up to 20 matching dashboards: `title`, `folder` ("General" at the top level), the full `url`, and up to 5 tags.

### `panels`

The graph you're looking at. Inputs: `query`, words from the panel's title ("battery", "CPU temp"; `title`, `search`, `panel` and `name` are taken as `query`), and optionally `range` (as in `query`; "last hour" and the like in the words set it too).

Reads up to 20 dashboards, opens collapsed rows, and matches panel titles (with the same synonyms as [`metrics`](prometheus.md#metrics)), and a little their queries. Up to 3 panels about as good as the best match each come back with:

| Field | What it is |
| --- | --- |
| `dashboard`, `panel` | Their titles. |
| `url` | The panel on its own (`?viewPanel=`). |
| `unit` | The panel's unit (`percent`, `celsius`, `bytes`…), as Grafana shows it. |
| `queries` | Up to 3 of its visible queries, each run now: the `promql` with the dashboard's variables filled in, its `legend`, shared `labels`, then `value` or `values` (as in `metrics`). A query on another kind of data source (Loki, InfluxDB) says so in `note` and isn't run. |

Variables are filled the way the dashboard is saved, escaped as Grafana does: a multi-value or include-all variable (`multi`, `includeAll`) is regex-escaped and joined with `|` (`instance=~"10\\.0\\.0\\.1:9100|nas"`); a plain one is used as written. Either way backslashes and quotes are escaped for the PromQL string. All uses the variable's custom all value when it has one, else `=~".+"`, and `!~".+"` when excluded (every value excluded). A variable with no saved value matches anything (`=~".*"`). `$__rate_interval` is `5m`, `$__interval` `1m`, `$__range` the range asked for (`1h` without one). The panel's own data source is used (a data source variable is filled in too); only if that one answers 401, 403 or 404 (gone, or not this account's) is the default Prometheus one tried. A query Prometheus rejects fails as it is, in `note`. `alsoMatched` lists other matching panels; `hint` says when none matched.

### `metrics`

Prometheus's [`metrics`](prometheus.md#metrics) through Grafana's Prometheus data source: any number in plain words, worked-out answers first, plus `dataSource` (counted in the size budget).

### `recent`

Input: optionally `hours`, 1 to 168 (default 24).

Annotations from that window, newest first, up to 20 of the latest 50: `when`, `ago`, how long it `lastedMinutes` if it's a region, its `text`, tags, and for alert annotations the `alert` and its new `state`.

### `query`

Inputs: `promql` (`query` and `expr` are taken as it), and optionally `range` (`15m`, `1h`, `3h`, `6h`, `12h`, `24h`, `7d`). The same answer as Prometheus's [`query`](prometheus.md#query): at most 20 series, a range about 30 points each, plus `dataSource` (which one answered).

The Prometheus data source is found by itself: the default Prometheus data source, else the first. A Viewer may not be allowed to list data sources; then it reads the ones your sign-in can use from Grafana's front-end settings. If neither works, set **Prometheus data source UID** (in Grafana: Connections › Data sources › your Prometheus; the UID is the last part of its address).

## What you need

- **Your Grafana address**, such as `http://192.168.1.20:3000`.
- **One way to sign in** (it's not ready without one):
  - **A service account token with the Viewer role** (recommended), or
  - **A Grafana username and password** (basic auth with a normal Grafana user). This doesn't work if basic auth is turned off in Grafana's config (`[auth.basic] enabled = false`) or you only sign in through an outside provider.

  A token is used over a username and password when both are set.

To make a service account token (you need to be a Grafana admin):

1. In Grafana, open **Administration › Users and access › Service accounts** and choose **Add service account**.
2. Name it `nefarith` and set its role to **Viewer**. Choose **Create**.
3. Choose **Add service account token**, name it, and optionally set an expiry date.
4. Choose **Generate token** and copy it (it starts with `glsa_`). Grafana shows it only once.

## Setting it up

1. Open **Settings › Connections** in the Mac app, then Grafana.
2. Type its address and press Return.
3. Paste the token, or type the username and password.
4. Turn it on and press **Check**: "Grafana 13.3.2: signed in."

## Under the hood

- **Endpoints**, all GET:
  - `/api/prometheus/grafana/api/v1/alerts` for alerts (Grafana's Prometheus-compatible alert list, from its alerting API spec)
  - `/api/search?type=dash-db&limit=20&query=…` for dashboards
  - `/api/annotations?from=…&to=…&limit=50` for recent events (times in epoch milliseconds)
  - `/api/datasources` (or `/api/frontend/settings`) to find the Prometheus data source, then `/api/datasources/proxy/uid/:uid/api/v1/query`, `…/query_range`, `…/label/__name__/values` and `…/metadata` through Grafana's data source proxy
  - `/api/search?type=dash-db&limit=100`, then `/api/dashboards/uid/:uid` for up to 20 dashboards (5 at a time) for `panels`
  - `/api/health` and `/api/search?limit=1` for Check
- **Sign-in:** `Authorization: Bearer <token>`, or `Authorization: Basic` with the username and password.
- **`/api` and `/apis`:** from Grafana 13, the `/api` routes are deprecated in favour of `/apis`. Grafana says the old routes stay fully working but won't be updated, and not everything has an `/apis` equivalent yet. The connector uses `/api`; it'll move when the `/apis` versions cover these reads.
- **Timeout:** 10 seconds per call, set by the gateway.
- **Size:** about 4,000 characters per result.
- **Shaping:** only the fields above are kept; text is cut to one line; the result is wrapped as outside data before she reads it.

## Privacy and safety

- **What leaves the Mac:** requests to your Grafana server. Dashboard names, alert labels, annotation text and query results she reads go to the chat model as part of that reply.
- **Where the sign-in lives:** in your Mac's Keychain. Once one is set, the address it goes to can only be changed in the Mac app.
- **What's logged:** one line per call in the hub's log, including the PromQL for `query`. Not the results, not the token or password.
- **What it can never do:** edit dashboards, silence or change alerts, add annotations, or change data sources. With a Viewer token it couldn't if it tried, and only reads run. A username and password carry that user's full rights, which is why a Viewer token is recommended.

## Limits and known issues

- Only Grafana-managed alerts. Alerts in Prometheus's own rules come through the [Prometheus](prometheus.md) connector.
- The alerts endpoint is in Grafana's alerting API specification rather than its main HTTP API pages. States are Grafana's (`Alerting`, `Pending`, `NoData`, `Error`), not Prometheus's.
- `query`, `metrics` and `panels` need a Prometheus data source in Grafana. Loki, InfluxDB and others aren't queried.
- `panels` reads the first 20 dashboards the search returns and says so when there were more. Panels from a library panel without their own queries are noted, not run. Variables chained from other variables use their saved values, not a fresh lookup.
- With the Viewer role, `query` works through the proxy; whether your Grafana lets a Viewer list data sources depends on its version and settings, hence the fallbacks above.

## Troubleshooting

| You see or hear | What it means | What to do |
| --- | --- | --- |
| **Off.** | It's switched off. | Turn it on. |
| **Needs a token.** | Neither a token nor both a username and password are saved. | Add one in Settings › Connections. |
| **Needs its address.** | No address saved. | Type it in Settings › Connections. |
| "Grafana didn't answer in time." | No answer in 10 seconds. | Check the address opens in a browser on this Mac. |
| "Grafana couldn't be read: it answered 401: …" | The token or password is wrong or expired. | Make a new token, or fix the password. |
| "…it answered 403: this account isn't allowed to read that…" | The account's role is too low (None). | Give it the Viewer role. |
| "…it has no Prometheus data source" | Grafana has no Prometheus data source this account can see. | Add one, or set its UID under Setup. |

## Changes

- **6 Dec 2026:** `panels` (the number on the graph you see, by its title) and `metrics` (any number in plain words). `query` takes `query` and `expr` as `promql`.
- **6 Dec 2026:** First version. `alerts`, `dashboards`, `recent`, and `query` through the Prometheus data source proxy. Sign in with a Viewer service account token or a Grafana username and password.
