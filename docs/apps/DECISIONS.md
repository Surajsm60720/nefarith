# Open decisions (apps)

Questions that need the owner before the work goes further. Newest first. When one is settled, move it to "Settled" with the date and the call.

## Open

1. **Other chat providers: tuning and the web picker.** The hub now chats through any OpenAI-compatible server (`apps/hub/openai-compat.ts`), chosen by the `chat` shared setting; Anthropic stays the default. Open: re-run the personality checks per model (the companions are tuned on Claude), and whether the web drawer should pick the provider too (today it shows which one answers; the Mac app picks, since the keys live there).
2. **Talking with the window closed.** Built, with hands-free conversation (keeps listening after each answer) and "Hey …" wake phrases (see ARCHITECTURE.md). Open: the voice-activity numbers are copied from the web, not shared through the hub; native talk uses the newest chat, so if the page has an older chat open, the refresh won't show the new turn there. "Hey Nef" misses are being logged (`NEF_WAKE_LOG_TEXT=1`) to tune the matcher from real ones.
4. **Shared settings, next keys.** Done for the voice set, appearance and the chat backend (`/api/settings`). Wake phrases stay memories. Keys never will be settings.
7. **Companions acting on the Mac, beyond the app's own screens.** Built: she opens, quits and force-quits apps (only `.app` bundles in the Applications folders) and moves, resizes, minimises and tiles windows through the Accessibility API, without asking each time. Open: folders and URLs; whether some actions (force quit) should ask first.
6. **Distribution.** The app is built and signed locally for development. Shipping to others needs a Developer ID, notarization, a bundled Node/Python or an installer, and an update channel (Sparkle or similar).

## Settled

- **6 Dec 2026**: M2 starts with the connectors framework (`connectors.md`): one hub gateway with two fixed tools, read-only actions, each connector off until turned on, a master switch (`connectors`, `NEF_CONNECTORS=0`). Tokens live in the Mac Keychain and reach the hub over a native-only write route, or come from env; they are never stored in SQLite or shared settings. The first connector is This Mac (no token). Next, in order: AniList, MyAnimeList, GitHub, Prometheus, Grafana, music, Calendar (`connectors-roadmap.md`).
- **5 Dec 2026**: M1 (notes, the memory dot on the menu bar icon, reminders with the window closed) tested by the owner along with everything before it. The next milestone is M2, connectors, read-only first: a Connectors screen with each one off until turned on, then Calendar, AniList / MyAnimeList, Prometheus and music suggestions.
- **5 Dec 2026**: today's work, in the owner's order: she only says an action is done once the Mac reports it done, and never promises one she hasn't taken; one switch (Settings, or `NEF_BRIDGES=0`) turns off every Mac action; arranging several windows at once; custom wake phrases bring her on stage; "Hey Siri" never wakes Yuri; setup gains speech, language and a connectors preview (nothing on by default). Notes, the M1 badge, connectors and distribution wait.
- **5 Dec 2026**: Ollama is gone from this Mac (program, models, the saved choice); the "Ollama, on this Mac" chat option stays for others. Voice models are downloaded and checked from the app or `npm run voices:download` / `voices:verify`, pinned to exact revisions (`services/voice/models.lock.json`); the voice server never downloads on its own.
- **4 Dec 2026**: hands-free talk and wake phrases ship with the wake listener paused while the screen is locked or asleep, and optionally on battery. Companions act on the Mac (open apps, control windows) without a confirmation per action; Accessibility permission is asked for once.
- **4 Dec 2026**: the brand icon is the speech bubble with five voice bars, Nefarith's teal tallest in the middle; the night tile in dark mode and the moonlight tile in light mode. The crescent is retired, and so is the face concept (too flat as an illustration). Round order: look first, then the basics, then connectors.
- **4 Dec 2026**: Claude through the tailnet gateway stays the chat setup; local models on Ollama are too slow on this Mac to use day to day. The `.env` Anthropic key moves into the app's Keychain once, at launch. ElevenLabs is parked: no surface offers it until the current features are done (the hub code stays, unused).

- **4 Dec 2026**: the owner approved four next milestones, built in this order: companions open the app's own windows (7), shared settings in the hub (4), other chat providers (1), and talking with the window closed (2).

- **4 Dec 2026**: Mac app = Swift (SwiftUI + AppKit, SwiftPM), web client in a WKWebView. iOS = Nitro UI conversion of the web client (later). Data only in the hub's SQLite.
- **4 Dec 2026** (superseded the same day): one brand icon for Mac and web (crescent and star on the night sky); the old interim "N" sigil is retired.
