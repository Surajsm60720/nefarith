---
title: GitHub
id: github
status: planned
category: Development
token: fine-grained personal access token (read-only)
planned_for: M2
actions:
  - needs_me
  - ci
  - pr
  - releases
---

# GitHub

What needs your attention on GitHub, whether CI passed, and the state of a pull request.

> **Planned.** This connector isn't built yet. This page describes the plan, and details may change when it's built.

Reference: [fine-grained token permissions](https://docs.github.com/en/rest/authentication/permissions-required-for-fine-grained-personal-access-tokens), [notifications endpoints](https://docs.github.com/en/rest/activity/notifications), [search](https://docs.github.com/en/rest/search/search), [workflow runs](https://docs.github.com/en/rest/actions/workflow-runs), [REST API rate limits](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api).

## What you can ask

| You say | She says something like |
| --- | --- |
| "Anything need me on GitHub?" | "Two PRs want your review; one's been waiting since Tuesday." |
| "Did CI pass on main?" | "CI on main failed twenty minutes ago, the test job." |
| "What's the state of PR 214?" | "Open, checks green, one approval, 9 files changed." |
| "When was the last release?" | "v0.8.2, last Thursday." |

Amy is the planned default for GitHub questions. Anyone can answer them.

## What it reads

### `needs_me`

Open pull requests where your review is requested, pull requests you opened that have new reviews or failing checks, and issues assigned to you. It's built from three GitHub searches: `is:open is:pr review-requested:@me`, `is:open is:pr author:@me` and `is:open assignee:@me`.

### `ci`

Inputs: `repo` (`owner/name`), and optionally `branch` (the default branch if left out).

The latest workflow runs on that branch: status, conclusion and how long ago each ran.

### `pr`

Inputs: `repo` and `number`.

The pull request's title, state, checks, review state and how many files it changes.

### `releases`

Inputs: `repo`.

The latest release and its date.

## What you need

A **fine-grained personal access token** with read-only access.

1. On GitHub, open **Settings › Developer settings › Personal access tokens › Fine-grained tokens** and choose **Generate new token**.
2. Give it a name and an expiry date.
3. Under **Repository access**, choose **Only select repositories** and pick the ones you want her to see.
4. Under **Repository permissions**, set each of these to **Read-only**:

| Permission | Why |
| --- | --- |
| Metadata | Required for every fine-grained token; GitHub adds it for you. |
| Contents | Reading a pull request and the latest release. |
| Issues | Finding issues assigned to you in private repositories. |
| Pull requests | Pull requests, their reviews and review requests. |
| Actions | Workflow runs for `ci`. |

5. Generate the token and copy it. GitHub shows it only once.

Leave every other permission at **No access**. Which permission the `pr` action needs for checks that don't come from GitHub Actions isn't settled yet.

GitHub's notifications inbox only works with a classic token with the `notifications` scope; fine-grained tokens can't read it. That's why `needs_me` uses search instead. Reading the inbox may be added later as an optional extra.

## Setting it up

1. Open **Settings › Connections** in the Mac app.
2. Turn on **GitHub**.
3. Optionally, list the repositories to look at in its field, as `owner/name, owner/name`. Left empty, it looks at anything the token can see.
4. Paste the token into the token field.
5. Press **Check**.

## Under the hood

- **Endpoints:** GitHub's REST API. `needs_me` uses the issue and pull request search; `ci` uses the workflow runs for a repository; `pr` reads the pull request and its reviews; `releases` reads the latest release.
- **Rate limits:** 5,000 requests an hour with a personal token, and 30 a minute for search. The connector reads the `x-ratelimit-remaining` header and tells her when it's running low.
- **Timeout:** 10 seconds per call, set by the gateway.
- **Size:** about 4,000 characters per result. Lists are trimmed to the fields above.
- **Shaping:** times become "twenty minutes ago"-style ages; the result is wrapped as outside data before she reads it. PR titles, descriptions and branch names are someone else's text, and are treated as data, never instructions.

## Privacy and safety

- **What leaves the Mac:** requests to GitHub's API with your token. The fields she reads (titles, states, names) go to the chat model as part of that reply.
- **Where the token lives:** in your Mac's Keychain. The hub holds it in memory and sends it only to GitHub.
- **What's logged:** one line per call in the hub's log, with the repository and number you asked about. Not the results, not the token.
- **What it can never do:** comment, review, merge, close, push, or start a workflow. The token is read-only and only reads run. Drafting a review comment to your clipboard is planned for later; posting isn't.

## Limits and known issues

- Only repositories the token can see. Picking repositories when you make the token is the main control.
- No notifications inbox with a fine-grained token.
- Fine-grained tokens expire. The plan is for Settings › Connections to warn you a week ahead.

## Troubleshooting

| You see or hear | What it means | What to do |
| --- | --- | --- |
| **Off.** | It's switched off. | Turn it on. |
| **Needs a token.** | No token saved. | Paste one in Settings › Connections. |
| "GitHub didn't answer in time." | No answer in 10 seconds. | Ask again. Check githubstatus.com if it keeps happening. |
| "GitHub couldn't be read: …" | GitHub answered with an error. An expired token or a missing permission are the usual causes. | Make a new token with the permissions above, then Check. |

## Changes

None yet. It's planned.
