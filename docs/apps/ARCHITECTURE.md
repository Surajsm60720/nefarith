# Apps architecture

How the Nefarith surfaces fit together, which folder owns what, and the rules for changing them. Read this before editing anything under `apps/`, `services/` or `assets/brand/`.

## Surfaces

| Surface | Stack | Status | Owns |
| --- | --- | --- | --- |
| **Hub** (`apps/hub`) | Node 24, Fastify, SQLite | Shipping | Threads, chat log, memory, LLM turns, speech proxy, reminders. The only place data lives. |
| **Web client** (`apps/web`) | Vite, React | Shipping | Stage (Live2D), chat, Memory, Reminders, Logs. The one UI every platform shows. |
| **Voice** (`services/voice`) | Python, MLX | Shipping | Kokoro and Qwen3-TTS voices, Qwen3-ASR transcription, on `127.0.0.1:8792`. `models.py` lists, pins, downloads and checks the models. |
| **macOS app** (`apps/macos`) | Swift 6, SwiftUI + AppKit, SwiftPM | M0 in progress | Menu bar item, setup tour, Settings, quick guide, global shortcuts, permissions, keychain, starting and stopping the hub and voice server. Shows the web client in a WKWebView. |
| **iOS app** (`apps/ios`) | Web client converted with [Nitro UI](https://nitro-ui.com) | Later | Same features as the web client, plus what Safari can't do. Doesn't apply to the Mac app. |
| **Self-hosted web** | Hub + web client on one machine | Shipping (local) | The whole app on a home server, reached from phones and other machines over Tailscale or the LAN. |

## Folders

```
apps/
  hub/        core: API, data, model calls (TypeScript, tests beside the code)
  web/        the shared client (React); nativeBridge.ts talks to native hosts
  macos/      Swift package: Sources/NefarithMac/{App,Shell,Setup,Settings,Panels,Guide,Design,Services}
              Support/ (Info.plist, AppIcon.icns), scripts/ (build-app.sh, check.sh), Tests/
  ios/        later: Nitro UI conversion of apps/web
services/
  voice/      local speech server
assets/
  brand/      the app icon sources (committed). assets/live2d/ is licensed and never committed.
tools/        dev launcher, icon builder, Live2D pipeline, personality checks
docs/apps/    this file, DESIGN-SYSTEM.md (UI blueprint), DECISIONS.md (open questions)
```

macOS source layout:

| Folder | What's in it |
| --- | --- |
| `App/` | Entry point, `AppDelegate` (windows, shortcuts, services), `AppModel`, main menu |
| `Shell/` | Menu bar item and icon, theatre window (WKWebView + bridge), listening pill |
| `Setup/` | The first-run tour: `SetupFlow` (container, sidebar) and `SetupSteps` |
| `Panels/` | Reusable panes shared by setup and Settings: voices, chat model, permissions, shortcuts |
| `Settings/` | The Settings window and its panes |
| `Guide/` | The first-launch quick guide |
| `Design/` | Theme tokens, `Companion`, listening animations, shared components |
| `Services/` | Shell environment, process supervision, permissions, hotkeys, keychain, providers, voice installer, hub client |

## Rules

1. **Data lives in the hub.** Native apps never keep a second copy of chats or memories. Owner details from setup (name, birthday, wake phrases) are saved as hub memories (`name`, `birthday`, `wake.<id>`), so the web client and the companions see them too.
2. **UI lives in the web client.** Native code adds only what a browser can't do: menu bar, global shortcuts, permissions, keychain, process supervision, OS bridges. A feature that could work in a browser goes in `apps/web` so every surface gets it.
3. **Native changes reach the web.** When a native change touches shared behaviour (a setting, a copy string the companions see, the brand), make the same change for the web client in the same commit. The app icon is one source: `npm run icons` builds both the web icons and `apps/macos/Support/AppIcon.icns` from `apps/web/public/icons/icon.svg` and `assets/brand/app-icon-macos.svg`.
4. **Secrets stay out of the web view.** Keys live in the macOS keychain (service `com.nefarith.mac.keys`) and reach the hub only as environment variables when the app starts it. Never pass a key over the bridge or into the page.
5. **Model files are never committed** (`assets/live2d/`, `tmp/`). Check `git ls-files` before pushing.

## Shared settings and who may call the hub

- `GET /api/settings` and `PATCH /api/settings` (`apps/hub/settings.ts`) hold what every surface shares: the voice set (`speech`: `qwen` = Expressive, `kokoro` = Light; the hub still accepts `elevenlabs`, but cloud speech is parked and no surface offers it), `appearance`, the chat backend (`chat`: `{provider, model?, deepModel?, baseUrl?}`, provider one of anthropic, openai, openrouter, gemini, ollama, lmstudio, custom), whether replies are spoken by default (`speakReplies`, default on), and the reply language (`replyLanguage`: `auto` follows each message, `en` keeps English replies even to Japanese, `jp` starts new chats with `voice_locale` `jp`; a chat's own EN/JP switch still wins for that chat). Each value resolves as owner-set > environment (`NEF_SPEECH`, `NEF_CHAT_PROVIDER`/`NEF_CHAT_MODEL`/`NEF_CHAT_DEEP_MODEL`/`NEF_CHAT_BASE_URL`) > default (Anthropic with `NEF_MODEL_FAST`/`NEF_MODEL_DEEP`), and reports its `source`. A voice or chat change applies to the next line or turn without restarting the hub (`createSwitchableVoice`, `createSwitchableChat` in `apps/hub/chat-backend.ts`). `/api/health` reports the active chat backend under `chat`.
- Chat keys come only from the hub's environment: `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `OPENROUTER_API_KEY`, `GEMINI_API_KEY`, `NEF_CUSTOM_LLM_KEY`. Only ollama, lmstudio and custom take a `baseUrl`; the named clouds always use their own address, so changing the setting can't send their key elsewhere. The custom key goes only to `NEF_CUSTOM_LLM_BASE_URL`, the address saved on the Mac (the app passes both), so a custom address set from another device gets no key. Ollama's OpenAI API silently cuts prompts longer than its window: run it with `OLLAMA_CONTEXT_LENGTH=16384` or more (health warns when it's smaller).
- The Mac app reconciles at launch and whenever Settings opens: a value set on any surface wins; otherwise the Mac's own choice is sent. `speakReplies` and `replyLanguage` are sent only once the owner chooses on the Mac (setup's Speaking and Language steps, Settings › Voice and General); a choice made while the hub was down (`prefs.unsentSettings`) is sent before anything is adopted. A change to any shared setting is pushed to open pages as a `settings` event on `/api/events`. The web follows `speakReplies` once someone has chosen it, live and on load; its Voice switch is a this-device override (`nef.voiceOverride`, with the house value it overrode) that survives reload and yields when the house choice changes after it. The web Settings tab shows both. "Mostly type" also pauses the wake listener. "I'll mostly type" (`prefs.speechRecognition` off) is Mac-only: the app starts the voice server with `NEF_STT=0`. The web drawer has a Settings tab for the voice set in a browser; inside the Mac app the tab is hidden, since its Settings window holds the same choices. "Use for Chat" in the Mac app sets `chat`; a choice made on another surface is adopted. Keys, shortcuts and permissions are never settings: they stay on the Mac, and saving or removing a key restarts the hub the app supervises so the new environment reaches it.
- `apps/hub/request-guard.ts` runs on every request. Host must be this machine, a private network or a tailnet name (DNS rebinding is refused), and changes that carry an Origin must come from one of those too. Extra names: `NEF_ALLOWED_HOSTS`. The hub still binds to `127.0.0.1`; reach it from other devices with `tailscale serve` or a LAN reverse proxy.

