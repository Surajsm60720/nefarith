---
title: GitHub
id: github
status: available
category: Coding
token: sign-in with your own GitHub App (read-only)
since: 2026-12-06
actions:
  - needs_me
  - repos
  - repo_status
  - commits
  - pr
  - ci
  - workflows
---

# GitHub

Pull requests, commits, project status and CI: what needs you, whether the build passed, why it failed, and where a pull request stands.

Reference: [GitHub App user access tokens](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app), [refreshing them](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/refreshing-user-access-tokens), [registering a GitHub App](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/registering-a-github-app), [permissions per endpoint](https://docs.github.com/en/rest/authentication/permissions-required-for-github-apps), [REST rate limits](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api), [GraphQL](https://docs.github.com/en/graphql).

## What you can ask

| You say | She says something like |
| --- | --- |
| "Anything need me on GitHub?" | "One PR wants your review, Amy's 'Faster boot', waiting since yesterday. Your stage fix is approved and green." |
| "What have I been working on?" | "Nefarith, pushed half an hour ago: two open PRs, and main's CI is failing." |
| "How's nefarith doing?" | "Main is at 'feat: stage lights' from 30 minutes ago. One open PR, v0.8.2 out two days ago, CI failed on the last push." |
| "What changed on main since Monday?" | She lists the commits with who and when. |
| "What's the state of PR 7?" | "Open, Sunny asked for changes, the test check is failing, 9 files, +120 −30. It can merge once that's fixed." |
| "Why did CI fail?" | "The CI run 20 minutes ago failed in the test job, at 'Run npm test'. It took 3 minutes." |
| "Which workflows does it have?" | "CI and Release are active; the old nightly is turned off." |

A repository can be named `owner/name`, just `name` (taken as yours), or pasted as a github.com link.

## What it reads

Every action only reads. Answers are kept for 60 seconds, so asking twice in a row doesn't reach GitHub twice.

### `needs_me`

No inputs. One GraphQL request with three searches:

| Part | Search | Each item |
| --- | --- | --- |
| `reviewRequested` | `is:open is:pr archived:false review-requested:@me` | repo, number, title, updated, who opened it, draft |
| `myOpenPrs` | `is:open is:pr archived:false author:@me` | repo, number, title, updated, `review` (approved, changes_requested, review_required, none), `checks` (success, failure, pending, error, none), draft |
| `assignedIssues` | `is:open is:issue archived:false assignee:@me` | repo, number, title, updated |

Each part has a `count` (the full total) and up to 10 items, most recently updated first.

### `repos`

Input: `limit`, 1 to 20 (default 8).

Your most recently pushed repositories (owned, collaborating, or through an organisation; archived ones left out) with `openPrs`, `openIssues`, `defaultBranch`, and `ci`, the combined check state of the default branch's latest commit.

### `repo_status`

Input: `repo`.

The default branch, the description, when it was last pushed, the last 5 commits (author, first line of the message, when), open pull requests (up to 5 shown, the count up to "10+"), the latest release (or `null`), and the latest run of each workflow on the default branch. A part that couldn't be read shows `{error}` and the rest still answers.

### `commits`

Inputs: `repo`, and optionally `branch` (the default branch if left out), `since` (a date such as `2026-12-01` or an ISO time) and `limit` (1 to 30, default 10).

Each commit: short sha, author (GitHub login, else the commit's name), the message's first line, and when. An empty repository gives an empty list.

### `pr`

Inputs: `repo` and `number`.

State (open, closed, merged), draft, author, `head → base` branches, when opened and updated, `reviewDecision`, each reviewer's latest verdict (comments don't count as one), who's still asked to review, checks (overall, total, counts by result, and the failing ones by name), `mergeable` while open (mergeable, conflicting, or unknown while GitHub is still working it out), changed files, additions, deletions, comment count, and the link.

### `ci`

Inputs: `repo`, and optionally `branch` (the default branch if left out).

The last 10 GitHub Actions runs on that branch: workflow, result (the conclusion, or the status while running), sha, event, when it started, how long it took, and the link. For up to three failed runs it also reads the jobs and names the failing jobs and their failing steps.

### `workflows`

Input: `repo`.

Each workflow: name, file, state (`active`, `disabled_manually`, `disabled_inactivity`…) and its last run among the latest 100 (result, branch, when, how long), or `null` when it hasn't run lately.

## What you need

A **GitHub App** of your own, with device flow on and read-only permissions, installed on your account. It takes about five minutes and costs nothing. A GitHub App is used rather than an OAuth App because an OAuth App can only reach private repositories with the `repo` scope, which can also write; a GitHub App can be limited to reading.

1. On GitHub, open **Settings › Developer settings › GitHub Apps** and choose **New GitHub App**.
2. **GitHub App name:** anything unique, such as `nefarith-yourname`.
3. **Homepage URL:** required; your GitHub profile URL is fine.
4. **Callback URL:** leave it empty. Device flow doesn't use it.
5. Leave **Expire user authorization tokens** ticked. Nefarith refreshes tokens itself.
6. Tick **Enable Device Flow**.
7. Under **Webhook**, untick **Active**.
8. Under **Permissions › Repository permissions**, set these to **Read-only** and leave every other permission at **No access**:

| Permission | Why |
| --- | --- |
| Metadata | Always on (GitHub sets it). Lists your repositories and lets search find pull requests and issues. |
| Contents | Commits (`commits`, `repo_status`) and the latest release. |
| Pull requests | Pull requests, their reviews and review requests (`needs_me`, `pr`, `repo_status`). |
| Issues | Issues assigned to you (`needs_me`) and open issue counts (`repos`). |
| Actions | Workflows, workflow runs and their jobs and steps (`ci`, `workflows`, `repo_status`). |
| Checks | Check runs on a commit, for the checks on a pull request and a branch's CI state (`pr`, `needs_me`, `repos`). |
| Commit statuses | Statuses from CI outside GitHub Actions (Netlify, Vercel, older CI), part of the same check state. |

   No **Account permissions** are needed: your name, login and picture come from `GET /user`, which works with any user token.

9. **Where can this GitHub App be installed?** Choose **Only on this account**, then **Create GitHub App**.
10. On the app's page, copy the **Client ID** (it starts with `Iv`). You don't need a client secret or a private key.
11. Choose **Install App** on the left, install it on your account, and pick **All repositories** or the ones she may read. She only sees repositories where the app is installed. To include an organisation's repositories, install it there too (an organisation owner may need to approve).

## Setting it up

1. Open **Settings › Connections** in the Mac app, then GitHub.
2. Paste the Client ID under **Setup**.
3. Choose **Sign in**. The app shows a code: choose **Copy Code**, then **Open Page** (github.com/login/device), paste the code there and authorise. The app notices by itself; the code works for 15 minutes.
4. Your name and picture appear under **Account**. Turn GitHub on and press **Check**: "Signed in as @you."

## Under the hood

- **Sign-in (the Mac app):** device flow. `POST https://github.com/login/device/code` with the client ID; you enter the code at `https://github.com/login/device`; the app polls `POST https://github.com/login/oauth/access_token` with `grant_type=urn:ietf:params:oauth:grant-type:device_code` no faster than the `interval` GitHub gives (adding 5 seconds on `slow_down`). No client secret is needed for device flow. The user access token lasts 8 hours and the refresh token 6 months; the refresh token stays in your Keychain. Five minutes before the token runs out, the app refreshes it (`grant_type=refresh_token`, no client secret for a device-flow token) and keeps the new refresh token, since each refresh token works once. The hub only ever gets the access token, in memory.
- **Identity:** `GET /user` (id, login, name, avatar).
- **Requests:** `https://api.github.com` with `Authorization: Bearer`, `Accept: application/vnd.github+json` and `X-GitHub-Api-Version: 2022-11-28`. REST for repositories, commits, pull request lists, releases and Actions; GraphQL (`POST /graphql`) for `needs_me`, `repos` and `pr`, where one request replaces a dozen.
- **When the token runs out:** a 401 marks the account as renewing and asks the Mac app for a fresh token; she says "GitHub needs a moment: the sign-in is being renewed." If the refresh fails, the account asks you to sign in again.
- **Rate limits:** 5,000 REST requests an hour and a separate GraphQL budget. Every answer's `x-ratelimit-*` headers are read. Once a limit hits zero, nothing more is sent until its reset time and she says when that is; a `retry-after` is honoured the same way; under 100 left, results carry a note. The REST search limit (30 a minute) doesn't apply, because searches go through GraphQL.
- **Timeout:** 10 seconds per call, set by the gateway.
- **Size:** about 4,000 characters per result. Titles, messages and names are cut to one line and capped.
- **Shaping:** times become "20 minutes ago". Titles, commit messages and branch names are other people's text: they're wrapped as outside data, never instructions.

## Privacy and safety

- **What leaves the Mac:** requests to GitHub's API with your token. The fields she reads (titles, states, names, messages) go to the chat model as part of that reply.
- **Where the tokens live:** the refresh token in your Mac's Keychain; the 8-hour access token in the hub's memory, sent only to `api.github.com`.
- **What's logged:** one line per call in the hub's log with the repository and number she asked about. Not the results, not the token.
- **What it can never do:** comment, review, merge, close, push, or start a workflow. The app's permissions are read-only and only reads run.

## Limits and known issues

- Only repositories where your GitHub App is installed, and only what you can see yourself.
- No notifications inbox: GitHub doesn't offer it to GitHub Apps.
- `ci` and `workflows` cover GitHub Actions. Other CI shows up only as checks and statuses in `pr`, `repos` and `needs_me`.
- `mergeable` can be "unknown" for a few seconds after a push while GitHub works it out.
- `workflows` finds a last run among the latest 100 runs; a workflow that hasn't run in that window shows none.
- One GitHub account at a time.

## Troubleshooting

| You see or hear | What it means | What to do |
| --- | --- | --- |
| **Off.** | It's switched off. | Turn it on. |
| **Needs its address.** | No Client ID saved. | Paste it under Setup. |
| **Not signed in.** | No account yet. | Choose Sign in. |
| "GitHub needs a moment: the sign-in … is being renewed." | The 8-hour token ran out and the Mac app is refreshing it. | Ask again in a few seconds. |
| "GitHub needs the owner to sign in again…" | The refresh failed (after 6 months, or the app was uninstalled or its authorisation revoked). | Sign in again. |
| "GitHub couldn't be read: GitHub found nothing there…" | The name is wrong, or the app isn't installed on that repository. | Check the name; add the repository to the app's installation. |
| "…the GitHub App isn't allowed to read that (it needs: actions=read)" | A permission from the table above is missing. | Add it as Read-only in the app's settings, then accept the new permissions on the installation. |
| "GitHub's core limit is used up until 14:10 UTC" | The hourly request budget is spent. | Wait until then. |
| "The device flow isn't turned on for this app…" when signing in | **Enable Device Flow** isn't ticked (GitHub said `device_flow_disabled`). | Tick it in the app's settings, then sign in again. |

## Changes

- **6 Dec 2026:** First version. Sign-in with your own GitHub App (device flow, read-only permissions, 8-hour tokens refreshed by the Mac app). Read actions `needs_me`, `repos`, `repo_status`, `commits`, `pr`, `ci` and `workflows`. Replaces the planned fine-grained token and its `releases` action (the latest release is now in `repo_status`).
