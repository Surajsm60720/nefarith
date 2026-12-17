# Design system and UI blueprint

The native UI's components, the decisions behind them, and their caveats. Written for the macOS app first and meant as the blueprint for iOS: each component lists its web/iOS counterpart.

## Direction

Nefarith is a home for five companions, not a dashboard. The native chrome is **quiet, system-native Mac** (SF Pro, semantic colours, standard controls, Liquid Glass where the system uses it), with the brand in one place: the **night sky** (the setup sidebar, the stage, the icon) and **the presence mark in each companion's colour**. Copy is short, plain and from the owner's side.

The bar is Apple's own apps: the setup tour follows the macOS Installer (steps down a sidebar, Back/Continue at the bottom), Settings follows System Settings (a sidebar of plain symbols, frosted grouped cards in two columns when there's room), the menu bar item behaves like a system extra, and permissions are asked in context with a reason and a test.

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
| `RowBadge` / `BadgeLabel` | `Design/Components.swift` | A row's SF Symbol, plain and monochrome in a neutral 28 pt round badge (`her` lights it teal for the row a pane is about); `BadgeLabel` adds the title and a line under it. Same symbol names as the iPhone's rows where the iPhone has the row (speaker.wave.2, text.bubble, mic.fill, waveform, iphone), the Mac's own otherwise. No coloured tiles anywhere in Settings or setup; connectors keep their own logos, and one without a logo gets this badge | iOS `RowSymbol`; web panels |
| `SettingsColumns` | `Design/Components.swift` | A `Layout` for a pane's cards: two columns once the content is at least 684 wide (each at least 330), one below that; content tops out at 1184 (two ~580 columns, centred) so a full-screen window still reads as columns. `.settingsColumn(.leading/.trailing/.span/.auto)` places a card (`.auto`: whichever column is shorter at that point, for pages whose cards vary, like a connector's page); narrow, cards stack in the order written. A layout rather than an `if`, so cards keep their state across the line. `settingsWide` in the environment tells a pane which it got (Chat Model shows the chosen provider's form beside the list when wide). Panels shared with setup use it too and stay one column there | Web: settings grid |
| `DrillRow`, `ConnectorLogo`, `AccountAvatar` | `Settings/ConnectorsPane.swift`, `Settings/ConnectorLogo.swift` | A whole-row button with a chevron that opens a page (System Settings drill-down); a connector's own logo, or its symbol in a neutral `RowBadge`; a profile picture with initials until it loads (cached per address) | Web: `.connector-icon`, `.connector-avatar` in `panels.css` |
| `AddMcpServerCard`, `McpServerForm`, `McpServerCard`, `McpToolsCard` | `Settings/McpServerCards.swift` | MCP servers (docs/apps/mcp.md): an inline add form on the Connectors list (name, On this Mac / At an address, command and one argument per line or the address, secrets as name + secure value, and "This runs as you, on this Mac:" with the exact command before anything runs); on the server's page, what runs with Edit…, Test / Refresh Tools with what it found, Remove…; then one row per tool with a Reads/Changes chip, an ask-mode menu and its switch | Web: `.connector-mcp` block in `ConnectorsPanel.tsx` (no add or edit; "Never asks" disabled) |
| `WeatherLocationCard`, `WeatherPlacesCard` | `Settings/WeatherCards.swift` | Weather's page: Location access with **Use My Location** (the only place the macOS prompt is shown), laid out like Apple Calendar's access card; saved places as rows with **Remove**, and a name + town row with **Add** | Web: the places are one text field; location is Mac only |
| `PhonesPane` (`AddPhoneCard`, `QRCodeView`, `DevicesCard`) | `Settings/PhonesPane.swift`, `Services/LinkedDevices.swift` | Settings › iPhone: "Let your iPhone connect" (Tailscale) and an off-by-default "Also on your home Wi‑Fi" with the honest note, the listener state in words; while on and on screen, **Add an iPhone** with the pairing link as a QR code (`CIQRCodeGenerator` trimmed to its modules, 4-module white quiet zone, whole-pixel nearest-neighbour scaling), the 6-digit code with a live countdown, New Code, Copy Link, and the addresses the phone will try (Tailscale first); **Your iPhones** with last seen, Rename… and Remove… (confirmed). Reloads on the `devices` event | Web: `PhonesPanel.tsx` + `phones.ts` in the browser Settings panel (QR via `qrcode-generator`); "Manage iPhones from the machine Nefarith runs on." from another machine |
| `StatusLabel` | same | Icon + text for ok, warning, failed, neutral, busy | Web status chips |
| `ShortcutRecorder` | same | Click, press keys; Escape cancels, Delete clears; refuses plain keys, warns on known conflicts; pauses global shortcuts while recording | iOS: none |
| `MicTester` | same | Live level from `AVAudioEngine` for the permission test, drives her mark | Web: `mic.ts` meter |
| `CameraPreview` | same | Live preview for the camera test | |
| `CompanionPicker` | `Setup/SetupSteps.swift` | Five selectable cards with live marks | Cast strip |
| `VoicesPanel`, `BrainPanel`, `PermissionsPanel`, `ShortcutsPanel`, `SpeechPanel`, `LanguagePanel` | `Panels/` | Shared by setup and Settings so both stay identical | Web settings page (to build) |
| `NightBackdrop` / `SectionHeader` / `PaneTitle` | `Design/Theme.swift`, `Design/Components.swift`, `Settings/SettingsView.swift` | Settings sits on a quiet night gradient with her glow in the corner and a few stars (moonlight in light mode); the sidebar opens with who's here ("Nefarith is here", her mark on a night disc) and whether the hub and voices run; each page opens with its plain symbol in her teal, a 22 pt bold title and one line; cards use `cardSurface` (frosted glass) instead of the default grouped form. Her teal (`Theme.her`: #6FC7C1 on night, #0A5C5C on moonlight; `Theme.herControl` behind white words) is the only chrome colour: the selected section, pane symbols, held changes, the slider and prominent buttons | Web: the night sky backdrop and glass panels |
| iPhone screens kit | `apps/ios/src/components/ui.tsx`, `apps/ios/src/typeScale.ts`, `apps/ios/src/companions.ts` | Final 2 (15 Dec 2026). List screens: `Backdrop` (flat night `#14121B`, or `#F1F0F5` in light mode; no aurora, glow disc or stars), `Header` (glass round buttons on their own row at the right, then the 34 pt large title; no tile, no subtitle), `Section`/`Card` (opaque grouped rows on `#1E1B28` / white, 22 pt corners, Title 3 section titles, Footnote footers), `Row` (Body title, Subheadline detail, a face or a logo where the row is a person or a service, never a symbol tile; `destructive` for red actions), `Button` (a quiet fill capsule; `prominent` tinted; `glass` for floating buttons and small controls such as Settings' Check), `GlassBacking` (Liquid Glass as a layer behind a field or capsule), `Toggle` (`UISwitch` through `app-talk`'s `Switch`), `Face` (her head and shoulders, made on the phone from her model by `FaceMaker`, on a disc lit in her glow; the disc alone, her colour mark, until the face exists), `Duo` (roundtable). SF Symbols through `ImageFactory.loadFromSymbol`. Text inside a `LiquidGlassView` loses its colour, so coloured words sit on a glass layer, not inside it | Mac: `cardSurface`, `CardRow`; web: panels |
| `VoiceWave` (iPhone) | `apps/ios/Modules/Talk/src/VoiceWave.tsx`, `ios/HybridVoiceWaveView.swift` | The Stage composer turns into your voice while she listens: the listening mark (three silk ribbons, `ListeningStyles.ribbon`) in her glow, in three `CAShapeLayer`s. It reads the mic level straight from `TalkEngine` and runs a 30 fps display link only while listening and on screen, so React does nothing per frame (the `level` event is dropped in `state.ts`). Reduce Motion: the ribbons hold still and brighten with your voice. The talk button shows Stop for the whole conversation, the pause between hands-free turns included; one tap ends it (mid-sentence, what you said is still sent and answered, as on the Mac) | Mac: `ListeningAnimation` in the pill; web: `presenceMark.ts` |
| `ReplyGlassRows` / `ReplyBoxPreview` | `Settings/AppearancePane.swift` (Appearance › Stage) | "Reply and message glass": one Clear–Solid slider for how solid the night glass behind her reply pill and your message box on the stage is, 40–100 % (default 60 %, the web's own), with a preview of both over a night sky with something light behind them. Kept in `Preferences.replyBoxGlass`; `TheatreWindowController.replyBoxScript` sets `--dialogue-glass` on the page before its first paint and live as the slider moves, plus `--dialogue-text-shadow` below 60 % so the words still read over her | Web: the reply pill and message box read `--dialogue-glass` (60 % when unset); the setting is Mac only |
| `QRScanner` (iPhone) | `apps/ios/Modules/Talk/src/QRScanner.tsx`, `ios/QRScannerCameraView.swift` | The Pair screen's in-app scanner: AVFoundation metadata capture, QR only, in a rounded square with corner marks; the camera runs only while it is on screen; one success haptic per code. Camera permission is asked when you tap Scan (`QRScannerAccess`), a refusal says where to turn it on, and with no camera (Simulator) Pair shows the typed form instead. A scanned link gets the same "Pair with …?" tap as a Camera-app link | Mac: `QRCodeView` draws the code it reads |
| `ChoiceRows` | `Panels/SpeechPanel.swift` | One-of-a-few choices as rows with a line each and a checkmark (talk or type, reply language) | Web `settings-choice` radios |
| `WakePhraseCard` | `Panels/ShortcutsPanel.swift` | Switch for "Hey Yuri" / "Hey Nef" wake phrases, the Speech Recognition state, and the cost note | iOS: Siri App Intents later |
| `ShortNamesCard` | `Panels/ShortcutsPanel.swift` | What you call them: one row per companion, her full name and a field for the short name you use, a reset back to her default, and the reason under the field when a name can't be hers ("Amethyst already goes by Amy."). Each is a `name.<id>` memory, defaults included | Web: `ShortNamesEditor.tsx` in the browser Settings tab |
| `AtAGlance` | `Settings/SettingsView.swift` | Four tiles at the top of General with the current state of chat, voice, talk shortcut, appearance: two by two in one column, four across when wide | |
| Quick guide | `Guide/QuickGuide.swift` | Five glass cards pointing at the moon, the cast, the mic, the menu; the arrow and card are one liquid shape (`GlassGroup`), titles morph, step dots in her colour; Return/Escape | Web: coach marks over the same elements |
| Pieces | `Design/Pieces/` | Ported from SwiftPieces (MIT + Commons Clause; `LICENSE-SwiftPieces.txt`), adapted to macOS (hover, Reduce Motion, no haptics). Shared springs and glass helpers in `PieceMotion`. Setup and Settings set: `StepTrail` (setup sidebar: glass beads with a moonlit puck; click a reached step to go back), `OutcomeStamp` (Ready step: ring in her colour, then her mark; a cross with Show Logs / Try Again if the hub fails), `KeyField` (API key entry with reveal and Save), `ChoiceList` (a list of choice cards; unused since the voice sets were removed on 10 Dec 2026), `FloatingField` (name), `GlassSegments` (Chat Model Cloud / On this Mac, Appearance), `.toggleStyle(.flow)` (every switch in Settings and the Privacy step). Menu bar set: `glassSurface` + `GlassGroup` (glass with hover and press), `StatusMorph` + `MorphText` (ring that closes into a check or cross; letter-by-letter captions), `DepthCarousel` (receding row, click a neighbour), `TalkButton` (from voice-recorder: click to talk, hold to talk and let go to send, live bars and timer), `QuickAdd` (from reminder-pill and glass-quick-add: reminder with the usual times or "Pick a time…" (native day and time fields, Today/Tomorrow, past times refused; Return saves, Escape backs out) via `POST /api/reminders`, or a note she remembers via `POST /api/memories`) | Web: same behaviours, built in CSS; the Reminders panel edits a coming-up reminder's words and time, and gives one that went off a New time (`PATCH /api/reminders/:id`) |
| Logs (web view) | `apps/web/src/LogsPanel.tsx`, `logs.ts`, `logs.css`; CSV saved by `WKDownload` in `Shell/TheatreWindowController.swift` | The drawer's Logs, top to bottom: range (24 h rolling; 7/30/90 days as whole local days ending today; Custom dates, remembered), a 2×2 summary with Cost as the one large figure and the price-table date, where the cost goes (one row per part with tokens, dollars, share and a thin bar; 5-minute and 1-hour cache writes split when both occur), a flex-bar chart by hour or day (hover, tap or arrow keys show a bar), Breakdown (Day, Month, Companion, Chat, Model, Purpose; a row opens to tokens and cost by part; 12 rows, then Show all), Voice and hearing ("Both run on your Mac, so there's no bill."), More numbers (folded), every event (filters, 50 a page, Load more), Export CSV, footnote. Money under $0.01 to 4 significant digits, never $0.00 for a cost; tokens with commas below 10,000, then 12.3K and 1.2M. Polls only while open and visible | iPhone: Library › Logs (`apps/ios/src/screens/LogsScreen.tsx`), same sections, words and formats; CSV through the share sheet |

## Type scale (iPhone, Final 2)

One spec per role on every screen, from the iOS text styles, in `apps/ios/src/typeScale.ts` (`font.*`). Themes change colour and bubbles, never these. The family is the system font (SF Pro); Nitro UI 0.4 takes a size and weight or a bundled font file, not a family name, so Japanese falls back through the system cascade (Hiragino Sans on a Japanese-region phone) and only gets its taller line. Mac and web follow the same table (`.font(.body)` and so on; `-apple-system` sizes on the web).

| Role | Spec | iOS style | Where |
| --- | --- | --- | --- |
| `largeTitle` | 34/41 bold | Large Title | Chats, Library, Settings, Connections titles |
| `navTitle` | 17/22 semibold | Headline | Chat header name, the Stage name chip, "Thinking…", buttons' own labels |
| `section` | 20/25 semibold | Title 3 | Library and Settings sections; your live words on the Stage |
| `row` / `body` | 17/22 | Body | List names, Settings rows, reminders, menus, search; chat bubbles, the English pill, memories |
| `japanese` | 17/24 | Body | Japanese in the pill and bubbles |
| `gloss` | 13/18 | Footnote | English under Japanese, footers, your words while she works |
| `subtitle` | 15/20 | Subheadline | Chat previews and times, row details, event card text |
| `cardTitle` / `button` | 15/20 semibold | Subheadline | Event card titles; More, Less, Undo, All, Keep, Check |
| `caption` | 12/16 (`captionStrong` semibold) | Caption 1 | Day labels, mood words, the legend; today's bar |

## Chat themes and moods (iPhone, Final 2)

One table in `apps/ios/src/companions.ts`. A chat takes its companion's theme for good (it doesn't follow her mood), so contrast is checked once per theme; only her bubble shifts a little with her mood (flustered `#FFE1EA`, hurt `#E3E6EE`, whispering `#EEE8FB`) and her mood word shows where it turns. Themes are always night.

| Companion | Sky, top to bottom | Her bubble / ink / English | Accent (card title and edge, send button) |
| --- | --- | --- | --- |
| Nefarith | `#12302F` `#0F1D22` `#13121A` | `#DCF2EF` / `#0E2423` / `#3F5E5B` | `#6FC7C1` |
| Yuri | `#2C2342` `#1C1729` `#141120` | `#EEE8FB` / `#221A3A` / `#5B4F73` | `#B9A6E3` |
| Capella | `#4A1622` `#2E1018` `#24101C` | `#FCE3E8` / `#3A1020` / `#6B4A52` | `#F0899B` |
| Amethyst | `#272050` `#1A1636` `#13111F` | `#E7E3FC` / `#1E1840` / `#554C7E` | `#9C8CF0` |
| Sonora | `#5A2C12` `#3B1C10` `#3A1626` | `#FFF0C4` / `#2A1A10` / `#6E5322` | `#FFC163` |

Your bubble is white at 16 % on every theme. Event cards (Saved to memory, Reminder at 21:00, Saved to notes): an SF Symbol and the title in her accent, the saved text in Subheadline, Undo, a 16 % fill of her accent and a 1 pt edge of it all round (never a left-border callout). A card sits under the reply that saved it (`message_id` / `messageId` from the hub), else by time.

Moods fold into five families for the Chats strip and its one-line legend: Happy (happy, laughing) `#E3B75A`, Flustered (flustered, tsundere) `#E58FA8`, Hurt (heartbroken, jealous, angry, scared) `#8A93A6`, Whispering `#A193E8`, Calm (neutral, or none) moon at 18 %. Mood words: Calm, Happy, Laughing, Sulking a little (Capella's tsundere), Flustered, A bit jealous, Cross, Hurt, Worried, Whispering.

## iPhone glass and tab bar (15 Dec 2026)

Liquid Glass where iOS itself uses it: controls and chrome that float over content. Never on list rows or content cards, never glass on glass, and no aurora, stars or glow disc.

| Where | What |
| --- | --- |
| Tab bar | System floating bar; the five items share one width so Stage sits in the middle (`TabBarFit.swift`) |
| Header buttons | Round glass buttons (`Button glass iconOnly`): Chats invite and compose, Library +, Chat back and More |
| Chats | The search field (`GlassBacking`) and the mini player |
| Chat | The composer's field; messages pass under it with a soft edge (the header keeps a solid band, since her name isn't on glass). The send/mic button stays her colour. The saved card is content; its Undo is a small interactive glass capsule. New messages |
| Library | The + menu; the search field on Notes |
| Settings | Check, Allow and Open Settings in their rows |
| Stage | Name chip and cast menu, reply pill, Stop, the connection notice |

About four glass views per screen plus the tab bar. Text inside a `LiquidGlassView` loses its colour, so coloured words sit on a `GlassBacking` layer, not inside the glass.

## Haptics (iPhone)

Through `talk.haptic(kind)` (`apps/ios/src/native.ts`), light and never on every tap: tab change `select`, companion switch `select`, More and Less `tap`, save to memory or notes, a reminder she sets, Keep, Undo `success`, the first tap of Unpair `warning`, pull to refresh `soft`. The engine plays its own for listening (soft on, rigid off) and the system context menu has its own on open.

## Decisions

- **App icon follows the appearance (4 Dec 2026).** Dark: the night tile (moonlit bubble, `app-icon-macos.svg`, also the bundle icon). Light: the moonlight tile (night bubble with glowing bars, `app-icon-macos-light.svg`), switched on the Dock icon at runtime by `AppIconSwitcher`. The web favicons follow `prefers-color-scheme`. `npm run icons` builds all of them.
- **Menu bar glyph is still (4 Dec 2026).** Every `NSStatusItem` image change makes AppKit re-snapshot its replicants for each menu bar (`_updateReplicants`), about 15–20 % CPU at 15 fps no matter how cheap the drawing. So the item shows one still glyph per state; the motion lives in the pill. Measured: pill + menu bar went from ~26 % to ~7 % CPU while she's active.
- **Hands-free by default, wake phrases opt-in (4 Dec 2026).** After a reply the mic reopens (450 ms after playback) until 8 s of silence, Escape, or the shortcut. Wake phrases use on-device `SFSpeechRecognizer` behind an energy gate; the mic stays open, which costs coreaudiod ~16 % CPU, so they're off by default and the card says so.
- **Swipes like Safari (6 Dec 2026).** Two-finger swipes go back and forward in Settings › Connections and close the stage's drawer (left) and the side Chats panel (right), tracking the fingers through the system's swipe tracker; each keeps its button and key (back button, ⌘[, ⌘], Close, Escape). With nothing open the stage takes no swipe. See ARCHITECTURE.md › Swipes.
- **Panels follow the appearance (4 Dec 2026).** The web drawer is moonlight in light mode and night glass in dark; the native pill uses system glass, so it follows too. The stage itself stays night.
- **Reminders out of sight are said, and kept as a notification (5 Dec 2026).** The owner's rule is that alerts are spoken in her words, not toasted. With the stage hidden she says it through the pill, and a quiet notification (no sound, Done and Snooze) is the record and the only signal when voices are off or the Mac is muted. A locked screen gets the notification now and her voice on return (within 15 min, if it still waits): nobody hears a locked room, and the unlock is when someone does. Permission is asked at the first reminder that needs it, never at launch.
- **Pairing codes only while someone can see them (7 Dec 2026).** Settings › iPhone makes a code only while its window is on screen (occlusion state) with the phone listener open, makes a new one when it runs out, when a phone uses it (the `devices` event) or when the networks change, and clears it otherwise. Every open screen gets the same live code from the hub, which lapses on its own within 10 minutes. The QR is always black on white with a quiet zone, in dark mode too, because the iPhone Camera reads that most reliably.
- **Native controls first.** Standard buttons, toggles, segmented pickers and `DatePicker` pick up Liquid Glass and accessibility for free. Glass is used only for floating surfaces (the pill, the guide, the menu bar popover).
- **One accent per companion, used sparingly.** System blue stays the control accent so the UI reads as Mac; companion colour appears only in her mark.
- **Settings in her teal, no tiles, two columns (17 Dec 2026).** Replaces the tiles below. The sidebar's symbols are plain and monochrome (secondary, the selected one teal); the selection is a teal glass highlight that slides between rows. Row symbols sit in neutral round badges; held changes (a change from the phone or a page waiting for Confirm) are a card washed and outlined in her teal with a phone or globe symbol, Confirm prominent in `Theme.herControl`. Panes lay out in `SettingsColumns`; the window opens at 1060 × 720 (two columns), minimum 700 × 460 (one). `swift test --filter SettingsShots` with `NEF_RENDER_SANDBOX=1 NEF_SETTINGS_SHOTS=<dir>` draws every pane light and dark at the default, minimum and a full-screen size (offscreen windows; system glass in buttons and the split view's sidebar doesn't draw there, so the sidebar is drawn on its own). Mockups: tmp/mac-mockups-v2 M2-A to M2-E.
- **Settings chrome in her colour, buttons in glass (5 Dec 2026).** The Settings sidebar is drawn (not a `List`): refined tiles (lit gradient, hairline, contact shadow, per-symbol optical size) and the selection as a quiet glass highlight in her colour that slides between rows, brighter while the sidebar has keyboard focus; arrows, Home/End and type-to-jump keep the list's keyboard behaviour. Buttons in a `CardRow` are system Liquid Glass (`.buttonStyle(.glass)`); a prominent one is `.glassProminent` tinted `Companion.controlTint`. Web counterpart: the `.btn` set in `panels.css` (secondary glass, `btn-primary`, `btn-quiet`, `btn-danger`, `btn-lg`, `btn-icon`; 36 px, 44 px on touch).
- **Wordmark and names in a rounded face (5 Dec 2026).** `--font-brand` is SF Pro Rounded on Apple devices (`ui-rounded`, as native Settings sets its brand and pane titles) with Nunito elsewhere; replaced Syne.
- **Ask permissions in context.** Only the microphone is marked as needed. Each permission shows why in one line, its state, and Allow / Open System Settings. Settings adds an in-app switch, because macOS lets the owner revoke only in System Settings.
- **Keys never shown twice.** After saving, the field becomes "Saved in Keychain" with Replace and Remove (confirmed).
- **Honest unsupported states.** Providers the hub can't chat with yet can be saved and tested, with a footer saying so; no fake "active" state.
- **Every step can be left.** Only the machine check (Node, packages) and a working chat key block Continue, and the chat step offers "Set Up Later".
- **Roundtable: the tray is the table (8 Dec 2026).** Five Live2D models at once would break the one-model GPU budget, so at a roundtable the speaker keeps the stage figure and the cast tray becomes the table: every seat lit with her (still) mark, every name shown while the stage is 720 px or wider (only the speaker's on a phone or beside a narrow stage), the one talking glows, and seats still to speak this round breathe softly (a ring whose opacity alone animates; steady with Reduce Motion). "Leave table" sits in the top bar (a door-and-arrow glyph with the words; the glyph alone at 560 px and under, like Chats and Voice); the iPhone's Chats header has Invite everyone as an icon-only person.3 button with its name kept for VoiceOver; the composer says "Or type to everyone…". Past chats has New chat and Invite everyone side by side; table chats read "Roundtable · Today".
- **Camera on is never quiet (8 Dec 2026).** Camera mode keeps the Mac's camera running for a conversation, so every surface says so while it is: a "Camera on" pill with Turn off on the stage ("Mac camera on" on a browser or phone, since they may turn it off), the menu bar pill outside the stage whenever it's on, whatever the listening-pill setting ("Camera on" in primary text with a green `video.fill` beside her name, and Turn off), and the system camera light. The camera button sits between the message box and Send, only in the Mac app with the camera switch on: a quiet round button drawn like the page's other inline icons, lit in her colour while on (`aria-pressed`, label "Keep the camera on"), 44 px on touch, no motion beyond the press with Reduce Motion. See ARCHITECTURE.md › Screen and camera.
- **No-model mode (10 Dec 2026, Mac app only).** Settings › Appearance › Her model: "Show her model" and "Hide it while your Mac is busy". With the model off or hidden, her lettered mark (`StageSigil`) takes the figure's place: still between lines, lit by her voice, styled by mood; her name, words and the presence marks are unchanged. Hidden by itself, a quiet pill under the mark says why from the owner's side ("Hidden while your Mac is busy", "…cools down", "Hidden in Low Power Mode") with Show; Settings shows the same with Show Anyway / Hide. Nothing on the stage when the owner turned it off. Her mark centres in the free space between the cast strip and the dialogue, never under either. Music on the Mac: she sways and bobs on a slow beat while the window is in front (less while she talks); with no model, only her outer ring's opacity beats, on the same beat, and only while the window is in front. Reduce Motion: no sway, no beat.
- **Saved speech size (13 Dec 2026).** Settings › Voice has a Saved speech card under Replies: one row, "Space for saved speech", with a pop-up of 128 MB to 4 GB (512 MB default; the hub's `voiceCacheMB`, 32–8192). It is greyed until the hub answers and goes back to the old value with a line in the footer if the hub doesn't take it. Setup's Speaking step leaves it out. A voice model the voice server fetched itself (Irodori) gets its file check the first time the Voice pane opens, so every installed model shows the same green tick.
- **Chats, not Script (13 Dec 2026).** The top-bar pill and the side panel it opens are called Chats (tabs: This chat, Past chats), the same word as the iPhone's tab. Past chats say when each was last talked in the iPhone's way (`lastActiveLabel` in `chats.ts`, matching `relativeTime` in `apps/ios/src/components/ui.tsx`): "just now", "12 min ago", "5 h ago", "yesterday", "3 days ago", then a date. Each row has Rename and Delete (press again to confirm); Select deletes several; Delete old chats takes everything quiet for a week, a month or 3 months, with a count and a confirming press, and Undo for as long as the hub keeps them.
- **Theatre window = web stage.** The top bar is the title bar: traffic lights get 84 px of room, and empty space drags and double-click zooms, like a native title bar. No separator under the top bar and no hard edge at the foot of the stage (13 Dec 2026): her canvas fades over its last 72 px and the spotlight over its last 160 px, so stage, dock and title bar read as one surface, like the iPhone stage. Since 17 Dec her canvas reaches the window's top and bottom edges, under the see-through top bar and dock (`--bleed-top`, `--bleed-bottom`; she's still framed in the stage box), so a drag never cuts her at a line that isn't there; the top bar, the dock, the cast chips and her line all sit above her.

## References and licences

Researched on 4 Dec 2026. Nothing was copied; these informed patterns only.

| Source | What it offered | Licence note |
| --- | --- | --- |
| Apple HIG: Onboarding, Settings, Menu bar | The bar for every surface | Apple guidelines |
| macOS Installer, System Settings | Step sidebar; settings sidebar and grouped cards | Apple |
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
| Theatre stage (Live2D) | Mac and browser: every display frame while she's busy (pointer over her, held, speaking), so 120 fps on ProMotion (the Mac app turns off WebKit's near-60fps preference); 60 fps once she's been calm 1.5 s; 20 fps behind the open drawer. The phone stage keeps 60 busy, 30 calm. Measured 16 Dec, M3 MacBook Air (60 Hz), window 1710×1074, `top` over the host + WebKit GPU + WebContent: calm 30 → 60 fps costs about 30 % → 35 %; busy about 34 % either way at 60 Hz (120 Hz unmeasured: no ProMotion display here) |
| Theatre resize | A canvas resize redraws at once (no blank frame when Chats opens) |


## Caveats

- **Talking from another app**: the web page stops the mic when its window is hidden (WebKit marks the page hidden), so with the stage not in front the app captures and plays audio itself (native talk, `Services/NativeTalk.swift`; see ARCHITECTURE.md). Its voice-activity numbers copy `apps/web/src/vad.ts`; change both together. Plain Escape is held as a global shortcut only while the pill is up.
- **System Audio Recording** has no public status API: after asking, the app shows "Check in System Settings".
- **macOS 27** hides menu item images by default; items that carry meaning set `preferredImageVisibility = .visible` (`NSMenuItem.showImage()`).
- **Signing**: an ad-hoc build loses permission grants on every rebuild; the build script signs with an Apple Development identity to avoid that.
- **The presence marks are drawn twice**: SwiftUI `Canvas` (`ListeningStyles`) and the web port `apps/web/src/presenceMark.ts`. Keep the formulas in `ListeningStyles` as the reference and port them, don't redesign them per platform.
