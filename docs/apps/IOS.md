# iOS app and phone access

The iPhone app is a remote for the hub. Every model (chat, TTS, STT) runs on the Mac or the self-hosted machine; the phone records, plays audio, draws the stage and shows the UI. Nothing heavy runs on the phone.

Status: sub-goals 1–6 built, 7 Dec 2026; checked on the simulator, not yet on a real iPhone. This file is the plan and the architecture; keep it current.

## Decisions

| Question | Decision | Why |
| --- | --- | --- |
| UI framework | [Nitro UI](https://nitro-ui.com) 0.4 (React + Hermes, UIKit views) in `apps/ios` | Owner's choice; React/TS skills and logic carry over from `apps/web`. |
| Live2D stage | A Nitro native view (`StageView`) hosting a `WKWebView` that loads the hub's stage-only page (`/stage.html`), driven by native calls | One Live2D implementation (Cubism Web + `personas.ts`/`rigs.ts`). Porting to Cubism Native means a second rig/mood pipeline that would drift. |
| Voice turn (record, upload, SSE, clip playback, mouth level) | Native Swift engine (`Talk` module), events to JS | Must also run from the Action button / App Intent without the JS runtime, keep playing when locked (background audio), and avoid JS hops on the audio path. |
| Typed turns, threads, settings, connectors list | JS `fetch` (Nitro's native fetch streams `text/event-stream`) | Plain request/response; no reason to be native. |
| Token storage | iOS Keychain via the `Talk`/`Hub` native module; hub list in MMKV | MMKV is unencrypted. |
| Transport | Plain HTTP to the hub on the LAN or the tailnet; per-device bearer token | Tailscale encrypts (WireGuard). On a home LAN the token is visible to anyone sniffing that LAN; Tailscale is the recommended path and the QR lists it first. |
| Remote access | Tailscale direct (hub listens on the tailnet address), no `tailscale serve` | Works from anywhere the phone has the tailnet up; no extra proxy. |
| Action button | App Shortcut + Control (`ControlWidget`) "Talk to Nefarith" that runs an intent that is both `AudioRecordingIntent` and `LiveActivityIntent` (without the latter, a Control runs it in the widget extension, which can't record); a Live Activity (Dynamic Island pill) shows listening/thinking/speaking | iOS never lets an app assign the Action button itself: the owner picks it once in Settings › Action Button › Controls. The app explains this and links to Settings. |

## Review changes (7 Dec, adopted)

- No rebind or restart: the hub keeps its loopback listener; a second listener on `::` opens only while phone access is on and drops sockets at accept time unless they come from the tailnet (or the LAN, a separate opt-in). Toggling takes effect at once.
- Local = untagged loopback socket **and** Host `localhost`/`127.0.0.1`/`[::1]` **and** no forwarding headers. `NEF_TRUST_LOOPBACK=0` for self-hosted setups behind userspace forwarders.
- Remote requests can't claim to be the Mac: `x-nef-client` / `x-nef-ax` come from the device record.
- The stage loads through a `WKURLSchemeHandler` (`nef://`) that fetches with the bearer token and caches model files on disk; no cookies in the app. Native forwards the PCM it plays (plus a playback anchor) so the stage runs the existing `visemes.ts`.
- Action button needs: mic permission granted in onboarding, `UIBackgroundModes: audio`, the Live Activity started inside `perform()`, end of speech detected on the phone (silence), and the turn goes to the last thread with whoever is on stage. Real-device only for the button itself.
- Added: a busy state for 409 and an API version on `/api/health`. Not built yet: one active speaker (the device that spoke or typed last plays the voice), pending reminders as local notifications on the phone, prefetching clip n+1.

## Hub: pairing and auth (`apps/hub/devices.ts`)

The hub keeps its loopback listener. Phone access adds a second listener (`apps/hub/phone-access.ts`), switched from Settings › iPhone or `NEF_PHONE_ACCESS=tailnet,lan`, with no restart. Full rules are in [ARCHITECTURE.md › Phone access](ARCHITECTURE.md).

- **Local** = untagged loopback socket, a loopback Host and no forwarding headers. Local requests are trusted as before (the Mac app, a browser on the same machine).
- **Remote** requests need a device token: `Authorization: Bearer nef_…`, or the `nef_device` cookie (HttpOnly, SameSite=Strict) for browsers and the stage web view. Without one: 401. Open without a token: `GET /api/health`, `POST /api/pair`, `GET /pair` (browser pairing page).
- **Local-only** routes (403 from remote even with a token): pairing codes, device list/remove, `/api/mac/*`, connector tokens and sign-outs, and turning a connector's "Ask me first" off. A paired phone may read connectors (set/missing for tokens, never values), turn them and the master switch on and off, turn Allow changes on and off, and change config except a sign-in connector's setup and a token connector's address (`config[].macOnly`).
- Devices table: id, name, platform (`ios` | `web`), sha256 of the token, created, last seen (throttled), last address, revoked.
- Pairing: `POST /api/devices/pairing` (local) → `{code (6 digits), secret (128-bit), expiresAt (10 min), addresses: [{kind: tailscale|lan|local, url}], link}`. The link is `nefarith://pair?h=<hub id>&n=<hub name>&s=<secret>&u=<url>&u=<url>`; the QR encodes the link, so the iPhone Camera opens the app too. `POST /api/pair {secret | code, name, platform}` → `{token, deviceId, hub: {id, name}}`, single use. Five wrong codes burn the code. Asking for a code again returns the live one while it has over 2 minutes left, so the Mac pane and a browser show the same code.
- `GET /api/devices/me`, `DELETE /api/devices/me` (a phone can unlink itself). Removing a device closes its open event streams.
- Addresses come from `os.networkInterfaces()` (100.64/10 = tailscale, private v4 = LAN) and the MagicDNS name from `tailscale status --json` when the CLI is there.

## Mac app: Settings › iPhone

Built (`PhonesPane.swift`, web `PhonesPanel.tsx`). Off by default. On: QR (CoreImage; `qrcode-generator` on the web), the code with a countdown, the link with Copy, the addresses it'll try, and linked devices (name, last seen, where from, Remove). Web Settings gets the same section (from a browser on the hub's machine; elsewhere it says to manage phones from that machine).

## iOS app (`apps/ios`)

Screens:
1. **Pair**: **Scan the Code on Your Mac** opens the in-app scanner (`QRScanner`, camera asked for at that tap; if refused, it says where to turn it on); the iPhone Camera app and shared links open the same `nefarith://pair` link. Every link, scanned, opened or pasted, asks "Pair with <name>?" before pairing. Without a camera (the Simulator) the typed form (address and 6-digit code) is shown instead.
2. **Stage** (home): the companion on stage, her line as a caption, a big hold-to-talk button (tap to talk hands-free until quiet), a composer, the cast to call someone in. Connection dot (latency).
3. **Chats**: threads, newest first, kept current as chats change anywhere. **Search chats** looks through titles and everything said (`GET /api/search`); a hit opens the chat at that message, outlined. A chat (`ChatScreen`, a native `List`) opens at the newest message and follows new ones while you're at the bottom; scrolled up, a **New messages** pill takes you down. Its title follows a rename made elsewhere; a chat deleted elsewhere says so.
4. **Library** (tab): Memories, Reminders, Notes and Logs, the same lists and edits as the Mac's panels, through the same routes. Memories: filter chips (All, Preferences, Tasks, Updates, Needs OK with a count), OK or turn down what a companion asked to keep, add, edit kind and words, tick off tasks, change back a companion's correction, forget (tap twice). Reminders: went off (Done inline), coming up, done this week; a sheet adds or changes words and time (presets, a day, ±1 h / ±5 min, since NitroUI has no date picker yet), marks done, snoozes 10 min or 1 hour (once it went off), deletes with Undo in the list for as long as the hub allows. Notes: search, add, edit (warns when the note changed elsewhere meanwhile), delete. Logs (read-only): today's replies, cost, voice and errors, then each event with its model, time, tokens, estimated cost, why it went to that model, and tool results; filter by kind. Edits open as sheets (`presentation: 'modal'`).
5. **Settings**: hub and connection (addresses, latency, switch, unlink), speak replies, the Action button (set up once it has started a conversation, from `talk.actionButtonLastUsed()`, since iOS hides the assignment; the steps fold behind "How to change it"), and three pages shared with the Mac through the hub: **Language** (`replyLanguage` in `/api/settings`), **Nicknames** (`name.<id>` memories via `POST /api/memories`, read back from `/api/agents`; saved when typing stops, the hub rejects names that can't be hers), and **Connections** (master switch, each connector's switch, Allow changes, non-secret setup, Check, status and last error; tokens and sign-ins say "on your Mac"). These screens follow `settings`, `names` and `connectors` events on the app's one stream (`src/sync.ts`) and reload when they open.

Live updates (`src/sync.ts`): one `GET /api/events` stream while paired, read with Nitro's streaming `fetch` and the device token. It reconnects with backoff (1 s doubling to 30 s, jittered) when it drops, and at once when the connection check sees the Mac again or the app comes back to the front (JS timers stop while iOS suspends the app, so a gap of over 8 s between 2 s ticks means it was away; NitroUI 0.4 has no app-state event). After any reconnect it sends screens a `resync` so they refetch. Screens subscribe with `useHubVersion([...events])` (or `useLive` in `src/library.ts`, which keeps the last list on screen while refetching). Events: see ARCHITECTURE.md › Live changes and chat search.

Native module (`apps/ios/Modules/Talk`): the engine, Keychain storage, `StageView` (WKWebView view) and `TalkLauncher` (Live Activity). It shares `apps/shared/TalkCore` (WAV, VAD, SSE, mic, player) with the Mac app. Targets: the app (iOS 26, iPhone only) and `NefarithWidgets` (Control + Live Activity). The intents live in the app target (`ios/NitroUI/TalkIntents.swift`) and are symlinked into the widget target.

Build: `bun run nitro-ui ios --device <id>` (Debug needs `bun run start`; `--release` embeds the bundle). Simulator testing against the Mac's hub: launch with `-NefDevHub http://127.0.0.1:8787`.

What the phone can't do (by design or iOS): screen/app control, notification access, wake words in the background, Apple Calendar/location connectors when no Mac is connected (they run on the Mac), push when the app is closed (no APNs server; reminders are spoken when the app is open or a Live Activity is running).

## Latency budget (phone on the same network)

Measured on the simulator against the Mac's hub (7 Dec): heard 509 ms, first sentence 1886 ms, first audio 2457 ms.

Measured per turn and shown in Settings › Connection: end of speech → `heard` (upload + ASR), → first `sentence`, → first audio clip played. Targets: upload < 150 ms for 5 s of speech (160 KB WAV), first audio no slower than the Mac app + 100 ms.

## Sub-goals (riskiest first)

1. Hub auth + pairing + bind, with tests. Local behaviour unchanged.
2. iOS scaffold + native `Talk` engine: a spoken turn from the simulator against the hub, audio heard.
3. Stage-only web entry + `StageView`: the companion drawn on the phone, mouth moving.
4. Mac Settings › iPhone + web parity; pair the simulator by link.
5. iOS screens (Pair, Stage, Chats, Settings), connectors through conversation.
6. Action button: App Shortcut, Control, `AudioRecordingIntent`, Live Activity.
7. Simulator end-to-end checks, latency numbers, `tmp/test-run.html`, docs.
