# Nefarith

Private companion hub: five agents on one stage, chat in the browser, speak on request.

You talk to whoever is **on stage**. Agents can hand off (`summon` / `hand_back`). Text comes first; **Say that** plays the voice. An **EN | JP** toggle switches reply language and Kokoro voice presets.

## Stack

| Piece | Role |
| --- | --- |
| Fastify hub (`apps/hub/`) | Threads, agents, Anthropic chat, speech prep, usage logs, SQLite |
| Vite + React (`apps/web/`) | Stage, cast strip, chat, Logs; the client every platform loads |
| Voice server (`services/voice/`) | Local Python speech server: TTS and transcription |
| Qwen3-TTS VoiceDesign (local, default) | Each agent's voice from a written description, with per-sentence mood |
| Kokoro (local fallback) | Per-agent EN/JP preset voices; pace varies by mood |
| Live2D (`assets/live2d/`) | The companions on stage — licensed 2D models you buy or download yourself |

Product decisions live in [`docs/V1-ARCHITECTURE.md`](docs/V1-ARCHITECTURE.md). Build notes: [`docs/BUILD-REFERENCE.md`](docs/BUILD-REFERENCE.md). Working order: [`docs/roadmap.md`](docs/roadmap.md).

## Layout

```
apps/
  hub/        Fastify hub (TypeScript, tests beside the code)
  web/        Vite + React client, also the client macOS and iOS will load
  macos/      Mac app (Swift): menu bar, setup, Settings, shortcuts; shows the web client
  ios/        planned: the web client converted with Nitro UI (README only)
services/
  voice/      local speech server (Python): Kokoro, Qwen3-TTS, Qwen3-ASR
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
- For local voices: Python 3.11+, Apple Silicon recommended (MLX Kokoro)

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
npm run voices:download -- --pack expressive   # or --pack light
NEF_KOKORO_WRITE_CLIPS=0 tmp/kokoro/venv/bin/python services/voice/serve.py
```

Keep the server running in its own terminal. It listens on `http://127.0.0.1:8792`.

#### Voices

`requirements.lock` pins the exact package versions, and `services/voice/models.py` pins each model to a revision, so a fresh install sounds the same as the one it was tuned on (`requirements.txt` is the loose list the lock was made from).

| Command | What it does |
| --- | --- |
| `npm run voices` | What's downloaded, partly downloaded or missing, the folder, and disk space |
| `npm run voices:download -- --pack expressive` | Downloads what the set needs (resumes, and repairs broken files). `--pack light` skips the Qwen models |
| `npm run voices:verify` | Checks every file's size against the pinned list. Add `-- --load` to load each model once |

| Set | Models |
| --- | --- |
| Light | Kokoro (`mlx-community/Kokoro-82M-bf16`, 355 MB), Qwen3-ASR (`mlx-community/Qwen3-ASR-0.6B-8bit`, 1.0 GB) |
| Expressive | Light, plus Qwen3-TTS VoiceDesign (`…-1.7B-VoiceDesign-6bit`, 2.7 GB) and the cloning model (`…-0.6B-Base-4bit`, 1.7 GB) that speaks every reply |

Weights go to `tmp/kokoro/hf-home/hub` (or `$NEF_KOKORO_HOME/hf-home/hub`). Each companion's designed voice is saved in `tmp/voices/`; those aren't models, and nothing above deletes or remakes them. If one is missing, the server designs a new voice the first time she speaks, and she'll sound different; `npm run voices` says so. Overriding a model (`NEF_QWEN_MODEL`, `NEF_QWEN_CLONE_MODEL`, `NEF_STT_MODEL`, `NEF_KOKORO_MODEL`) drops its pin unless you also set the matching `*_REVISION`.

Until Qwen is ready, or if `NEF_QWEN=0`, speech uses Kokoro. Set `NEF_SPEECH=kokoro` in `.env` to skip Qwen entirely.

