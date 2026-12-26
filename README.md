<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="apps/macos/Support/AppIcon-Light-1024.png">
    <img src="apps/macos/Support/AppIcon-1024.png" alt="Nefarith app icon: a speech bubble with five voice bars" width="112">
  </picture>
</p>

<h1 align="center">Nefarith</h1>

<p align="center">Five companions on your Mac who talk out loud and remember you.</p>

<p align="center">
  <img alt="macOS 26" src="https://img.shields.io/badge/macOS-26-1f1f24?logo=apple&logoColor=white">
  <img alt="Apple Silicon" src="https://img.shields.io/badge/Apple%20Silicon-required-1f1f24?logo=apple&logoColor=white">
  <img alt="Node 24" src="https://img.shields.io/badge/Node-24-5FA04E?logo=nodedotjs&logoColor=white">
  <img alt="Voices run on your Mac with MLX" src="https://img.shields.io/badge/voices-on%20device-3E8C8A">
</p>

Nefarith runs the house. Yuri is the calm older sister who finds the weak spot in a plan before you do. Capella complains, then finishes the job faster than anyone. Amethyst takes the hard, careful work and worries about getting it right. Sonora gets a rough version in front of you before you've finished asking.

Day to day you call them Nef, Yuri, Ellie, Amy and Sunny. Those are only the defaults: pick your own short names in Settings › Shortcuts › What you call them, or ask one of them ("call Capella Elle from now on"). Saying or typing a short name calls her in the same as her full name. Each one is kept in Memory ("Calls Capella “Ellie”"), so every companion knows what you call her.

One of them is on stage at a time, as a 2D Live2D character (the models are bought separately; see below). You talk to whoever is there. Ask for something and Nefarith hands it to the one who fits; call someone by name ("Hey Yuri", or 「ユリ、ちょっと見て」, "Yuri, take a look") and she walks on. Each one has her own voice, generated from a description of her, and her mood changes how she says each sentence.

<p align="center">
  <img src="docs/images/stage-nef.jpg" alt="Nefarith on stage, a dark-haired girl with grey wings, telling you to skip the to-do list, eat something, take a shower and lie down with something dumb on">
  <br><sub>Nefarith, at the end of a long day.</sub>
</p>

<table>
  <tr>
    <td width="50%" valign="top"><img src="docs/images/stage-yuri.jpg" alt="Yuri on stage calling quitting to freelance a big leap and asking what is pushing you toward it"><br><sub>Yuri, told you're thinking of quitting to freelance.</sub></td>
    <td width="50%" valign="top"><img src="docs/images/stage-ellie.jpg" alt="Capella on stage telling you to start with the tax form, since it is due first"><br><sub>Capella, handed a tax form, an exam and a messy flat.</sub></td>
  </tr>
  <tr>
    <td width="50%" valign="top"><img src="docs/images/stage-amy.jpg" alt="Amethyst on stage guessing at a weekly job, a date check or a timezone rule, and asking what the Friday bug actually does"><br><sub>Amethyst, on a bug that only shows up on Fridays.</sub></td>
    <td width="50%" valign="top"><img src="docs/images/stage-sunny.jpg" alt="Sonora on stage, laughing, suggesting Sir Wobbles, Mrs. Meatball and Captain Sneezington as names for a black cat"><br><sub>Sonora, asked to name a black cat with a very serious face.</sub></td>
  </tr>
</table>

## What it does

- Replies are spoken as they're written. Press ⌥Space in any app and keep talking until you go quiet, or turn on "Hey Nef" and call one of them the way you'd call Siri.
- "Remember that I hate early meetings" is saved for all five. When one of them wants to remember something on her own, it waits for your OK, and you can edit or forget anything under Library › Memory.
- Reminders are said out loud by whoever set them, in her own words, with Done and Snooze under the line. With the window closed you hear her through a small pill at the top of the screen.
- "Open Discord, Spotify and Octave and let me see them all" opens the three and tiles them. They can also minimise, maximise, snap windows to halves and quit apps; if something didn't work they say so. One switch in Settings turns all of that off.
- On the Mac they can turn the volume up or down, dim the screen, light the keyboard, pause or skip a song in Music or Spotify and say what's playing. Music pauses while they talk and comes back after. A second switch turns that off too.
- Voices (Qwen3-TTS for English, Irodori-TTS for Japanese) and speech recognition (Qwen3-ASR) run on your Mac with MLX. Chat goes to Claude. Chats, memories, notes and reminders sit in one SQLite file.

The Mac app adds a menu bar item, first-run setup, Settings, the listening pill and the shortcuts. The same stage also runs in a browser. You need an Apple Silicon Mac (16 GB recommended for the voices) and a Claude API key.

