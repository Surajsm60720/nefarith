---
title: Prometheus
id: prometheus
status: available
category: Homelab
token: optional (bearer token, or username and password)
since: 2026-12-06
actions:
  - health
  - alerts
  - targets_down
  - uptime
  - metrics
  - query
---

# Prometheus

Whether your homelab is OK: firing alerts, targets that are down, and uptime, CPU, memory, disk, battery and temperature per machine. Any other number in plain words ("battery", "CPU temperature", "network traffic"), without knowing metric names, and any PromQL query for the rest.

Reference: [Prometheus HTTP API](https://prometheus.io/docs/prometheus/latest/querying/api/), [HTTPS and authentication](https://prometheus.io/docs/prometheus/latest/configuration/https/), [node_exporter](https://github.com/prometheus/node_exporter).

## What you can ask

| You say | She says something like |
| --- | --- |
| "How long has my server been up and is anything down?" | "Homeserver's been up 12 days, the Pi 2 days. One thing's down: Jellyfin on the homeserver, refusing connections, firing for about 42 minutes." |
| "Is everything OK at home?" | "No alerts, all twelve targets up. The NAS is at 91% on /mnt/tank." |
| "Any alerts?" | "One: the Postgres exporter has been down for 40 minutes." |
| "When did the Pi last reboot?" | "Two days ago, Thursday around 11." |
| "What's the battery on my homelab server?" | "76%, and it's discharging: the charger isn't plugged in." |
| "How hot is the CPU?" | "The CPU package is at 42°C; the NVMe drive 32°C." |
| "How much network traffic in the last hour?" | "Wi-Fi peaked around 50 KB/s, it's about 1.4 KB/s now." |
| "How busy was the NAS today?" | She runs a 24-hour query and describes the shape: "Quiet, except a spike around 3 when the backup ran." |

## What it reads

### `health`

No inputs. One answer to "is everything OK":

| Field | What it is |
| --- | --- |
| `summary` | "1 alert firing, 1 of 7 targets down" or "no alerts firing, all 7 targets up". |
| `alerts` | `firing`, `pending`, and up to 10 alerts (as in `alerts`). |
| `targets` | `total`, `up`, and up to 10 targets that are down (as in `targets_down`). |
| `machines` | Per machine: `instance`, `name` (its hostname from `node_uname_info`), `up` ("12 days, 5 hours"), `cpuPercent` (last 5 minutes), `memoryPercent`, `disk` (the fullest filesystem: `mount`, `usedPercent`), and where node_exporter has them `battery` (`percent`, the emptiest battery, and its `state` in plain words: "Charging", "Discharging (running on battery)", "Full (plugged in)", "Not charging (plugged in, held at its charge limit)") and `hottestCelsius` (the hottest hardware sensor, else the hottest thermal zone). Up to 20. |
| `machinesNote` | Only when there are no node_exporter metrics: says so plainly, so she doesn't guess. |

If the alerts or targets can't be read but the other can, that part shows `{error}` and the rest still answers.

### `alerts`

Alerts that are firing or pending, firing first: `name`, `state`, `severity`, `instance`, `summary` (from the `summary` or `description` annotation), `since` ("40 minutes ago") and `value`. Up to 20, with `firing` and `pending` counts.

### `targets_down`

Scrape targets that are down: `job`, `instance`, the last scrape `error` and when it was last tried; plus `total` and `up`.

### `uptime`

How long each machine has been up and when it booted (`bootedAt`), longest first, from `node_time_seconds - node_boot_time_seconds`. Without node_exporter it returns no machines and a note saying why.

### `metrics`

Any number in plain words, no metric names needed. She's told to call this first. Inputs: `query`, the words ("battery", "CPU temperature", "how full is the disk", "fan speed"; up to 100 characters), and optionally `range` (as in `query`). "last hour", "past day", "this week" in the words set the range when `range` isn't sent. `search`, `q`, `about`, `metric`, `name` and `promql` are taken as `query`.

The words are widened with synonyms (battery → power_supply, capacity; temperature → temp, celsius, hwmon, thermal; disk → filesystem; network → receive, transmit, bytes; fan → rpm; and so on) and matched against every metric name and its help text. A metric's own name always matches first.

| Field | What it is |
| --- | --- |
| `answers` | For common questions, the worked-out number first: battery % with its state and whether the charger is plugged in; the hottest sensor per chip and thermal zones (°C); disk used % per mount; CPU busy %; memory used %; network received and sent bytes/s per real interface (virtual ones left out: `lo*`, `veth*`, `docker*`, `br-*`, CNI bridges, and on a Mac `utun*`, `awdl*`, `llw*`, `anpi*`, `bridge*`, `gif*`, `stf*`, `ap*`; PromQL regexes match the whole name); uptime. Each has `what`, `unit`, the `promql` it ran, shared `labels`, and `value` (one series) or `values` (by series). |
| `metrics` | Up to 4 best matching metrics: `name`, `help`, `unit`, the `promql` run (`rate(…[5m])` for counters and for `_total`, `_count` and `_sum` names unless their metadata says gauge, marked "counter, shown per second"; metadata is looked up by family, so a histogram's `_count` gets its help; `_bucket` series aren't run; UTF-8 names are quoted, `{"my.metric"}`), shared `labels`, then `value` or `values` keyed by the labels that differ (`"chip=nvme_nvme0 sensor=temp1": 31.85`), largest first, at most 6, with `series` when there were more. `job` is left out. |
| `alsoMatched` | Other matching names, without values. |
| `next` | How to follow one metric over time with `query`. |
| `note` | When nothing matched: how many metrics there are and their prefixes (`node_ 412, go_ 40…`), so she can try other words. |

With a range, each value is `"last 76, min 70, max 80"` over it. The result is trimmed to fit the 4,000 character cap: raw metrics first, then series (at most 6 shared labels each), help text, the PromQL behind answers, and last the trailing answers (with a `note` saying so). Asking for every concept at once (battery, temperature, disk, CPU, memory, network, uptime) fits.

### `query`

Inputs: `promql` (up to 2,000 characters; `query`, `expr` and `expression` are taken as `promql`) and optionally `range`: `15m`, `1h`, `3h`, `6h`, `12h`, `24h` or `7d`.

- Without `range`: the current value of each series, with its labels.
- With `range`: about 30 points per series (the step is the range divided by 30, so `1h` is every 2 minutes), plus `min`, `max` and `last`.

At most 20 series come back, with `totalSeries` and a note when there were more. Prometheus is also asked to stop at 500 series, so a careless query doesn't send a huge answer. Values are rounded to 4 significant figures; `NaN` and infinities stay as Prometheus writes them.

## What you need

- **Your Prometheus address with its port**, such as `http://192.168.1.20:9090`. A path is kept if Prometheus sits under one behind a proxy (`https://lab.example/prometheus`).
- **node_exporter on each machine** for uptime, CPU, memory and disk. Without it, alerts and targets still work.
- **A sign-in, only if Prometheus has one.** Prometheus on a home network usually has none. If you've turned on its own basic auth (`basic_auth_users` in its web config) or put it behind a proxy, add the username and password, or a bearer token for the proxy. A token is used over a username and password when both are set.

## Setting it up

1. Open **Settings › Connections** in the Mac app, then Prometheus.
2. Type its address and press Return.
3. If it needs a sign-in, add the token, or the username and password.
4. Turn it on and press **Check**: "Prometheus 3.16.0: 7 of 8 targets up."

Without the Mac app, set `NEF_CONNECTOR_PROMETHEUS_URL` (and `NEF_CONNECTOR_PROMETHEUS_TOKEN`, `…_USERNAME`, `…_PASSWORD` if needed) where the hub runs. With no sign-in set, the address can also be typed in the page.

## Under the hood

- **Endpoints:** `GET /api/v1/query` and `/api/v1/query_range` for queries, `/api/v1/label/__name__/values` and `/api/v1/metadata?limit_per_metric=1` for `metrics` (metadata is optional: without it only names are matched), `/api/v1/alerts` for alerts, `/api/v1/targets?state=active` for targets, `/api/v1/status/buildinfo` for Check. All GET, with the API's `{status, data}` answer read and its `error` passed on when a query is wrong.
- **Machine numbers** (`health`, `uptime`), all instant queries run together:
  - uptime: `node_time_seconds - node_boot_time_seconds`
  - CPU: `100 * (1 - avg by (instance) (rate(node_cpu_seconds_total{mode="idle"}[5m])))`
  - memory: `100 * (1 - node_memory_MemAvailable_bytes / node_memory_MemTotal_bytes)` on Linux, or, for node_exporter on a Mac, app memory less purgeable plus wired plus compressed over total
  - disk: `100 * (1 - node_filesystem_avail_bytes / node_filesystem_size_bytes)` without tmpfs, overlay, squashfs and other virtual filesystems; the fullest one per machine is kept
  - names: `node_uname_info`'s `nodename`
  - battery: `node_power_supply_capacity`, with `status` from `node_power_supply_info` on the same `power_supply`
  - temperature: `max by (instance) (node_hwmon_temp_celsius) or max by (instance) (node_thermal_zone_temp)`
- **Timeout:** 10 seconds per call, set by the gateway. Answers over 4 MB are refused.
- **Size:** about 4,000 characters per result, at most 20 series, about 30 points per range.
- **Shaping:** only the fields above are kept; label values are cut to one line; the result is wrapped as outside data before she reads it.

## Privacy and safety

- **What leaves the Mac:** requests to your Prometheus server, usually on your own network. The numbers and labels she reads go to the chat model as part of that reply, so host names and job names do too.
- **Where the sign-in lives:** in your Mac's Keychain. Once one is set, the address it goes to can only be changed in the Mac app.
- **What's logged:** one line per call in the hub's log, including the PromQL she ran. Not the results.
- **What it can never do:** change Prometheus, silence alerts, or call admin or lifecycle endpoints. Only the read endpoints above are called.

## Limits and known issues

- Per machine numbers need node_exporter. Exporters with other metric names (Windows, SNMP) aren't read by `health`; `metrics` and `query` can still reach them.
- `metrics` matches words, not meaning: a word with no synonym and in no metric name or help text finds nothing, and the note lists what's there.
- Prometheus doesn't record when a target went down, so `targets_down` gives the last error and last attempt, not "down since".
- Prometheus marks the alerts endpoint as less stable than the rest of its API.
- She only hears about problems when you ask. Being told "the NAS just went down" unasked needs a watcher, designed separately.

## Troubleshooting

| You see or hear | What it means | What to do |
| --- | --- | --- |
| **Off.** | It's switched off. | Turn it on. |
| **Needs its address.** | No address saved. | Type it in Settings › Connections. |
| "Prometheus didn't answer in time." | No answer in 10 seconds: an unreachable server or a heavy query. | Check the address opens in a browser on this Mac. |
| "Prometheus couldn't be read: couldn't reach it (ECONNREFUSED)" | Nothing is listening there. | Check the address and port (usually 9090). |
| "…it answered 401: the sign-in is wrong or missing" | Prometheus or its proxy wants a sign-in. | Add or correct the username and password, or the token. |
| "…the answer wasn't a Prometheus API answer" | The address points at something else (Grafana on 3000, a login page). | Use Prometheus's own address and port. |
| "…it answered 400: invalid parameter "query": …" | The PromQL was wrong. | She can try again with a fixed query. |
| "That didn't fit Prometheus's query: … It takes {"promql": string, …}; send {"promql":"…"} instead." | She sent a param under a name it doesn't take. | Nothing: she's given the fix and can retry in the same turn. |
| Her answer has no uptime or disk | No node_exporter metrics. | Run node_exporter on each machine and add it to Prometheus's scrape config. |

## Changes

- **6 Dec 2026:** `metrics`: any number in plain words, with worked-out answers for battery, temperature, disk, CPU, memory, network and uptime. `health` adds battery and the hottest sensor. `query` takes `query` and `expr` as `promql`. In a live chat she sent `{"query": "node_power_supply_capacity"}` twice, was refused, and gave up.
- **6 Dec 2026:** First version. `health`, `alerts`, `targets_down`, `uptime` and `query`, with optional basic auth or a bearer token.
