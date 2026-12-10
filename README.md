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
  <img src="docs/images/stage-nef.jpg" alt="Nefarith on stage, a dark-haired girl with grey wings, telling you to eat something proper, shower and rewatch something comfortable after a long day">
  <br><sub>Nefarith, at the end of a long day.</sub>
</p>

<table>
  <tr>
    <td width="50%" valign="top"><img src="docs/images/stage-yuri.jpg" alt="Yuri on stage asking how many months of living costs you have saved before you quit to freelance"><br><sub>Yuri, told you're thinking of quitting to freelance.</sub></td>
    <td width="50%" valign="top"><img src="docs/images/stage-ellie.jpg" alt="Capella on stage sorting a tax form, an exam and a messy flat into an order"><br><sub>Capella, handed a tax form, an exam and a messy flat.</sub></td>
  </tr>
  <tr>
    <td width="50%" valign="top"><img src="docs/images/stage-amy.jpg" alt="Amethyst on stage asking for the exact symptom of a bug that only happens on Fridays"><br><sub>Amethyst, on a bug that only shows up on Fridays.</sub></td>
    <td width="50%" valign="top"><img src="docs/images/stage-sunny.jpg" alt="Sonora on stage suggesting Midnight Biscuit, Inkpot and Sir Soot the Unbothered as names for a black cat"><br><sub>Sonora, asked to name a black cat.</sub></td>
  </tr>
</table>

## What it does

- Replies are spoken as they're written. Press ⌥Space in any app and keep talking until you go quiet, or turn on "Hey Nef" and call one of them the way you'd call Siri.
- "Remember that I hate early meetings" is saved for all five. When one of them wants to remember something on her own, it waits for your OK, and you can edit or forget anything in the Memory tab.
- Reminders are said out loud by whoever set them, in her own words, with Done and Snooze under the line. With the window closed you hear her through a small pill at the top of the screen.
- "Open Discord, Spotify and Octave and let me see them all" opens the three and tiles them. They can also minimise, maximise, snap windows to halves and quit apps; if something didn't work they say so. One switch in Settings turns all of that off.
- On the Mac they can turn the volume up or down, dim the screen, light the keyboard, pause or skip a song in Music or Spotify and say what's playing. Music pauses while they talk and comes back after. A second switch turns that off too.
- Voices (Qwen3-TTS for English, Irodori-TTS for Japanese) and speech recognition (Qwen3-ASR) run on your Mac with MLX. Chat goes to Claude. Chats, memories, notes and reminders sit in one SQLite file.

The Mac app adds a menu bar item, first-run setup, Settings, the listening pill and the shortcuts. The same stage also runs in a browser. You need an Apple Silicon Mac (16 GB recommended for the voices) and a Claude API key.

<table>
  <tr>
    <td width="50%" valign="top"><img src="docs/images/stage-japanese.jpg" alt="Nefarith replying in Japanese, with the English underneath in smaller text"><br><sub>In JP mode they answer in Japanese, with the English underneath.</sub></td>
    <td width="50%" valign="top"><img src="docs/images/memory-tab.jpg" alt="The Memory tab: two saved memories with Edit and Forget, and a card showing Capella's friendship level as Guarded"><br><sub>Everything they remember, and how far Capella trusts you so far.</sub></td>
  </tr>
  <tr>
    <td width="50%" valign="top"><img src="docs/images/settings-voice.jpg" alt="Voice settings: the Expressive and Light voice sets, and each local model installed and checked"><br><sub>Voice models download and check themselves from Settings.</sub></td>
    <td width="50%" valign="top"><img src="docs/images/settings-shortcuts.jpg" alt="Shortcuts settings: ⌥Space to talk, wake phrases, and ⌥1 to ⌥5 to call each companion"><br><sub>⌥Space talks to whoever's on stage. ⌥1–⌥5 calls one in.</sub></td>
  </tr>
</table>

<p align="center">
  <img src="docs/images/menu-bar.png" alt="The menu bar panel: Nefarith in the centre with the others beside her, Talk to Nefarith (⌥Space), and a box to add a reminder or note" width="360">
  <br><sub>From the menu bar you can talk, or add a reminder or note, without opening the window.</sub>
</p>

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
  ios/        planned: the web client converted with Nitro UI (README only)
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

## Requirements

- Node **24+** (see `.nvmrc`)
- Anthropic API key for chat
- For local voices: Python 3.11+, Apple Silicon (MLX)

## Setup

```bash
git clone git@github.com:Surajsm60720/nefarith.git
cd nefarith
nvm use            # Node 24, from .nvmrc
npm install
cp .env.example .env
```

In `.env`, set `ANTHROPIC_API_KEY`. If your calls go through a gateway, set `NEF_ANTHROPIC_BASE_URL` too. The other values have working defaults.

### Local voices (recommended)

Weights and the Python venv stay under `tmp/` (gitignored). Do not commit model files.

```bash
python3.11 -m venv tmp/kokoro/venv
tmp/kokoro/venv/bin/pip install -U pip
tmp/kokoro/venv/bin/pip install -r services/voice/requirements.lock
npm run voices:download
tmp/kokoro/venv/bin/python services/voice/serve.py
```

Keep the server running in its own terminal. It listens on `http://127.0.0.1:8792`.

#### Voices

`requirements.lock` pins the exact package versions, and `services/voice/models.py` pins each model to a revision, so a fresh install sounds the same as the one it was tuned on (`requirements.txt` is the loose list the lock was made from).