## Native bridge (page ↔ host)

Defined in `apps/web/src/nativeBridge.ts`; the Swift side is `TheatreWindowController`. In a browser every call is a no-op.

| Direction | Message | Meaning |
| --- | --- | --- |
| host → page | `CustomEvent("nefarith:native", {detail})` with `{type:"talk"}` | Toggle hands-free talking, like tapping the mic |
| host → page | `{type:"stop"}` | Stop listening, like Escape |
| host → page | `{type:"summon", agent}` | Bring a companion on stage (`nef`, `yuri`, `capella`, `amethyst`, `sonora`) |
| host → page | `{type:"refresh"}` | A turn happened outside the page (native talk with the window closed): reload the chat list and the open chat |
| host → page | `{type:"open", view}` | A native talk opened one of the page's panels (`memory`, `reminders`, `logs`, `chats`): the window comes up and the page opens it |
| page → host | `webkit.messageHandlers.nefarith.postMessage({type:"ready"})` | Page loaded; queued commands are sent |
| page → host | `{type:"presence", phase, agent}` | `idle`, `listening`, `thinking`, `speaking`: drives the menu bar icon and listening pill |
| page → host | `{type:"level", value}` | Mic level 0–1, at most 15 per second |
| page → host | `{type:"stage", agent}` | Who is on stage |
| page → host | `{type:"thread", id}` | The chat open on the page; talking with the window closed goes into it |
| page → host | `{type:"drag"}` / `{type:"zoom"}` | Press or double-click on empty top bar: move or zoom the window |
| page → host | `{type:"open", view}` | A companion opened a native screen: `settings`, `settings.<section>` (chat, voice, shortcuts, permissions, appearance, services), `guide`, `setup` (opens Settings › Setup & Help) |
| page → host | `{type:"openApp", name}` | A companion opened an app on the Mac (`open_app`): only its name; `Services/AppLauncher.swift` finds the `.app` in the app folders and launches it |
| page → host | `{type:"window", op, target, app?, arrangement?, width?, height?}` | A window change on the Mac (`control_window`, or a command the hub read): `Services/WindowControl.swift` carries it out |
| page → host | `{type:"arrange", apps, layout?}` | Several apps' windows tiled on the main screen (`arrange_windows`, or a command the hub read): `Services/WindowArrange.swift` |

