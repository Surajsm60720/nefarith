---
title: Connector ideas
---

# Connector ideas

Services that would fit as connectors but aren't planned yet. Nothing here is decided: the questions, APIs and tokens are what the idea would use, and each gets checked properly when someone builds it. Most of these would be a short manifest file once [plugins](README.md#plugins-later) exist.

A good connector answers a spoken question from one small read, is about you, and gives the companions something to react to. Anything that sends mail, messages or posts waits for the step where you confirm each action. Reading your screen or mail waits for separate rules on handling that kind of text. Services you can only scrape are out.

**Picked for building (6 Dec 2026):** Weather and Uptime Kuma, each moving to its own page once built. **Not wanted for now:** WaniKani, Anki, Todoist and Things, Readwise, RSS and Atom, music history (Last.fm, ListenBrainz), Trakt, Jellyfin and Plex, Steam, Home Assistant and Proxmox. They stay here as notes, not plans.

## Learning

### WaniKani

Japanese kanji and vocabulary reviews. It pairs with the companions answering in Japanese.

- **Questions:** "How many reviews are waiting?" "When's my next batch?" She might say "Forty reviews waiting. Want to do them before dinner?"
- **API:** WaniKani's REST API, version 2.
- **Token:** a personal API token from your WaniKani account.

### Anki

Flashcards, through the AnkiConnect add-on.

- **Questions:** "How many cards are due today?" "Did I do my reviews yesterday?"
- **API:** AnkiConnect's HTTP interface, which runs on your own Mac while Anki is open.
- **Token:** none. No account involved.

## Day to day

### Weather

- **Questions:** "Do I need an umbrella?" "Will it be cold tonight?"
- **API:** Open-Meteo's forecast API.
- **Token:** none.

### Todoist and Things

Today's tasks next to Nefarith's own reminders.

- **Questions:** "What's on my list today?" "Anything overdue?"
- **API:** Todoist's REST API; Things through the Mac app, using AppleScript.
- **Token:** a Todoist API token. None for Things.

### Readwise

- **Questions:** "Give me a highlight." "What was I reading last week?"
- **API:** Readwise's REST API.
- **Token:** a Readwise access token.

### RSS and Atom

Any feed: blogs, YouTube channels, a Letterboxd diary, release notes.

- **Questions:** "Anything new on the blogs I follow?" "Did that project ship a release?"
- **API:** the feeds themselves, turned from XML into JSON.
- **Token:** none.

## Watching, listening and playing

### Music history

Last.fm or ListenBrainz: what you actually listen to, so [music suggestions](music.md) are based on more than what you've said.

- **Questions:** "What have I been playing this week?" "Who's my most played artist this month?"
- **API:** Last.fm's or ListenBrainz's REST API.
- **Token:** a Last.fm API key, or a ListenBrainz user token.

### Trakt

Films and non-anime TV. AniList for everything else.

- **Questions:** "What's next in the shows I'm watching?" "How many films did I watch this year?"
- **API:** Trakt's REST API.
- **Token:** a sign-in with Trakt (OAuth).

### Jellyfin and Plex

- **Questions:** "What was I in the middle of?" "Anything new in the library?"
- **API:** Jellyfin's or Plex's REST API, on your own server.
- **Token:** a Jellyfin API key or a Plex token.

### Steam

- **Questions:** "What have I been playing lately?" "Is anything on my wishlist on sale?"
- **API:** Steam's Web API.
- **Token:** a Steam Web API key.

## Home and homelab

### Home Assistant

Lights, sensors, locks. Read first; switching things would wait for the confirm step.

- **Questions:** "Is the front door locked?" "How warm is the bedroom?"
- **API:** Home Assistant's REST API.
- **Token:** a long-lived access token from your Home Assistant profile.

### Uptime Kuma

Simple homelab status for people who don't run [Prometheus](prometheus.md).

- **Questions:** "Is everything up?" "What went down overnight?"
- **API:** an Uptime Kuma status page's JSON.
- **Token:** none.

### Proxmox

- **Questions:** "Which VMs are running?" "How loaded is the node?"
- **API:** Proxmox VE's REST API.
- **Token:** a Proxmox API token.

## Suggesting another

See [Suggesting a connector](README.md#suggesting-a-connector).
