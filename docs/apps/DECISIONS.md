# Open decisions (apps)

Questions that need the owner before the work goes further. Newest first. When one is settled, move it to "Settled" with the date and the call.

## Open

1. **Other chat providers in the hub.** Setup and Settings already store and test OpenAI, OpenRouter, Gemini, Ollama, LM Studio and any OpenAI-compatible server, but the hub only chats through Anthropic. Adding an OpenAI-compatible provider means porting streaming, tool calls (memory tools) and prompt caching, and re-running the personality checks per model, since the companions are tuned on Claude. Recommendation: do it, Anthropic stays the default, and local models are marked "may feel different".
2. **Talking with the window closed.** Today the talk shortcut opens the window, because the web page stops the mic when hidden. A native path (Swift captures audio → voice server transcribes → hub replies → Swift plays) would let the owner talk from anywhere with just the pill, like Siri, but duplicates logic the web's talk controller already tunes (VAD, interruptions). Recommendation: build it as M0.5 once the web talk loop is stable, sharing thresholds through the hub.
3. **Custom wake phrases.** Phrases set in Shortcuts are saved as `wake.<id>` memories, so each companion knows hers, but the hub's name detection (`apps/hub/address.ts`) doesn't use them yet. Decide whether they should also bring her on stage deterministically.
4. **Settings the web needs too.** Speech engine, wake phrases and appearance are set natively today (speech via `NEF_SPEECH` when the app starts the hub). For the self-hosted web and iOS, they should move to a hub `/api/settings` (precedence: owner setting > env > default), with a Host/Origin check on the hub before any settings write is exposed. Needs a call on whether keys may ever be set from the web (recommendation: no; keys stay on the machine running the hub).
5. **ElevenLabs.** Shown as "coming later" in Voices. Decide when, and whether cloud speech becomes a third voice set.
7. **Companions acting on the Mac.** On 4 Dec the owner asked Nef to "bring up the settings menu". Nobody could, so she passed it to Ellie, who now says plainly that she can't. The Mac app could make this real: a short allowlist of app actions (open Settings, show the guide, bring someone in) sent from the hub through the bridge, with anything that changes the machine confirmed first. Recommendation: start with the app's own windows, which carry no risk.
6. **Distribution.** The app is built and signed locally for development. Shipping to others needs a Developer ID, notarization, a bundled Node/Python or an installer, and an update channel (Sparkle or similar).

## Settled

- **4 Dec 2026**: Mac app = Swift (SwiftUI + AppKit, SwiftPM), web client in a WKWebView. iOS = Nitro UI conversion of the web client (later). Data only in the hub's SQLite.
- **4 Dec 2026**: one brand icon for Mac and web (crescent and star on the night sky); the old interim "N" sigil is retired.
