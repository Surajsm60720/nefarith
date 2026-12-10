# Nefarith build reference

Status: aligned with the shipped cast stack as of 28 November 2026.  
For product shape (five agents, handoffs, stage rules, usage meter), **`V1-ARCHITECTURE.md` wins**.

## What this is

A personal companion hub on a Mac. Five agents share one web client; the owner talks to whoever is on stage. Chat is Anthropic, every reply on one model (Haiku 5.5). Speech is a slot: **local voices** (Qwen3-TTS for English, Irodori-TTS for Japanese) by default, **ElevenLabs** when opted in. Secrets stay in `.env` on this machine — never in git or chat.

## Current decisions

| Topic | Decision |
| --- | --- |
| Base | New TypeScript hub. Patterns from other companions; none of their code or licensed assets. |
| Hub | Fastify on this Mac; SQLite under `data/` (gitignored). |
| Client | Vite + React; same page for Mac browser and later iPhone Safari. |
| Cast | Nefarith, Yuri, Capella, Amethyst, Sonora (short names Nef, Yuri, Ellie, Amy, Sunny by default; the owner can pick their own) — registry in `apps/hub/agents.ts`, notes in `character/`. |
| Voice | Per-agent English voice (Qwen3-TTS, designed from her description, then cloned) and Japanese voice (Irodori-TTS from a Japanese caption). UI `EN \| JP` toggle. Mood sets pace, pitch and volume. |
| Face | One licensed Live2D model per agent, recoloured to her design; only the on-stage model is on the GPU. 2D only since 3 Dec 2026. |
| Meter | `usage_events` + Logs panel for LLM / TTS / handoff. |

Retired local experiments (VoiceStudio, Phonon, Zonos, and Kokoro, removed 10 Dec 2026) are **not** in the tree. Do not reintroduce them without a new measurement that beats the current voices on this Mac.

**Local voices: Qwen3-TTS via mlx-audio** (owner-approved 29 Nov 2026; 0.59 real-time factor on this Air) for English, **Irodori-TTS v4.1** for Japanese (10 Dec 2026). Weights live in `tmp/kokoro/hf-home/` (folder name kept from Kokoro) and bench files in `tmp/voicebench/` and `tmp/jpvoice/`. **Agents must not delete these.** There is no fallback voice: a missing model makes that reply's speech fail with a clear message.

## This machine (context)

MacBook Air M3, 24 GB unified memory. Fanless — sustained local inference throttles. Do not record serial numbers or hardware UUIDs in docs or commits.

What fits: hub, browser, SQLite, one local speech server holding one TTS model at a time, cloud LLM calls.  
What does not: several large LLMs resident at once beside the browser and the stage.

## Configuration

Copy `.env.example` → `.env`. Keys used today:

| Name | Purpose |
| --- | --- |
| `ANTHROPIC_API_KEY` | Claude |
| `NEF_MODEL_FAST` | The one chat model (Haiku 5.5); `NEF_MODEL_DEEP` is no longer read |
| `NEF_SPEECH` | `qwen` (default: the local voices) or `elevenlabs`; an old `kokoro` reads as `qwen` |
| `NEF_QWEN_MODEL`, `NEF_QWEN_CLONE_MODEL`, `NEF_IRODORI_MODEL`, `NEF_QWEN_SEED`, `NEF_QWEN_TEMPERATURE` | Speech-server model and Qwen controls |
| `NEF_ANTHROPIC_BASE_URL` | Optional gateway; falls back to `ANTHROPIC_BASE_URL` |
| `NEF_KOKORO_URL`, `NEF_KOKORO_PORT`, `NEF_KOKORO_HOME` | Local speech server address and folder (names kept from Kokoro) |
| `ELEVENLABS_*` | Only when using cloud speech |
| `NEF_PORT` | Hub port (default `8787`) |
| `NEF_LIVE2D_DIR` | Where the Live2D runtime and built models live (default `assets/live2d`); point a test hub at another folder |
| `NEF_DEVICE_TOKEN` | Reserved for later phone access; unused in code today |

## Layout

```
nefarith/
  README.md
  docs/
    V1-ARCHITECTURE.md
    BUILD-REFERENCE.md    this file
    roadmap.md
  apps/hub/               Fastify hub
  apps/web/               React client (also what macOS and iOS will load)
  apps/macos/, apps/ios/  planned thin shells (README only)
  services/voice/         versioned speech server (Qwen3-TTS, Irodori-TTS, Qwen3-ASR)
  tools/                  dev launcher, icons, live2d, personality, voice-lab
  character/              five personality notes
  assets/live2d/          Live2D models, runtime, and built recolours (gitignored)
  notes/                  owner markdown (content gitignored)
  data/                   sqlite (gitignored)
  tmp/                    voice venv + HF cache, in tmp/kokoro (gitignored)
```

## Secrets and models

- Never commit `.env`, SQLite, wavs, Live2D models or runtime, or Hugging Face weights.
- Voice models download into `tmp/kokoro/hf-home/` — gitignored.
- Rotate any key that was ever pasted into chat or a screenshot.

## Next build order (after cast loop)

1. Licensed 2D models on disk for at least Nefarith + Capella  
2. Capella friendship counter  
3. Optional Ollama slot for offline brain tests  
4. Notes FTS / explicit remember  
5. Phone access over Tailscale + `NEF_DEVICE_TOKEN`
