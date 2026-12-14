# Connector logo sources

Copied from `apps/macos/Support/ConnectorLogos` (fetched 2026-12-06); see `apps/web/public/connectors/SOURCES.md` for where each came from. The build compiles the SVGs into the app's asset catalog as vectors, so nothing is rendered to PNG here. One change: each SVG's `width`/`height` is set to 48 (its `viewBox` and drawing are untouched). The asset catalog also stores bitmaps at 1×, 2× and 3× that size, and the logos are drawn at 48 pt at most; at Uptime Kuma's own 640 px those bitmaps alone were 0.76 MB of the app.

| File | Source |
|---|---|
| `anilist.png` | https://anilist.co/img/icons/android-chrome-512x512.png |
| `lifeos.png` | The owner's own LifeOS app icon (`LifeOS/Resources/Assets.xcassets/AppIcon.appiconset/AppIcon-Any.png` in the LifeOS project), scaled to 192 px |
| `myanimelist.svg` | https://cdn.myanimelist.net/images/favicon.svg |
| `github.svg` | https://brand.github.com/GitHub_Logos.zip (`SVG/GitHub_Invertocat_Black.svg`), linked from https://github.com/logos |
| `github-dark.svg` | https://brand.github.com/GitHub_Logos.zip (`SVG/GitHub_Invertocat_White.svg`) |
| `prometheus.svg` | https://raw.githubusercontent.com/cncf/artwork/main/projects/prometheus/icon/color/prometheus-icon-color.svg |
| `grafana.svg` | https://raw.githubusercontent.com/grafana/grafana/main/public/img/grafana_icon.svg |
| `gmail.svg` | https://www.gstatic.com/images/branding/productlogos/gmail_2020q4/v11/192px.svg |
| `google-calendar.svg` | https://www.gstatic.com/images/branding/productlogos/calendar_2020q4/v13/192px.svg |
| `uptimekuma.svg` | https://raw.githubusercontent.com/louislam/uptime-kuma/master/public/icon.svg (Louis Lam; fetched 2026-12-06 at commit d8e08ffb17a8) |

Apple Calendar and System have no files: the Mac shows the Calendar and Activity Monitor icons from macOS, and the iPhone draws look-alikes in `screens/settings/ConnectorIcon.tsx` (a white page with today's weekday in red over the date, and a dark panel with a green `waveform.path.ecg` trace). Weather and anything else without art keep a symbol tile.
