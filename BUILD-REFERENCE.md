# Nefarith build reference

Status: decisions and measurements as of 12 November 2026; **cast / v1 product shape locked 28 November 2026 in `V1-ARCHITECTURE.md`**. Step 1 (text) and step 2 (speech-on-request) exist. Local VoiceStudio was removed after measured synthesis stayed in the multi-second to tens-of-seconds range on this Mac.

Use this file at the start of a build session for hardware, connectors, and early build order. For the five-agent cast, active-agent UI, local Ollama test path, usage meter, and VRM rules, read **`V1-ARCHITECTURE.md` first** — it wins on those topics for v1. Do not re-litigate the hardware, the retired local TTS path, or the choice of base unless a new measurement contradicts a number below.

The lead assistant's name is **Nefarith**. The short name is **Nef**. She is one of five companions; see `V1-ARCHITECTURE.md`.

## What this is

Nefarith is a personal companion hub on this MacBook Air. A cast of five agents shares one web client: the owner talks to whoever is on stage. Thinking and speech are provider slots (local Ollama for testing; Anthropic and ElevenLabs when the owner opts in). Mail, search, music, reminders, and chat apps are connectors behind that conversation. Each companion has a character note, a voice profile, and an optional VRM on the same hub.

OpenAmika and AIRI are references for behavior. They are not the codebase. Do not clone them to start. Do not copy Amika's character, prompts, voice weights, art, or Live2D model. Those assets are personal-use licensed to MekaHime, not a blank kit.

## Decisions already made

| Topic | Decision |
| --- | --- |
| Base | A new program. Patterns from both projects, none of their code as the foundation. |
| Where it runs | This MacBook Air is the hub. The phone and other computers are clients. |
| Thinking | Provider slot. Ollama local for cast testing; Anthropic when enabled. Haiku 5.5 = fast tier; Sonnet 5.5 = deep / long session. Opus off the default path. Details in `V1-ARCHITECTURE.md`. |
| OpenRouter | Optional later, as a second provider. Not required to start. |
| Voice | Per-agent voice id. Cloud TTS slot (ElevenLabs Flash first) after audition. Target: about 5 s or less from finished text to first usable audio on this Mac. Speak on request. Local VoiceStudio / OmniVoice is retired as production TTS on this machine. |
| Hearing | Prefer the browser / OS dictation the owner already uses. A hub STT slot can come later; do not load a heavy local ASR stack beside speech. |
| Memory | SQLite. Full-text search first. Embeddings only after the notes folder outgrows that. Optional curated `memory/master.md` digest — not a multi-writer brain file. |
| Personality | One markdown character note per agent under `character/`. |
| Knowledge | A folder of markdown notes, searched when a turn needs them. |
| Face | VRM in the web client; only the active agent's model loaded. Four emotion names drive expressions; lips follow audio. Licensed / owner-made VRMs only — no commercial game rips. See `V1-ARCHITECTURE.md`. |
| Cast | Five agents; active agent on the thread; owner talks directly to whoever is on stage. Handoffs via summon / hand_back. |
| Language of the hub | TypeScript. Fastify for the hub, Vite and React for the page. Cloud optional; Ollama allowed for local test brains. No Python ML stack required on the hub. |
| Secrets | API keys and OAuth tokens stay on this Mac, outside git. The owner supplies keys at runtime. Do not ask them to paste secrets into chat. |

## This machine

Measured 11 November 2026. Do not record the serial number or hardware UUID in docs, logs, or commits.

| Item | Value |
| --- | --- |
| Model | MacBook Air, identifier Mac15,12 |
| Chip | Apple M3, 8 CPU cores (4 performance, 4 efficiency) |
| GPU | 10-core, Metal |
| Memory | 24 GB unified, shared by the system and Nef |
| Disk free | About 93 GB free on 12 November 2026 after VoiceStudio removal |
| Cooling | Fanless. Sustained local inference throttles. |
| Always on | No. The lid sleeps. Scheduled jobs run when the Mac wakes, and Nef says they were late. |

What fits in 24 GB: macOS, the hub, the web page, a small database, and cloud calls for thinking and speech.

What does not fit as a same-moment local stack: a 30B-class model plus local TTS plus vision. Until RAM grows, LLM and TTS stay in the cloud. This Mac holds keys, notes, SQLite, and connectors.

## Voice: local attempt, then cloud

### Why VoiceStudio was retired

Measured on this Mac with OmniVoice / VoiceStudio 0.5.7 (11–12 November 2026):

