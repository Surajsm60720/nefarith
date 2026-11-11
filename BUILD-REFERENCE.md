# Nefarith build reference

Status: decisions and measurements as of 11 November 2026. No application code exists yet.

Use this file at the start of a build session. It is the source of truth for what Nefarith is, what was already decided, and what to build first. Do not re-litigate the hardware, the voice engine, or the choice of base unless a new measurement contradicts a number below.

The assistant's name is **Nefarith**. The short name is **Nef**.

## What this is

Nefarith is a personal assistant that runs as a private hub on this MacBook Air. She thinks with an Anthropic API key, speaks by calling VoiceStudio, and shows one web page on this Mac and later on a phone. Mail, search, music, reminders, and chat apps are connectors behind that conversation. A later assistant is another character note, another voice profile, and an optional 3D model on the same hub.

OpenAmika and AIRI are references for behavior. They are not the codebase. Do not clone them to start. Do not copy Amika's character, prompts, voice weights, art, or Live2D model. Those assets are personal-use licensed to MekaHime, not a blank kit.

## Decisions already made

| Topic | Decision |
| --- | --- |
| Base | A new program. Patterns from both projects, none of their code as the foundation. |
| Where it runs | This MacBook Air is the hub. The phone and other computers are clients. |
| Thinking | Anthropic API, direct. Haiku 5.5 for ordinary turns. Sonnet 5.5 only when a thread is marked as a long session. Opus is off the default path. |
| OpenRouter | Optional later, as a second provider. Not required to start. |
| Voice | VoiceStudio already installed. Profile `22a1d915`, display name "My voice". Speak the finished answer when asked. Keep clarifying questions on screen. |
| Hearing | The smaller model already downloaded (Parakeet) when speech is also loaded. Leave faster-whisper large-v3 off during a spoken reply. |
| Memory | SQLite. Full-text search first. Embeddings only after the notes folder outgrows that. |
| Personality | A markdown character note the owner edits. |
| Knowledge | A folder of markdown notes, searched when a turn needs them. |
| Face | Later. A VRM the owner provides. A few expression names, not Amika's 69 acted clips. |
| Language of the hub | TypeScript. One language for the server and the page. VoiceStudio already owns the speech models, so the hub does not need a Python ML stack. |
| Secrets | API keys and OAuth tokens stay on this Mac, outside git. The owner supplies the Anthropic key at runtime. Do not ask them to paste it into chat. |

## This machine

Measured 11 November 2026. Do not record the serial number or hardware UUID in docs, logs, or commits.

| Item | Value |
| --- | --- |
| Model | MacBook Air, identifier Mac15,12 |
| Chip | Apple M3, 8 CPU cores (4 performance, 4 efficiency) |
| GPU | 10-core, Metal |
| Memory | 24 GB unified, shared by the system, VoiceStudio, and Nef |
| Disk free | About 107 GB |
| Cooling | Fanless. Sustained local inference throttles. |
| Always on | No. The lid sleeps. Scheduled jobs run when the Mac wakes, and Nef says they were late. |

What fits in 24 GB: macOS, VoiceStudio's speech model, the web page, a small database, and a cloud model doing the thinking.

What does not fit, if it must happen in the same moment as speech: a 30B-class local model, a vision model, and VoiceStudio together. Local deep analysis wants about 64 GB of unified memory beside the voice, and about 96 GB if a 70B model and vision stay loaded. Until then, reading happens in the cloud. This Mac retrieves the relevant notes and sends those pages.

Disk for the current voice install is about 13 GB: 3.8 GB under Application Support for VoiceStudio (including a 1.9 GB virtualenv and a 1.8 GB uv cache) and 9.2 GB of Hugging Face weights. Keep about 40 GB free for Nef, notes, and an avatar. Each extra VoiceStudio profile is a few megabytes.

## VoiceStudio as it exists today

Version **0.5.7**. Health check on 11 November 2026 returned `status: ok`, `device: mps`.

| Fact | Value |
| --- | --- |
| Service | `http://127.0.0.1:3900` |
| OpenAI-style base | `http://127.0.0.1:3900/v1` |
| Speech route | `POST /v1/audio/speech` |
| Voice list | `GET /v1/audio/voices` |
| Profiles | `GET /profiles` |
| Local auth | Any non-empty bearer token, unless the owner has set `OMNIVOICE_API_KEY` |
| Model name for the active engine | `tts-1` |
| Active engine | `omnivoice` (`k2-fsa/OmniVoice`, about 3.0 GB) |
| Owner's voice | id `22a1d915`, name `My voice`, kind `clone` |
| Demo voice | id `demo0001`, name `Demo Voice` |
| Own-voice flag | `verified_own_voice` was 0. Local speech already works. Record the ownership statement in VoiceStudio before Nef speaks as the owner to other people. |
| Text limit | 4,096 characters per request |
| Output | 24 kHz. `wav` and `pcm` need no extra encoder. |
| Workers | One speech generation at a time on this Mac |
| Idle | The speech process is reaped after about 300 seconds. The next line pays a few seconds to load weights again. |

