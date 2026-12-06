---
title: Name
id: id
status: available   # available | planned | idea
category: Category
token: none         # none | optional | what kind of token
since: YYYY-MM-DD   # built connectors; planned ones use planned_for instead
actions:
  - action_id
---

<!--
How to use this template

1. Copy this file to docs/connectors/<id>.md, where <id> is the connector's id
   in its manifest (lowercase letters and digits, e.g. "anilist").
2. Fill in every section, in this order. Don't remove a section; if there's
   nothing to say, say so in one line ("None.").
3. Take every fact about a built connector from its code
   (apps/hub/connectors/builtin/<id>.ts and the gateway), not from the roadmap.
   Check outside API facts against the service's own docs and link them.
4. For a planned connector, keep the "Planned" note under the summary, add a
   "Reference:" line with the docs you checked, and leave out anything not
   decided rather than guessing.
5. Add or update the connector's row in the table in docs/connectors/README.md.

A connector isn't done until this page is written, matches the code, and the
README table links to it. When a built connector changes, update its page and
add a line under "Changes" in the same commit.
-->

# Name

One line: what this connector lets her read.

> **Planned.** This connector isn't built yet. This page describes the plan, and details may change when it's built.
> (Planned pages only. Delete this note when it ships.)

Reference: (planned pages: links to the service's API docs you checked)

## What you can ask

| You say | She says something like |
| --- | --- |
| "A realistic spoken question" | "A short, plain answer in her voice." |

## What it reads

### `action_id`

Inputs: (none, or each input with its allowed values)

What it returns, then its fields:

| Field | What it is |
| --- | --- |
| `field` | Meaning, unit, rounding. |

Limits: how many items, what's left out.

## What you need

The token or address, exactly how to get it, and each permission or scope with why it's needed. "Nothing" if none.

## Setting it up

1. Open **Settings › Connections**.
2. Turn on **Name**.
3. (Address, token.)
4. Press **Check**. What a working Check shows.

## Under the hood

- **Endpoints or system calls:**
- **Pacing and caching:**
- **Timeout:** 10 seconds per call, set by the gateway (plus any shorter ones inside).
- **Size:** about 4,000 characters per result.
- **Shaping:** which fields are kept and how, before it's wrapped as outside data.

## Privacy and safety

- **What leaves the Mac:**
- **Where the token lives:**
- **What's logged:**
- **What it can never do:**

## Limits and known issues

-

## Troubleshooting

| You see or hear | What it means | What to do |
| --- | --- | --- |
| **Off.** | It's switched off. | Turn it on in Settings › Connections. |

## Changes

- **D Mon YYYY:** First version.