| Clip | Setting | Wall time |
| --- | --- | --- |
| "Ready." | default `num_step` 16 | about 20–27 s |
| "Ready." | `num_step` 8 | about 6.7–17.6 s (high variance) |
| "Ready." | `num_step` 4 | about 4.0 s |

Owner target is about **5 s or less** for voice turnaround, with headroom for longer answers. Local synthesis used too much unified memory and wall time for that. VoiceStudio app data, Hugging Face weights, and the installer DMG were removed. Port `3900` is free. `omnirush.app` is unrelated and stayed.

### Cloud TTS slot (current decision)

| Fact | Value |
| --- | --- |
| Provider | ElevenLabs |
| Default model | `eleven_flash_v2_5` (low-latency Flash family; ~100 ms class server-side medians published by ElevenLabs, excluding network) |
| Auth | `ELEVENLABS_API_KEY` on this Mac only |
| Voice | `ELEVENLABS_VOICE_ID` — Instant Voice Clone of the owner |
| Hub route | Same as before: prepare after a reply, "Say that" plays; text never waits on speech |
| Fallback later | OpenAI TTS or Cartesia as a second speech slot if needed |

Do not put the ElevenLabs key or the clone sample audio in git, logs, or chat. Clone the voice in the ElevenLabs UI; Nef only stores the voice id.

Design for the 5 s budget: show text immediately, prepare speech in the background, stream audio when the API allows, keep replies short by default.

## Language model and cost

Anthropic's published API rates on 11 November 2026. The owner's key bills Anthropic directly. OpenRouter's Anthropic route listed the same rates that day. Some backup routes were about 10 percent higher. A direct key skips the reseller. It does not make the tokens local or free.

| Model | Input / output per million tokens | Rough cost of 8,000 input and 500 output tokens | Role in Nef |
| --- | --- | --- | --- |
| Claude Haiku 5.5, prompts under 100,000 tokens | $0.10 / $0.50 | about $0.001 | Default for talk, mail summaries, search answers, news |
| Claude Sonnet 5.5 | $2 / $10 | about $0.02 | A thread the owner marks as a long session |
| Claude Opus 5.5 | $4 / $20 | about $0.04 | Not the default. Too expensive for every spoken turn |

Haiku's higher rate applies above 100,000 input tokens ($0.50 / $2.50). Stay under that.

The 8,000-token figure is OpenAmika's size for her own character prompt plus retrieved memories, not a target for Nef. Keep Nef's character note and retrieved notes small. Cache a stable prompt prefix when the SDK supports it. Anthropic's cache-read rates that day were about $0.01 per million for Haiku 5.5 and $0.10 per million for Sonnet 5.5.

A hundred Sonnet turns in a day is on the order of $2 before tool calls and memory writes. Haiku stays close to a few dollars a month at a similar volume.

Claude will refuse some companion-style requests. That is the model. If that becomes a problem, add a second provider later. Do not pretend a different app shell removes the refusal.

Suggested model ids, to be confirmed against the API on the first build day because names move:

- `claude-haiku-4-5` is the wrong generation. The rate card above is **Haiku 5.5** and **Sonnet 5.5**.
- Look up the current id in Anthropic's models list before hard-coding. Store the chosen ids in config, not scattered through the code.

## Patterns to keep, and where they came from

These are behaviors. Implement them in Nef. Do not import the projects.

**From OpenAmika** (`zeekk0/OpenAmika`, read 11 November 2026):

- Search memory, then answer, then write down only what is worth keeping.
- One emotion tag on a sentence drives both the voice delivery and the face.
- Risky tool calls wait for a yes.
- For an action that can run in the background, answer the owner first and deliver the tool result as a follow-up.
- For a question whose answer is the tool result, wait for the tool, then answer.
- A health line for each dependency: model API, speech API, microphone.
- Other devices join over a private network. Tailscale is the intended one.
- Her Windows installer, CUDA speech stack, OpenRouter-only brain, Chinese character prompt, and licensed body stay hers. She does not run on this Mac. Her brain accepts OpenRouter or Ollama, not a raw Anthropic key.

**From AIRI** (`moeru-ai/airi`, read 11 November 2026):

