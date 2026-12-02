# Nefarith

Private companion hub: five agents on one stage, chat in the browser, speak on request.

You talk to whoever is **on stage**. Agents can hand off (`summon` / `hand_back`). Text comes first; **Say that** plays the voice. An **EN | JP** toggle switches reply language and Kokoro voice presets.

## Stack

| Piece | Role |
| --- | --- |
| Fastify hub (`src/server`) | Threads, agents, Anthropic chat, speech prep, usage logs, SQLite |
| Vite + React (`web/`) | Stage, cast strip, chat, Logs |
| Qwen3-TTS VoiceDesign (local, default) | Each agent's voice from a written description, with per-sentence mood |
| Kokoro (local fallback) | Per-agent EN/JP preset voices; pace varies by mood |
| ElevenLabs (optional) | Cloud TTS when you set `NEF_SPEECH=elevenlabs` |
| VRM (`assets/vrm/`) | Optional faces — licensed / owner-made only |

Product decisions live in [`V1-ARCHITECTURE.md`](V1-ARCHITECTURE.md). Build notes: [`BUILD-REFERENCE.md`](BUILD-REFERENCE.md).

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
mkdir -p tmp/kokoro
python3.11 -m venv tmp/kokoro/venv
tmp/kokoro/venv/bin/pip install -U pip
tmp/kokoro/venv/bin/pip install -r scripts/kokoro/requirements.txt
tmp/kokoro/venv/bin/python -m unidic download   # once, for Japanese
NEF_KOKORO_WRITE_CLIPS=0 tmp/kokoro/venv/bin/python scripts/kokoro/serve.py
```

Keep it running in its own terminal. It listens on `http://127.0.0.1:8792` and keeps its weights and cache in `tmp/kokoro/`.

The same server loads Qwen3-TTS VoiceDesign (`mlx-community/Qwen3-TTS-12Hz-1.7B-VoiceDesign-6bit`, about 1.6 GB, downloaded into `tmp/` on first run) in the background. Until it is ready, or if `NEF_QWEN=0`, speech uses Kokoro. Set `NEF_SPEECH=kokoro` in `.env` to skip Qwen entirely.

It also transcribes speech: `POST /v1/audio/transcribe?lang=en|ja` with a 16 kHz mono 16-bit WAV returns `{text, lang, ms}`. The model is Qwen3-ASR (`mlx-community/Qwen3-ASR-0.6B-8bit`, about 1 GB, downloaded into `tmp/` on first run) and loads in the background; `/health` shows it under `stt`. Pick another mlx-audio STT model with `NEF_STT_MODEL`, or turn transcription off with `NEF_STT=0`.

Without the voice server, chat still works; **Say that** has nothing to play.

With transcription ready you can talk instead of typing: tap the mic beside the message box and talk hands-free. It sends when you pause, listens again after each reply, and pauses while you type in the box; tap it again, press Escape or leave the tab to stop. Outside that, hold Space while the message box is empty to say one thing (once it has text, Space types). Speech is heard as English or Japanese only, and calling a companion by name ("Hey Amy", "can I talk to Yuri", 「ユリ、ちょっと見て」) brings her on stage. What you say is saved as your message, marked with a small mic; the audio isn't kept.

### Companion models (optional)

Each companion appears as a VRM model if one is in `assets/vrm/`. Without one, the stage shows her mark instead. File names, sources, and export settings are in [`assets/vrm/README.md`](assets/vrm/README.md); how each one should look is in [`character/appearance.md`](character/appearance.md).

```bash
npm run vrm:check              # size, triangles, textures, missing expressions
npm run vrm:recolor -- nef     # recolour a VRoid export to her palette
npm run vrm:design -- nef      # palette, painted trim, and pieces built in code
```

The recolour and design scripts use the voice venv's Python, so set that up first.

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
node --import tsx scripts/e2e-kokoro-cast.mjs
```

## Repo hygiene

| Keep out of git | Why |
| --- | --- |
| `.env` | API keys |
| `data/` | Local SQLite |
| `tmp/` | Kokoro venv, HF cache, wav clips |
| `*.vrm`, `*.safetensors`, `*.gguf`, audio | Models & meshes — place locally |
| `notes/**` | Private markdown (folder kept via `.gitkeep`) |

VRM binaries: drop licensed files into `assets/vrm/` as named in that folder’s README. Only `manifest.json` is tracked.

**Do not** use meshes or audio ripped from commercial games.

## License

Private personal project (`private: true` in `package.json`). Not published as open source.