Turn requests from inside the app send `x-nef-client: macos`, so the hub knows which screens a companion can open. When she calls the hub's `open_view` tool (`apps/hub/app-actions.ts`), the turn's SSE stream carries `event: action` with `{type:"open", view}`. The page opens its own panels (memory, reminders, logs, chats) in any browser and passes native screens to the host. In a plain browser she's told those screens live in the Mac app.

The hub's `open_app` tool opens an app installed on the Mac by name ("open Chrome"), in the Mac app only. The hub matches the name against the `.app` bundles in `/Applications`, `/System/Applications` (and their `Utilities`), `~/Applications` and Finder, so she can say "not installed" before anything happens; the action is `{type:"open_app", name}` with the installed name. The page passes it on as `openApp`, native talk handles it directly, and `AppLauncher` looks the name up again with the same folders and matching and launches only that bundle: never a path, file, URL or command. In a browser she says it works only in the Mac app.

**Arranging.** `{type:"arrange", apps, layout?}` tiles several apps' windows on the main screen's visible frame. Layouts are `columns` (side by side), `rows`, `main_left` (the first app on the left half, the rest stacked on the right), `main_right` and `grid`. With no layout, the count decides: 2 apps get halves, 3 get `main_left`, 4 or more a grid. With no apps, it uses the windows on screen now, front to back, up to four. "Them" means the apps of the last turn that acted on two or more, within 10 minutes. A short answer to her offer of layouts ("the latter option", "the first one", "yes" to a single offer) picks from it. A fixed-size window keeps its size and only moves.

**Results come back before she speaks.** Each app or window action the hub sends to the Mac app carries an `id`. Native talk runs it directly, and the page passes it on with the id. `NativeTalk.runMacAction` carries out the actions in order, then POSTs `{id, status, detail}` to `/api/mac/results`. Statuses: done, partial, not_installed, not_found, needs_accessibility, still_running, off, failed. Clients that report send `x-nef-results: 1`: native talk always, and the page when the host sets `__NEFARITH_NATIVE__.results`. For those clients the turn waits up to 8 s per action, plus 5 s for each open queued ahead of it (the Mac runs them one at a time; an open that macOS never answers gives up after 10 s), then her context says what happened and what didn't, and why. For her own tool calls, the tool result says the same before she goes on: done, not done, partly done, or asked for and not confirmed yet (never "didn't work" for a late answer). When she claims or promises a Mac change with nothing run ("I'll set that up now", "Spotify and Octave are next"), the quiet pass is forced to make the call. A question that offers choices doesn't count as a claim.