- A web page is the client, so this Mac and a phone can share it.
- Chat providers are slots. Anthropic is a first-class one: key in settings, base URL `https://api.anthropic.com/v1/`.
- Speech is a slot. A cloud TTS API with a voice id is enough; ElevenLabs is the first implementation.
- The face is a file the owner supplies (VRM, or later Live2D). Emotion markers move blendshapes. Lip sync follows the audio and is separate from emotion.
- AIRI's emotion marker looks like `<|ACT {"emotion":"happy","intensity":0.7}|>`. Nef can use a simpler token. The idea is a parseable tag, removed before display and before speech.
- AIRI's long-term memory was unfinished in the manual. Do not wait on it. Build Nef's memory.
- Discord and Telegram are separate bots that talk to the hub. They are not the hub itself.

**From GLDRoger/companion** (private, read 16 November 2026). Patterns only. Juno's persona, prompts, and mesh stay hers.

- One emotion on each spoken sentence, stripped before the page and before speech. Nef keeps four names: `default`, `quiet`, `bright`, `concerned`. The same Haiku or Sonnet stream writes them. There is no reflex model and no second provider.
- The page shows a presence mark that follows the sentence emotion. It stands in until the owner supplies a VRM. It is not a downloaded body.
- While Say that plays, the mark keeps time with the clip by sentence length, and its size follows the audio level.
- The clock (morning, afternoon, evening, night) is a line on the mark and a `[context]` note on the latest user message only, so the character note stays a stable system prompt.
- Sample plays a scripted turn in the browser. It does not call the model, write a thread, or spend speech credits.
- The running stack follows that repo's tools: Fastify, Vite, React, Zod, and Vitest. The model stays a direct Anthropic key. Speech stays ElevenLabs, and only when asked.
- Left in that repo on purpose: Gemini Live, OpenRouter, a second reflex model, JSON history, relationship stages, and the proactive coach.

**From semperai/amica**, only to avoid a name mix-up: that older browser project does load a VRM and a voice file on a Mac. It is not OpenAmika, and it is not the base.

## Architecture

```
Phone or this Mac's browser (one web client; active agent on stage)
        |
        |  HTTPS on the private network, device token
        v
Nefarith hub on this Mac
        |-- agent registry + character/*.md + optional assets/vrm
        |-- notes folder
        |-- SQLite: threads (active_agent), messages (agent_id), memories, reminders, usage
        |-- tool runners (search, mail, music, system)
        |
        +--> Ollama (local test) or Anthropic (Haiku / Sonnet)
        +--> ElevenLabs API         (speech; per-agent voice; streaming later)
        +--> browser / OS           (mic dictation for now)
```

The browser holds the microphone and the speaker when the owner is on the phone. The hub holds the keys. A client never receives the Anthropic key or the ElevenLabs key.

The hub is Fastify. The page is Vite and React, the same shape of stack as the companion repo, without its OpenRouter or Gemini Live path. `npm run dev` runs both: the page on port 5173 proxies `/api` to the hub. After `npm run build`, `npm start` serves that page from the hub. Split a connector into its own process only when it needs a long-lived socket (a Discord or Telegram bot).

### Suggested layout, once a session is allowed to create files

```
nefarith/
  BUILD-REFERENCE.md    this file
  character/nefarith.md the personality note
  notes/                owner knowledge, markdown, gitignored if private
  src/server/           Fastify hub
  web/                  Vite + React page
  data/                 sqlite, gitignored
```

The tree now exists. Keep this file updated when a decision changes.

### Configuration

Environment, not source:

| Name | Purpose |
| --- | --- |
| `ANTHROPIC_API_KEY` | Owner's Claude key |
| `NEF_MODEL_FAST` | Haiku 5.5 id |
| `NEF_MODEL_DEEP` | Sonnet 5.5 id |
| `ELEVENLABS_API_KEY` | Owner's ElevenLabs key |
| `ELEVENLABS_VOICE_ID` | Instant Voice Clone id |
| `ELEVENLABS_MODEL_ID` | Default `eleven_flash_v2_5` |
| `NEF_DEVICE_TOKEN` | Secret the phone must present |

More voice profiles, when they exist, are a map from an emotion name to an ElevenLabs voice id. One entry is enough to ship: `default ->` the owner's clone.

## Personality, voice, and face

The character note is who Nef is: name, how she addresses the owner, how short she is, when she asks, and when she refuses. The owner writes it. A thin default is enough to boot: she is Nefarith, she answers in plain language, she asks when a request is ambiguous, and she confirms before sending, deleting, paying, or changing the machine.

On each turn the hub builds the prompt from:

1. The character note.
2. A short list of stable facts and the few memories that match this turn.
3. The recent messages of this thread.
4. The tool result, when a tool just returned.

