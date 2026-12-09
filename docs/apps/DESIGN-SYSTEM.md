# Design system and UI blueprint

The native UI's components, the decisions behind them, and their caveats. Written for the macOS app first and meant as the blueprint for iOS: each component lists its web/iOS counterpart.

## Direction

Nefarith is a home for five companions, not a dashboard. The native chrome is **quiet, system-native Mac** (SF Pro, semantic colours, standard controls, Liquid Glass where the system uses it), with the brand in one place: the **night sky** (the setup sidebar, the stage, the icon) and **the presence mark in each companion's colour**. Copy is short, plain and from the owner's side.

The bar is Apple's own apps: the setup tour follows the macOS Installer (steps down a sidebar, Back/Continue at the bottom), Settings follows System Settings (sidebar of coloured tiles, grouped cards), the menu bar item behaves like a system extra, and permissions are asked in context with a reason and a test.

## Tokens

| Token | Value | Source |
| --- | --- | --- |
| night | `#14121B` | `--night` in `apps/web/src/styles.css` |
| night raised | `#1E1B28` | |
| night line | `#322E40` | `--night-line` |
| moon | `#ECE9F4` | `--moon` |
| moon dim | `#A29DB3` | `--moon-dim` |
| spacing | 4, 8, 12, 20, 28, 40 pt | `Theme.Space` |
| radius | control 8, card 12, panel 18 | `Theme.Radius` |
| motion | `settle`: spring 0.38 s, damping 1 (state changes); `snap`: 0.24 s, 0.9 (presses) | `Theme` |

**Names.** The app shows each companion's full name (Nefarith, Yuri, Capella, Amethyst, Sonora) in labels, menus, the cast strip and captions. Her short name (Nef, Yuri, Ellie, Amy, Sunny by default, or the owner's own) is for talking: it appears in examples of what to say ("Say “Hey Elle” to talk") and as the secondary line where it helps (the cast strip tooltip).

Companion colours (keep in step with `apps/hub/agents.ts` and `apps/web/src/cast.ts`):

| Companion | Accent (light UI) | Glow (dark UI) |
| --- | --- | --- |
| Nefarith | `#0A5C5C` | `#6FC7C1` |
| Yuri | `#5A4A7A` | `#B9A6E3` |
| Capella | `#8A3A4A` | `#F0899B` |
| Amethyst | `#4A3A8A` | `#9C8CF0` |
| Sonora | `#C47820` | `#FFC163` |

**Presence mark (4 Dec 2026):** one shape per state, the same for every companion, drawn in her colour. Resting: a still, flat ribbon. Listening: three silk ribbons that rise with the mic level. Thinking: six small lights roaming inside the space. Speaking: five bars in a syllable rhythm. It replaced the earlier one-mark-per-companion set (Tide, Ribbon, Spark, Fireflies, Sunburst): the owner chose one state language over per-companion identity, which the colour and name already carry.

## Components

