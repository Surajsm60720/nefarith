---
title: AniList
id: anilist
status: planned
category: Anime and manga
token: optional
planned_for: M2
actions:
  - watching
  - list
  - airing
  - search
  - stats
---

# AniList

What you're watching on AniList, what airs next, your list and your stats.

> **Planned.** This connector isn't built yet. This page describes the plan, and details may change when it's built.

Reference: [AniList API docs](https://docs.anilist.co/), [rate limiting](https://docs.anilist.co/guide/rate-limiting), [authentication](https://docs.anilist.co/guide/auth/).

## What you can ask

| You say | She says something like |
| --- | --- |
| "What airs tonight?" | "Two of yours air tonight: Frieren at 11 and Dandadan at 1." |
| "Am I behind on anything?" | "You're four behind on Dungeon Meshi." |
| "What's on my plan-to-watch?" | "Eleven things, starting with Pluto and Mononoke." |
| "Is Kaiju No. 8 any good?" | "It's a 12-episode TV series from spring 2024, averaging 78. Action and sci-fi." |
| "What kind of anime do I like?" | "Mostly fantasy and slice of life. Your mean score is 7.6." Sunny may use this to suggest something. |

## What it reads

### `watching`

Everything on your list marked Watching, with your progress (for example `5 / 12`) and when the next episode airs.

### `list`

Inputs: `status` (one of `watching`, `planning`, `completed`, `paused`, `dropped`), and optionally `limit`.

For each title: its name, your score and your progress.

### `airing`

Inputs: optionally `days`, from 1 to 7.

Episodes of shows you're watching that air in the next that many days, with their times.

### `search`

Inputs: `query`, a title.

A title's format (TV, film, OVA…), episode count, status, season, average score and genres. This one doesn't use your account.

### `stats`

Your totals, mean score and top genres. This is what suggestions are built on.

Titles come in English where AniList has an English title, otherwise in romaji. When she's answering in Japanese, she uses the native title.

## What you need

- **Your AniList username.** Enough on its own if your list is public.
- **A token, only if your list is private.** AniList tokens last one year from when they're made and can't be refreshed, so you'll make a new one each year.

To get a token:

1. On AniList, go to **Settings › Developer** and create a new client. Set its redirect URL to `https://anilist.co/api/v2/oauth/pin`.
2. Open `https://anilist.co/api/v2/oauth/authorize?client_id=YOUR_CLIENT_ID&response_type=token` in your browser, with your client's ID in place of `YOUR_CLIENT_ID`, and approve it.
3. AniList shows the token on its page. Copy it.

AniList tokens have no permission levels: a token gives nearly full access to your account, including editing your list. Nefarith only ever sends read queries with it, and the gateway refuses anything that isn't a read. Still, treat the token like a password.

## Setting it up

1. Open **Settings › Connections** in the Mac app.
2. Turn on **AniList**.
3. Type your username in its field and press Return.
4. If your list is private, paste the token into the token field.
5. Press **Check**.

## Under the hood

- **Endpoint:** AniList's GraphQL API at `https://graphql.anilist.co`. Each action is one fixed query; she can't write her own.
- **Pacing:** AniList documents a limit of 90 requests a minute, and says the API is currently limited to 30 while it's in a degraded state. The connector reads the `X-RateLimit-Limit` and `X-RateLimit-Remaining` headers on each answer and paces itself to them. If AniList answers 429 (too many requests), it waits for the time in the `Retry-After` header before trying again.
- **Caching:** answers are kept for 60 seconds, so asking twice in a row reads once.
- **Timeout:** 10 seconds per call, set by the gateway.
- **Size:** about 4,000 characters per result. Each query asks only for the fields listed above, not whole entries.
- **Shaping:** the result is JSON wrapped as outside data before she reads it.

## Privacy and safety

- **What leaves the Mac:** your username and the query go to AniList. The fields she reads go to the chat model as part of that reply.
- **Where the token lives:** in your Mac's Keychain. The hub holds it in memory and sends it only to AniList's address.
- **What's logged:** one line per call in the hub's log (action, inputs, whether it worked, how long it took). Not the results, not the token.
- **What it can never do:** change your list, scores or progress, post activity, or follow anyone. Only reads run.

## Limits and known issues

- Anime only at first. Manga isn't in the plan yet.
- A private list without a token can't be read; she says so plainly instead of answering from nothing.
- A renamed or deleted account stops working until you update the username.
- Airing times come from AniList's schedule and can be wrong when a broadcast moves.

## Troubleshooting

The exact messages are written when the connector is built. These come from the gateway and apply already:

| You see or hear | What it means | What to do |
| --- | --- | --- |
| **Off.** / "AniList is off. The owner can turn it on in Settings › Connections." | It's switched off. | Turn it on. |
| **Needs a token.** | The connector is waiting for a token. How an optional token shows here is decided when it's built. | Paste one in Settings › Connections, or check the username if your list is public. |
| **Needs its address.** | The username is missing. (The same message covers any required field, not only addresses.) | Type your username in its field. |
| "AniList didn't answer in time." | No answer in 10 seconds. | Ask again in a minute. If it keeps happening, AniList may be having trouble. |
| "AniList couldn't be read: …" | AniList answered with an error. | Read the rest of the line; press Check after fixing it. |

## Changes

None yet. It's planned.
