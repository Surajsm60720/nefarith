# Nefarith for Mac

A native Mac app (Swift 6, SwiftUI and AppKit) around the same web client the browser loads. It adds what a browser tab can't do:

- **Menu bar item**: the crescent mark when idle; it widens to show the active companion's listening mark while she listens, thinks or speaks.
- **Setup tour**: about you (optional name and birthday), a machine check, voice downloads, a chat model and key, permissions with live mic and camera tests, shortcuts. It picks up where you left off.
- **Settings**: General, Chat, Voice, Shortcuts, Permissions, Connections (each connector's switch, Check and tokens; tokens in the Keychain, sent to the hub each time it starts), Appearance, Services, Setup & Help. Each part can be switched off.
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
# The voice server the app started wants its launch token (it keeps a 0600 copy in data/voice-token).
curl -s -X POST http://127.0.0.1:8792/v1/audio/speech -H 'content-type: application/json' \
  -H "x-nef-voice-token: $(cat data/voice-token 2>/dev/null)" \
  -d '{"input":"Hey Nef, open the voice settings."}' -o tmp/hey-nef.wav
osascript -e 'quit app "Nefarith"'
NEF_TALK_TEST_WAV=$PWD/tmp/hey-nef.wav apps/macos/build/Nefarith.app/Contents/MacOS/Nefarith &
# close the window, then press ⌥Space (or: osascript -e 'tell application "System Events" to key code 49 using option down')
tail ~/Library/Logs/Nefarith/talk.log
```

The turn is real: it adds messages to the newest chat.

Hands-free: give several comma-separated files and each turn reads the next one; `NEF_TALK_TEST_TURNS=N` repeats the last file up to N turns. After that it feeds silence, so the session ends on its own after 8 seconds ("hands-free: ended (quiet)" in the log). In debug builds `-NefDebugTalk 1` hides the window and presses the shortcut for you:

```bash
say -o /tmp/t1.aiff "Quick test. Say hi back in five words or fewer." && afconvert -f WAVE -d LEI16@16000 -c 1 /tmp/t1.aiff /tmp/t1.wav
say -o /tmp/t2.aiff "Thanks. That's all for now." && afconvert -f WAVE -d LEI16@16000 -c 1 /tmp/t2.aiff /tmp/t2.wav
NEF_TALK_TEST_WAV=/tmp/t1.wav,/tmp/t2.wav <debug app>/Contents/MacOS/Nefarith -NefDebugTalk 1 &
```

### Testing wake phrases without speaking (debug builds)

- `NEF_WAKE_TEST_WAV=/path/hey-yuri.wav` feeds the file to the wake listener in place of the mic (then 10 s of quiet), and also recognizes it once on device and logs what the matcher makes of it. Both need Speech Recognition allowed.
- `NEF_WAKE_FAKE=yuri` (with `NEF_WAKE_FAKE_REST="what's for dinner"` for words after the phrase) stands in for the recognizer: 0.8 s after sound starts it "hears" the phrase, so the hand-off to native talk can be tested without the permission.
- `NEF_WAKE_FORCE=1` runs the mic and the energy gate without Speech Recognition, to measure the idle cost. `-NefDebugHideTheatre 1` closes the window after launch.
- `-superviseServices NO` keeps a test copy from starting (and later stopping) its own hub.

The build signs with your first Apple Development identity (or `NEF_SIGN_IDENTITY`), so permission grants survive rebuilds. Logs are in `~/Library/Logs/Nefarith/`.

## Docs

- [`docs/apps/ARCHITECTURE.md`](../../docs/apps/ARCHITECTURE.md): folders, rules, the page ↔ host bridge, processes
- [`docs/apps/DESIGN-SYSTEM.md`](../../docs/apps/DESIGN-SYSTEM.md): components, tokens, listening marks, performance budget; the blueprint for iOS
- [`docs/apps/DECISIONS.md`](../../docs/apps/DECISIONS.md): open questions