| Component (Swift) | File | Does | Web / iOS counterpart |
| --- | --- | --- | --- |
| `ListeningAnimation` | `Design/ListeningAnimation.swift` | The presence mark (shape by state, colour by companion) in one `Canvas` inside `TimelineView`; paused when idle or Reduce Motion is on | Port to a `<canvas>` with the same formulas (`ListeningStyles`) for the web mic button and the iOS app |
| `CompanionEmblem` | `Design/Components.swift` | The mark on a night disc: how a companion appears in native UI | Cast strip avatar |
| `BubbleMark` / `BrandMark` | `Shell/MenuBarIcon.swift` | The brand mark: a speech bubble with five voice bars (Capella, Yuri, Nefarith tallest in the middle, Amethyst, Sonora). `BubbleMark` is the template glyph (bars cut out, widened for 16 pt); `BrandMark` draws it in colour (setup sidebar). Same geometry as `assets/brand/app-icon-macos.svg` | `apps/web/public/icons/icon.svg` |
| Menu bar item | `Shell/StatusItemController.swift` | Template bubble mark when idle; widens to a still glyph of her mark while active (wave, lights or bars, drawn with Core Graphics from `ListeningStyles.shapes`). A memory waiting for the owner's OK adds a still dot on the bubble's corner, with the count in the VoiceOver label and tooltip ("Nefarith, 1 memory waiting for your OK") and a row in the classic menu. Never animated, and the image is set only when the state, companion or dot changes: see Decisions. Left click opens the popover; right click or Control-click opens the classic menu (header, Talk, Bring In, Invite Everyone, Open, Settings, Quit) | iOS: none (Live Activity is out of scope) |
| Menu bar popover | `Shell/MenuBarPopover.swift` | Glass panel like Control Center's: the cast in a `DepthCarousel` (her mark centred and moving, the others still; click one to bring her in without opening the window), "Capella is here" and service status, the big `TalkButton`, `QuickAdd`, "1 memory waiting for your OK" when one is (opens Memory at Needs OK), Open Nefarith, Invite everyone (person.3) and Settings. Non-activating but takes keys; closes on Escape, an outside click, another app coming forward, or the item. Content is built on open and dropped on close, so nothing animates while shut. The pill stays away while it's open | iOS: none; web: the cast strip and composer already cover it |
| Listening pill | `Shell/ListeningHUD.swift` | System Liquid Glass island (`glassEffect`, refraction and reflection, follows light and dark) under the menu bar, with a separate action bubble that splits off for Stop or Open Settings, while she's active and you're in another app or the window is closed; non-activating. Captions morph letter by letter (`MorphText`). A failed native talk lands a `StatusMorph` cross on her mark (amber for "Didn't catch that", "She's still answering", "Voices are still starting"; red for "Can't reach the hub", "Allow the microphone in System Settings" with Open Settings), cleared after a few seconds. Shows the hands-free caption ("Still listening", "Stopped listening") and the wake phrase that called her. While she says a reminder with the window closed, her words, up to three lines. Its SwiftUI content is removed once it has left | iOS: in-app banner |
| `SetupFlow` | `Setup/SetupFlow.swift` | Installer-style tour, 12 steps (welcome, about you, your Mac, chat model, voices, speaking, language, permissions, shortcuts, privacy, connectors preview, ready), resumes where you left off (`setupStep`, migrated by `SetupStep.migrated` when steps change); slides forward and back, cross-fades with Reduce Motion | iOS onboarding: same steps minus Mac-only ones |
| `StepPage` | same | Title, one-line why, content; 480 pt column | |
| `SettingsCard` / `CardRow` | `Design/Components.swift` | Grouped box with hairline rows, like System Settings | iOS `Form` sections; web panels |
| `DrillRow`, `GlyphTile`, `ConnectorTile`, `AccountAvatar` | `Settings/ConnectorsPane.swift` | A whole-row button with a chevron that opens a page (System Settings drill-down); a symbol on a lit coloured tile (also draws the sidebar tiles); a connector's tile in its category colour; a profile picture with initials until it loads (cached per address) | Web: `.connector-icon`, `.connector-avatar` in `panels.css` |
| `WeatherLocationCard`, `WeatherPlacesCard` | `Settings/WeatherCards.swift` | Weather's page: Location access with **Use My Location** (the only place the macOS prompt is shown), laid out like Apple Calendar's access card; saved places as rows with **Remove**, and a name + town row with **Add** | Web: the places are one text field; location is Mac only |
| `PhonesPane` (`AddPhoneCard`, `QRCodeView`, `DevicesCard`) | `Settings/PhonesPane.swift`, `Services/LinkedDevices.swift` | Settings › iPhone: "Let your iPhone connect" (Tailscale) and an off-by-default "Also on your home Wi‑Fi" with the honest note, the listener state in words; while on and on screen, **Add an iPhone** with the pairing link as a QR code (`CIQRCodeGenerator` trimmed to its modules, 4-module white quiet zone, whole-pixel nearest-neighbour scaling), the 6-digit code with a live countdown, New Code, Copy Link, and the addresses the phone will try (Tailscale first); **Your iPhones** with last seen, Rename… and Remove… (confirmed). Reloads on the `devices` event | Web: `PhonesPanel.tsx` + `phones.ts` in the browser Settings panel (QR via `qrcode-generator`); "Manage iPhones from the machine Nefarith runs on." from another machine |
| `StatusLabel` | same | Icon + text for ok, warning, failed, neutral, busy | Web status chips |
| `ShortcutRecorder` | same | Click, press keys; Escape cancels, Delete clears; refuses plain keys, warns on known conflicts; pauses global shortcuts while recording | iOS: none |
| `MicTester` | same | Live level from `AVAudioEngine` for the permission test, drives her mark | Web: `mic.ts` meter |
| `CameraPreview` | same | Live preview for the camera test | |
| `CompanionPicker` | `Setup/SetupSteps.swift` | Five selectable cards with live marks | Cast strip |
| `VoicesPanel`, `BrainPanel`, `PermissionsPanel`, `ShortcutsPanel`, `SpeechPanel`, `LanguagePanel` | `Panels/` | Shared by setup and Settings so both stay identical | Web settings page (to build) |
| `NightBackdrop` / `SectionHeader` | `Design/Theme.swift`, `Design/Components.swift` | Settings sits on a quiet night gradient with her glow in the corner (moonlight in light mode); the sidebar carries the brand mark, each page opens with a header in her colour; cards use `cardSurface` instead of the default grouped form | Web: the night sky backdrop and glass panels |
| iPhone screens kit | `apps/ios/src/components/ui.tsx`, `apps/ios/src/theme.ts` | The iPhone counterpart of the Mac Settings look, used by Chats, Chat, Settings and Pair: `Backdrop` (night gradient with the aurora band, her glow from the top corner as the shadow of an off-screen disc, still stars; moonlight in light mode; Pair is always night via `Night`), `Header` (a 44 pt `SymbolTile` in her `controlTint` + title + one line, like `PaneHeader`), `Section`/`Card` (a Liquid Glass card with hairline `Row`s; a row takes a `SymbolTile`, a detail line, a value, a trailing control and a chevron), `Button` (glass capsule; `prominent` tinted, `small` for inside rows, `destructive` in red), `Toggle`, `Step`, `Emblem` (her initial on a night disc ringed in her glow, for chat rows and replies), `Callout` (a symbol and a line on a tint for errors and blocked permissions). SF Symbols through `ImageFactory.loadFromSymbol`. Tile colours follow iOS Settings (mic pink-red, sound orange, Mac indigo) | Mac: `NightBackdrop`, `PaneHeader`, `cardSurface`, `CardRow`, `GlyphTile`, `CompanionEmblem` |
| `VoiceWave` (iPhone) | `apps/ios/Modules/Talk/src/VoiceWave.tsx`, `ios/HybridVoiceWaveView.swift` | The Stage composer turns into your voice while she listens: the listening mark (three silk ribbons, `ListeningStyles.ribbon`) in her glow, in three `CAShapeLayer`s. It reads the mic level straight from `TalkEngine` and runs a 30 fps display link only while listening and on screen, so React does nothing per frame (the `level` event is dropped in `state.ts`). Reduce Motion: the ribbons hold still and brighten with your voice. The talk button shows Stop for the whole conversation, the pause between hands-free turns included; one tap ends it (mid-sentence, what you said is still sent and answered, as on the Mac) | Mac: `ListeningAnimation` in the pill; web: `presenceMark.ts` |
| `ReplyBoxRow` / `ReplyBoxPreview` | `Settings/SettingsView.swift` (Appearance › Stage) | "Reply box" slider for how solid the night glass behind her replies on the stage is, 40–100 % (default 60 %, the web's own), with a preview of the box over a night sky with something light behind it. Kept in `Preferences.replyBoxGlass`; `TheatreWindowController.replyBoxScript` sets `--dialogue-glass` on the page before its first paint and live as the slider moves, plus `--dialogue-text-shadow` below 60 % so the words still read over her | Web: `.dialogue` in `styles.css` keeps 60 %; the setting is Mac only |
| `QRScanner` (iPhone) | `apps/ios/Modules/Talk/src/QRScanner.tsx`, `ios/QRScannerCameraView.swift` | The Pair screen's in-app scanner: AVFoundation metadata capture, QR only, in a rounded square with corner marks; the camera runs only while it is on screen; one success haptic per code. Camera permission is asked when you tap Scan (`QRScannerAccess`), a refusal says where to turn it on, and with no camera (Simulator) Pair shows the typed form instead. A scanned link gets the same "Pair with …?" tap as a Camera-app link | Mac: `QRCodeView` draws the code it reads |
| `ChoiceRows` | `Panels/SpeechPanel.swift` | One-of-a-few choices as rows with a line each and a checkmark (talk or type, reply language) | Web `settings-choice` radios |
| `WakePhraseCard` | `Panels/ShortcutsPanel.swift` | Switch for "Hey Yuri" / "Hey Nef" wake phrases, the Speech Recognition state, and the cost note | iOS: Siri App Intents later |
| `ShortNamesCard` | `Panels/ShortcutsPanel.swift` | What you call them: one row per companion, her full name and a field for the short name you use, a reset back to her default, and the reason under the field when a name can't be hers ("Amethyst already goes by Amy."). Each is a `name.<id>` memory, defaults included | Web: `ShortNamesEditor.tsx` in the browser Settings tab |
| `AtAGlance` | `Settings/SettingsView.swift` | Four tiles at the top of General with the current state of chat, voice, talk shortcut, appearance | |
| Quick guide | `Guide/QuickGuide.swift` | Five glass cards pointing at the moon, the cast, the mic, the menu; the arrow and card are one liquid shape (`GlassGroup`), titles morph, step dots in her colour; Return/Escape | Web: coach marks over the same elements |
| Pieces | `Design/Pieces/` | Ported from SwiftPieces (MIT + Commons Clause; `LICENSE-SwiftPieces.txt`), adapted to macOS (hover, Reduce Motion, no haptics). Shared springs and glass helpers in `PieceMotion`. Setup and Settings set: `StepTrail` (setup sidebar: glass beads with a moonlit puck; click a reached step to go back), `OutcomeStamp` (Ready step: ring in her colour, then her mark; a cross with Show Logs / Try Again if the hub fails), `KeyField` (API key entry with reveal and Save), `ChoiceList` (voice set), `FloatingField` (name), `GlassSegments` (Chat Model Cloud / On this Mac, Appearance), `.toggleStyle(.flow)` (every switch in Settings and the Privacy step). Menu bar set: `glassSurface` + `GlassGroup` (glass with hover and press), `StatusMorph` + `MorphText` (ring that closes into a check or cross; letter-by-letter captions), `DepthCarousel` (receding row, click a neighbour), `TalkButton` (from voice-recorder: click to talk, hold to talk and let go to send, live bars and timer), `QuickAdd` (from reminder-pill and glass-quick-add: reminder with the usual times or "Pick a time…" (native day and time fields, Today/Tomorrow, past times refused; Return saves, Escape backs out) via `POST /api/reminders`, or a note she remembers via `POST /api/memories`) | Web: same behaviours, built in CSS; the Reminders panel edits a coming-up reminder's words and time, and gives one that went off a New time (`PATCH /api/reminders/:id`) |
| Logs (web view) | `apps/web/src/LogsPanel.tsx`, `logs.ts`, `logs.css`; CSV saved by `WKDownload` in `Shell/TheatreWindowController.swift` | The drawer's Logs, top to bottom: range (24 h rolling; 7/30/90 days as whole local days ending today; Custom dates, remembered), a 2×2 summary with Cost as the one large figure and the price-table date, where the cost goes (one row per part with tokens, dollars, share and a thin bar; 5-minute and 1-hour cache writes split when both occur), a flex-bar chart by hour or day (hover, tap or arrow keys show a bar), Breakdown (Day, Month, Companion, Chat, Model, Purpose; a row opens to tokens and cost by part; 12 rows, then Show all), Voice and hearing ("Both run on your Mac, so there's no bill."), More numbers (folded), every event (filters, 50 a page, Load more), Export CSV, footnote. Money under $0.01 to 4 significant digits, never $0.00 for a cost; tokens with commas below 10,000, then 12.3K and 1.2M. Polls only while open and visible | iPhone: Library › Logs (`apps/ios/src/screens/LogsScreen.tsx`), same sections, words and formats; CSV through the share sheet |

## Decisions

- **App icon follows the appearance (4 Dec 2026).** Dark: the night tile (moonlit bubble, `app-icon-macos.svg`, also the bundle icon). Light: the moonlight tile (night bubble with glowing bars, `app-icon-macos-light.svg`), switched on the Dock icon at runtime by `AppIconSwitcher`. The web favicons follow `prefers-color-scheme`. `npm run icons` builds all of them.
- **Menu bar glyph is still (4 Dec 2026).** Every `NSStatusItem` image change makes AppKit re-snapshot its replicants for each menu bar (`_updateReplicants`), about 15–20 % CPU at 15 fps no matter how cheap the drawing. So the item shows one still glyph per state; the motion lives in the pill. Measured: pill + menu bar went from ~26 % to ~7 % CPU while she's active.
- **Hands-free by default, wake phrases opt-in (4 Dec 2026).** After a reply the mic reopens (450 ms after playback) until 8 s of silence, Escape, or the shortcut. Wake phrases use on-device `SFSpeechRecognizer` behind an energy gate; the mic stays open, which costs coreaudiod ~16 % CPU, so they're off by default and the card says so.
- **Swipes like Safari (6 Dec 2026).** Two-finger swipes go back and forward in Settings › Connections and close the stage's drawer (left) and side Script (right), tracking the fingers through the system's swipe tracker; each keeps its button and key (back button, ⌘[, ⌘], Close, Escape). With nothing open the stage takes no swipe. See ARCHITECTURE.md › Swipes.
- **Panels follow the appearance (4 Dec 2026).** The web drawer is moonlight in light mode and night glass in dark; the native pill uses system glass, so it follows too. The stage itself stays night.
- **Reminders out of sight are said, and kept as a notification (5 Dec 2026).** The owner's rule is that alerts are spoken in her words, not toasted. With the stage hidden she says it through the pill, and a quiet notification (no sound, Done and Snooze) is the record and the only signal when voices are off or the Mac is muted. A locked screen gets the notification now and her voice on return (within 15 min, if it still waits): nobody hears a locked room, and the unlock is when someone does. Permission is asked at the first reminder that needs it, never at launch.
- **Pairing codes only while someone can see them (7 Dec 2026).** Settings › iPhone makes a code only while its window is on screen (occlusion state) with the phone listener open, makes a new one when it runs out, when a phone uses it (the `devices` event) or when the networks change, and clears it otherwise. Every open screen gets the same live code from the hub, which lapses on its own within 10 minutes. The QR is always black on white with a quiet zone, in dark mode too, because the iPhone Camera reads that most reliably.
- **Native controls first.** Standard buttons, toggles, segmented pickers and `DatePicker` pick up Liquid Glass and accessibility for free. Glass is used only for floating surfaces (the pill, the guide, the menu bar popover).
- **One accent per companion, used sparingly.** System blue stays the control accent so the UI reads as Mac; companion colour appears only in her mark.
- **Settings chrome in her colour, buttons in glass (5 Dec 2026).** The Settings sidebar is drawn (not a `List`): refined tiles (lit gradient, hairline, contact shadow, per-symbol optical size) and the selection as a quiet glass highlight in her colour that slides between rows, brighter while the sidebar has keyboard focus; arrows, Home/End and type-to-jump keep the list's keyboard behaviour. Buttons in a `CardRow` are system Liquid Glass (`.buttonStyle(.glass)`); a prominent one is `.glassProminent` tinted `Companion.controlTint`. Web counterpart: the `.btn` set in `panels.css` (secondary glass, `btn-primary`, `btn-quiet`, `btn-danger`, `btn-lg`, `btn-icon`; 36 px, 44 px on touch).
- **Wordmark and names in a rounded face (5 Dec 2026).** `--font-brand` is SF Pro Rounded on Apple devices (`ui-rounded`, as native Settings sets its brand and pane titles) with Nunito elsewhere; replaced Syne.
- **Ask permissions in context.** Only the microphone is marked as needed. Each permission shows why in one line, its state, and Allow / Open System Settings. Settings adds an in-app switch, because macOS lets the owner revoke only in System Settings.
- **Keys never shown twice.** After saving, the field becomes "Saved in Keychain" with Replace and Remove (confirmed).
- **Honest unsupported states.** Providers the hub can't chat with yet can be saved and tested, with a footer saying so; no fake "active" state.
- **Every step can be left.** Only the machine check (Node, packages) and a working chat key block Continue, and the chat step offers "Set Up Later".
- **Roundtable: the tray is the table (8 Dec 2026).** Five Live2D models at once would break the one-model GPU budget, so at a roundtable the speaker keeps the stage figure and the cast tray becomes the table: every seat lit with her (still) mark, every name shown while the stage is 720 px or wider (only the speaker's on a phone or beside a narrow stage), the one talking glows, and seats still to speak this round breathe softly (a ring whose opacity alone animates; steady with Reduce Motion). "Leave table" sits in the top bar (a door-and-arrow glyph with the words; the glyph alone at 560 px and under, like Script and Voice); the iPhone's Chats header has Invite everyone as an icon-only person.3 button with its name kept for VoiceOver; the composer says "Or type to everyone…". Past chats has New chat and Invite everyone side by side; table chats read "Roundtable · Today".
- **Camera on is never quiet (8 Dec 2026).** Camera mode keeps the Mac's camera running for a conversation, so every surface says so while it is: a "Camera on" pill with Turn off on the stage ("Mac camera on" on a browser or phone, since they may turn it off), the menu bar pill outside the stage whenever it's on, whatever the listening-pill setting ("Camera on" in primary text with a green `video.fill` beside her name, and Turn off), and the system camera light. The camera button sits between the message box and Send, only in the Mac app with the camera switch on: a quiet round button drawn like the page's other inline icons, lit in her colour while on (`aria-pressed`, label "Keep the camera on"), 44 px on touch, no motion beyond the press with Reduce Motion. See ARCHITECTURE.md › Screen and camera.
- **Theatre window = web stage.** The top bar is the title bar: traffic lights get 84 px of room, and empty space drags and double-click zooms, like a native title bar.

## References and licences

Researched on 4 Dec 2026. Nothing was copied; these informed patterns only.

| Source | What it offered | Licence note |
| --- | --- | --- |
| Apple HIG: Onboarding, Settings, Menu bar | The bar for every surface | Apple guidelines |
| macOS Installer, System Settings | Step sidebar; settings sidebar with tiles | Apple |
| [swiftpieces.com](https://swiftpieces.com) | SwiftUI pieces (controls, glass, flows), iOS-first | Free pieces are MIT + Commons Clause; Pro is paid. Don't paste code into this public repo without checking `/license`. |
| [screensdesign.com](https://screensdesign.com) | Onboarding and permission flows from top apps | Screenshots for inspiration only |
| [navbar.gallery](https://www.navbar.gallery) | Sidebar layouts | Screenshots for inspiration only |
| [ui.wensity.com](https://ui.wensity.com) | React components (a Dynamic Island–style toast informed the pill; follow-cursor labels the guide) | 41 free components MIT; Pro may not be redistributed. Its WebGL "Siri orb" was rejected for cost. |

## Performance budget

Measure against these after every UI change (Activity Monitor or `top -pid`, idle, theatre closed, M3 Air):

| Surface | Budget |
| --- | --- |
| App idle (menu bar only) | ≤ 0.5 % CPU, no timers running |
| Menu bar while active | One image per state change, no timer (animated images cost ~15–20 % in AppKit) |
| Listening pill | One `Canvas` at ≤ 30 fps, removed when hidden; ~7 % CPU while shown (measured 4 Dec) |
| Wake phrases | App ≤ 0.5 %; the open mic costs coreaudiod ~16 % — off by default |
| Menu bar popover | Only the centred mark animates while open; content dropped on close (no `TimelineView` survives) |
| Setup / Settings animations | Paused when the window closes; `TimelineView` paused when idle or Reduce Motion is on. A hidden SwiftUI view keeps ticking: take animated views out of the tree when hidden (the theatre placeholder does) |
| iPhone voice wave | Display link only while listening and on screen; nothing in React per frame. Simulator, 7 Dec: app ~12.5 % idle on the Stage (her web view), ~15 % listening (mic feed, VAD and wave) |
| Native talk | Mic engine only while listening, playback engine only while she speaks; nothing when idle |
| Memory (app without web view) | ≤ 80 MB |


## Caveats

- **Talking from another app**: the web page stops the mic when its window is hidden (WebKit marks the page hidden), so with the stage not in front the app captures and plays audio itself (native talk, `Services/NativeTalk.swift`; see ARCHITECTURE.md). Its voice-activity numbers copy `apps/web/src/vad.ts`; change both together. Plain Escape is held as a global shortcut only while the pill is up.
- **System Audio Recording** has no public status API: after asking, the app shows "Check in System Settings".
- **macOS 27** hides menu item images by default; items that carry meaning set `preferredImageVisibility = .visible` (`NSMenuItem.showImage()`).
- **Signing**: an ad-hoc build loses permission grants on every rebuild; the build script signs with an Apple Development identity to avoid that.
- **The presence marks are drawn twice**: SwiftUI `Canvas` (`ListeningStyles`) and the web port `apps/web/src/presenceMark.ts`. Keep the formulas in `ListeningStyles` as the reference and port them, don't redesign them per platform.