The model writes the reply with an optional emotion tag on a sentence, for example a quiet or bright delivery. The hub strips the tag. The page shows the words. If the owner asked to hear it, the hub sends the words to ElevenLabs with the voice id for that tag, or the default clone when the tag has no separate voice.

Start with one clone. Add a second only after the owner creates another ElevenLabs voice and says what it is for. Do not invent acted stutters. OpenAmika's whisper, shy, and fear colors are clips of her voice. Nef gets those colors only if the owner records them.

The face, when it exists, reads the same tag and sets a blendshape. Mouth shapes follow the audio level. The mesh does not think, hear, or see. Until that VRM is supplied, the page mark is the face: color and motion follow the sentence emotion, and Say that drives the level from the audio. A camera frame, later, goes to a cloud vision call and comes back as a description in the prompt.

Expression names to allow on day one, even with no 3D model yet: `default`, `quiet`, `bright`, `concerned`. Unknown tags fall back to `default`.

## Tools and the clock

The model does not hold passwords. It emits a tool request. The hub runs it and returns a short text. The model writes the owner-facing answer.

Two timings:

- The answer **is** the tool result (mail, search, "what did I save about this"). Run the tool, then reply.
- The action can proceed while the owner reads (play a playlist, set a reminder). Reply first, run the tool, then send a short follow-up if something failed.

Show tokens on screen as they arrive. Speech is a separate action, "say that", on the finished text. After cloud TTS is proven under about 5 s, sentence-at-a-time streaming can become the default spoken mode.

Every tool declares whether it needs confirmation. Sending mail, deleting, paying, and changing the system need a yes. Reading mail, searching the web, and searching notes do not.

Health, on the page: Anthropic reachable, ElevenLabs reachable, last speech error if any.

## Memory

Three stores, all in SQLite:

| Store | When it is written | Example |
| --- | --- | --- |
| Thread | Every turn | Today's conversation |
| Memory | Owner said "remember", or confirmed a proposal | "Calm maps to this playlist" |
| Reminder | A time was part of the request | "News at 8:00" |

If Nef only suspects a fact matters, she asks before writing it. She does not silently archive the whole chat into long-term memory.

Retrieval on each turn is full-text search over memories and `notes/`, with a small cap on what enters the prompt. Add embeddings when search starts missing obvious notes. A background pass that writes memories after every turn is an OpenAmika idea to copy only after the explicit path works. Early on, the explicit path is the one the owner can trust.

Reminders fire as a notification on this Mac. If the Mac was asleep, fire on wake and say the job is late. A phone notification waits until the phone client exists.

## Connectors and boundaries

Build these in the order in the next section. Each one is a module with a token stored locally.

| Connector | Allowed shape | Boundary |
| --- | --- | --- |
| Web search | A search API, then Haiku writes the answer | Spoken only if asked |
| Notes | Read `notes/**/*.md` | The owner adds files. Nef does not invent a library. |
| Reminders and news | A scheduler in the hub | Missed times run on wake |
| Music | Apple Music or Spotify's official controls on this Mac | First request for a mood asks which playlist, then it is a memory |
| Gmail and Microsoft | Official OAuth. Read and summarize. | Sending waits for a yes. A future provider uses IMAP with an app password. |
| Discord | A bot the owner talks to, and servers it was invited to | Summarize a named channel and time range. Do not automate the owner's user account. Discord forbids that. |
| Telegram | A bot the owner talks to, and groups it was added to | Same boundary as Discord |
| This Mac | Volume, Focus, Shortcuts, files | One control at a time. Confirmation for anything hard to undo. |
| Phone | The same page over Tailscale, with `NEF_DEVICE_TOKEN` | Microphone and speaker are the phone's. The Mac must be awake. An in-app ring comes after the page works. A call to the real mobile number needs a carrier and a faster voice. |
| WhatsApp | None | No personal-inbox API. Unofficial clients break WhatsApp's rules. Do not build one. |
| Vision | A cloud vision call, later | The 3D face does not see. |
| Cast (five agents) | Character notes, voice ids, optional VRMs | Same hub and tools; one thread with `active_agent_id`; see `V1-ARCHITECTURE.md` |

## Build order

Each step ends with something the owner can use. Do not start a step until the previous one's exit check passes.

### 1. Text on this Mac

Hub plus page. The owner types. Haiku answers from the character note. The thread is stored. A control marks the thread as a long session and the next turns use Sonnet.

Exit: a reply appears, a reload shows the thread, the key is not in the repo, and a missing speech provider does not block text.

### 2. Speech on request

