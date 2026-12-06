---
title: AniList
id: anilist
status: available
category: Anime and manga
token: sign-in (client ID)
since: 2026-12-06
actions:
  - watching
  - list
  - airing
  - updates
  - search
  - stats
---

# AniList

What you're watching on AniList, what airs next, your list, what changed lately and your stats.

Reference: [AniList API docs](https://docs.anilist.co/), [implicit grant](https://docs.anilist.co/guide/auth/implicit), [rate limiting](https://docs.anilist.co/guide/rate-limiting).

## What you can ask

| You say | She says something like |
| --- | --- |
| "What airs tonight?" | "Two of yours air tonight: Frieren at 11 and Dandadan at 1." |
| "Am I behind on anything?" | "You're two behind on Frieren." |
| "What am I watching?" | "Five shows. You're furthest along in Apothecary Diaries, 20 of 24." |
| "What's on my plan-to-watch?" | "Eleven things, starting with Pluto and Mononoke." |
| "What did I update lately?" | "You watched episode 5 of Frieren an hour ago." |
| "Is Kaiju No. 8 any good?" | "It's a 12-episode TV series from spring 2024, averaging 7.8. Action and sci-fi." |
| "What kind of anime do I like?" | "Mostly fantasy and slice of life. Your mean score is 7.6." |

## What it reads

Every result is kept small: only the fields below, and fields AniList doesn't know are left out. Titles come in English where AniList has one, otherwise in romaji, with the native title beside it (`native`) for answers in Japanese. Scores are out of 10, whatever scoring system you use on AniList.

### `watching`

Your Watching and Rewatching entries, most recently updated first, up to 12 (`more` says how many weren't shown). Each has `title`, `native`, `status`, `progress` (`"5 / 28"`, or `"5 / ?"` when the episode count isn't known), your `score` (left out when unscored), `nextEpisode` (episode number, local time and how long until it airs) while it's airing, `behind` (aired episodes you haven't watched) and `updated` (the day you last changed it).

### `list`

Inputs: `status`, one of `watching`, `planning`, `completed`, `paused`, `dropped`, `rewatching`; optionally `limit`, 1 to 20 (default 10).

Your entries with that status, most recently updated first, in the same shape as `watching` without the next episode. The statuses map to AniList's own: `watching` → Current, `planning` → Planning, `completed` → Completed, `paused` → Paused, `dropped` → Dropped, `rewatching` → Repeating.

### `airing`

Inputs: optionally `days`, from 1 to 7 (default 1).

Episodes of shows you're watching or rewatching that air in the next that many days, soonest first: title, episode number, episode count, local time, how long until it airs, and how many you're behind before it.

### `updates`

The 8 entries you changed most recently (status, progress, score, day) and your 6 latest list activities ("watched episode 5", with the title and time).

### `search`

Inputs: `query`, a title.

Up to three matches: format (TV, Movie, OVA…), episode count, airing status, season, average score out of 10 and up to five genres. Adult titles are left out. This one doesn't use your account: your token isn't sent with it.

### `stats`

Your anime totals: how many titles, episodes watched, days watched, mean score, how many in each status, and your five most-watched genres with your mean score for each. This is what suggestions are built on.

## What you need

- **An AniList account.**
- **A client ID of your own.** Nefarith signs in with it; there's no shared one.

To get a client ID:

1. On AniList, go to **Settings › Developer** and choose **Create New Client**.
2. Give it any name, and set its **Redirect URL** to exactly `nefarith://oauth/anilist`.
3. Save, and copy the **ID** it shows. You don't need the client secret.

AniList apps can't be deleted once made, so one is enough for every Mac you use.

## Setting it up

1. Open **Settings › Connections › Connectors › AniList** in the Mac app.
2. Paste your client ID under **Setup**.
3. Press **Sign in**. AniList opens in a sign-in window; approve Nefarith.
4. Turn AniList on and press **Check**. It says **Signed in as** your AniList name.

Once you're signed in, her context shows it like this:

```
[connectors] AniList (on: @yourname): watching, list, airing, updates, search, stats
```

## Under the hood

