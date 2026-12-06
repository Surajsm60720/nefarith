---
title: Uptime Kuma
id: uptimekuma
status: available
category: Homelab
token: none with a status page; an API key for every monitor
since: 2026-12-06
actions:
  - status
  - incidents
---

# Uptime Kuma

Which of your services are up or down, since when, their uptime over the last day, and what went down lately, from your [Uptime Kuma](https://github.com/louislam/uptime-kuma).

Reference: Uptime Kuma's [status page routes](https://github.com/louislam/uptime-kuma/blob/master/server/routers/status-page-router.js), [heartbeat model](https://github.com/louislam/uptime-kuma/blob/master/server/model/heartbeat.js), [Prometheus metrics](https://github.com/louislam/uptime-kuma/blob/master/server/prometheus.js), and the wiki's [Prometheus API Keys](https://github.com/louislam/uptime-kuma/wiki/Prometheus-API-Keys) and [Prometheus Integration](https://github.com/louislam/uptime-kuma/wiki/Prometheus-Integration) pages.

## What you can ask

| You say | She says something like |
| --- | --- |
| "Is everything up?" | "All 12 up." |
| "Is anything down?" | "One of 12: Jellyfin, down for 20 minutes. There's an incident up: NAS disk swap." |
| "What went down overnight?" | "The NAS dropped at half past nine for 20 minutes and came back. Jellyfin's down now." |
| "How's the uptime today?" | "Everything's above 99% except Jellyfin, at 97.2%." |
| "Anything in maintenance?" | "The printer, and the router firmware window is on." |

## What it reads

There are two ways in. Use either or both.

- **A status page** (no key): only the monitors on that page, but with their history, so she can say since when and what went down lately, plus any incident pinned to the page.
- **An API key** (`/metrics`): every monitor and its uptime over a day, but no history.

With both, the key gives the full list and the page adds since when and incidents.

### `status`

No inputs.

| Field | What it is |
| --- | --- |
| `say` | One sentence: "1 of 4 down: Jellyfin (down 20 minutes). 1 pending. Incident: NAS disk swap." or "All 12 up." |
| `page` | The status page's title, with a page. |
| `counts` | How many are `up`, `down`, `pending`, in `maintenance`, and `unknown` (no beat yet). |
| `down` | Up to 15: `name`, and with a page `since` ("20 minutes ago") and `for`; `uptime24hPercent` where known. |
| `pending` | Up to 10, the same shape. Pending means it failed and Uptime Kuma is retrying before calling it down. |
| `maintenance` | Names of monitors in maintenance, up to 10. |
| `lowestUptime24h` | Up to 5 monitors under 99% over 24 hours, lowest first. |
| `up` | Names of the monitors that are up, up to 40. |
| `incident` | With a page: the newest pinned incident's `title`, `text` (up to 300 characters), `style`, `posted` and `updated`. |
| `maintenanceNow` | With a page: maintenance windows active now. |
| `note` | When only one way in answered, or there's no page: what's missing. |

### `incidents`

No inputs. With a page: `say`, the current `incident`, `maintenanceNow`, `downNow`, and `recentDowns` from each monitor's last 100 beats, newest first, up to 10: `name`, `went` ("2 hours, 30 minutes ago"), and either `back` and `lasted`, or `stillDown` and `for`. With only a key: who's down now, and a note that history needs a status page.

## What you need

Its address (with the port, usually 3001), and one of:

- **A status page.** In Uptime Kuma: **Status Pages › New Status Page**, give it a name and a slug, add the monitors you want her to see, and **Save**. The slug is the end of the page's address: for `http://192.168.1.20:3001/status/homelab` it's `homelab`. A status page is public to anyone who can reach Uptime Kuma, the same as opening it in a browser; put on it only monitors you're happy to show there.
- **An API key.** In Uptime Kuma: **Settings › API Keys › Add API Key**, give it a name and (optionally) an expiry, and copy the key it shows once. It's used only for `/metrics`, as the password of HTTP basic auth with an empty username. A key can only read metrics; it can't change monitors.

On the owner's homelab (checked 6 Dec 2026, `http://100.75.221.109:3001`), there's no status page yet (`/api/status-page/default` and the usual names answer "Status Page Not Found") and `/metrics` asks for a key. So one of the two has to be set up before she can read it.

## Setting it up

1. Open **Settings › Connections › Connectors › Uptime Kuma** and turn it on.
2. Type its **Address**, like `http://192.168.1.20:3001`, and press Return.
3. Make a status page in Uptime Kuma (above) and type its slug in **Status page slug**. Or make an API key and paste it in **API key**: it goes to the Keychain.
4. Press **Check**. It shows something like "Homelab: 1 of 4 down: Jellyfin (down 20 minutes)." or "All 12 up."

In a browser, the address and slug are typed on the page. The API key can't be: set `NEF_CONNECTOR_UPTIMEKUMA_API_KEY` where the hub runs and restart the hub. Once a key is set, the address can only be changed in the Mac app (or `NEF_CONNECTOR_UPTIMEKUMA_URL`), so a page can't send the key somewhere else.

## Under the hood

- **Endpoints (GET only):** `/api/status-page/<slug>` and `/api/status-page/heartbeat/<slug>` with a slug; `/metrics` with a key (`Authorization: Basic` of `:<key>`). Uptime Kuma itself caches the page 5 minutes and the heartbeats 1 minute, so the connector keeps no cache of its own.
- **Reading them:** heartbeat status 0 is down, 1 up, 2 pending, 3 maintenance; a monitor's state is its latest beat, and "since" is the first beat of the run it's in. Times are UTC. Uptime Kuma 1.x sends one pinned `incident`, 2.x an `incidents` list; both are read. From `/metrics`: `monitor_status`, `monitor_uptime_ratio` (window `1d`, 2.x), `monitor_response_time` and `monitor_cert_days_remaining`, matched to the page's monitors by `monitor_id` (2.x), or by `monitor_name` when there's no id (1.x), so two monitors with the same name stay apart.
- **Timeout:** 10 seconds per call, set by the gateway.
- **Size:** about 4,000 characters per result; lists are capped as above.
- **Shaping:** names and incident text cut to one line; a slug pasted as a whole address is cut to its last part, and must be letters, digits and dashes.

## Privacy and safety

- **What leaves the Mac:** nothing beyond your network: requests go to your Uptime Kuma's address.
- **Where the token lives:** the API key in the macOS Keychain (Mac app) or the hub's environment, held in memory by the hub, never shown again, cut out of any error.
- **What's logged:** the call's line in the hub's log. Not the key, not the monitors.
- **What it can never do:** change monitors, pause them or post incidents. It only reads.

## Limits and known issues

- Without a status page there's no since-when and no history; without a key, only the monitors on the page.
- Recent downs come from each monitor's last 100 beats, so a monitor that checks every 20 seconds shows about the last half hour, one that checks every 5 minutes about 8 hours.
- Uptime over 24 hours from `/metrics` needs Uptime Kuma 2.x; with 1.x it comes from the status page.
- A monitor's `msg` (why it failed) isn't public on a status page, so she can say it's down but not why.

## Troubleshooting

| You see or hear | What it means | What to do |
| --- | --- | --- |
| **Off.** | It's switched off. | Turn it on in Settings › Connections. |
| **Needs its address.** | No address yet. | Type it, with the port. |
| "Uptime Kuma needs a status page slug or an API key…" | Neither is set. | Make a status page or an API key (above). |
| "there's no status page "…" on it" | The slug is wrong, or the page was deleted. | Open the page in a browser and copy the end of its address. |
| "the API key was refused" | The key is wrong, inactive or expired. | Make a new one under Settings › API Keys. |
| "wasn't an Uptime Kuma status page (is the address right, with its port?)" | The address reaches something else. | Check the address and port (3001 by default). |

## Changes

- **6 Dec 2026:** First version: `status` and `incidents`, from a status page, `/metrics` with an API key, or both.