**Kill switch.** "Let her control apps and windows" is in Settings › Permissions and is on by default. It is the hub setting `bridges`, and `NEF_BRIDGES=0` on the hub keeps it off whatever any app sets (the toggle is then disabled, "Turned off for this hub"). A change the hub didn't take is kept as unsent and sent again on the next reconcile, before the hub's value is adopted. When off, she isn't offered `open_app`, `control_window` or `arrange_windows`, the hub reads no commands, and she says where to turn it back on. The Mac app also refuses such actions itself and reports `off`. `open_view` (the app's own screens) is unaffected.

Window control works the same way, Mac app only. `op` is focus, close, quit, minimize, maximize, fullscreen, hide, move (`arrangement` left, right or center) or resize (`width`, `height`). `target` is a named `app`, the window in `front` (the frontmost app that isn't Nefarith), or `self` (Nefarith's own window, changed with AppKit). Other apps' windows go through the Accessibility API. Quit (a normal quit, never forced), hide and focus use `NSRunningApplication` and need no permission. Without Accessibility the pill shows "Allow Accessibility to control windows" with Open Settings; nothing prompts mid-conversation. Turn requests from the app carry `x-nef-ax: 1|0`: native talk checks `AXIsProcessTrusted()` per request, and the page reads `window.__NEFARITH_NATIVE__.ax`, which the host refreshes when the page loads and when the window becomes key. With `0`, she's told to say so.

Clear commands are carried out by the hub itself, before she answers (`apps/hub/mac-commands.ts`): "open Chrome", "minimise TextEdit", "put Safari on the left half", "quit Notes", "close this window". A command fires only when the whole sentence (or a comma-separated part of it) is shaped like one and its object is an installed app (strict match), this window or Nefarith's own. Everyday speech ("open up to you", "close the deal", "start a story") never fires. She gets a `[context]` line saying what was done, so an older "I can't" in the chat doesn't steer her. Anything less clear goes to her tools. If she only says she's doing it and makes no call, one quiet follow-up forces a tool call (`tool_choice: any`, with thinking off). "It", "that window" and the like mean the app of the last app or window action in that chat (within 10 minutes, kept in memory), else the window in front; "my current window", "the window in front", "the browser" mean the frontmost app that isn't Nefarith. Bare "close it" or "quit it" with nothing to point at doesn't fire. "Open Safari and put it on the right half" runs both, in order. "Open Photoshop" when it isn't installed runs nothing, and her context line says it isn't on this Mac. On the Mac, a reply that claims an app or window change with no call made also gets the forced follow-up. Only the first drawer panel (memory, reminders, logs) asked for in a turn opens; she's told the others are tabs beside it. On the Mac, window actions run one after another, and an action for an app that's still launching waits up to 5 s for the app and its first window (`WindowControl.performWhenReady`). Each clause of a list ("open Safari, put it on the right side, maximise it, and then quit it") is read on its own. A "try" before a verb ending in -ing ("try opening Discord") reads as the plain verb. "Fire up", "get X up" and "I'd like X open" open an app, and so do nicknames: "Chrome", "VS Code" and "vscode" match when only one installed app fits. "It", "the same" and "that one" mean the app named last before them in the message, else what the chat's last action was about. After a front-window command, that is `target: "recent"`: the Mac remembers which app was in front (`WindowControl.lastFront`). "Do it again" reruns the previous turn's app and window actions, but only when that turn had some, within 10 minutes. "Force quit" and "kill" become `force_quit` (`forceTerminate`), and plain quit stays a normal quit. The Mac checks that a quit really happened (2 s for force quit, 4 s for plain quit). When an app is still running, a window can't be found, or a change failed, the pill shows an amber notice, even with the Nefarith window in front. On the Mac, when the owner names an installed app and asks for it to be opened or changed, and the hub couldn't read the ask as a command, her first round must be a tool call (`forceToolFirst`, with thinking off). That way no "I can't open other apps" gets said before the call.