Other weights already on disk: faster-whisper large-v3 (2.9 GB, loaded on the CPU at int8), NLLB translation (2.3 GB), Parakeet TDT v3 (640 MB, the dictation engine), Whisper Tiny (245 MB).

### Measured speed

Two requests for the single word "Ready." in profile `22a1d915`, then deleted:

| Run | Wall time | Audio produced |
| --- | --- | --- |
| 1 | 26.9 s | 0.75 s |
| 2 | 19.4 s | 1.52 s |

The owner's earlier generations, already in VoiceStudio's log that day, spent 31.0 s and 62.3 s inside synthesis. An 18-second reference clip took 18.2 s to transcribe with faster-whisper large-v3 on the CPU.

Treat spoken output as tens of seconds per clip. Streaming does not remove that compute. Design the product around it: show the text immediately, and speak when the owner asks to hear the result.

Profile data lives under `~/Library/Application Support/OmniVoice/`. The reference wav for the owner's voice is `voices/22a1d915.wav`. Do not copy that file into the repo, logs, or chat.

A backup of a profile is `POST /marketplace/export/{id}`, which returns an `.omnivoice` bundle. Nef still calls the running server. She does not load the bundle herself.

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
- A health line for each dependency: model API, VoiceStudio, microphone.
- Other devices join over a private network. Tailscale is the intended one.
- Her Windows installer, CUDA speech stack, OpenRouter-only brain, Chinese character prompt, and licensed body stay hers. She does not run on this Mac. Her brain accepts OpenRouter or Ollama, not a raw Anthropic key.

**From AIRI** (`moeru-ai/airi`, read 11 November 2026):

- A web page is the client, so this Mac and a phone can share it.
- Chat providers are slots. Anthropic is a first-class one: key in settings, base URL `https://api.anthropic.com/v1/`.
- Speech is a slot. An OpenAI-compatible speech API is enough, which is what VoiceStudio exposes.
- The face is a file the owner supplies (VRM, or later Live2D). Emotion markers move blendshapes. Lip sync follows the audio and is separate from emotion.
- AIRI's emotion marker looks like `<|ACT {"emotion":"happy","intensity":0.7}|>`. Nef can use a simpler token. The idea is a parseable tag, removed before display and before speech.
- AIRI's long-term memory was unfinished in the manual. Do not wait on it. Build Nef's memory.
- Discord and Telegram are separate bots that talk to the hub. They are not the hub itself.

**From semperai/amica**, only to avoid a name mix-up: that older browser project does load a VRM and a voice file on a Mac. It is not OpenAmika, and it is not the base.

## Architecture

```
Phone or this Mac's browser
        |
        |  HTTPS on the private network, device token
        v
Nefarith hub on this Mac
        |-- character note + notes folder
        |-- SQLite: threads, memories, reminders, jobs
        |-- tool runners (search, mail, music, system)
        |
        +--> Anthropic API          (Haiku or Sonnet)
        +--> VoiceStudio :3900      (speech, and later hearing)
```

The browser holds the microphone and the speaker when the owner is on the phone. The hub holds the keys. A client never receives the Anthropic key or the VoiceStudio token.

One process can start as a single Node server that also serves the page. Split a connector into its own process only when it needs a long-lived socket (a Discord or Telegram bot).

### Suggested layout, once a session is allowed to create files

```
nefarith/
  BUILD-REFERENCE.md    this file
  character/nefarith.md the personality note
  notes/                owner knowledge, markdown, gitignored if private
  src/server/           hub
  src/web/              the page
  data/                 sqlite, gitignored
```

Do not create this tree until the owner asks to start building. This document is the only file that should exist before that.

### Configuration

Environment, not source:

| Name | Purpose |
| --- | --- |
| `ANTHROPIC_API_KEY` | Owner's Claude key |
| `NEF_MODEL_FAST` | Haiku 5.5 id |
| `NEF_MODEL_DEEP` | Sonnet 5.5 id |
| `VOICESTUDIO_BASE_URL` | `http://127.0.0.1:3900/v1` |
| `VOICESTUDIO_VOICE_ID` | `22a1d915` |
| `NEF_DEVICE_TOKEN` | Secret the phone must present |

More voice profiles, when they exist, are a map from an emotion name to a VoiceStudio profile id. One entry is enough to ship: `default -> 22a1d915`.

## Personality, voice, and face

The character note is who Nef is: name, how she addresses the owner, how short she is, when she asks, and when she refuses. The owner writes it. A thin default is enough to boot: she is Nefarith, she answers in plain language, she asks when a request is ambiguous, and she confirms before sending, deleting, paying, or changing the machine.

