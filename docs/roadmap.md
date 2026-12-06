# Capability roadmap

Decisions from the capability brief and its review (30 Nov 2026). This file is the working order; `V1-ARCHITECTURE.md` stays the source for what is built.

## Surfaces

- **The browser page is the product** on the Mac and, later, on the phone over Tailscale.
- **A thin macOS menu-bar helper** comes when the browser can't do the job: a global talk hotkey that works when the tab isn't focused, and allowlisted Mac actions (files, apps, media, calendar). It has no UI of its own beyond a menu-bar icon.
- No native rewrite, no five native UIs, no Dynamic Island.

## Voice is the main way in

Typing stays available, but the normal session is spoken.

- **Talk:** tap the mic, or hold Space. Speech is transcribed on the Mac (mlx-audio STT, already in the voice server's venv), sent through the same turn as a typed message, and the reply is spoken without pressing **Say that**.
- **Conversation mode:** the mic reopens after the companion finishes, and an end of speech is detected by silence. First version mutes the mic while a companion speaks; interrupting her (barge-in) comes next.
- **Logged as a normal conversation:** what you said is saved as your message in the thread, marked as spoken. Audio isn't kept.
- **Language:** the transcriber detects English or Japanese itself. The EN | JP toggle is not sent as a hint: a hint that doesn't match the speech makes the model translate instead of transcribe.
- **Names still work by voice:** "Capella, …" summons her through `apps/hub/address.ts`, with no extra model call.
- Cloud speech-to-text is opt-in only.

## Order

1. **Clean-up** — architecture doc updated, `agent-desktop` kept out of `package.json` (run it with `npx` from `tmp/` when a task needs it).
2. **Personality check** — fixed prompts per companion, baseline recorded, re-run after each milestone so tools don't flatten the characters.
3. **Split `apps/hub/app.ts`** — turn orchestration in its own module, no behaviour change.
4. **Voice loop** — transcription endpoint, talk button and conversation mode, spoken replies by default, transcripts logged.
5. **Tool-calling spike** — one read-only tool (`notes.search`) working with live speech, the directive gate, and multiple speakers.
6. **Action spine** — registry, confirm cards, audit table, kill switch (`NEF_BRIDGES=0`), taint flag; first write action `notes.create`.
7. Then the review's M1 (notes, reminders, memory proposals) and onward. The menu-bar helper's first job is the global talk hotkey.

The stage is 2D: the cast as Live2D models (licensed per companion, recoloured to her design), landed 2 Dec 2026; the 3D (VRM) stage was removed 3 Dec 2026. Moods, gaze, blink, and lip sync drive the 2D models, and a future camera face tracker points her eyes and head at the viewer through `setGazeTarget` (`apps/web/src/gaze.ts`), which the 2D stage reads every frame. See `V1-ARCHITECTURE.md` (Face and motion).

Memory proposals landed early (1 Dec 2026), ahead of the action spine: typed memories, proposals the owner accepts in the panel or by saying yes, tasks closed by voice. Since 2 Dec 2026 memory writes are real tool calls (`save_memory`, `propose_memory`, `complete_task`, `correct_memory`) in a tool loop inside the streamed reply — the tool-calling spike's loop, with write tools gated by the existing consent rules rather than confirm cards. Summon and hand_back are still text directives.

## Real app icon

The icon today is an interim mark (3 Dec 2026): Nefarith's cast sigil, an "N" in a teal ring on the night colour. When the real icon exists, it goes everywhere below.

Swap: replace `apps/web/public/icons/icon.svg` (and `icon-small.svg`, the simplified drawing for 16–48 px tabs, or delete it to use `icon.svg` there too), then run `npm run icons`. That regenerates every web file in the first row; the macOS and iOS rows are made when those shells exist, from the same SVG.

| Where | Files | Sizes |
| --- | --- | --- |
| Web: browser tab | `apps/web/public/favicon.ico`, `icons/favicon.svg`, `icons/favicon-16.png`, `icons/favicon-32.png` | 16, 32, 48 (ico), SVG |
| Web: home screen (iOS Safari "Add to Home Screen") | `icons/apple-touch-icon.png` | 180 |
| Web: installed app (PWA manifest, `manifest.webmanifest`) | `icons/icon.svg`, `icons/icon-192.png`, `icons/icon-512.png`, `icons/icon-maskable-512.png` | 192, 512, maskable 512 (mark inside the central 80%) |
| macOS helper: app icon (`apps/macos`, planned) | `AppIcon.appiconset` | 16, 32, 128, 256, 512 at @1x and @2x (up to 1024) |
| macOS helper: menu-bar icon (planned) | template image, monochrome with alpha (`isTemplate`) | 18 pt (18 and 36 px), drawn separately: a filled N or the ring alone, no colour |
| iOS shell: app icon (`apps/ios`, planned) | `AppIcon.appiconset`, single-size | 1024, plus dark and tinted variants; no transparency |

## Rules the action spine must keep

- Companions speak; the hub owns tools. Any companion can call a tool through the gate; Capella is the default voice for Mac chores, not the owner.
- An action that needs your OK **ends the turn** and shows a card. It runs only after you click confirm. The confirm token is single-use, tied to the action and its exact inputs, and expires. A companion's own text, or anything a tool read, can never count as a yes.
- A turn that read outside content (screen, notifications, messages, mail, the web) is **tainted**; every write or outward action from it needs your confirm, and the taint travels with the card.
- No sending on WhatsApp, Instagram, or X. Drafts go to the clipboard.
- LifeOS stays the source of truth: the hub reads its exports and queues intents; it never writes LifeOS data directly.
- Reminders missed while the Air was asleep fire once on wake, saying when they were due.

## Not yet

Continuous screen or camera capture, message send paths, moving the hub off Apple Silicon, ANCS as a feature before a spike, MediaRemote metadata as a stable API.