- **Sign-in:** AniList's implicit grant. The Mac app opens `https://anilist.co/api/v2/oauth/authorize?client_id=…&response_type=token`, and AniList sends the access token back to `nefarith://oauth/anilist` in the URL fragment. No `redirect_uri` is sent: AniList uses the one saved on your client. AniList tokens last one year (the app goes by the `expires_in` AniList gives, or the token's own expiry) and can't be refreshed, so when one runs out, or AniList stops accepting it, the account shows **Sign in again**. There are no scopes to choose.
- **Endpoint:** AniList's GraphQL API, `POST https://graphql.anilist.co`, with the token as `Authorization: Bearer …`. Each action is a fixed query (none of them a mutation); she can't write her own. `airing` is two reads: your watching list (kept for a minute), then the airing schedule for those shows.
- **Who you are:** `Viewer { id name avatar }` when you sign in. Your AniList user id is the account id the hub keeps; your name is shown as the account.
- **Pacing:** AniList documents 90 requests a minute, and 30 while its API is degraded (it was at 30 on 6 Dec 2026). The connector reads `X-RateLimit-Limit` and `X-RateLimit-Remaining` on every answer and, with two or fewer left, spaces the next request evenly across the minute. On a 429 it waits the `Retry-After` seconds (or until `X-RateLimit-Reset`) and tries once more, but only when that fits in 5 seconds. A longer wait is told to her in words, and nothing more is sent to AniList until it's over.
- **Caching:** answers are kept for 60 seconds per account, so asking twice in a row reads once. Search answers are shared, since they don't depend on your account. Failures aren't kept.
- **Timeout:** 10 seconds per call, set by the gateway.
- **Size:** a full `watching` answer stays under 4,000 characters.
- **Shaping:** the result is JSON wrapped as outside data before she reads it.

## Privacy and safety

- **What leaves the Mac:** your token and the fixed queries go to AniList. The fields she reads go to the chat model as part of that reply.
- **Where the token lives:** in your Mac's Keychain. The Mac app hands it to the hub, which holds it in memory only and sends it only to `graphql.anilist.co`. It's never written to Nefarith's database.
- **What's logged:** one line per call in the hub's log (action, inputs, whether it worked, how long it took). Not the results, not the token.
- **What it can never do:** change your list, scores or progress, post activity, or follow anyone. AniList tokens have no permission levels, so a token could do those things; this connector only ever sends read queries, and the gateway refuses anything that isn't a read.

## Limits and known issues

- Anime only. Manga isn't read.
- One AniList account at a time.
- Airing times come from AniList's schedule and can be wrong when a broadcast moves.
- `stats` mean scores are converted to a 10-point scale when AniList sends them on its 100-point scale.

## Troubleshooting

| You see or hear | What it means | What to do |
| --- | --- | --- |
| **Off.** / "AniList is off. The owner can turn it on in Settings › Connections." | It's switched off. | Turn it on. |
| **Needs its address.** | The client ID is missing. | Paste it under **Setup**. |
| **Not signed in.** / "AniList isn't signed in…" | Nobody has signed in yet. | Press **Sign in**. |
| "AniList needs a moment: the sign-in for @yourname is being renewed." | AniList said the token isn't good any more (a 401), or the hub restarted before the Mac app sent it. | AniList tokens can't be refreshed, so the account shows **Sign in again** in the Mac app. Sign in again. |
| "AniList couldn't be read: AniList asked for a pause (too many requests). Try again in about 30 seconds." | AniList's rate limit was hit. | Ask again after that long. |
| "AniList didn't answer in time." | No answer in 10 seconds. | Ask again in a minute. If it keeps happening, AniList may be having trouble. |
| "AniList couldn't be read: …" | AniList answered with an error; the rest of the line is AniList's message and HTTP status. | Press **Check** after fixing it. |

## Changes

- **6 Dec 2026:** First version. Sign-in with AniList's implicit grant (your own client ID). Read actions `watching`, `list`, `airing`, `updates`, `search` and `stats`, paced to AniList's rate-limit headers and kept for 60 seconds.
