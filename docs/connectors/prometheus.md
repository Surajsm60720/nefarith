---
title: Prometheus
id: prometheus
status: planned
category: Homelab
token: optional (bearer token, or username and password)
planned_for: M2
actions:
  - health
  - alerts
  - targets_down
  - query
---

# Prometheus

Whether your homelab is OK: firing alerts, targets that are down, and CPU, memory and disk per machine.

> **Planned.** This connector isn't built yet. This page describes the plan, and details may change when it's built.

Reference: [Prometheus HTTP API](https://prometheus.io/docs/prometheus/latest/querying/api/), [HTTPS and authentication](https://prometheus.io/docs/prometheus/latest/configuration/https/).

## What you can ask

| You say | She says something like |
| --- | --- |
| "Is everything OK at home?" | "All twelve targets are up. The NAS is at 91% disk." |
| "Any alerts?" | "One: the Postgres exporter has been down for 40 minutes." |
| "What's down?" | "Just the printer's exporter, since this morning." |
| "How busy was the NAS today?" | She runs a query over the last 24 hours and describes the shape: "Quiet, except a spike around 3 when the backup ran." |

Amy is the planned default for homelab questions. Anyone can answer them.

## What it reads

### `health`

One call that answers "is everything OK": firing alerts, targets that are down, and per-machine CPU, memory and disk use from the usual node exporter metrics. If those metrics aren't there, it says so instead of guessing.

### `alerts`

The alerts that are firing, with their labels and how long each has been firing.

### `targets_down`

Jobs and instances that are down, and since when.

### `query`

Inputs: `promql`, and optionally `range` (`1h`, `6h` or `24h`).

Any PromQL query, for questions the fixed actions don't cover. Results are capped at 20 series, and a range is reduced to about 30 points per series.

## What you need

- **Your Prometheus address**, such as `http://192.168.1.20:9090`.
- **A token or a username and password, only if Prometheus sits behind one.** Prometheus on a home network usually has no sign-in. If you've put it behind a reverse proxy that wants a bearer token, or turned on Prometheus's own basic auth, add those.

## Setting it up

1. Open **Settings › Connections** in the Mac app.
2. Turn on **Prometheus**.
3. Type its address and press Return.
4. If it needs a sign-in, paste the token, or the username and password.
5. Press **Check**.

## Under the hood

- **Endpoints:** Prometheus's HTTP API: `/api/v1/query` for instant queries, `/api/v1/query_range` for ranges, `/api/v1/alerts` for firing alerts, `/api/v1/targets` for target health.
- **Timeout:** 10 seconds per call, set by the gateway.
- **Size:** about 4,000 characters per result, at most 20 series, about 30 points per range.
- **Shaping:** only the fields above are kept; the result is wrapped as outside data before she reads it.

## Privacy and safety

- **What leaves the Mac:** requests to your Prometheus server, which is usually on your own network. The numbers and labels she reads go to the chat model as part of that reply, so host names and job names do too.
- **Where the token lives:** in your Mac's Keychain. The address the token goes to can only be changed in the Mac app.
- **What's logged:** one line per call in the hub's log, including the PromQL she ran. Not the results.
- **What it can never do:** change Prometheus, silence alerts, or call admin endpoints. Only queries and reads run.

## Limits and known issues

- `health` expects node exporter metrics. Without them it reports alerts and targets only.
- Prometheus marks the alerts endpoint as less stable than the rest of its API, so it may change between Prometheus versions.
- She doesn't hear about problems unless you ask. Being told "the NAS just went down" without asking needs a watcher, which is designed separately.

## Troubleshooting

| You see or hear | What it means | What to do |
| --- | --- | --- |
| **Off.** | It's switched off. | Turn it on. |
| **Needs its address.** | No address saved. | Type it in Settings › Connections. |
| "Prometheus didn't answer in time." | No answer in 10 seconds. A heavy `query` or an unreachable server are the usual causes. | Check the address opens in a browser on this Mac. |
| "Prometheus couldn't be read: …" | Prometheus or a proxy answered with an error. | A 401 or 403 means the sign-in is wrong or missing. |

## Changes

None yet. It's planned.
