---
title: This Mac
id: system
status: available
category: System
token: none
since: 2026-12-06
actions:
  - overview
---

# This Mac

Disk space, memory, battery, uptime and load of the Mac the hub runs on. No token, no network.

## What you can ask

| You say | She says something like |
| --- | --- |
| "How much disk space do I have?" | "You've got 212 GB free out of 460." |
| "Is my Mac low on memory?" | "You're using 11.4 of 16 GB, so there's room." |
| "What's my battery at?" | "78%, and it's charging." |
| "When did I last restart?" | "It's been up 6 days, 3 hours. Might be time." |
| "Why is everything slow?" | "Load's 9.2 over the last minute against 3 over fifteen, so something just got busy." |

Every answer comes from one read, made when you ask. The numbers above are examples.

## What it reads

### `overview`

Free and total disk space, memory in use, battery level and whether it's charging, uptime and load. It takes no inputs.

| Field | What it is |
| --- | --- |
| `disk.path` | Always `"home"`: the disk is the volume your home folder is on. |
| `disk.freeGB` | Space you can still use on that volume, in GB, to one decimal. |
| `disk.totalGB` | The volume's size, in GB, to one decimal. |
| `memory.usedGB` | Memory in use, counted the way Activity Monitor counts it (see below), in GB, to one decimal. |
| `memory.totalGB` | Installed memory, in GB, to one decimal. |
| `uptime` | Time since the Mac started, in words: "3 days, 4 hours", "2 hours, 5 minutes", "12 minutes". |
| `uptimeSeconds` | The same, in seconds. |
| `loadAverage` | The system load averaged over 1, 5 and 15 minutes (`"1m"`, `"5m"`, `"15m"`), to two decimals. |
| `battery.percent` | Charge level, 0 to 100. |
| `battery.charging` | `true` only while it's actually charging. |
| `battery.state` | What macOS reports, in lowercase: for example `charging`, `discharging`, `charged`, `finishing charge`, `ac attached`. |

`battery` is left out on a Mac without one, such as a Mac mini or a Mac Studio, and whenever the battery can't be read. The field is simply missing, so she has no battery reading to give.

GB here means 1,024³ bytes, the unit macOS's own tools use for memory. Finder shows disk sizes in 1,000³ bytes, so Finder's numbers for the same disk look about 7% larger.

A typical result is a few hundred characters, well under the 4,000-character cap.

## What you need

Nothing. This Mac has no token and no address.

## Setting it up

1. Open **Settings › Connections**.
2. Make sure **Let them use connectors** is on.
3. Turn on **This Mac**.
4. Press **Check**. You should see something like **Works. 212.4 GB free, up 6 days, 3 hours.**

In a browser without the Mac app, the same switch and Check button are in the page's **Settings › Connections**.

## Under the hood

Everything is read locally, on the Mac where the hub runs. Nothing goes over the network.

- **Disk:** a `statfs` call on your home folder. Free space is the blocks available to you (`bavail`) times the block size; total is all blocks times the block size.
- **Memory:** runs `/usr/bin/vm_stat` and adds up app memory (anonymous pages less purgeable pages), wired memory and compressed memory, times the page size. That is how Activity Monitor counts "Memory Used". Subtracting free memory from the total would also count the file cache, which macOS gives back the moment anything needs it, so a Mac would look full when it isn't. If `vm_stat` can't be run or its output can't be read, the connector falls back to total minus free memory.
- **Battery:** runs `/usr/bin/pmset -g batt` and reads the percentage and the state that follows it. `charging` is true when the state is `charging`, or `finishing charge` while on AC power. `charged` and "AC attached; not charging" count as not charging.
- **Uptime and load:** read from the operating system.

`vm_stat` and `pmset` run with fixed arguments, never through a shell, and each has 3 seconds to answer. The whole call has the gateway's 10 seconds. On a computer that isn't a Mac, neither command runs: the battery is left out and memory uses the fallback.

There is no caching. Each question reads fresh numbers. The **Check** button runs the same read and shows the free space and uptime.

Before she sees the result, the hub turns it into JSON, cuts it at about 4,000 characters, strips invisible formatting characters, and wraps it in a block marked as outside data.

## Privacy and safety

- **What leaves the Mac:** the numbers above, as part of that reply's conversation with the chat model. Nothing else, and only when you ask something that needs them.
- **Tokens:** none.
- **What's logged:** one line per read in the hub's call log (connector, action, whether it worked, how long it took, which companion asked, which chat). The numbers themselves aren't logged.
- **What it can never do:** change anything. It reads three things (the disk, `vm_stat`, `pmset`) and the system's uptime and load. It can't read your files, see which apps are running, or change power settings.

## Limits and known issues

- Only the volume your home folder is on. External drives and other volumes aren't read.
- No per-app breakdown: it can say memory is high, not which app is using it.
- No battery health, cycle count or time remaining.
- Memory used can differ slightly from Activity Monitor's figure, because the two read at different moments.
- It's the Mac the hub runs on. If the hub runs on another machine, that's the machine it reads.

## Troubleshooting

| You see or hear | What it means | What to do |
| --- | --- | --- |
| **Off.** | This Mac is switched off. | Turn it on in Settings › Connections. |
| "This Mac is off. The owner can turn it on in Settings › Connections." | She was asked about your Mac while it's off. | Same as above. |
| **Connectors are turned off.** | The switch for all connectors is off. | Turn on **Let them use connectors** (Mac app) or **Turn on connectors** (page). |
| **Turned off for this hub.** (Mac app) or "`NEF_CONNECTORS=0` is set for this hub." (page) | The hub was started with connectors forced off. | Remove `NEF_CONNECTORS=0` from the hub's environment and restart it. |
| **Turn it on first.** | You pressed Check while it's off. | Turn it on, then Check. |
| "This Mac didn't answer in time." | The read took more than 10 seconds. That's unusual; the Mac may be under heavy load or the disk may be slow. | Ask again in a moment. |
| "This Mac couldn't be read: …" | Something failed; the rest of the message says what. The status shows the same line until a read works. | Press Check. If it keeps failing, restart the hub. |
| **The hub isn't running** (Mac app) | The Mac app can't reach the hub. | Start Nefarith's hub; the list appears once it's up. |
| **Couldn't reach the hub.** (after Check) | The hub stopped while checking. | Restart the hub and Check again. |
| No battery in her answer on a MacBook | `pmset` didn't answer within 3 seconds, or its output couldn't be read. | Ask again. If it never shows, run `pmset -g batt` in Terminal to see what macOS reports. |

## Changes

- **6 Dec 2026:** First version. `overview` with disk, memory (from `vm_stat`), battery (from `pmset`), uptime and load.
