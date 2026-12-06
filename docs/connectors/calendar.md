---
title: Calendar
id: calendar
status: planned
category: Time
token: none (macOS asks for Calendar access once)
planned_for: M2
actions: []   # not named yet
---

# Calendar

What's on today, the next few days, and when you're free, from the calendars on your Mac.

> **Planned.** This connector isn't built yet. This page describes the plan, and details may change when it's built.

Reference: [EventKit](https://developer.apple.com/documentation/eventkit), [connectors roadmap](../apps/connectors-roadmap.md#calendar-r14).

## What you can ask

| You say | She says something like |
| --- | --- |
| "What's on today?" | "Standup at 10 and the dentist at 4. Nothing after." |
| "Anything this week I should know about?" | "Thursday's packed: four meetings back to back." |
| "Am I free between 2 and 5 tomorrow?" | "Free until 3:30, then you've got a call." |

Yuri is the planned default for the calendar. Anyone can answer.

## What it reads

Three kinds of read are planned:

- **Today:** today's events.
- **The next few days:** events over a number of days you name.
- **Free time:** the gaps between two times.

The action names and fields aren't decided yet.

## What you need

No token. The first time it reads, macOS asks whether Nefarith may see your calendars. Until you allow it, the connector shows **Needs Calendar access**.

It reads whichever calendars macOS's Calendar app has: iCloud, Google, Exchange and others you've added in System Settings › Internet Accounts.

This connector needs the Mac app. It doesn't work in a plain browser.

## Setting it up

1. Open **Settings › Connections** in the Mac app.
2. Turn on **Calendar**.
3. When macOS asks for Calendar access, allow it.
4. Press **Check**.

## Under the hood

Calendar data lives in the Mac app, through Apple's EventKit, not in the hub. So the hub asks the Mac app over the same channel it already uses to open apps and move windows: it sends a request with an id and a deadline, and the app sends back the events. The gateway's 10-second timeout, 4,000-character cap and outside-data wrapping apply as usual.

## Privacy and safety

- **What leaves the Mac:** the events she reads (titles, times, and whatever else the connector keeps, decided when it's built) go to the chat model as part of that reply. Event titles are someone else's text when an invite comes from another person, and are treated as data, never instructions.
- **Tokens:** none. Access is macOS's Calendar permission, which you can take back in System Settings › Privacy & Security › Calendars.
- **What's logged:** one line per call in the hub's log. Not the events.
- **What it can never do:** create, move, accept or decline events. It only reads.

## Limits and known issues

- Mac app only.
- Apple's Reminders app isn't part of the plan. Nefarith's own reminders are separate and already work.

## Troubleshooting

| You see or hear | What it means | What to do |
| --- | --- | --- |
| **Off.** | It's switched off. | Turn it on. |
| **Needs Calendar access** | macOS hasn't allowed it yet, or you said no. | Allow Nefarith in System Settings › Privacy & Security › Calendars. |
| "Calendar didn't answer in time." | The Mac app didn't reply in 10 seconds, or it isn't running. | Make sure the Mac app is open, then ask again. |

## Changes

None yet. It's planned.