A "Say that" control sends the last answer to ElevenLabs with `ELEVENLABS_VOICE_ID`. Failures show the provider error, including a missing key or voice id.

Exit: one spoken answer in the owner's cloud clone, text still visible immediately, synthesis usually under about 5 s for a short line, and a timed note of how long that clip took on this Mac.

### 3. Memory and reminders

"Remember this" writes a memory. A reminder with a time fires on this Mac. A guess asks first.

Exit: a fact saved in one turn is available in a later turn. A reminder survives restart.

### 4. Search and the morning news

Web search as a tool. A daily job summarizes a short news pass with Haiku. If the Mac was asleep, it runs on wake and says so.

Exit: one search answer with its sources, and one scheduled run that is visibly late after sleep.

### 5. Music

Connect Apple Music or Spotify. Map a mood to a playlist after one confirmation.

Exit: "play the calm playlist" uses the remembered mapping.

### 6. Mail

Gmail first, Microsoft second. Summaries on request. Send only after a yes.

Exit: a summary of recent mail, and a send button that does nothing until confirmed.

### 7. Discord and Telegram

Bots beside the hub. Talk to Nef. Summarize an invited channel for a time range.

Exit: a message to the bot gets a reply from the same threads and tools.

### 8. Phone

Tailscale. The page requires the device token. The phone browser uses its own mic and speaker.

Exit: a phone on the tailnet can type and hear a finished answer while this Mac is awake.

### 9. Face, then system controls

VRM in the page. The emotion tag moves a few blendshapes. Then volume, Focus, and Shortcuts, with confirmation.

Exit: the face changes with a tagged line, and one system control has changed a real setting after a yes.

## What the first coding session should do

Build step 1 only, unless the owner explicitly widens it. Step 2 is the natural second session because the voice path is already specified.

In that first session:

- Read this file before choosing libraries.
- Keep the server and the page small enough to run with one command.
- Put the character note at `character/nefarith.md` and load it as the system prompt.
- Store threads in SQLite under `data/`, gitignored.
- Stream the reply to the page.
- Add the long-session switch, even if Sonnet is used only to prove the switch.
- Write a `.env.example` with the variable names and empty values. The real `.env` is gitignored.
- After the last code change, run the project's typecheck and a focused test or a manual scripted request against the local server. Report the exact commands.

Leave mail, bots, and the 3D model out of early sessions.

## What not to do

- Do not clone OpenAmika, AIRI, or Amica as the starting tree.
- Do not copy Amika's prompt, voice, or Live2D files.
- Do not put the Anthropic key, OAuth tokens, or voice reference wav in git, logs, or chat.
- Do not bring local production TTS back unless a new measurement on this Mac beats the 5 s target.
- Do not speak every sentence by default.
- Do not log into WhatsApp, or into Discord as the owner's user.
- Do not build steps 3 through 9 in the same session as step 1.
- Do not import ripped 3D or audio assets from commercial games (Genshin, Star Rail, Wuthering Waves, etc.). Use licensed or owner-made VRMs only — see `V1-ARCHITECTURE.md`.

## Open items for the owner

These do not block step 1.

- The words of `character/nefarith.md`, beyond the thin default.
- Whether the first music app is Apple Music or Spotify.
- Which Gmail account, and whether Microsoft mail is actually in use.
- Whether Flash quality is enough, or a slower higher-quality ElevenLabs model is wanted for long sessions only.
- Cast, Ollama bake-off, per-agent voice audition, and licensed VRMs: open owner choices in `V1-ARCHITECTURE.md`.

## Sources

Read 11 November 2026, on this machine unless noted.

- VoiceStudio 0.5.7 local measurements on 11–12 November 2026, then uninstall and leftover cleanup (DMG removed; Application Support and HF weights already gone).
- ElevenLabs public latency docs for Flash / Turbo families (server-side medians; network not included).
- Anthropic API pricing: https://platform.claude.com/docs/en/about-claude/pricing
- OpenAmika README: https://github.com/zeekk0/OpenAmika
- Amika voice and Live2D card: https://huggingface.co/MekaHime/MekaHime_Amika
- AIRI README: https://github.com/moeru-ai/airi
- AIRI Anthropic provider: https://airi.moeru.ai/docs/en/docs/manual/config/providers/consciousness/anthropic
- AIRI OpenAI-compatible speech: https://airi.moeru.ai/docs/en/docs/manual/config/providers/speech/openai
- WhatsApp Messaging Guidelines, updated 23 September 2026.
- Discord's rule against automated user accounts (self-bots).
