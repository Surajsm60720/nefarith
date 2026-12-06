---
title: Apple Calendar
id: applecalendar
status: available
category: Calendar
token: none (you allow Calendar access once)
since: 2026-12-06
actions:
  - agenda
  - search
  - free
  - add
  - edit
  - delete
---

# Apple Calendar

What's on, when you're free, and adding, moving or deleting events in every calendar on your Mac: iCloud, Exchange, Google and any other account in the Calendar app.

## What you can ask

| You say | She says something like |
| --- | --- |
| "What's on today?" | "Standup at 10 on your Exchange calendar, dentist at 5. And it's a holiday." |
| "Anything this week I should know about?" | "Thursday's packed: four meetings back to back." |
| "Am I free between 2 and 5 tomorrow?" | "Free until 3:30, then you've got a call." |
| "Add lunch with Sam to Home on Friday at 1." | "Add 'Lunch with Sam' to Home, Fri 12 Dec 13:00–14:00. Shall I?" |

## What it reads

Every calendar the Calendar app shows, from every account, merged in time order on your clock. Repeating events come one occurrence at a time.

Each event has: `id`, `title`, `when` ("Tue 9 Dec 10:00–11:00", "Wed 10 Dec (all day)"), `start`, `end`, `calendar`, `account` (iCloud, Exchange, a Google address…), `location`, `repeats` and `free` (marked free, or you declined). Notes stay on your Mac.

### `agenda`

Inputs: the same as Google Calendar's: nothing for today, `days` 1–31, `date` (`2027-01-09`) with optional `days`, or `from`/`to` (31 days at most), with the same aliases. The answer opens with `days` ("Sat 9 Jan 2027"). Up to 40 events, with `more` for the rest.

### `search`

Inputs: `query` (all its words in the title, place or notes), `from` and `to` (default a month back to six months ahead). Up to 20 events.

### `free`

Inputs: `from`, `to` (up to 31 days apart). `busy` blocks and `free` gaps with their `minutes`. Events marked free and ones you declined don't count.

## What it changes

The same rules as Google Calendar: only while **Allow changes** is on, only when you've asked for that kind of change (the ask stands across your follow-ups, as there), read back first in the hub's own words, and run only on your clear yes, right after the read-back, by the companion who read it back. Deletes always ask. An edit or delete asks the Mac for the event first (`get`), so the read-back names it as it is ("Delete “Team sync” on Wed 10 Dec 10:00–10:30."); one that isn't found is refused. No id is needed: given the title and day, the hub asks the Mac for that day's agenda and finds it the same way as Google Calendar (any case, whole title then whole words of it, at least 3 letters; a time she gives is strict; `calendar` narrows it to one calendar); none or several get the day's events or the candidates back, so she can ask which. The same invite in two of your calendars (Home and Work) is said plainly, and she asks which calendar to change. The Mac cuts titles at 200 characters, so for a title that long the hub checks the event by its id alone. Your yes is carried out by the hub as soon as it arrives, before she answers. **Ask me first** and **undo** work as in Google Calendar: with Ask me first off, changes you ask for and name run straight away (up to five from one message; a repeating event, or a change whose notes the Mac couldn't read, is always read back first), and "undo" or 「元に戻して」 within 30 minutes puts the last ones back. To add a deleted event back with its notes, the hub asks the Mac for that one event's notes before deleting it. If the Mac doesn't answer a change in time, she says it may or may not have gone through and to check first; she never sends it again by herself.