The host also sets `window.__NEFARITH_NATIVE__ = {platform, version}` and `<html data-native="macos">` before the page loads, so CSS can make room for the traffic lights.

### Talking with the window closed (native talk)

With the stage in front and key, the talk shortcut goes to the page (`{type:"talk"}`). Otherwise the app talks itself (`Services/NativeTalk.swift`), like Siri: `AVAudioEngine` mic → 16 kHz mono 16-bit WAV, ended by the same voice-activity rules as `apps/web/src/vad.ts` (`VoiceActivity` in `Services/TalkAudio.swift`) → `POST /api/threads/:id/listen` on the newest chat with `x-nef-client: macos` → the turn's SSE (`agent` sets who's on stage, `action` opens native screens) → each `speechId`'s clips from `GET /api/speech/:id/:index` played on an `AVAudioPlayerNode`. It drives `presence`, `micLevel` and `onStage`, so the menu bar item and the pill follow; page presence messages are ignored while it runs. Pressing again sends (or cancels if nothing was said yet), cancels while thinking, and interrupts her while she speaks (`POST /api/speech/stop`, then listens). Escape cancels while the pill shows. A per-companion shortcut hands the chat to her first (`/handoff`). When the turn ends the page gets `{type:"refresh"}`. Both audio engines stop as soon as they're done. Log: `~/Library/Logs/Nefarith/talk.log`. Test hook: `NEF_TALK_TEST_WAV` (see `apps/macos/README.md`).

