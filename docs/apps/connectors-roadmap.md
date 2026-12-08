# Connectors: what comes next

The framework (`connectors.md`) is the base: a manifest, a fixed set of read actions, one gateway, tokens kept out of the page. Each connector below is one file in `apps/hub/connectors/builtin/` plus tests. Settings › Connections and the turn context pick it up from the manifest.

The bar for each one: she can answer a spoken question in one or two sentences from one call, the call is fast (under 2 s on a normal connection), and the result is small enough to keep in context (cap about 4,000 characters, so pick fields rather than passing raw API responses).

## Framework gaps to close first

- **Optional tokens.** Today any listed secret is required (status "Needs a token."), and any secret makes the connector's addresses Mac-only. AniList's token (private lists only) and Prometheus's token or basic auth (only behind a proxy) need `optional: true` on a secret: the status stays ready without it, and only a set token pins the address to the Mac app.
- **Field-specific status text.** "Needs its address." is used for every required config field, usernames included. Say the field's label instead.

## Order

| # | Connector | Why this order | Token | Size |
| --- | --- | --- | --- | --- |
| 1 | This Mac | Proves the path with no token (part of the framework) | none | S |
| 2 | AniList | Public GraphQL, easy to test, shows the token path end to end | optional (private lists) | M |
| 3 | MyAnimeList | Same questions as AniList for MAL users; shares the result shape | client ID | S once AniList exists |
| 4 | GitHub | Daily use: what needs you, did CI pass | fine-grained token | M |
| 5 | Prometheus | Homelab health in one sentence | optional bearer / basic | M |
| 6 | Grafana | Its alerts and dashboard links on top of Prometheus | service account token | S |
| 7 | Music | No API: reads your music memories, suggests | none | S |
| 8 | Calendar | Needs the Mac bridge and Calendar access, so last in M2 | none (macOS asks) | M |

## AniList