- **`add`**: `title`, `start` (`2026-12-09T10:00`, or `2026-12-09` for all day), `end` (default an hour; for all day, the last day), `allDay`, `calendar` (by name; default the Calendar app's default calendar), `location`, `notes`. Two calendars with the same name in different accounts get a question back: say "Work (iCloud)" or "Work (Exchange)".
- **`edit`**: the event by `name` (what it's called now) and its day (`date`, `time`), or by `eventId`; then any of `title` (a new name), `start`, `end`, `allDay`, `location`, `notes`. Only that occurrence of a repeating event changes. With `series: true` (only when you say every one), a new title, place or notes go on the whole series ("Change every repeat of “Standup” (the whole series): …"); a new time goes on that occurrence and the ones after it ("Change “Standup” on Sun 6 Dec 10:00–10:15 and every repeat after it: move it to …, and the later ones the same way.").
- **`delete`**: the event's `title` and day (`date`: "2026-12-07" or "2026-12-07T11:00", or with `time`: "11:00"), or its `eventId`; `series` (every repeat, only when you say so: the whole series, read back as "…and every repeat of it (the whole series, past and future).").

If the event is called something other than `name` when the change runs, nothing changes and she says so.

## What you need

No token. Nefarith needs your permission to see your calendars, once. Until then the connector shows **Needs Calendar access**.

It reads whatever the Calendar app has: add accounts in **System Settings › Internet Accounts**.

This connector works through the Mac app. In a plain browser, without the Mac app running, she says it isn't connected.

## Setting it up

1. Open **Settings › Connections › Connectors › Apple Calendar** in the Mac app.
2. Under **Calendar access**, press **Allow Calendar Access**, then **Allow** on the macOS prompt. If you said no before, the button opens **Privacy & Security › Calendars** instead; turn Nefarith on there.
3. Turn Apple Calendar on. To let her add and change events, turn on **Allow changes**.
4. Press **Check**. It says how many calendars are on this Mac.

## Under the hood

- **System calls:** Apple's [EventKit](https://developer.apple.com/documentation/eventkit), in the Mac app. Access is asked with `requestFullAccessToEvents` (macOS 14 and later); the reason macOS shows comes from `NSCalendarsFullAccessUsageDescription`. The app isn't sandboxed, so it needs no calendars entitlement. Reads use `predicateForEvents(withStart:end:calendars:)` over every calendar; changes use `save(_:span:commit:)` and `remove(_:span:commit:)` with `.thisEvent`, or `.futureEvents` for every repeat.
- **The hub and the Mac:** EventKit lives in the Mac app, not the hub. The hub sends a request (`mac_request`, with an id, `family: "calendar"`, the op and its params) on the Mac app's own event stream, never to a page, and waits up to 7 seconds for the app to answer on `POST /api/mac/replies` (Mac app only). If the Mac app isn't connected, she's told so at once.
- **Ids:** an event's `id` is its EventKit identifier and the occurrence's start, joined with `|`, so one day of a repeating event can be found.
- **Times:** the hub turns your times into exact instants (and days for all-day events) before they go to the Mac, and puts the answers back on your clock.
- **Timeout:** 10 seconds per call, set by the gateway.
- **Size:** about 4,000 characters per result; at most 200 events per read from the Mac. When a read comes back with 200, `agenda` and `search` carry a `note` that the list was cut, and `free` covers time only up to the last event read, saying so.

## Privacy and safety

- **What leaves the Mac:** the events she reads (title, time, calendar, account, place) go to the chat model with that reply. Notes don't. Before an edit or delete, the hub asks the Mac for that one event including its notes (up to 2,000 characters) so the change can be undone; the notes stay in the hub's database for 2 hours and aren't shown to her. Titles from other people's invites are their words: wrapped as outside data, never instructions.
- **Tokens:** none. Access is macOS's Calendar permission; take it back in **System Settings › Privacy & Security › Calendars**.
- **What's logged:** one line per call with the action and inputs; for changes, the read-back sentence. Not the events.
- **What it can never do:** change anything you didn't ask for (with Ask me first on, the default, nothing without your yes), accept or decline invites, invite people, or touch Reminders.

## Limits and known issues

- Mac app only.
- "Every repeat" for a new time starts from that occurrence, not the first one.
- Apple's Reminders app isn't part of this. Nefarith's own reminders are separate.

## Troubleshooting

| You see or hear | What it means | What to do |
| --- | --- | --- |
| **Needs Calendar access** | macOS hasn't allowed it yet. | Press **Allow Calendar Access** on its page. |
| **Calendar access is off** | You said no before. | **Open Privacy Settings** and turn Nefarith on under Calendars. |
| "…needs the Nefarith Mac app running, and it isn't connected." | The hub couldn't reach the Mac app. | Open the Mac app, then ask again. |
| "The Mac app didn't answer in time." | The Mac app was busy or asleep. | Ask again. |
| "More than one calendar is called “Work”…" | Same name in two accounts. | Say "Work (iCloud)" or "Work (Exchange)". |
| "Nothing called “Gym” is on Mon 7 Dec…" | No event by that title that day. | Check the day or the title; she lists what's on. |
| "More than one event on Mon 7 Dec matches…" | Two events share the title. | Say which, by time or calendar. |
| "Changes are off for Apple Calendar." | **Allow changes** is off. | Turn it on. |

## Changes

- **6 Dec 2026:** First version (was the planned "Calendar"): agenda, search, free time, and add, edit and delete with a yes first.
- **6 Dec 2026:** `agenda` reads any day or stretch (`date`, `from`/`to`, up to 31 days; the Mac takes up to 400 days per range, so nothing changed there); a request stands across your follow-ups.
- **6 Dec 2026:** `edit` and `delete` find the event by its title and day through the Mac's `agenda` (no id needed, no Mac app change); the hub runs your yes itself.
- **6 Dec 2026:** **Ask me first** (off: changes run when you ask, up to five per message) and "undo" within 30 minutes; the Mac's `get` now sends the event's notes so a delete can be undone with them.
- **6 Dec 2026 (review):** stricter title and time matching, `calendar` to pick one calendar, the same invite in two calendars said plainly, titles at the Mac's 200-character cap checked by id.
