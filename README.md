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
cp .env.example .env
# put ANTHROPIC_API_KEY in .env
npm install
```

### Local voices (recommended)

Weights and the Python venv stay under `tmp/` (gitignored). Do not commit model files.

```bash
mkdir -p tmp/kokoro
python3.11 -m venv tmp/kokoro/venv
tmp/kokoro/venv/bin/pip install -U pip
tmp/kokoro/venv/bin/pip install -r scripts/kokoro/requirements.txt
tmp/kokoro/venv/bin/python -m unidic download   # once, for Japanese
NEF_KOKORO_WRITE_CLIPS=0 tmp/kokoro/venv/bin/python tmp/kokoro/serve.py
```

`tmp/kokoro/serve.py` launches the versioned server in `scripts/kokoro/serve.py`. Default listen URL: `http://127.0.0.1:8792`.

The same server loads Qwen3-TTS VoiceDesign (`mlx-community/Qwen3-TTS-12Hz-1.7B-VoiceDesign-6bit`, about 1.6 GB, downloaded into `tmp/` on first run) in the background. Until it is ready, or if `NEF_QWEN=0`, speech uses Kokoro. Set `NEF_SPEECH=kokoro` in `.env` to skip Qwen entirely.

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
