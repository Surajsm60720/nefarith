---
title: Music
id: music
status: planned
category: Music
token: none
planned_for: M2
actions: []   # not named yet
---

# Music

Music suggestions from what you've told the companions you like.

> **Planned.** This connector isn't built yet. This page describes the plan, and details may change when it's built.

Reference: [connectors roadmap](../apps/connectors-roadmap.md#music-r17), [memory in Nefarith](../../README.md#what-it-does).

Unlike the other connectors, this one reaches no outside service. It reads what Nefarith already remembers about your music.

## What you can ask

| You say | She says something like |
| --- | --- |
| "Put something on for working." | Sonora suggests a few artists close to the ones you've said you like, and skips the genres you've said you don't. |
| "What was that band I said I liked?" | She finds it in your music memories. |

Sonora is the planned default for music. Anyone can answer.

## What it reads

Your music memories: genres, artists, and what you skip. These are memories like any other, made when you tell one of them "remember I love city pop" or when she asks to keep something you said. You can see, edit and forget them in the Memory tab.

The actions aren't named yet.

## What you need

Nothing. No token, no address.

## Setting it up

1. Open **Settings › Connections**.
2. Turn on **Music**.

## Under the hood

It reads memories stored in Nefarith's own database on your Mac. No network request is made. Results go through the same gateway, timeout (10 seconds), cap (about 4,000 characters) and wrapping as every other connector.

## Privacy and safety

- **What leaves the Mac:** the memories she reads go to the chat model as part of that reply, the same as when she remembers anything else.
- **Tokens:** none.
- **What's logged:** one line per call in the hub's log. Not the results.
- **What it can never do:** play, queue or buy music, or change your memories. It only reads.

## Limits and known issues

- It knows only what you've told them. It can't see what you actually play. Pairing it with a listening history service such as Last.fm or ListenBrainz is an [idea](ideas.md#music-history).

## Troubleshooting

| You see or hear | What it means | What to do |
| --- | --- | --- |
| **Off.** | It's switched off. | Turn it on. |
| She has nothing to suggest from | There are no music memories yet. | Tell one of them what you like: "remember I'm into shoegaze". |

## Changes

None yet. It's planned.
