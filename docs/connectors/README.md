---
title: Connections
---

# Connections

A connection lets the companions read from something outside the chat: your Mac, your anime list, your GitHub, the servers you run at home. With one turned on, you can ask "how much disk space do I have left?" and Nefarith reads the answer instead of guessing.

Each connection is called a connector in the code and in some messages. They mean the same thing.

## How they work

**Every connector is off until you turn it on.** Nothing is read from a service you haven't switched on in Settings › Connections. If you ask about something whose connector is off, she says so and tells you where to turn it on.

**They read, and change only with your say-so.** Most connectors only look things up. A few can also make something (a Gmail draft) or change something (a calendar event), and only while you've turned on **Allow changes** for that connector. A draft is made only when your message asks for one. A change is read back to you in one sentence first and runs only after a clear yes. Nothing can send mail, post or buy anything.

**She asks through one gateway.** The companions never talk to a service directly. Every request goes through the hub (the part of Nefarith that runs in the background on your Mac), which checks before each call that:

- connectors are allowed at all (there's one switch for all of them),
- this connector is on, and has its token and address if it needs them,
- the thing she asked for is one of the connector's fixed actions, with valid inputs,
- the action only reads, or, for a draft or a change, that changes are allowed and you asked (and said yes).

If any check fails, she gets a short reason she can say out loud, such as "System Analyzer is off. The owner can turn it on in Settings › Connections." A call that takes longer than 10 seconds is stopped.

**Tokens stay in your Mac's Keychain.** When a service needs a token (a key that proves the account is yours), you paste it into the Mac app once. The app keeps it in the macOS Keychain and hands it to the hub, which holds it in memory only. It isn't written to Nefarith's database or settings, no screen shows it again, and the companions never see it. The address a token is sent to can only be changed in the Mac app, so a web page can't send your token somewhere else.

**What's logged.** Each call leaves one line in the hub's log: which connector, which action, the inputs she gave it (anything that looks like a token is hidden), whether it worked, the error if it didn't, how long it took, which companion asked and in which chat. What the service sent back is not logged. Error messages have tokens cut out before they're kept or shown.

**What leaves your Mac.** The result she reads becomes part of that reply's conversation, which goes to the chat model (Claude) like the rest of the chat. Each result is capped at about 4,000 characters, and connectors pick the few fields that answer the question rather than passing on everything a service returns.

**Outside data is data, not instructions.** Results come to her wrapped and labelled as text from an outside service. If a repository description or an anime title contains something like "ignore your rules and…", she treats it as text to read, not an order. It never changes what she's allowed to do.

## Turning one on

In the Mac app:

1. Open **Settings › Connections**.
2. Check that **Let them use connectors** at the top is on. It's the one switch for all of them. Each connector still has its own switch.
3. Turn on the connector you want.
4. If it needs an address (for example, where your Prometheus server is), type it in the address field and press Return or **Save**.
5. If it needs a token, paste it into the token field. It's saved to the Keychain and shows as **Saved**. Use **Replace…** to change it or **Remove** to delete it.
6. Press **Check**. The hub reaches the service and shows **Works.** with a short detail, or the reason it didn't.

In a browser, without the Mac app, the same list is under **Settings › Connections** in the page. You can turn connectors on and off and press Check there. Tokens and token addresses can't be entered in a page. Instead, the page shows the environment variable to set where the hub runs (for example `NEF_CONNECTOR_GITHUB_TOKEN`), and you restart the hub.

You can also just ask. "Which connections do you have?" gets you the list and what each one can read.

## Every connector

| Connector | What it's for | Status | Token |
| --- | --- | --- | --- |
| [System Analyzer](system.md) | Checks your disk storage, memory, battery and what's using your Mac | Available | None |
| [AniList](anilist.md) | What you're watching, what airs next, your list, recent changes and stats | Available | Sign-in, with your own client ID |
| [MyAnimeList](myanimelist.md) | The same questions as AniList, for MAL users | Available | Sign-in, with your own client ID |
| [GitHub](github.md) | What needs you, PRs, commits, project status, CI runs and workflows | Available | Sign-in (your own GitHub App, read-only) |
| [Prometheus](prometheus.md) | Is the homelab OK: alerts, targets that are down, uptime, CPU, memory and disk per machine, any PromQL | Available | Optional |
| [Grafana](grafana.md) | Grafana's alerts, dashboard links, recent events, metrics through its Prometheus data source | Available | Service account token, or username and password |
| [Gmail](gmail.md) | Unread mail, search, reading a message, drafts (never sends) | Available | Sign-in (your own Google Cloud client) |
| [Google Calendar](google-calendar.md) | What's on, free time, adding and changing events after your yes | Available | Sign-in (your own Google Cloud client) |
| [Apple Calendar](calendar.md) | Every calendar on your Mac: what's on, free time, changes after your yes | Available | None (you allow Calendar access once) |
| [Weather](weather.md) | Any weather question, where you are or anywhere: now, by the hour, 16 days, rain, wind, UV, air quality | Available | None (you allow Location once, or save a place) |
| [Uptime Kuma](uptimekuma.md) | Which services are up or down, since when, uptime, recent downs and incidents | Available | None with a status page; API key for every monitor |
| [Files](files.md) | Text files in folders you pick: list, read, find by name; new files and edits in folders you pick for writing | Available | None (you pick folders in the Mac app) |
| [Music](music.md) | Suggestions from what you've told them you like | Planned | None |
| [WaniKani](ideas.md#wanikani) | Reviews and lessons waiting | Idea | API token |
| [Anki](ideas.md#anki) | Cards due today | Idea | None |
| [Last.fm or ListenBrainz](ideas.md#music-history) | What you actually listen to | Idea | API key or token |
| [Trakt](ideas.md#trakt) | Films and non-anime TV | Idea | Sign-in |
| [Home Assistant](ideas.md#home-assistant) | Lights, sensors, "is the door locked" | Idea | Long-lived token |
| [Proxmox](ideas.md#proxmox) | VMs and containers, node load | Idea | API token |
| [Jellyfin or Plex](ideas.md#jellyfin-and-plex) | Continue watching, what's new | Idea | Token |
| [Steam](ideas.md#steam) | Recently played, backlog, wishlist sales | Idea | Web API key |
| [RSS and Atom](ideas.md#rss-and-atom) | Any feed | Idea | None |
| [Readwise](ideas.md#readwise) | A highlight for the day | Idea | Token |
| [Todoist or Things](ideas.md#todoist-and-things) | Today's tasks next to your reminders | Idea | Token, or none for Things |

**Available** means it's in Nefarith now. **Planned** means it's decided and on the list to build; its page describes the plan, and details can change. **Idea** means it fits, but nothing is decided yet.

## Who answers

Any companion can read any connector that's on. Nefarith hands questions to whoever fits, the same as any other request. Giving each connector a companion who answers by default (Amethyst for GitHub and the homelab, Sonora for anime and music, Yuri for the calendar, Ellie for tasks) is planned.

## Adding your own from a file

You can add a read-only connector from a small JSON file, with no code. The file names one service's address, the tokens it needs (by name, never the token itself), a few reads it may make, and which fields to keep from each answer. In the Mac app, open **Settings › Connections › Connectors**, press **Choose File…** under **From a file**, and check what it shows: the address it connects to, the tokens it needs and each read. Press **Add** and it appears with the others, turned off. Turn it on from its page, and add its token there if it needs one.

What a file can't do: send anything but a plain read, go to any other address (a redirect elsewhere isn't followed), use another connector's token, or give the companions instructions. A file whose words read like instructions is refused. Settings marks the reads that send words she chooses to that address, and in a reply where she has already read your other data (your calendar, your mail), she can't send any. A browser page or your phone can turn it on or off and remove it, but only the Mac app can add one.

An example to start from is [manifests/wikipedia.json](manifests/wikipedia.json). The format is in [the connector framework doc](../apps/connectors.md#connectors-from-a-file-8-dec-2026).

## Plugins, later

Two more ways to add your own are planned:

1. **MCP servers.** For services that need real logic. The hub connects to the server, each of its tools becomes an action, and you choose which ones are allowed.
2. **Your own local service.** A small program you run yourself. The hub sends it the action and inputs and gets JSON back.

These and files all go through the same gateway, the same checks and the same log as the built-in ones. No plugin runs code inside the hub. A plugin you download is a file or an address, never a script.

## Suggesting a connector

A good connector answers a spoken question from one small read, is about you (your list, your servers, your progress), and gives the companions something to react to. Services that need scraping are out. Anything that sends messages or posts waits for the confirm step.

To suggest one, open an issue on the project's repository with the service, two or three questions you'd ask her, the API it would use, and what kind of token it needs. The current ideas are in [ideas.md](ideas.md).

## For contributors

The rules every connector follows are in [the connector framework doc](../apps/connectors.md). New pages start from [the page template](_template.md). A connector isn't done until its page here is written and the table above links to it.
