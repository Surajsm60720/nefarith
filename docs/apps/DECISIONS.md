# Open decisions (apps)

Questions that need the owner before the work goes further. Newest first. When one is settled, move it to "Settled" with the date and the call.

## Open

1. **Other chat providers: tuning and the web picker.** The hub now chats through any OpenAI-compatible server (`apps/hub/openai-compat.ts`), chosen by the `chat` shared setting; Anthropic stays the default. Open: re-run the personality checks per model (the companions are tuned on Claude), and whether the web drawer should pick the provider too (today it shows which one answers; the Mac app picks, since the keys live there).
2. **Talking with the window closed.** Built (native talk, see ARCHITECTURE.md). Open: the voice-activity numbers are copied from the web, not shared through the hub; native talk uses the newest chat, so if the page has an older chat open, the refresh won't show the new turn there; there's no hands-free conversation mode natively (one exchange per press).
3. **Custom wake phrases.** Phrases set in Shortcuts are saved as `wake.<id>` memories, so each companion knows hers, but the hub's name detection (`apps/hub/address.ts`) doesn't use them yet. Decide whether they should also bring her on stage deterministically.
4. **Shared settings, next keys.** Done for the voice set, appearance and the chat backend (`/api/settings`). Wake phrases stay memories. Keys never will be settings.
7. **Companions acting on the Mac, beyond the app's own screens.** Opening the app's screens is done (`open_view`). Next would be a short allowlist of Mac actions (open an app, a folder, a URL), each confirmed by the owner. Not started.
6. **Distribution.** The app is built and signed locally for development. Shipping to others needs a Developer ID, notarization, a bundled Node/Python or an installer, and an update channel (Sparkle or similar).

## Settled

- **4 Dec 2026**: the brand icon is the speech bubble with five voice bars, Nef's teal tallest in the middle; the night tile in dark mode and the moonlight tile in light mode. The crescent is retired, and so is the face concept (too flat as an illustration). Round order: look first, then the basics, then connectors.
- **4 Dec 2026**: Claude through the tailnet gateway stays the chat setup; local models on Ollama are too slow on this Mac to use day to day. The `.env` Anthropic key moves into the app's Keychain once, at launch. ElevenLabs is parked: no surface offers it until the current features are done (the hub code stays, unused).

- **4 Dec 2026**: the owner approved four next milestones, built in this order: companions open the app's own windows (7), shared settings in the hub (4), other chat providers (1), and talking with the window closed (2).

- **4 Dec 2026**: Mac app = Swift (SwiftUI + AppKit, SwiftPM), web client in a WKWebView. iOS = Nitro UI conversion of the web client (later). Data only in the hub's SQLite.
- **4 Dec 2026** (superseded the same day): one brand icon for Mac and web (crescent and star on the night sky); the old interim "N" sigil is retired.
