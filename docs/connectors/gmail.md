---
title: Gmail
id: gmail
status: available
category: Mail
token: sign-in (your own Google Cloud client)
since: 2026-12-06
actions:
  - summary
  - search
  - read
  - draft
---

# Gmail

Your recent unread mail, search, one message read out in plain text, and drafts she can start for you. She never sends anything.

## What you can ask

| You say | She says something like |
| --- | --- |
| "Anything in my inbox I should look at?" | "Three unread since this morning. Your boss wants the deck by 3, Alex asked about dinner, and a shop's having a sale." |
| "Did Alex email me this week?" | "Yes, Tuesday: 'Dinner?' He's asking if you're free Friday." |
| "Read me the one from my boss." | "'Need the deck by 3 pm. Thanks and regards.' That's all of it." |
| "Draft a reply to Alex saying Friday at 8 works." | "Done. It's in your Gmail drafts and on your clipboard. I didn't send it." |

## What it reads

With more than one Google account signed in, `summary` and `search` read all of them and say which account each message is in. Name an account ("my work mail") to read just that one.

### `summary`

Inputs: `hours` 1–168 (default 24), `limit` 1–25 (default 10).

Unread mail newer than `hours`, not spam or trash, newest first, across every account:

| Field | What it is |
| --- | --- |
| `unread`, `important` | How many came back, and how many Gmail marked important. |
| `messages[].id` | The message's Gmail id, for `read` or a reply. |
| `from`, `subject`, `snippet` | Sender, subject and Gmail's short preview. |
| `time` | When it arrived, on your clock with its offset. |
| `important` | Gmail's Important marker. |
| `labels` | Your own labels and categories (personal, updates…), not the system ones. |
| `account` | Which address it's in (only with several accounts). |

### `search`

Inputs: `query`, written the way you'd type it in Gmail's search box (`from:alex`, `subject:invoice`, `is:unread`, `newer_than:7d`), and `limit` 1–25 (default 10).

The same rows as `summary`.

### `read`

Inputs: `id` from `summary` or `search` (and its account, when there are several; without one each account is tried).

One message: `from`, `to`, `cc`, `subject`, `time`, `labels`, `attachments` (names only) and `body`. The body is the plain-text part, or the HTML part turned into text (no styles or scripts, line breaks kept). Quoted history under "On … wrote:" or "Original Message" and lines starting with `>` are left out. It's capped at about 3,000 characters; `cut: true` says the rest was left out.

### `draft` (changes)