| Command | What it does |
| --- | --- |
| `npm run voices` | What's downloaded, partly downloaded or missing, the folder, and disk space |
| `npm run voices:download` | Downloads every model (resumes, and repairs broken files). `-- --model KEY` fetches one |
| `npm run voices:verify` | Checks every file's size against the pinned list. Add `-- --load` to load each model once |

| Model | What it does |
| --- | --- |
| Qwen3-TTS VoiceDesign (`…-1.7B-VoiceDesign-6bit`, 2.7 GB) | Makes each companion's English reference clip from her description, once |
| Qwen3-TTS clone (`…-0.6B-Base-4bit`, 1.7 GB) | Speaks every English reply in her designed voice |
| Irodori-TTS v4.1 (`mlx-community/Irodori-TTS-v4.1-Small-MF-8bit`, 1.5 GB) | Speaks every Japanese reply |
| Qwen3-ASR (`mlx-community/Qwen3-ASR-0.6B-8bit`, 1.0 GB) | Turns what you say into text |

Weights go to `tmp/kokoro/hf-home/hub` (or `$NEF_KOKORO_HOME/hf-home/hub`). Each companion's designed voice is saved in `tmp/voices/`; those aren't models, and nothing above deletes or remakes them. If one is missing, the server designs a new voice the first time she speaks, and she'll sound different; `npm run voices` says so. Overriding a model (`NEF_QWEN_MODEL`, `NEF_QWEN_CLONE_MODEL`, `NEF_IRODORI_MODEL`, `NEF_STT_MODEL`) drops its pin unless you also set the matching `*_REVISION`.

Every request carries the companion's voice design; without one the server answers 400. If the model a reply needs isn't downloaded (the Qwen clone for English, Irodori for Japanese), it answers 503 and says so; the text reply still shows. (`tmp/kokoro` and the `NEF_KOKORO_*` variables are names kept from an earlier voice model, so existing downloads stay where they are.)

The server also transcribes speech: `POST /v1/audio/transcribe?lang=en|ja` with a 16 kHz mono 16-bit WAV returns `{text, lang, ms}`, with Qwen3-ASR loading in the background; `/health` shows it under `stt`. Turn transcription off with `NEF_STT=0`.

Without the voice server, chat still works; **Say that** has nothing to play.

With transcription ready you can talk instead of typing: tap the mic beside the message box and talk hands-free. It sends when you pause, listens again after each reply, and pauses while you type in the box; tap it again, press Escape or leave the tab to stop. Outside that, hold Space while the message box is empty to say one thing (once it has text, Space types). Speech is heard as English or Japanese only, and calling a companion by her full or short name ("Hey Amy", "can I talk to Yuri", "Capella, look", 「ユリ、ちょっと見て」) brings her on stage, and so does a short name you picked. What you say is saved as your message, marked with a small mic; the audio isn't kept.

### Companions on stage (Live2D)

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

Set up, with the voice venv's Python available (the build uses Pillow, numpy, and scipy from it):

1. Put each model in `assets/live2d/models/<folder>/`, either as the unpacked folder (`strawberry-angel`, `alexia`, `cincau-cincai`, `icegirl`, `tubasa-014`) or as the zip, then run `npm run live2d:import`. It unpacks zips safely (nothing in them is run) and writes a `report.json` per model listing its files and whether it loads.
2. `npm run live2d:fetch` downloads the Live2D Cubism Core for Web and the Cubism Web Framework into `assets/live2d/vendor/`.
3. `npm run live2d:rigs` builds each companion's recoloured model into `assets/live2d/build/`.

Everything under `assets/live2d/` is gitignored.

Troubleshooting:

- **"Her 2D model isn't built yet":** `assets/live2d/build/index.json` doesn't list her, or the Core is missing. Run `npm run live2d:fetch` and `npm run live2d:rigs`, then reload; `live2d:rigs` says which model it couldn't find under `models/` and why.
- **`live2d:fetch` refuses the Core:** Live2D updated it and its checksum changed. Check their release notes, then run `npm run live2d:fetch -- --accept-core-update`.
- **"Her 2D model didn't load" / a blank stage:** WebGL is off or the GPU context was lost; use **Try again**, or check the browser console for `[live2d]` lines.

### Run the hub

```bash
npm run dev
```

- Page: http://127.0.0.1:5173/
- API: http://127.0.0.1:8787/

Production-shaped serve:

```bash
npm run build
npm start
```

### Quick reference

Everyday start, in two terminals:

```bash
tmp/kokoro/venv/bin/python services/voice/serve.py   # voices + transcription
npm run dev                                          # hub + page
```

| When | Run |
| --- | --- |
| After pulling changes | Restart both of the above. The hub and page reload on their own while running, but the voice server doesn't. |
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

## Usage

1. Open the Mac app (or the page) and talk to Nefarith, or tap a companion on the cast strip. Each one greets you in her own way.
2. Ask for a job ("rename my screenshots by date"). Nefarith hands it to whoever fits, and that companion walks on and answers.
3. Tell anyone "remember …" and it's saved for every companion. See, add, or forget entries in the **Memory** tab, which also shows Capella's friendship level.
4. Drop markdown files into `notes/`. The companions search them when your message matches.
5. Replies are spoken as they arrive; the Script view replays any line in the speaker's voice.
6. **EN | JP** switches reply language and voices. **Logs** shows timing, tokens, and cost.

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
