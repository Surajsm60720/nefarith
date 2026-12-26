# Notifications on the iPhone

The Mac's hub decides what is worth telling the owner and sends it through [ntfy](https://ntfy.sh), a free app. Nefarith is signed with a free Apple account, which can't send push of its own. Tapping an alert opens Nefarith at the right place.

Off until turned on in the iPhone app: Settings › Notifications.

## How one gets sent

Everything is in `apps/hub/notify`.

- **Checks** (`homelab*.ts`, `personal*.ts`) only say what is true: `center.post` when something starts, `center.settle` when it ends. Each notice has a key, and a key is told once until it's settled.
- **The center** (`center.ts`) decides the rest: the kind's level, quiet hours, repeats, retries (for an hour) and the daily limit. The hub counts its requests to ntfy: past 150 in 24 hours, everything but reminders waits for the morning summary.
- **What waited is checked again.** After quiet hours, a sleep or a lost network, a homelab notice goes out only once a fresh look still finds it so. Something that keeps coming and going is told four times in six hours, then left alone.
- **At the Mac or not.** The Mac app says when its screen locks or sleeps. She says a reminder at the Mac only when the owner is there; otherwise it goes to the phone.
- **Delivery** (`ntfy.ts`) posts it. The title is the companion's name, the text is hers, and the tap is a `nefarith://` link.
- A notice with a known time (a reminder, an episode) is left at ntfy up to 3 days ahead, so it arrives even while the Mac sleeps.

**Levels:** Rings (ntfy priority 4), Silent (priority 2), In the morning summary, Off.

**Quiet hours** are off by default. While they last, notices wait. When they end, two or more arrive as one message. "Let reminders ring" (on by default) lets reminders through.

## Kinds

`types.ts` holds the list and the starting levels. The wording on the phone is in `apps/ios/src/notifications.ts`, and a test there fails when the two lists differ.

| Kind | On the phone | Told when | Starts as |
| --- | --- | --- | --- |
| `service` | Services | Uptime Kuma says something is down, then that it's back | Rings |
| `monitor` | Monitoring | Uptime Kuma, Prometheus or Grafana stops answering | Rings |
| `alert` | Alerts | A Prometheus or Grafana alert is firing | Rings |
| `disk` | Disk space | A homelab disk fills up within 5 days at this rate, or the Mac's own is nearly full | Silent |
| `mac` | Your Mac | The Mac crashed, lost power or went offline (below) | Rings |
| `reminder` | Reminders | One the phone hasn't scheduled itself is due | Rings |
| `connector` | Connections | A connection needs a new sign-in or token | Rings |
| `approval` | Waiting for your yes | She asked before a change and the owner had left the app | Rings |
| `reply` | Answers | Her answer finished after the owner left the app | Rings |
| `device` | New devices | A phone or browser was paired | Rings |
| `summary` | Morning summary | Every morning at the time set, if there's something to say | Silent |
| `weather` | Weather | Rain or snow around an event that means going out, twice a day at most | Rings |
| `lifeos` | LifeOS | A LifeOS window ends within a day | Summary |
| `episode` | New episodes | An episode airs from the AniList Watching list | Silent |
| `followup` | Asking how it went | Early evening, once a day at most, about something the owner did | Off |

The phone offers "In the morning summary" only for `service`, `monitor`, `alert`, `disk`, `weather`, `lifeos` and `episode`. The rest are no use by morning.

**The Mac going quiet:** ntfy holds one message half an hour ahead, and the hub keeps pushing it back. If the Mac stops, nobody does, and it's delivered. Sleep, quitting and shutting down take it back first. It needs the Mac app running.

## What passes through ntfy

ntfy's server can read every message, and so can anyone who has the topic. The topic is a random name the hub makes. If someone else has seen it, make a new one on the phone; the old one stops at once.

Calendar event names and emails are left out. Reminders do carry the owner's words, a follow-up names what it asks about, and homelab notices carry service, host and alert text. A new device is named. `approval` says only that she needs a yes, never to what.

## ntfy: what to know

- ntfy.sh takes 250 messages a day from one address. The watch on the Mac uses about 100 of them.
- The iPhone app can't replace or remove an alert already shown, so each one reads on its own.
- A scheduled message can be replaced or cancelled until it's delivered, but not within about 2 seconds of being sent: ntfy.sh saves in batches and misses the change (measured 26 Dec 2026). `ntfy.ts` keeps 5 seconds between changes to one message. Quitting the Mac app in the 2 seconds after a renewal can therefore still set off "stopped answering".
- **Your own server:** set `NEF_NTFY_URL`, and `NEF_NTFY_TOKEN` if it needs one (see [self-hosting](../self-hosting.md)). In the ntfy app, turn on "Use another server" when adding the topic. Set `upstream-base-url: "https://ntfy.sh"` on the server, or iOS may deliver hours late. ntfy.sh then gets a message id and a hash of the topic's address, never the text.

## API

| Request | Does |
| --- | --- |
| `GET /api/notifications` | Settings, topic, server, `quietNow`, `waiting`, `lastError` and the last 30 sent (`recent`) |
| `PATCH /api/notifications` | Changes any of `on`, `kinds`, `quiet`, `summaryAt`; answers with the new settings |
| `POST /api/notifications/test` | Sends one now, whatever is on or quiet; 502 with the reason when it fails |
| `POST /api/notifications/topic` | Makes a new topic |

The `notifications` event on `/api/events` says something changed. The server can't be set through the API, so a paired phone can't send the owner's words elsewhere.

## Links

`apps/ios/src/links.ts` reads them, `openLink.ts` goes there.

| Link | Opens |
| --- | --- |
| `nefarith://stage`, `reminders`, `notifications`, `connections` | That place |
| `nefarith://thread/<id>` | The chat, or Chats if it's gone |
| `nefarith://connector/<id>` | That connection's page |
| `nefarith://pair?…` | Pairing (IOS.md) |

Anything else only opens the app. Before pairing, every link but `pair` is ignored. A link closes an open sheet and opens over the screen beneath, so Back returns there. It never swaps one pushed screen for another: Nitro UI 0.4's stack takes that for a Back and drops the new one too.

## On the phone

- **Setting up ntfy** shows until the owner says a test arrived. That is kept on the phone for that server and topic, so a new topic asks again.
- **The app's own expiry.** A free account's build stops opening 7 days after signing. `AppExpiry.swift` reads the date from the app's `embedded.mobileprovision` and schedules two local notifications, a day and 3 hours before. They're set again whenever the app comes to the front. Settings shows the date in the last 3 days. The simulator and App Store builds have no such file, so nothing happens there. Permission is the one reminders asked for, or is asked for when notifications are turned on.
- **Simulator checks:** `-NefExpiryIn 90000` makes the app run out that many seconds after launch.

## Known limits

- The time zone is read when the hub starts, so after travelling, quiet hours and the summary keep the old one until the Mac app restarts.
- Going offline and then sleeping sets off "stopped answering": the hub can't reach ntfy to take it back.