On each turn the hub builds the prompt from:

1. The character note.
2. A short list of stable facts and the few memories that match this turn.
3. The recent messages of this thread.
4. The tool result, when a tool just returned.

The model writes the reply with an optional emotion tag on a sentence, for example a quiet or bright delivery. The hub strips the tag. The page shows the words. If the owner asked to hear it, the hub sends the words to VoiceStudio with the profile id for that tag, or the default profile when the tag has no recording.

Start with one profile. Add a second only after the owner records another take in VoiceStudio and says what it is for. Do not invent acted stutters. OpenAmika's whisper, shy, and fear colors are clips of her voice. Nef gets those colors only if the owner records them.

The face, when it exists, reads the same tag and sets a blendshape. Mouth shapes follow the audio level. The mesh does not think, hear, or see. A camera frame, later, goes to a cloud vision call and comes back as a description in the prompt. Ship the conversation before the mesh.

Expression names to allow on day one, even with no 3D model yet: `default`, `quiet`, `bright`, `concerned`. Unknown tags fall back to `default`.

## Tools and the clock

The model does not hold passwords. It emits a tool request. The hub runs it and returns a short text. The model writes the owner-facing answer.

Two timings:

- The answer **is** the tool result (mail, search, "what did I save about this"). Run the tool, then reply.
- The action can proceed while the owner reads (play a playlist, set a reminder). Reply first, run the tool, then send a short follow-up if something failed.

Show tokens on screen as they arrive. Speech is a separate action, "say that", on the finished text. Speak one sentence at a time only after the owner has asked for voice as the default. Until VoiceStudio is faster, sentence-at-a-time still costs tens of seconds per sentence.

Every tool declares whether it needs confirmation. Sending mail, deleting, paying, and changing the system need a yes. Reading mail, searching the web, and searching notes do not.

Health, on the page: Anthropic reachable, VoiceStudio `/health` ok, last speech error if any.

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
| Second assistant | Another character note, voice id, optional VRM | Same hub, same tools, separate threads and memories |

## Build order

Each step ends with something the owner can use. Do not start a step until the previous one's exit check passes.

### 1. Text on this Mac

Hub plus page. The owner types. Haiku answers from the character note. The thread is stored. A control marks the thread as a long session and the next turns use Sonnet.

Exit: a reply appears, a reload shows the thread, the key is not in the repo, and a missing VoiceStudio server does not block text.

### 2. Speech on request

A "Say that" control sends the last answer to VoiceStudio with voice `22a1d915`. Failures show VoiceStudio's error, including "app not running".

Exit: one spoken answer in the owner's clone, text still visible immediately, and a timed note of how long that clip took on this Mac.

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

Leave VoiceStudio, mail, bots, and the 3D model out of that session.

## What not to do

- Do not clone OpenAmika, AIRI, or Amica as the starting tree.
- Do not copy Amika's prompt, voice, or Live2D files.
- Do not put the Anthropic key, OAuth tokens, or voice reference wav in git, logs, or chat.
- Do not call a local 30B model beside VoiceStudio and expect a fast answer.
- Do not speak every sentence by default.
- Do not log into WhatsApp, or into Discord as the owner's user.
- Do not build steps 3 through 9 in the same session as step 1.

## Open items for the owner

These do not block step 1.

- The words of `character/nefarith.md`, beyond the thin default.
- Whether the first music app is Apple Music or Spotify.
- Which Gmail account, and whether Microsoft mail is actually in use.
- Extra VoiceStudio takes, if more than one delivery is wanted.
- A VRM, when the face step starts.
- Whether a future assistant has a different name and voice, or only a different note.

## Sources

Read 11 November 2026, on this machine unless noted.

- VoiceStudio 0.5.7 local API, `/health`, `/profiles`, and two timed speech calls. Clips deleted.
- `~/Library/Application Support/OmniVoice/omnivoice.log` for the 31 s and 62 s synthesis lines and the 18 s transcription.
- Hugging Face cache sizes and VoiceStudio Application Support size.
- Anthropic API pricing: https://platform.claude.com/docs/en/about-claude/pricing
- OpenAmika README: https://github.com/zeekk0/OpenAmika
- Amika voice and Live2D card: https://huggingface.co/MekaHime/MekaHime_Amika
- AIRI README: https://github.com/moeru-ai/airi
- AIRI Anthropic provider: https://airi.moeru.ai/docs/en/docs/manual/config/providers/consciousness/anthropic
- AIRI OpenAI-compatible speech: https://airi.moeru.ai/docs/en/docs/manual/config/providers/speech/openai
- WhatsApp Messaging Guidelines, updated 23 September 2026.
- Discord's rule against automated user accounts (self-bots).
