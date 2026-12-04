# Nefarith for Mac

A native Mac app (Swift 6, SwiftUI and AppKit) around the same web client the browser loads. It adds what a browser tab can't do:

- **Menu bar item**: the crescent mark when idle; it widens to show the active companion's listening mark while she listens, thinks or speaks.
- **Setup tour**: about you (optional name and birthday), a machine check, voice downloads, a chat model and key, permissions with live mic and camera tests, shortcuts. It picks up where you left off.
- **Settings**: General, Chat, Voice, Shortcuts, Permissions, Appearance, Services, Setup & Help. Each part can be switched off.
- **Global shortcuts**: talk (⌥Space by default) and one per companion, plus custom voice phrases. With the window closed or behind another app, the talk shortcut listens on the Mac's mic and she answers out loud, like Siri: press again to send, to cancel while she thinks, or to interrupt her. Escape cancels.
- **Quick guide** on first launch, and a **listening pill** while you're in another app.
- **Runs the hub and voice server** for you, with your login-shell environment and keys from the Keychain, and stops them when it quits.

Data stays in the hub's SQLite on this Mac. Keys stay in the Keychain.

## Build and run

Needs macOS 26+, Xcode 26+ and a set-up checkout (see the root README).

```bash
apps/macos/scripts/build-app.sh            # release → apps/macos/build/Nefarith.app
apps/macos/scripts/build-app.sh --debug
open apps/macos/build/Nefarith.app
apps/macos/scripts/check.sh                # compile and print diagnostics only
(cd apps/macos && swift test)              # logic tests
```

### Testing native talk without speaking

Set `NEF_TALK_TEST_WAV` to a WAV file (any rate or channel count; it's resampled to 16 kHz mono) and the talk shortcut reads that file instead of the mic, paced like live audio, then runs the rest unchanged: the hub hears it, she answers, the reply plays. It never asks for the microphone. Without the variable it does nothing.

```bash
curl -s -X POST http://127.0.0.1:8792/v1/audio/speech -H 'content-type: application/json' \
  -d '{"input":"Hey Nef, open the voice settings."}' -o tmp/hey-nef.wav
osascript -e 'quit app "Nefarith"'
NEF_TALK_TEST_WAV=$PWD/tmp/hey-nef.wav apps/macos/build/Nefarith.app/Contents/MacOS/Nefarith &
# close the window, then press ⌥Space (or: osascript -e 'tell application "System Events" to key code 49 using option down')
tail ~/Library/Logs/Nefarith/talk.log
```

The turn is real: it adds messages to the newest chat.

The build signs with your first Apple Development identity (or `NEF_SIGN_IDENTITY`), so permission grants survive rebuilds. Logs are in `~/Library/Logs/Nefarith/`.

## Docs

- [`docs/apps/ARCHITECTURE.md`](../../docs/apps/ARCHITECTURE.md): folders, rules, the page ↔ host bridge, processes
- [`docs/apps/DESIGN-SYSTEM.md`](../../docs/apps/DESIGN-SYSTEM.md): components, tokens, listening marks, performance budget; the blueprint for iOS
- [`docs/apps/DECISIONS.md`](../../docs/apps/DECISIONS.md): open questions