<table>
  <tr>
    <td width="50%" valign="top"><img src="docs/images/stage-japanese.jpg" alt="Nefarith replying in Japanese, with the English underneath in smaller text"><br><sub>In JP mode they answer in Japanese, with the English underneath.</sub></td>
    <td width="50%" valign="top"><img src="docs/images/library.jpg" alt="The Library open beside the stage on its Memory tab: saved memories such as Prefers tea after nine in the evening, each with Edit and Forget"><br><sub>The Library: what they remember, notes, reminders and logs.</sub></td>
  </tr>
  <tr>
    <td width="50%" valign="top"><img src="docs/images/settings-connectors.jpg" alt="Connectors settings: Files, System Analyzer, AniList, MyAnimeList, GitHub, Grafana, Prometheus and Weather, each marked On or Off, and a place to add an MCP server"><br><sub>Connectors stay off until you turn each one on. You can add your own MCP servers.</sub></td>
    <td width="50%" valign="top"><img src="docs/images/settings-shortcuts.jpg" alt="Shortcuts settings: ⌥Space to talk to whoever is on stage, a shortcut to call each companion in, wake phrases, and the short name you use for each"><br><sub>⌥Space talks to whoever's on stage. Give each one her own key to call her in.</sub></td>
  </tr>
</table>

<p align="center">
  <img src="docs/images/chats-panel.jpg" alt="The Chats panel on Past chats: one row each for Sonora, Amethyst, Capella, Yuri and Nefarith, with her face, last line, time and a strip of her moods">
  <br><sub>Past chats, with each one's face, last line and a strip of her moods.</sub>
</p>

<p align="center">
  <img src="docs/images/menu-bar.png" alt="The menu bar panel: Nefarith in the centre with the others beside her, Talk to Nefarith (⌥Space), and a box to add a reminder or note" width="360">
  <br><sub>From the menu bar you can talk, or add a reminder or note, without opening the window.</sub>
</p>

## On your iPhone

The iPhone app (`apps/ios`) pairs with your Mac by scanning a code. Your chats, memories and connectors stay on the Mac. The phone records what you say, plays her voice and shows the stage. You can also set the Action button to start talking to her. While she listens and answers, the Dynamic Island shows what you said and her reply. Turn on notifications and they can also tell you when a service goes down, an answer is ready or it's about to rain, through the free [ntfy](https://ntfy.sh) app ([what gets sent](docs/apps/NOTIFICATIONS.md)).

<table>
  <tr>
    <td width="33%" valign="top"><img src="docs/images/ios-stage.jpg" alt="The iPhone Stage: Nefarith with her last reply in a card above the tab bar and a microphone button"><br><sub>Stage: tap the mic and talk.</sub></td>
    <td width="33%" valign="top"><img src="docs/images/ios-chats.jpg" alt="The Chats list: one row per companion with her face, last line, time and a strip of her moods"><br><sub>Chats, with a strip of each one's moods.</sub></td>
    <td width="33%" valign="top"><img src="docs/images/ios-chat.jpg" alt="A chat with Sonora about naming a black cat, her mood above each reply and her face and name at the top"><br><sub>A chat in her colours, with her mood above each reply.</sub></td>
  </tr>
  <tr>
    <td width="33%" valign="top"><img src="docs/images/ios-library.jpg" alt="The Library: reminders, what they remember, notes, and replies per day"><br><sub>Library: reminders, memories, notes and logs.</sub></td>
    <td width="33%" valign="top"><img src="docs/images/ios-connectors.jpg" alt="Connectors: a switch for all connectors, then Files, System Analyzer, AniList, MyAnimeList and GitHub, each off"><br><sub>Connectors stay off until you turn each one on.</sub></td>
    <td width="33%" valign="top"><img src="docs/images/ios-settings.jpg" alt="Settings: the paired Mac, microphone, reading typed replies out loud and talking over her"><br><sub>Settings for your Mac, the mic and talking over her.</sub></td>
  </tr>
</table>

<table>
  <tr>
    <td width="50%" valign="top"><img src="docs/images/ios-island-working.jpg" alt="The expanded Dynamic Island: Nefarith, Working, the question Am I free Friday night, and the step Checking your calendar"><br><sub>When she uses a connector, the island shows the step.</sub></td>
    <td width="50%" valign="top"><img src="docs/images/ios-island-replying.jpg" alt="The expanded Dynamic Island: Nefarith, Replying, with the start of her answer"><br><sub>Then her reply, as she says it.</sub></td>
  </tr>
</table>

## Stack