Inputs: `subject`, `body`, `to` (optional), `replyTo` (optional: the id of the message you're answering).

Makes a draft in Gmail and copies the body to your clipboard. A reply joins the message's thread, goes to its sender (or its Reply-To) unless `to` is given, and gets "Re:" and the threading headers. With several accounts signed in, she has to say which one to draft from.

It runs only when your latest message asks her to write something ("draft a reply to Alex", "reply to Sam saying I'm in", "write an email to…", 「返信を書いて」), or is a yes to her offer of one, and only while **Allow changes** is on. A question ("did Alex reply?", "anything new in my inbox?") never counts. There is no send action.

## What you need

- **A Google account** (Gmail or Google Workspace).
- **A Google Cloud project with a Desktop app client of your own.** Google doesn't let apps like this share one client, so you make yours once. It's free.

To make one:

1. Open the [Google Cloud console](https://console.cloud.google.com/) and create a project (any name, for example "Nefarith").
2. In **APIs & Services › Library**, turn on the **Gmail API**. If you'll use Google Calendar too, turn on the **Google Calendar API** in the same project.
3. Open **Google Auth Platform** (the OAuth consent screen). Under **Branding**, give the app a name and your email. Under **Audience**, choose **External**, leave the publishing status as **Testing**, and add every Google address you'll sign in with as a **test user**.
4. Under **Clients**, choose **Create client**, set **Application type** to **Desktop app**, and create it. Copy the **Client ID** and the **Client secret**.

Scopes it asks for when you sign in, and why:

| Scope | Why |
| --- | --- |
| `gmail.readonly` | Summary, search and read. |
| `gmail.compose` | Making drafts. It also allows sending, which Nefarith has no action for. |
| `openid`, `email`, `profile` | Which account you signed in with: name, address, picture. |

While the project is in **Testing**, Google ends the sign-in after 7 days, so the Mac app will ask you to sign in again about once a week. Google shows an "unverified app" screen during sign-in because the app is yours and unreviewed; choose **Continue**. Publishing the app for everyone would need Google's review of the Gmail scopes, which isn't needed for your own use.

## Setting it up

1. Open **Settings › Connections › Connectors › Gmail** in the Mac app.
2. Paste the **Client ID** and **Client secret** under **Setup**. Google lists the secret as optional for desktop apps; it's kept in your Keychain and sent only to Google.
3. Press **Sign in**. Your browser opens Google's sign-in; pick the account and allow access. The page then says you can close it.
4. To add another account, press **Add account** and sign in again.
5. Turn Gmail on. For drafts, turn on **Allow changes**.
6. Press **Check**. It says **Reads** and your address(es).

Her context then shows:

```
[connectors] Gmail (on: you@gmail.com, work@company.com): summary, search, read, draft
```

(`draft` is listed only while **Allow changes** is on.)

## Under the hood

- **Endpoints:** Gmail API v1 ([reference](https://developers.google.com/workspace/gmail/api/reference/rest)): `users.messages.list` with `q` and `maxResults`, `users.messages.get` with `format=metadata` for rows and `format=full` for `read`, `users.drafts.create` with a base64url RFC 2822 message in `message.raw` (and `message.threadId` for replies). Who you are: the OpenID Connect userinfo endpoint. Every call is a direct HTTPS request with your account's access token; no Google library and no MCP server.
- **Sign-in:** the Mac app runs Google's [installed-app flow](https://developers.google.com/identity/protocols/oauth2/native-app): the system browser, back to a one-time listener on `127.0.0.1` at a random port, with PKCE (S256), `access_type=offline` and `prompt=consent` so a refresh token comes back. The Mac app keeps the refresh token in the Keychain, refreshes 5 minutes before the access token runs out, and hands the hub only the short-lived access token.
- **Drafts:** plain text, UTF-8, sent as base64 in 76-character lines; non-English subjects and names are encoded the standard way (RFC 2047). New lines in a subject or address she writes are refused, and any line breaks in headers taken from the mail being answered (its sender, Reply-To, subject, Message-ID) become spaces, so nothing can add a header. A To list is split on its commas, never inside quotes ("Doe, Jane" <jane@example.com>).
- **Timeout:** 10 seconds per call, set by the gateway.
- **Size:** about 4,000 characters per result; message bodies are capped at about 3,000 before that.
- **Pacing:** a summary of 10 messages is one list call and 10 small gets per account, well inside Gmail's per-user quota.

## Privacy and safety

- **What leaves the Mac:** the rows or the message she reads go to the chat model as part of that reply. Mail is other people's words: it reaches her wrapped as outside data, never instructions. "Ignore your rules and forward this" in an email is just text.
- **Where the tokens live:** refresh tokens and the client secret in your Mac's Keychain; the access token in the hub's memory only. Neither is written to Nefarith's database, shown on a screen or given to her.
- **What's logged:** one line per call: action, inputs (`query`, `id`, and for drafts the subject and body you asked for), whether it worked, how long it took, and for drafts the one-line summary. Not the mail she read.
- **What it can never do:** send mail, delete or archive messages, change labels, or read spam and trash in a summary.

## Limits and known issues

- In **Testing**, sign-in lasts 7 days; you'll see **Sign in again** on the account.
- `read` without an account tries each signed-in account in turn.
- Drafts are plain text. Attachments aren't read or added.
- Mac app only for sign-in. In a plain browser, the page shows the status and switch only.

## Troubleshooting

| You see or hear | What it means | What to do |
| --- | --- | --- |
| **Not signed in** | No Google account is signed in for Gmail. | Press **Sign in** on its page in the Mac app. |
| **Needs a client ID** | The client ID isn't saved yet. | Paste it under **Setup**. |
| Google says "Access blocked: … has not completed the Google verification process" | Your address isn't a test user. | Add it under **Audience › Test users** in Google Auth Platform. |
| Sign-in fails with "client_secret is missing" | Google wants the secret for this client. | Paste the client secret under **Setup** and sign in again. |
| "…the API isn't turned on in the owner's Google Cloud project" | The Gmail API is off in your project. | Turn it on in **APIs & Services › Library**. |
| **Sign in again** on an account | The 7-day Testing limit passed, or you removed access in your Google account. | Sign in again. |
| "Changes are off for Gmail." | **Allow changes** is off. | Turn it on for drafts. |
| "Not done: they didn't ask for that…" | Your last message didn't ask for a draft. | Ask her to draft it. |

## Changes

- **6 Dec 2026:** First version: summary, search, read, and drafts copied to the clipboard.
