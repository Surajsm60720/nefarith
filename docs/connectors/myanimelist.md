---
title: MyAnimeList
id: myanimelist
status: planned
category: Anime and manga
token: client ID
planned_for: M2
actions:
  - watching
  - list
  - search
---

# MyAnimeList

What you're watching on MyAnimeList, your list, and anime lookups, with the same answers as AniList.

> **Planned.** This connector isn't built yet. This page describes the plan, and details may change when it's built.

Reference: [MyAnimeList API v2](https://myanimelist.net/apiconfig/references/api/v2), [MyAnimeList authorization](https://myanimelist.net/apiconfig/references/authorization).

## What you can ask

| You say | She says something like |
| --- | --- |
| "What am I watching right now?" | "Five shows. You're furthest along in Apothecary Diaries, 20 of 24." |
| "What did I finish this year?" | She reads your Completed list and picks out the ones she knows you liked. |
| "How long is Monster?" | "74 episodes. It finished airing in 2005." |

## What it reads

The actions have the same names and give answers in the same shape as [AniList](anilist.md), so she doesn't need to know which site you use.

### `watching`

Everything on your list marked Watching, with your progress.

### `list`

Inputs: `status`, and optionally `limit`. Your titles with that status, with your score and progress. MyAnimeList's own status names are `watching`, `completed`, `on_hold`, `dropped` and `plan_to_watch`; the connector maps them to the same names AniList uses.

### `search`

Inputs: `query`, a title. A title's format, episode count, status, season, average score and genres.

There's no `airing` action. MyAnimeList's API has no airing schedule. If AniList is also on, she can look the same title up there.

## What you need

- **Your MyAnimeList username.** Your list needs to be public.
- **A client ID.** MyAnimeList asks every app for one, even to read public data. It isn't tied to your password and can only read what's public.

To get a client ID:

1. Sign in to MyAnimeList and open the [API page](https://myanimelist.net/apiconfig).
2. Choose **Create ID** and fill in the form. Any app name works; it's only for you.
3. Copy the **Client ID**. You don't need the client secret.

Reading a private list needs a full sign-in instead (MyAnimeList's OAuth with PKCE, which only supports the `plain` method). That's left for later.

## Setting it up

1. Open **Settings › Connections** in the Mac app.
2. Turn on **MyAnimeList**.
3. Type your username and press Return.
4. Paste the client ID into the token field.
5. Press **Check**.

If you use both AniList and MyAnimeList, you'll choose which is your main list. She reads from the main one and uses the other only for what it alone has. How you choose isn't decided yet.

## Under the hood

- **Endpoint:** MyAnimeList's API v2 at `https://api.myanimelist.net/v2`. Your list comes from `GET /users/{username}/animelist` with a status filter, and search from `GET /anime?q=…`. Every request carries your client ID in the `X-MAL-CLIENT-ID` header.
- **Timeout:** 10 seconds per call, set by the gateway.
- **Size:** about 4,000 characters per result. The connector asks for the fields it needs (`list_status`, `num_episodes` and so on) rather than whole entries.
- **Shaping:** answers are reshaped to match AniList's, then wrapped as outside data before she reads them.

Pacing and caching aren't settled yet. MyAnimeList doesn't publish a rate limit in its API reference.

## Privacy and safety

- **What leaves the Mac:** your username, your client ID and the query go to MyAnimeList. The fields she reads go to the chat model as part of that reply.
- **Where the client ID lives:** in your Mac's Keychain, like any token.
- **What's logged:** one line per call in the hub's log. Not the results, not the client ID.
- **What it can never do:** change your list. A client ID alone can't, and only reads run.

## Limits and known issues

- Public lists only, until private-list sign-in is added.
- No airing schedule.
- MyAnimeList hides some adult titles from API results by default.

## Troubleshooting

| You see or hear | What it means | What to do |
| --- | --- | --- |
| **Off.** | It's switched off. | Turn it on. |
| **Needs a token.** | The client ID is missing. | Paste it in Settings › Connections. |
| **Needs its address.** | The username is missing. | Type your username. |
| "MyAnimeList didn't answer in time." | No answer in 10 seconds. | Ask again in a minute. |
| "MyAnimeList couldn't be read: …" | MyAnimeList answered with an error. | A wrong client ID or a private list are the usual causes. |

## Changes

None yet. It's planned.