| Piece | Role |
| --- | --- |
| Fastify hub (`apps/hub/`) | Threads, agents, Anthropic chat, speech prep, usage logs, SQLite |
| Vite + React (`apps/web/`) | Stage, cast strip, chat, Logs; the client every platform loads |
| Voice server (`services/voice/`) | Local Python speech server: TTS and transcription |
| Qwen3-TTS (local) | Each agent's English voice, designed once from a written description, then cloned for every reply; mood sets pace, pitch and volume |
| Irodori-TTS (local) | Each agent's Japanese voice, from a Japanese description |
| Live2D (`assets/live2d/`) | The companions on stage — licensed 2D models you buy or download yourself |

Product decisions live in [`docs/V1-ARCHITECTURE.md`](docs/V1-ARCHITECTURE.md). Build notes: [`docs/BUILD-REFERENCE.md`](docs/BUILD-REFERENCE.md). Working order: [`docs/roadmap.md`](docs/roadmap.md). Connections, one page per connector: [`docs/connectors/`](docs/connectors/README.md).

## Layout

```
apps/
  hub/        Fastify hub (TypeScript, tests beside the code)
  web/        Vite + React client, also the client macOS and iOS will load
  macos/      Mac app (Swift): menu bar, setup, Settings, shortcuts; shows the web client
  ios/        iPhone app (Nitro UI): a remote for the hub that records, plays her voice and draws the stage
services/
  voice/      local speech server (Python): Qwen3-TTS, Irodori-TTS, Qwen3-ASR
tools/
  dev/        npm run dev launcher, voice end-to-end smoke
  icons/      web and macOS icons from the brand SVGs (npm run icons)
  live2d/     Live2D import, fetch, and recolour pipeline
  personality/  personality and memory checks, scenario sets
  voice-lab/  mood-delivery listening lab
docs/         architecture, build notes, roadmap, check reports; docs/apps/ for the native apps
character/    companion notes
assets/       brand/ icon sources; live2d/ local models and runtime (gitignored)
```

## Self-hosting

Everything runs on your own machine. The full guide, with every setting, pairing a phone, backups, updating, troubleshooting and uninstalling, is **[docs/self-hosting.md](docs/self-hosting.md)**. The short version:

**You need** Node 24+, Git, and a chat model key (Claude by default; OpenAI, OpenRouter, Gemini, Ollama, LM Studio or any OpenAI-style server also work). For voices: an Apple Silicon Mac, Python 3.11, about 9 GB of disk and 16 GB of memory. On Linux the hub and web app run, without voices.

```bash
git clone https://github.com/Surajsm60720/nefarith.git
cd nefarith
nvm use                     # Node 24, from .nvmrc (or any Node 24+ on your PATH: nodejs.org, brew install node)
npm install
cp .env.example .env        # then set ANTHROPIC_API_KEY (or another backend)
chmod 600 .env              # your keys: readable only by you

# Voices (Apple Silicon Mac only; skip on Linux)
python3.11 -m venv tmp/kokoro/venv
tmp/kokoro/venv/bin/pip install -U pip
tmp/kokoro/venv/bin/pip install -r services/voice/requirements.lock
npm run voices:download     # about 6.9 GB

npm run build               # the web app, into dist/web
```

Then run the voice server and the hub in two terminals, and open http://127.0.0.1:8787:

```bash
tmp/kokoro/venv/bin/python services/voice/serve.py   # voices and speech recognition, on :8792
npm start                                            # the hub and the built page, on :8787
```

Or build the Mac app (`apps/macos/scripts/build-app.sh`, then open `apps/macos/build/Nefarith.app`): its setup does the steps above and starts both servers for you.

For development, `npm run dev` runs the hub from source and the page with hot reload at http://127.0.0.1:5173.

No voices (Linux, or skipped)? The hub still chats in text; its health says the voice server isn't running, and that's expected.

The companions' 2D models are bought separately; until you add them, each shows as her initial. See below.

## Companions on stage (Live2D)

The cast appears on stage as 2D Live2D models, driven by moods, gaze, blink, breathing, and lip sync; each model is recoloured to its companion's design when it's built (how each one should look is in [`character/appearance.md`](character/appearance.md)). Until her model is built, a companion shows as her initial with a note saying how to build it; chat and voice work either way.

The models aren't in this repository and are never committed: each one is licensed from its creator. Get them from their listings:

| Companion | Model | Creator | Listing |
| --- | --- | --- | --- |
| Nefarith | Strawberry Angel | dreamboxworkshop | [booth.pm/items/8015663](https://booth.pm/items/8015663) |
| Yuri | Alexia | Kyoki Studio & DGstudio | [booth.pm/items/5576188](https://booth.pm/items/5576188) |
| Capella | Cincau Cincai | AoiKazuma46 | [booth.pm/items/8391687](https://booth.pm/items/8391687) |
| Amethyst | IceGirl | TianyeLulu | [booth.pm/items/5973194](https://booth.pm/items/5973194) |
| Sonora | TUBASA_014 | BTRP (BTraphen) | [booth.pm/en/items/7115784](https://booth.pm/en/items/7115784) |

Credits: [`apps/web/src/live2d/README.md`](apps/web/src/live2d/README.md).

Put them in `assets/live2d/models/`, then run `npm run live2d:import`, `npm run live2d:fetch` and `npm run live2d:rigs`. Steps and fixes: [docs/self-hosting.md › Add the Live2D models](docs/self-hosting.md#5-add-the-live2d-models-optional). Everything under `assets/live2d/` is gitignored.

## Quick reference

Everyday start, in two terminals:

```bash
tmp/kokoro/venv/bin/python services/voice/serve.py   # voices + transcription
npm run dev                                          # hub + page
```

| When | Run |
| --- | --- |
| After pulling changes | `npm install`, then restart both of the above. The hub and page reload on their own while running, but the voice server doesn't. With `npm start`, also run `npm run build`; the Mac app rebuilds the page itself when it's out of date. |
| Voices missing or broken | `npm run voices`, then `npm run voices:download` |
| After adding or changing a 2D model in `assets/live2d/models/` | `npm run live2d:rigs`, then reload the page |
| A downloaded model is a zip | Put it in `assets/live2d/models/`, then `npm run live2d:import` and `npm run live2d:rigs` |
| `assets/live2d/vendor/` is missing (fresh clone) | `npm run live2d:fetch` |
| After replacing `apps/web/public/icons/icon.svg` or `assets/brand/app-icon-macos.svg` | `npm run icons` |
| Build the Mac app | `apps/macos/scripts/build-app.sh`, then open `apps/macos/build/Nefarith.app` |
| Compare the previous voice mood settings | `NEF_MOOD_DELIVERY=classic npm run dev` |
| Blind voice listening test | `tmp/kokoro/venv/bin/python -I tools/voice-lab/page.py serve`, then open http://127.0.0.1:8798 |
| Personality check (costs a few cents) | `node --import tsx tools/personality/check.mjs --judge` |
| Before pushing | `npm test`, `npm run typecheck`, `npm run build` |

The voice server's own API, for checks: `GET /health` shows which models are ready (`stt` for speech recognition). `POST /v1/audio/transcribe?lang=en|ja` with a 16 kHz mono 16-bit WAV returns `{text, lang, ms}`. A speech request without the companion's voice design gets 400; one whose model isn't downloaded (the Qwen clone for English, Irodori for Japanese) gets 503, and the reply still shows as text.

## Usage

1. Open the Mac app (or the page) and talk to Nefarith, or tap her name at the top left and pick another. Each one greets you in her own way.
2. Ask for a job ("rename my screenshots by date"). Nefarith hands it to whoever fits, and that companion walks on and answers.
3. Tell anyone "remember …" and it's saved for every companion. See, add, or forget entries under **Library › Memory**, which also shows Capella's friendship level.
4. Drop markdown files into `notes/`. The companions search them when your message matches.
5. Replies are spoken as they arrive; **Chats** shows this chat line by line, and your past chats.
6. **English** and **日本語**, under her name, switch reply language and voices. **Library › Logs** shows timing, tokens, and cost.
7. To talk instead of typing (once the voice server's speech recognition is ready), tap the mic beside the message box and talk hands-free. It sends when you pause, listens again after each reply, and pauses while you type; tap it again, press Escape or leave the tab to stop. Or hold Space while the message box is empty to say one thing. Speech is heard as English or Japanese, and calling a companion by her full or short name ("Hey Amy", "Capella, look", 「ユリ、ちょっと見て」) brings her on stage. What you say is saved as your message, marked with a small mic; the audio isn't kept.

## Checks

```bash
npm test
npm run typecheck
npm run build
```

## Repo hygiene

| Keep out of git | Why |
| --- | --- |
| `.env` | API keys |
| `data/` | Local SQLite |
| `tmp/` | Voice venv, HF cache, saved voices |
| `*.safetensors`, `*.gguf`, audio | Model weights and audio — place locally |
| `assets/live2d/` | Live2D models, Cubism Core and framework, generated recolours — licences forbid redistribution |
| `notes/**` | Private markdown (folder kept via `.gitkeep`) |

**Do not** use meshes or audio ripped from commercial games.

## License

Private personal project (`private: true` in `package.json`). Not published as open source.