**Hands-free** (`prefs.keepListening`, "Keep listening after she answers", on by default; the native twin of the page's conversation mode): when her last clip has played, the mic opens again after 450 ms, so her own voice can't start the next turn, and the pill stays on listening. Follow-up turns wait 8 s for the owner to start, then end with a calm pill note (`model.talkNote`, "Stopped listening"). Escape ends it; the shortcut while listening sends what was said and stops after her answer (or stops at once if nothing was said); the shortcut while she speaks cuts in and keeps going. Two unheard clips in a row end it with "Didn't catch that"; any failure ends it with its notice. If the stage comes to the front and key between turns, native hands-free stops and the page takes over. Every turn of a session stays in the same chat. The rules are `ConversationLoop` (`Services/TalkAudio.swift`), unit-tested.

**Wake phrases** (`Services/WakeWord.swift`, opt-in: Settings › Shortcuts › "Listen for “Hey …”"; needs the microphone and Speech Recognition): an `AVAudioEngine` input tap with 4096-frame IO buffers feeds a cheap energy gate (`WakeGate`). Only while it's open (someone is making sound; cut after 6 s of continuous sound until the room is quiet again) does Apple's on-device `SFSpeechRecognizer` run, with the companions' names as contextual strings. `WakeMatcher` (pure, tested) wants "hey/hi/okay" plus a name or alias (Nef/Nefarith, Yuri, Ellie/Capella, Amy/Amethyst, Sunny/Sonora), within the first three words, sound-alike tolerant ("Elly", "Neff", "Nev", "a cappella"), or one of the owner's own phrases (Settings, and the hub's `wake.<id>` memories, read from `GET /api/memories`). The hub reads the same memories (`wakePhrasesFrom` in `apps/hub/address.ts`, wired in `app.ts`): a typed or heard message that opens with one, followed by what follows a name said on its own ("Sis, got a minute?", not "Sis just texted me"), counts as calling her by name and wins over a cast name inside the phrase; phrases made only of greetings or filler are ignored (here and in `WakeMatcher`), and the phrases are transcriber hotwords. Clearing a phrase in Settings archives its memory. "Hey Siri" / "OK Siri" / "Siri, …" never match, and "Hey Siri" is among the contextual strings so the recognizer doesn't bend it into "Hey Yuri". The screen being locked or asleep pauses the listener (`MacPresence`), and so does battery power when "Only when plugged in" is on. With `NEF_WAKE_LOG_TEXT=1` what it heard goes to `~/Library/Logs/Nefarith/talk.log`, for tuning the aliases from real misses. On a match the same mic stream, plus everything heard since the speech began, is handed to native talk: if words follow the phrase, the whole clip is the first message; if the owner paused after it (no words after it, under 3 s), it's dropped and the pill listens for the request. With the stage front and key, the page gets `{type:"talk"}` instead. The listener pauses while native talk runs, while the page's presence isn't idle (its mic, or her speaking), and when the toggle or either permission is off. Idle cost on a MacBook Air (window closed, no speech): the app 0.3% CPU, but an open built-in mic costs `coreaudiod` about 16% of a core, so it stays opt-in and the toggle says the mic stays on.

## Voice models

`services/voice/models.py` is the one list of speech models: Kokoro, Qwen3-TTS VoiceDesign, the Qwen3-TTS cloning model that speaks every Expressive reply, and Qwen3-ASR, each pinned to a revision, plus the venv data Kokoro needs (spaCy English, UniDic). `serve.py` imports its ids, revisions and cache paths from it. `models.lock.json` beside it holds each pinned model's exact files and sizes; `requirements.lock` pins the Python packages. Changing a pin means a new voice: update both lock files and the Swift fallback sizes (`VoiceModel.approxBytes`, tested against the lock).

- CLI: `models.py status|download|verify [--pack light|expressive|all] [--model KEY] [--json]`, through `npm run voices`, `voices:download`, `voices:verify` (`tools/voice/models.mjs` finds the venv's Python). `status` uses only the standard library and never writes. `download` streams JSON lines `{event:"progress", model, phase, bytesDone, bytesTotal}` (phases: metadata, repairing, downloading, verifying, done, failed, installing) and ends with `{event:"result", ok, items}`; it resumes, replaces files of the wrong size, and points `refs/main` at the pin. `verify` checks each file's size offline (`--load` also loads each model once and makes a short clip, or transcribes 1 s of silence) and records the result in `<root>/voice-models.json`.
- Root: `NEF_KOKORO_HOME`, else `<repo>/tmp/kokoro`; weights in `hf-home/hub`. Saved voice references are `<root>/../voices/*.wav`; they are never deleted or remade by the CLI, the app or the hub. `status` reports them (exact when it has the companions' designs, from `--designs -` or the hub's `GET /api/voice/designs`); a missing one means a new voice gets designed and she sounds different, and the UI says so.
- The Mac app (`Services/VoiceInstaller.swift`, `Panels/VoicesPanel.swift`) creates the venv from `requirements.lock`, runs `download --json` for the pack (or one model) with byte progress per row, restarts the voice server when anything changed, and runs `verify --load` from Check Again. Rows: Installed and checked, Installed, Partly downloaded (Resume), Not downloaded (Download), Different version or Check failed (Repair).
- The hub serves `GET /api/voice/models` (the CLI's status, cached 30 s, `?refresh=1` to read again) and the web Settings tab shows it read-only with the `npm run voices:download` command.

## Processes (macOS)

- At launch (after setup) the app starts the voice server (`tmp/kokoro/venv/bin/python services/voice/serve.py`) and the hub (`node node_modules/tsx/dist/cli.mjs apps/hub/index.ts`), with the owner's **login-shell environment** (a Finder-launched app has none, and the Anthropic gateway lives there), plus keys from the keychain and `NEF_SPEECH` from the voice choice.
- If a hub or voice server is already running (`npm run dev`), the app uses it and says "started in Terminal". It can't restart those, and keys saved in the app only reach a hub the app started.
- Both children get `NEF_PARENT_PID` and exit within two seconds if the app dies, so no orphan holds the port. The hub reports `{pid, launcher}` at `GET /api/health/identity`.
- Logs: `~/Library/Logs/Nefarith/{hub,voice,voice-install}.log`, trimmed past 5 MB; `talk.log` (native talk) past 1 MB.
- The theatre loads Vite (`:5173`) when it's running, otherwise the hub's built page (`:8787`, from `dist/web`, built automatically if missing).

## Building

```bash
apps/macos/scripts/build-app.sh          # release → apps/macos/build/Nefarith.app
apps/macos/scripts/build-app.sh --debug
apps/macos/scripts/check.sh              # compile, print diagnostics only
cd apps/macos && swift test              # logic tests
```

The build is signed with the first Apple Development identity in the keychain (or `NEF_SIGN_IDENTITY`), so macOS keeps permission grants across rebuilds.