The server also transcribes speech: `POST /v1/audio/transcribe?lang=en|ja` with a 16 kHz mono 16-bit WAV returns `{text, lang, ms}`, with Qwen3-ASR loading in the background; `/health` shows it under `stt`. Turn transcription off with `NEF_STT=0`.

Without the voice server, chat still works; **Say that** has nothing to play.

With transcription ready you can talk instead of typing: tap the mic beside the message box and talk hands-free. It sends when you pause, listens again after each reply, and pauses while you type in the box; tap it again, press Escape or leave the tab to stop. Outside that, hold Space while the message box is empty to say one thing (once it has text, Space types). Speech is heard as English or Japanese only, and calling a companion by name ("Hey Amy", "can I talk to Yuri", 「ユリ、ちょっと見て」) brings her on stage. What you say is saved as your message, marked with a small mic; the audio isn't kept.

### Companions on stage (Live2D)

The cast appears on stage as 2D Live2D models, driven by moods, gaze, blink, breathing, and lip sync; each model is recoloured to its companion's design when it's built (how each one should look is in [`character/appearance.md`](character/appearance.md)). Until her model is built, a companion shows as her initial with a note saying how to build it; chat and voice work either way.

The models aren't in this repository and are never committed: each one is licensed from its creator. Get them from their listings:

| Companion | Model | Creator | Listing |
| --- | --- | --- | --- |
| Nef | Strawberry Angel | dreamboxworkshop | [booth.pm/items/8015663](https://booth.pm/items/8015663) |
| Yuri | Alexia | Kyoki Studio & DGstudio | [booth.pm/items/5576188](https://booth.pm/items/5576188) |
| Ellie | Cincau Cincai | AoiKazuma46 | [booth.pm/items/8391687](https://booth.pm/items/8391687) |
| Amy | IceGirl | TianyeLulu | [booth.pm/items/5973194](https://booth.pm/items/5973194) |
| Sunny | TUBASA_014 | BTRP (BTraphen) | [booth.pm/en/items/7115784](https://booth.pm/en/items/7115784) |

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
NEF_KOKORO_WRITE_CLIPS=0 tmp/kokoro/venv/bin/python services/voice/serve.py   # voices + transcription
npm run dev                                                                    # hub + page
```

| When | Run |
| --- | --- |
| After pulling changes | Restart both of the above. The hub and page reload on their own while running, but the voice server doesn't. |
| Voices missing or broken | `npm run voices`, then `npm run voices:download -- --pack expressive` |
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

1. Open the page and talk to Nef, or tap a companion on the cast strip. Each one greets you in her own way.
2. Ask for a job ("rename my screenshots by date"). Nef hands it to whoever fits, and that companion walks on and answers.
3. Tell anyone "remember …" and it's saved for every companion. See, add, or forget entries in the **Memory** tab, which also shows Capella's friendship level.
4. Drop markdown files into `notes/`. The companions search them when your message matches.
5. **Say that** plays the last reply in the speaker's voice, with each sentence's mood.
6. **EN | JP** switches reply language and voices. **Logs** shows timing, tokens, and cost.

## Checks

```bash
npm test
npm run typecheck
npm run build
```

Cast TTS smoke (Kokoro must be running):

```bash
node --import tsx tools/dev/e2e-kokoro-cast.mjs
```

## Repo hygiene

| Keep out of git | Why |
| --- | --- |
| `.env` | API keys |
| `data/` | Local SQLite |
| `tmp/` | Kokoro venv, HF cache, wav clips |
| `*.safetensors`, `*.gguf`, audio | Model weights and audio — place locally |
| `assets/live2d/` | Live2D models, Cubism Core and framework, generated recolours — licences forbid redistribution |
| `notes/**` | Private markdown (folder kept via `.gitkeep`) |

**Do not** use meshes or audio ripped from commercial games.

## License

Private personal project (`private: true` in `package.json`). Not published as open source.