- **API:** GraphQL at `https://graphql.anilist.co`. Public lists can be read with just a username. A private list needs a token (AniList's implicit grant; tokens last a year). The documented limit is 90 requests a minute, but AniList has run at 30 for a long time and the cap is per IP address, so read `X-RateLimit-Limit` and pace to it, wait out a 429, and cache results for 60 s.
- **Config:** `username` (text, required). **Secret:** `token` (optional; only for private lists).
- **Actions (read):**
  - `watching`: what's on your list as Watching, with progress (`5 / 12`) and the next episode's airing time.
  - `list` `{status: watching|planning|completed|paused|dropped, limit?}`: titles, score, progress.
  - `airing` `{days?: 1–7}`: episodes of shows you're watching that air in the next N days.
  - `search` `{query}`: a title's format, episodes, status, season, average score, genres (no account needed).
  - `stats`: totals, mean score, top genres. This feeds suggestions.
- **Things she can say:** "Two of yours air tonight: Frieren at 11 and Dandadan at 1." "You're four behind on Dungeon Meshi."
- **Edge cases:** title language (prefer English, fall back to romaji; in JP replies, native); private list without a token says that plainly; deleted or renamed user.

## MyAnimeList

- **API:** v2 at `https://api.myanimelist.net/v2`. Every request needs `X-MAL-CLIENT-ID` (from registering an app on MAL). With a client ID alone you can read a user's public list: `GET /users/{name}/animelist?status=watching&fields=list_status,num_episodes`. Reading your own private list (`@me`) needs OAuth with PKCE (MAL only supports the `plain` method). Leave that for later.
- **Config:** `username`. **Secret:** `client_id`.
- **Actions:** `watching`, `list`, `search`, the same names and result shape as AniList, so she doesn't need to know which one you use. MAL has no airing schedule, so `airing` stays AniList-only (look up the same title on AniList by MAL id if both are on).
- **Decision for you:** which one is your main list. If both are on, she reads from the main one and uses the other only for what it alone has.

## GitHub

- **Token:** a fine-grained personal access token, read-only. Repository access: the repos you pick. Permissions: Metadata, Contents, Issues, Pull requests, Actions (all Read). GitHub's notifications endpoints only accept classic tokens, so the actions below use search and repo endpoints instead. If you want the inbox later, that needs a classic token with the `notifications` scope; keep it optional.
- **Config:** `repos` (text, optional: `owner/name, owner/name`; empty means "anything the token can see").
- **Actions (read):**
  - `needs_me`: open PRs where your review is requested, PRs you opened with new reviews or failing checks, and issues assigned to you (search API: `is:open is:pr review-requested:@me`, `is:open is:pr author:@me`, `is:open assignee:@me`).
  - `ci` `{repo, branch?}`: the latest workflow runs on the branch (default branch if not given): status, conclusion, how long ago.
  - `pr` `{repo, number}`: title, state, checks, review state, changed-file count.
  - `releases` `{repo}`: the latest release and its date.
- **Things she can say:** "CI on main failed twenty minutes ago, the test job." "Two PRs want your review; one's been waiting since Tuesday."
- **Edge cases:** rate limit headers (5,000 an hour with a token; tell her when it's low); token expiry date (warn a week ahead in Settings › Connections).
- **Later, with the confirm spine:** draft a review comment to the clipboard (draft tier), never post.

## Homelab: Prometheus and Grafana

Two connectors, because they answer different questions: Prometheus says how things are, Grafana says what's alerting and where to look.

### Prometheus

- **API:** `GET {url}/api/v1/query`, `/api/v1/query_range`, `/api/v1/alerts`, `/api/v1/targets`. Usually no auth on a home network. If it sits behind a proxy, a bearer token or basic auth.
- **Config:** `url` (required). **Secrets:** `token` (optional), or `username` and `password` (optional).
- **Actions (read):**
  - `health`: one call that answers "is everything OK": firing alerts, targets that are down, and per-node CPU, memory and disk use from the usual node-exporter metrics. If those metrics aren't there, it says so instead of guessing.
  - `alerts`: the firing alerts with their labels and how long they've fired.
  - `targets_down`: jobs and instances that are down, and since when.
  - `query` `{promql, range?: "1h"|"6h"|"24h"}`: any PromQL, for questions the fixed ones don't cover. Results are capped to 20 series, and a range is downsampled to about 30 points.
- **Things she can say:** "All twelve targets are up. The NAS is at 91% disk." "One alert: the Postgres exporter has been down for 40 minutes."

### Grafana

- **API:** service account token with the Viewer role. `GET /api/search?type=dash-db` (dashboards), `GET /api/prometheus/grafana/api/v1/alerts` (Grafana-managed alerts), `GET /api/annotations?from=…` (recent events).
- **Config:** `url`. **Secret:** `token`.
- **Actions (read):** `alerts`, `dashboards` `{query?}` (title, folder, URL), `recent` `{hours?}` (annotations such as deploys and restarts).
- **Plays well with the bridges:** "open the NAS dashboard" means look up the URL here, then open it in the browser through the existing Mac action. The connector only reads; opening stays a bridge action.

### Later: hearing about it without asking

The most useful homelab feature is her saying "the NAS just went down" without being asked. That's a watcher, a new tier on top of read. The hub polls a read action on a schedule, keeps the last state, and on a change hands the event to the companion who'd say it, out loud, like a reminder. It reuses the reminder delivery (window closed, screen locked, quiet hours). It needs its own design pass: how often, quiet hours, how to stop one repeating. It's worth doing right after Prometheus and AniList airing times, which both benefit.

## Music (r17)

No outside service. It reads `music.*` memories (genres, artists, what you skip) and suggests. It proves the memory side of connectors. Pair it later with Last.fm (below) for what you actually play.

## Calendar (r14)

EventKit lives in the Mac app, so this is a connector whose adapter asks the Mac over the existing bridge channel (`mac-results.ts` style: an id, a deadline, a reply). macOS asks for Calendar access the first time; the connector shows "Needs Calendar access" until then. Read only: today, next N days, free time between two times.

## Plugins: what else fits

A good plugin here answers a spoken question from one small read, has a personal angle (your list, your servers, your progress), and gives the companions something to react to. Ranked by how well they fit:

| Idea | Why it fits | API |
| --- | --- | --- |
| WaniKani | Japanese practice pairs with the JP replies: "forty reviews waiting, want to do them before dinner?" | REST v2, token |
| Anki (AnkiConnect) | Due cards, today's count; local, no account | localhost HTTP from the AnkiConnect add-on |
| Weather (Open-Meteo) | "Do I need an umbrella?"; no key | REST, free, no key |
| Last.fm or ListenBrainz | What you really listen to; makes music suggestions honest | REST, API key or token |
| Trakt | Films and non-anime TV, the AniList of everything else | REST, OAuth |
| Home Assistant | Lights, sensors, "is the door locked"; read now, toggles later with confirm | REST, long-lived token |
| Uptime Kuma | Simple homelab status for people without Prometheus | status page JSON |
| Proxmox | VMs and containers up or down, node load | REST, API token |
| Jellyfin or Plex | "Continue watching", what's new in the library | REST, token |
| Steam | Recently played, backlog, wishlist sales | Web API key |
| RSS / Atom | Any feed: blogs, YouTube channels, Letterboxd diary, release notes | none |
| Readwise | A highlight for the day, what you were reading | REST, token |
| Todoist or Things | Today's tasks next to reminders (Things via the Mac bridge) | REST token / AppleScript |

Some fit less well: anything that sends (mail, messages, posts) waits for the confirm spine. Screen and mail reading wait for the taint rules (M3). Services that only offer scraping are out.

### Making plugins cheap to add

Most read connectors are the same thing: one GET with a token, then pick a few fields. Three plugin kinds, in order:

1. **Declarative HTTP manifests (no code).** Built 8 Dec 2026, read-only and GET-only (no POST, XML/RSS step or pagination yet): see "Connectors from a file" in `connectors.md`. Originally: A `manifest.json` that lists actions as a request template (method, URL with `{params}`, auth header from a named secret) and a field picker (a small JSONPath subset, a row limit). The hub runs it; nothing executes. That covers Weather, WaniKani, Uptime Kuma, Steam, Readwise, Jellyfin and RSS (with an XML-to-JSON step). This is the best next step after the built-ins, because it makes most of the table above a 30-line file.
2. **MCP servers.** For anything with real logic. The hub is the MCP client. Each server is one connector, its tools are actions, and you pick which ones are allowed and at what tier. Raw MCP tool schemas never go into the Anthropic tool list.
3. **HTTP sidecars.** A small local service you run yourself; the hub POSTs `{action, params}` to it and gets JSON back. For people who'd rather write a 50-line Python server than an MCP one.

No plugin runs code inside the hub process. Downloaded plugins are manifests or addresses, never scripts.

### Giving them to the right companion

Each connector can name a companion who answers by default: Amethyst for GitHub and the homelab (careful, thorough), Sonora for anime and music suggestions, Yuri for the calendar, Capella for tasks. Nefarith already hands questions to whoever fits, so this is one manifest field (`prefers: "amy"`) and a line in the turn context. Anyone can still use any connector.
