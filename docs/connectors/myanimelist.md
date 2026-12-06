---
title: MyAnimeList
id: myanimelist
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

# MyAnimeList

What you're watching on MyAnimeList, your list, what changed lately, your stats and anime lookups, with the same answers as AniList.

Reference: [MyAnimeList API v2](https://myanimelist.net/apiconfig/references/api/v2), [MyAnimeList authorization](https://myanimelist.net/apiconfig/references/authorization).

## What you can ask

| You say | She says something like |
| --- | --- |
| "What am I watching right now?" | "Five shows. You're furthest along in Apothecary Diaries, 20 of 24." |
| "When's the next Apothecary Diaries?" | "It airs Saturdays at 00:25 Japan time." |
| "What did I finish lately?" | She reads your Completed list and picks out the ones you scored highly. |
| "How long is Monster?" | "74 episodes. It finished airing; it started in spring 2004." |
| "What kind of anime do I like?" | "Mostly drama and mystery. Your mean score is 7.9." |

## What it reads

The actions have the same names and give answers in the same shape as [AniList](anilist.md), so she doesn't need to know which site you use. Titles come in English where MyAnimeList has one, otherwise its main (romaji) title, with the Japanese title beside it (`native`). Scores are out of 10.

### `watching`

Your Watching entries, most recently updated first, up to 12 (`more: true` when there are others). Each has `title`, `native`, `status` (`rewatching` for a rewatch), `progress` (`"20 / 24"`, or `"20 / ?"`), your `score` (left out when unscored), `airs` (the weekly broadcast slot in Japan time, for shows still airing) and `updated` (the day you last changed it).

### `list`

Inputs: `status`, one of `watching`, `planning`, `completed`, `paused`, `dropped`, `rewatching`; optionally `limit`, 1 to 20 (default 10).

Your entries with that status, most recently updated first. The statuses map to MyAnimeList's own: `watching` → `watching`, `planning` → `plan_to_watch`, `completed` → `completed`, `paused` → `on_hold`, `dropped` → `dropped`. MyAnimeList has no rewatching status, only a rewatching flag, so `rewatching` looks through your 100 most recently updated entries for it.

### `airing`

MyAnimeList doesn't publish episode air times, so this only says so, and points her to AniList's `airing` if AniList is on. For a show you're watching, `watching` still gives its weekly broadcast slot.

### `updates`

The 8 entries you changed most recently, with status, progress, score and the day.

### `search`

Inputs: `query`, a title.

Up to three matches: format (TV, Movie, OVA…), episode count, airing status, season, average score out of 10 and up to five genres. This one doesn't use your account: it's sent with your client ID, not your token.

### `stats`

Your anime totals from MyAnimeList (titles, episodes, days watched, mean score, how many in each status), and your five most-watched genres with your mean score for each. MyAnimeList doesn't give genre stats, so those are counted from your 300 most recently updated entries, leaving out plan-to-watch.

## What you need

- **A MyAnimeList account.**
- **A client ID of your own.** MyAnimeList asks every app for one.

To get a client ID:

1. Sign in to MyAnimeList and open the [API page](https://myanimelist.net/apiconfig).
2. Choose **Create ID** and fill in the form:
   - **App Name:** anything; it's only for you.
   - **App Type:** **other**. That type has no client secret, which suits an app on your own Mac. (**web** works too, but then MyAnimeList also issues a client secret; see step 3.)
   - **App Redirect URL:** exactly `nefarith://oauth/mal`. The Mac app sends this same address when it signs in, so a typo here makes sign-in fail.
   - **Homepage URL**, **App Description**, **Name / Company Name** and **Purpose of Use:** fill in anything honest (your profile page, "personal assistant", your name); choose **non-commercial**.
3. Submit, open the app's page and copy the **Client ID**. If MyAnimeList shows a **Client Secret** too, paste it beside the client ID under **Setup**: the Mac app sends it with every sign-in and refresh, and keeps it in the Keychain; the hub never sends it anywhere. If there's none, leave that field empty.

## Setting it up

1. Open **Settings › Connections › Connectors › MyAnimeList** in the Mac app.
2. Paste your client ID (and client secret, if you have one) under **Setup**.
3. Press **Sign in**. MyAnimeList opens in a sign-in window; allow Nefarith.
4. Turn MyAnimeList on and press **Check**. It says **Signed in as** your MyAnimeList name.

Once you're signed in, her context shows it like this:

```
[connectors] MyAnimeList (on: @yourname): watching, list, airing, updates, search, stats
```

## Under the hood

- **Sign-in:** MyAnimeList's authorization code flow with PKCE, which only supports the `plain` method. The Mac app opens `https://myanimelist.net/v1/oauth2/authorize` with a fresh code verifier and `state`, and MyAnimeList sends the code back to `nefarith://oauth/mal`. The app checks the `state`, then posts the code, the verifier and the same redirect (plus the client secret, when you saved one) to `https://myanimelist.net/v1/oauth2/token`. Each refresh brings a new refresh token, which replaces the old one; when MyAnimeList refuses a refresh, the account shows **Sign in again**. The Mac app keeps the refresh token in the Keychain and refreshes the access token before it runs out (MyAnimeList's docs say an hour; their example token says about 28 days, so the Mac app goes by the `expires_in` it's given). There are no scopes to choose.
- **Endpoint:** MyAnimeList's API v2 at `https://api.myanimelist.net/v2`, GET only, with the token as `Authorization: Bearer …`. Your list comes from `GET /users/@me/animelist` (with `status`, `sort=list_updated_at`, `limit` and `fields=list_status,num_episodes,alternative_titles,status,broadcast`), you and your stats from `GET /users/@me` (`fields=picture` or `fields=anime_statistics`), and search from `GET /anime?q=…&limit=3`, sent with your client ID in the `X-MAL-CLIENT-ID` header instead of your token.
- **Who you are:** your MyAnimeList id, name and picture when you sign in. The id is the account id the hub keeps.
- **Pacing:** MyAnimeList doesn't publish a rate limit. It says 403 means it detected too many requests; she's told that plainly. A 429 is waited out once if its `Retry-After` fits in 5 seconds; a longer wait is told to her in words, and nothing more is sent until it's over.
- **Caching:** answers are kept for 60 seconds per account; search answers are shared. Failures aren't kept.
- **Timeout:** 10 seconds per call, set by the gateway.
- **Size:** a full `watching` answer stays under 4,000 characters.
- **Shaping:** answers are reshaped to match AniList's, then wrapped as outside data before she reads them.

## Privacy and safety

- **What leaves the Mac:** your token (or, for search, your client ID) and the requests above go to MyAnimeList. The fields she reads go to the chat model as part of that reply.
- **Where the tokens live:** in your Mac's Keychain. The Mac app hands the short-lived access token to the hub, which holds it in memory only and sends it only to `api.myanimelist.net`. The refresh token never leaves the Mac app.
- **What's logged:** one line per call in the hub's log. Not the results, not the token.
- **What it can never do:** change your list. MyAnimeList's sign-in has one permission that could, so this connector only ever sends GET requests, and the gateway refuses anything that isn't a read.

## Limits and known issues

- No airing schedule; the weekly broadcast slot is the closest it has.
- One MyAnimeList account at a time.
- `watching` and `list` show the 12 or 20 most recently updated; counts in `stats` are the full ones.

## Troubleshooting

| You see or hear | What it means | What to do |
| --- | --- | --- |
| **Off.** | It's switched off. | Turn it on. |
| **Needs its address.** | The client ID is missing. | Paste it under **Setup**. |
| **Not signed in.** | Nobody has signed in yet. | Press **Sign in**. |
| "MyAnimeList needs a moment: the sign-in for @yourname is being renewed." | MyAnimeList said the token expired (a 401); the Mac app is refreshing it. | Ask again shortly. If it says to sign in again, do that. |
| "MyAnimeList couldn't be read: MyAnimeList refused the request; it may be limiting requests." | A 403, which MyAnimeList uses when it sees too many requests. | Ask again in a minute. |
| "MyAnimeList didn't answer in time." | No answer in 10 seconds. | Ask again in a minute. |
| "MyAnimeList couldn't be read: …" | MyAnimeList answered with an error; the rest of the line is its message and HTTP status. | Press **Check** after fixing it. |

## Changes

- **6 Dec 2026:** First version. Sign-in with MyAnimeList's authorization code flow and PKCE (your own client ID). Read actions `watching`, `list`, `airing` (says it can't), `updates`, `search` and `stats`, kept for 60 seconds.
