---
title: Grafana
id: grafana
status: planned
category: Homelab
token: service account token (Viewer)
planned_for: M2
actions:
  - alerts
  - dashboards
  - recent
---

# Grafana

Grafana's alerts, links to your dashboards, and recent events such as deploys and restarts.

> **Planned.** This connector isn't built yet. This page describes the plan, and details may change when it's built.

Reference: [service accounts](https://grafana.com/docs/grafana/latest/administration/service-accounts/), [search API](https://grafana.com/docs/grafana/latest/developers/http_api/folder_dashboard_search/), [annotations API](https://grafana.com/docs/grafana/latest/developers/http_api/annotations/), [alerting API spec](https://github.com/grafana/grafana/blob/main/pkg/services/ngalert/api/tooling/post.json).

[Prometheus](prometheus.md) says how things are. Grafana says what's alerting and where to look.

## What you can ask

| You say | She says something like |
| --- | --- |
| "Is Grafana alerting on anything?" | "One alert: NAS disk over 90%, firing since this morning." |
| "Open the NAS dashboard." | She finds the dashboard's link here, then opens it in your browser. |
| "Did anything restart overnight?" | "Jellyfin restarted at 4:12. Nothing else." |

Opening the dashboard uses Nefarith's existing ability to open things on your Mac. The connector only finds the link.

## What it reads

### `alerts`

Alerts from Grafana-managed alert rules, with their state and labels.

### `dashboards`

Inputs: optionally `query`, part of a dashboard's name.

Matching dashboards: title, folder and link.

### `recent`

Inputs: optionally `hours`.

Annotations from the last few hours: deploys, restarts and anything else you or your tools mark on dashboards.

## What you need

- **Your Grafana address**, such as `http://192.168.1.20:3000`.
- **A service account token with the Viewer role.** Viewer is enough to see dashboards; it can't edit anything.

To make one (you need to be a Grafana admin):

1. In Grafana, open **Administration › Users and access › Service accounts** and choose **Add service account**.
2. Give it a name such as `nefarith` and set its role to **Viewer**. Choose **Create**.
3. Choose **Add service account token**, give it a name, and optionally set an expiry date.
4. Choose **Generate token** and copy it. Grafana shows it only once.

## Setting it up

1. Open **Settings › Connections** in the Mac app.
2. Turn on **Grafana**.
3. Type its address and press Return.
4. Paste the token into the token field.
5. Press **Check**.

## Under the hood

- **Endpoints:** `GET /api/search?type=dash-db` for dashboards, `GET /api/prometheus/grafana/api/v1/alerts` for Grafana-managed alerts, and `GET /api/annotations?from=…` for recent events. The token goes in an `Authorization: Bearer` header.
- **Timeout:** 10 seconds per call, set by the gateway.
- **Size:** about 4,000 characters per result.
- **Shaping:** only the fields above are kept; the result is wrapped as outside data before she reads it.

## Privacy and safety

- **What leaves the Mac:** requests to your Grafana server. Dashboard names, alert labels and annotation text she reads go to the chat model as part of that reply.
- **Where the token lives:** in your Mac's Keychain. The address the token goes to can only be changed in the Mac app.
- **What's logged:** one line per call in the hub's log. Not the results, not the token.
- **What it can never do:** edit dashboards, silence or change alerts, or add annotations. The token has the Viewer role and only reads run.

## Limits and known issues

- Only Grafana-managed alerts. Alerts that live in Prometheus's own Alertmanager come through the [Prometheus](prometheus.md) connector.
- The alerts endpoint is in Grafana's API specification but not in its main HTTP API pages, and older versions report states as `Normal`, `Pending` and `Alerting` rather than Prometheus's names.
- From Grafana 13, the `/api` routes are being replaced by `/apis`. They still work, but the connector may need to move.

## Troubleshooting

| You see or hear | What it means | What to do |
| --- | --- | --- |
| **Off.** | It's switched off. | Turn it on. |
| **Needs a token.** | No token saved. | Paste one in Settings › Connections. |
| **Needs its address.** | No address saved. | Type it in Settings › Connections. |
| "Grafana didn't answer in time." | No answer in 10 seconds. | Check the address opens in a browser on this Mac. |
| "Grafana couldn't be read: …" | Grafana answered with an error. | A 401 means the token is wrong or expired; make a new one. |

## Changes

None yet. It's planned.
