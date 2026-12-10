# Nefarith v1 architecture

Status: **locked for implementation** as of 28 November 2026.  
Companion to `BUILD-REFERENCE.md`. When these conflict on cast, face, providers, or platforms, **this file wins for v1**. Hardware limits, secrets rules, and connector boundaries in BUILD-REFERENCE still apply.

Do not start implementation sessions by re-opening these decisions unless a measurement on this Mac contradicts a number below.

---

## What v1 is

A private companion hub on this MacBook Air with a **cast of five agents**. The owner talks to whoever is **on stage**. Agents hand off into the UI so the owner can speak to them directly. One web client serves this Mac and, later, iPhone Safari on the tailnet. Thinking and speech are provider slots (local for testing, cloud when the owner opts in). Usage is metered so spend is visible before any paid commitment.

---

## What v1 is not

- Native App Store macOS or iOS apps. The browser page is the product; a thin macOS menu-bar helper (global talk hotkey, permissions the browser can't get) is allowed — see [`docs/roadmap.md`](roadmap.md)
- Five models loaded at once, or free-for-all group chat (the roundtable is bounded: at most three answers per message, one Live2D model at a time; see `docs/apps/ARCHITECTURE.md` › Roundtable)
- Ripped or extracted meshes, textures, or audio from commercial games
- Heavy local production TTS stacks beyond the current speech server (Qwen3-TTS for English, Irodori-TTS for Japanese, one model in memory at a time)
- Full mail / Discord / Telegram / music / stage polish as a single first milestone — those stay on the BUILD-REFERENCE connector order after the cast loop works
- Silent archival of every turn into long-term memory

---

## Platforms

| Surface | Role in v1 |
| --- | --- |
| **Hub** | Fastify on this Mac. Keys, SQLite, character notes, agent registry, providers, speech prep. |
| **Web client** | Vite + React page. Chat, Live2D stage, handoff UI, Say that. |
| **macOS** | Same page in a desktop browser against `127.0.0.1`. Later, a thin menu-bar helper for a global talk hotkey and allowlisted Mac actions — not a second UI. |
| **iOS** | Same page in Mobile Safari over Tailscale with `NEF_DEVICE_TOKEN` (after the phone step). Not a separate Swift app. |

One client codebase. Responsive layout must work on desktop and phone viewports from the start of the cast UI work. Measure load, handoff, and animation on Mac Safari/Chrome first; re-check iOS Safari before calling the face step done.

---

## Cast and task lanes

| Id | Name | Lane | Enters the stage when | Thinking |
| --- | --- | --- | --- | --- |
| `nef` | Nefarith (Nef) | Daily chat, routing, done-checks, risky-action confirms | Default; returns after specialists finish | off |
| `yuri` | Yuri | Careful review, multi-process help, soft handoffs | Plan needs a second look; another agent asks for care | off |
| `capella` | Capella (Ellie) | Concrete task execution; friendship thaw over repeated use | Owner has a defined job to finish | off |
| `amethyst` | Amethyst (Amy) | Hard / multi-step / high-stakes work | Job is deep, long, or must not fail casually | read per reply by the task analyzer (`apps/hub/task-analyzer.ts`): full for real work, light or off for chat |
| `sonora` | Sonora (Sunny) | Fast first pass, drafts, momentum, asking for help | Speed matters more than depth | off |

Every companion runs on one model, Haiku 5.5 (9 Dec 2026): Sonnet and the deep tier are gone. Asked for a better or bigger model, she says plainly that she runs on Haiku 5.5 and there's no bigger one to switch to, then answers.

Personality lives in `character/<id>.md`. Capability tags on the registry drive routing, not vibes alone.

**Shared tools (hub modules, not per-agent stacks):** notes search, explicit remember, reminders, web search (when that step lands), confirm-gated system actions. Who speaks ≠ who owns a separate tool runtime.

**Capella friendship:** a small integer on the owner profile in SQLite. Successful assigned tasks and direct conversations increment it within a daily cap. Prompt/voice tone gets slightly warmer at thresholds. No dark-pattern guilt; the owner can reset it.

---

## Conversation model

- One **thread** = one continuous transcript.
- Each thread has **`active_agent_id`** (who receives the next user message).
- Every assistant message stores **`agent_id`** (who spoke) plus existing emotion / sentences / model fields.
- **Default:** new threads open on Nef.
- **Direct talk:** while Capella (etc.) is active, the owner talks to that agent’s character note and voice.
- **Handoff in:** current agent (or owner by name) summons another → UI swaps stage → new agent greets briefly → `active_agent_id` updates.
- **Handoff out:** `hand_back` to Nef, or `summon` another specialist.
- **Several speakers per message** are allowed: talking to everyone, or naming several companions, queues their replies one after another (`apps/hub/address.ts`). They never talk over each other.

### Handoff protocol (structured, not free chat)

Agents may emit a single machine action the hub parses and strips before display, for example:

- `summon <agent_id> <short reason>`
- `hand_back <short reason>`

The hub validates the target, switches `active_agent_id`, loads that character + voice + 2D model, and may run one short intro turn. Specialists do not quietly answer in Nefarith’s voice.

Owner shortcuts: naming an agent by her full or short name (“Capella, take this”, “amy, please…”, “summon yuri”) brings her on stage before she answers (`apps/hub/address.ts`). The short names default to Nef, Yuri, Ellie, Amy and Sunny; every companion has a `name.<id>` memory (“Calls Capella “Ellie””, the default until the owner picks another), and the owner's own names count the same; a name another companion already goes by is refused (`apps/hub/cast-names.ts`, `checkShortName` in `address.ts`). She stays: a hand-back in that reply is ignored. Other agents' lines reach the speaker as quoted speech on the user side (`[Nef said] …`), never as her own turns.

---

## Memory

Three stores, aligned with BUILD-REFERENCE:

| Store | Role |
| --- | --- |
| Thread messages | Full chat, speaker-tagged |
| Memories | Explicit “remember” / confirmed facts in SQLite + FTS |
| Notes | Owner markdown under `notes/`, FTS when a turn needs them |

Optional **`memory/master.md`**: a short curated digest the owner or Nef maintains. It is **not** the live write surface for five agents. No concurrent multi-agent append to one “brain” file.

Retrieval: small FTS cap into the active agent’s turn. Embeddings only after FTS fails in real use.

### Intentional memory (shipped 1 Dec 2026)

Memories are typed and nothing is saved silently (`apps/hub/memory-store.ts`, `memory-intent.ts`).

| Field | Values |
| --- | --- |
| `kind` | `preference` · `fact` · `task` · `development` |
| `status` | `active` · `proposed` · `completed` · `archived` |
| `key` | Optional, preferences only, unique (`music.likes`, `wake.nef`, `name.capella`, …). Normalised on write; a new value under a key replaces the old one. |

Write path (2 Dec 2026): companions save with real tool calls (`apps/hub/memory-tools.ts`). The reply streams; when the model calls a tool the hub closes her line (the speech reader hands out her last sentence right away), lifts any trailing summon/hand_back line out of the text so it stays last, and applies the calls through the consent rules below. Results say what happened ("Saved.", "Kept only as a suggestion…", "Not saved: …"; no ids, so she doesn't read them out) plus what to do next. If every call landed and she has already spoken, the reply ends there, unless a handoff is plausible (another companion named, someone asked for, or the message reads like a job, and the arrival note allows a summon): then one quiet request follows whose words are never shown and whose tool calls are never applied; only a summon or hand_back line from it is kept. If she hasn't said anything yet, or her words came back hidden in a thinking block (Sonnet 5.5 / Opus 5.5 progress updates), she is told to answer now; a suggestion she hasn't asked about or a refusal goes back to her so she can say so. On a model that hides words between tool calls, the turn's context asks for tools first, then the reply. If the stream dies after she has spoken, what she said is stored with what it saved; with no words at all, a `memory` event shows what was saved, with no message to point at. Tool calls never reach display, speech, storage or history replay.

| Tool (or fallback line) | Saved as |
| --- | --- |
| `save_memory {kind: fact\|preference, content, key?}` (`remember <fact>` / `remember preference key=… <text>`) | **active** only if the owner's message this turn asks to remember ("remember I…", "can you remember…?", 覚えて, 覚えといて); otherwise **proposed**, and the result tells her to ask out loud. Questions and negations ("do you remember…?", "I don't remember", 覚えてる？) and reminders ("remember to…") are not asks |
| `propose_memory {kind, content, key?}` (`propose_remember …`) | always **proposed**; the prompt only allows it when she asks out loud in the same reply |
| `save_memory {kind: task\|development, …}` (`remember task …` / `remember development …`) | **active**, at most two per reply |
| `complete_task {id}` (`done <id>`) | closes an active task (`[memory task #id]`) only when the owner's message says it's finished; other ids are refused |
| `correct_memory {id, content}` (`fix #<id> …`) | only after the owner corrects something, only a memory shown this turn, only when the new words fit (`fixFits`), one per correction |

The four tools are a frozen list in a fixed order with closed schemas, sent on every reply by every companion with `tool_choice` left at auto (forced tool use is a 400 on Sonnet 5.5). They are not `strict`: strict tools added about 0.7 s to first words on every Haiku reply, so the hub validates inputs itself. Tools render before the system prompt, so the cache marker on the system prompt (direct calls) or the gateway's own markers cover them; continuation requests in a tool round reuse the same prefix. Up to three tool rounds per reply. The prompt says to speak first and call the tool after, so the first sentence (and live speech) doesn't wait on the tool round.

Directive lines written as text still work during the move (same gates, same caps, shared with tool calls); the gate keeps them off screen and out of speech.

**Consistency check.** If a reply says it kept something ("I'll remember", "noted", "saved", 覚えた, 覚えておく) or offers to ("want me to remember that?", 覚えておこうか？) with no save or propose call and no directive line, the hub asks the model once more in the same reply (`[context] … you didn't call save_memory …`). The follow-up is silent: its tool calls are applied, its words are dropped, and the reply ends. Only one nudge per reply, and none when the owner's yes just accepted a proposal. If that pass still saves nothing, the `done` event carries `missed[]` and the chat shows "She didn't save that. Say “remember …” again, or add it in Memory." "I remember when…", "do you remember…?" and "remember to…" are not claims.

When the owner asks to remember, the turn's context also tells the speaker to call `save_memory` after her reply (fast replies otherwise said "noted" and saved nothing). A yes is never an ask: a line written after "sure" is a proposal, and a companion line can only replace a preference key when the owner asked in that message. A companion line never revives an archived or completed row. A bare `remember to …` / `remember you …` line is speech to the owner and stays visible. Leaked control tags (`<reasoning_effort>…`, `<thinking>…`) are dropped before display, speech, storage and history replay. So are emoji and ♡ ★ ☆ ♪ (a voice reads them out by name; ©, ™, arrows, ※ and 〜 stay) and labels of her own name at a line or sentence start ("Nef's note:", "Nef-style:", ネフ：; not "Ellie's rule: …", which says something); other companions' names are never touched. Lines that narrate the hub's instructions are dropped too: `[context]` lines, anything about "the mood line", the mood template, her mood narrated ("Mood: neutral… actually no", a bare mood id corrected to another with a number; lowercase speech like "happy? me? always." stays), hint brackets after a mood line, and sentences copied from the moment hints (read from turn-context.ts). An id said out loud ("that was task #9") becomes "it". A reply cut off by an error is stored with a "cut off" note, and "Noted." with only a suggestion behind it gets "waiting for your OK". Her own name mid-sentence ("Amy thinks…" from Amy) is not rewritten, only counted (`selfMentions` in the reply's usage meta). The filter lives in `apps/hub/reply-filter.ts`; the gate holds trailing spaces and a line that could still become her label until it's clear, so streamed and whole replies come out the same. A companion's sentence that opens like bookkeeping ("Task #5 is…", "The memory fact says…", "I'll use…") is held until it ends and dropped if it names an id, a tool or "the owner": with thinking off, the fast model sometimes narrated its tool call out loud (3 of 40 memory turns before the filter, 0 of 50 after). Two speakers in one turn writing the same line save it once.

A proposal waits for the owner: Accept or Reject in the Memory panel, or out loud. When the most recent reply made proposals and asked out loud (its last question is about remembering, keeping or saving), and the owner's next message is a short plain yes ("Yeah, sure.", "yes please Ellie", "no, keep it", うん, 覚えて; not "yeah right", "Yes?", はいはい), the hub accepts them before the turn runs, and that turn's recall includes them; a clear no ("No thanks.", いらない) archives them; anything else leaves them waiting. A proposed preference keeps its key on the side and takes it over only when accepted.

Recall per turn (`recallForTurn`): every active preference (cap 12), every open task (cap 8), FTS over active facts, developments and tasks (cap 5), then the two newest developments. Proposed, completed and archived rows are never recalled. Each line is labelled so the model knows what it is: `[memory preference]`, `[memory task #12]`, `[memory fact]`, `[memory development]`.

API: `GET /api/memories?kind=&status=` (default: all but archived), `POST /api/memories` (201 new, 200 when it landed on an existing row; the body adds `existing` and `replaced: {id, content} | null`), `PATCH /api/memories/:id`, `POST /api/memories/:id/accept|reject`, `DELETE /api/memories/:id`. A key held by another memory is a 409; `completed` is only for an open task; archiving lets go of the key. Turn events: `done.remembered[]` carries `{ id, content, kind, status }`, `done.completed[]` the tasks closed by `complete_task` or `done`, `done.missed[]` a claimed save that didn't happen, and a `memory` event right after `user` carries `{ accepted, rejected }` when a spoken yes/no answered a proposal.

---

## Thinking providers

Provider is a **slot**. v1 supports:

| Provider | When |
| --- | --- |
| **Ollama (local)** | Default for cast / handoff / personality testing on this Mac |
| **Anthropic** | When the owner enables cloud; every reply on Haiku 5.5 |

**Local guidance for this 24GB Air (re-measure; don’t trust blog M4 numbers blindly):**

| Tier | Starting point | Notes |
| --- | --- | --- |
| `fast` | One ~7–9B Q4 model (e.g. Qwen3.5 9B class) | All agents share this weights file; only prompts differ |
| `deep` | Same model with long-session, or a larger model only when the Air is otherwise idle | Do not keep 27B+ resident beside the browser and the stage |

One local brain loaded at a time. Five personalities ≠ five simultaneous model loads.

### Usage meter (required in v1)

Every turn logs: agent, provider, model, input tokens, output tokens, latency, speak seconds if any. A simple daily summary estimates Anthropic + ElevenLabs cost from published rates even when the turn was local (“would have cost”). This is how the owner learns day-to-day spend **before** committing to paid cloud.

---

## Voice

| Rule | Decision |
| --- | --- |
| Slot | Per-agent voice. Replies speak live while they stream (Voice on/off toggle). Sentences are grouped into clips (first ~40 chars, then ~160); each clip streams raw PCM from the speech server as Qwen renders it (`/v1/audio/stream`, ~0.4s pieces) through the hub (`/api/speech/:id/:n`) to a gapless Web Audio scheduler (`apps/web/src/streamPlayer.ts`; native talk on Mac and iPhone uses TalkCore's `ReplyPlayer`). When rendering falls behind real time and the audio runs dry, both wait a growing lead (0.3 s, doubling, at most 2 s; the page also sizes it from the measured render rate) so the rest plays in long runs rather than gapping at every piece, and fade the edges by 6 ms so restarts don't click. Measured 29 Nov 2026: first voice 1.5-2s after send, zero silence over 152s of speech. Play replays the same clips. |
| Locale | Thread `voice_locale` (`en` \| `jp`) plus the owner's own language: writing in Japanese gets a Japanese reply. A per-turn note next to the owner's message sets the language. The voice follows the reply text. |
| Local TTS | MLX speech server (`services/voice/`), the default: Qwen3-TTS clones each agent's English voice, Irodori-TTS speaks Japanese. No fallback voice; a missing model fails that reply's speech with a clear message. |
| Cloud TTS | ElevenLabs when `NEF_SPEECH=elevenlabs` (opt-in). |
| Mood | Decided from the owner's message, not from the reply's wording, at no added latency. Each reply opens with a hidden line `mood <id> <intensity>` (one of `neutral happy laughing tsundere flustered jealous angry heartbroken scared whisper`, 0–1; tsundere is Ellie's alone, mapped to flustered for the others in code). The stage rules teach it with the definitions and her temperament (cached); a per-turn line reminds her. The directive gate holds the line across chunks, never forwards it, and the hub sends the `mood` SSE event `{ agentId, mood, intensity }` the moment it's read, before any `delta`. At turn start a keyword read (`apps/hub/appraisal.ts`) sends a provisional `mood` event (`provisional: true`) so the face reacts at once; it is also the fallback when a reply has no usable mood line. Replies store `mood` / `mood_intensity`; her own past replies are replayed with their mood line. The old `emotion` field and sentence emotions follow the mood; `[emotion:…]` tags are stripped and drive nothing. Measured 1 Dec 2026: first words p50 0.9 s, against 2.2 s with a separate appraisal call. |
| Mood in the voice | One delivery per reply, pace and volume only, so she always sounds like herself (`deliveryFor` in `apps/hub/delivery.ts`): a whisper is about 15% slower and 6 dB softer. The Qwen Base clone (and Irodori) takes no speed and no style instruction (mlx-audio ignores `instruct` on Base models; per-sentence VoiceDesign instructions changed the speaker mid-reply), so the speech server time-stretches its audio, pitch kept (streaming WSOLA in `serve.py`). |
| Voice identity | Each agent's description is designed once into `tmp/voices/<id>-<hash>.wav`, picked from six candidates by closest median pitch to `design.pitchHz` (never below 165 Hz), then every reply is cloned from it with Qwen3-TTS Base 0.6B 4-bit (25% faster than 8-bit, same voice match). VoiceDesign loads only to design a new reference, then is released, to keep memory low on the 24 GB Air. |
| Qwen3-TTS | VoiceDesign 1.7B 6-bit via mlx-audio, measured 0.59 real-time factor on this Air. Descriptions and moods live in `agents.ts` (`design`). |

Profiles live in `apps/hub/agents.ts`. Weights stay under `tmp/` (gitignored).

---

## Face and motion (Live2D)

The stage is 2D only: each companion is a Live2D model. A 3D (VRM) stage shipped first and was removed on 3 Dec 2026 (decision log).

| Rule | Decision |
| --- | --- |
| Models | One licensed Live2D model per companion, bought or downloaded by the owner from its creator's listing (credits in `apps/web/src/live2d/README.md`). Never committed: `assets/live2d/` is gitignored. |
| Look | Each model is recoloured to her design (`character/appearance.md`) by `npm run live2d:rigs`: the moc3's own drawables decide what is hair, eyeliner, iris, skin, or dress, and only texture copies change. Switches a model offers (outfits, accessories) are set per companion; pieces with no switch can be hidden at runtime. Proportions and meshes are never edited. |
| Runtime | Live2D's Cubism Core for Web and the official Cubism Web Framework (5-r.4), fetched by `npm run live2d:fetch` into `assets/live2d/vendor/` with pinned checksums; loaded only when the stage first shows a companion. The hub serves `assets/live2d/` at `/live2d/`. |
| Driving | `apps/web/src/Live2DStage.tsx` runs the shared mood mixer (`moods.ts`), gaze controller, blink, and lip sync (`visemes.ts`). One stage value space (`apps/web/src/live2d/haruParams.ts`) is mapped per model by a rig profile (`apps/web/src/live2d/rigs.ts`): its parameter ids, held switches, mood parameters (blush, tears, anger marks), and face parts for framing. Personas (`personas.ts`) add per-companion character, such as Ellie's look-away and Yuri's calm. |
| Loading | One canvas and GL context for the stage's life; a handoff swaps only the model, keeping the outgoing one drawn until the next is ready, so only one model's textures are on the GPU. Textures decode at 4096 on desktops and 2048 on phones or low-memory devices. |
| Framing | Every model is framed by its face, so the cast stands at one head height. |
| Fallback | A companion with no built model shows as her initial in two rings, lit by her voice, with a note for the owner: "Her 2D model isn't built yet. Run `npm run live2d:rigs`." |
| Failure | A broken model or a lost GL context shows her initial with **Try again**; a chunk that fails to load shows a reload button. The rest of the page keeps working. |

### Asset policy (non-negotiable)

**Do not use meshes, textures, skeletons, or audio ripped or extracted from Genshin Impact, Honkai: Star Rail, Wuthering Waves, or any other commercial game.** Those assets are copyrighted. Putting them in this repo, serving them from the hub, or shipping them in a client is out of scope and not an allowed “test shortcut.”

Models come only from listings whose licence allows this private use; credits live in `apps/web/src/live2d/README.md`. Commit only licence notes and paths, never the model files.

---

## Agent registry

Canonical config (TypeScript module or `agents/registry.json` — pick one in the first implementation session and keep a single source):

```text
id, displayName, shortName,
characterPath,           # character/<id>.md
voice: { provider, voiceId, language },
readsTasks: boolean,     # Amy: thinking chosen per reply
capabilities: string[],  # routing tags
personality summary      # one line for Nef’s router context
```

Boot loads all character notes into memory; runtime swaps system prompt from `active_agent_id`.

---

## Hub API shape (additive)

Keep existing thread + SSE message routes. Extend:

- Thread includes `active_agent_id`
- Messages include `agent_id` for assistants
- `POST /api/threads/:id/handoff` `{ agentId, reason? }` for owner-driven swaps
- Health includes Ollama / Anthropic / speech / active agent
- `GET /api/usage/daily` for the meter
- Speak uses the **speaking message’s** agent voice (or active agent)

---

## UI composition (cast page)

Shipped 29 Nov 2026 as a theatre: a night stage lit in the on-stage agent's colour (fades on handoff), a visual-novel dialogue box showing the line being spoken, five cast tokens (speaker glows), and the script (conversation) beside it on wide screens or below it on phones. Chats, Memory and Logs live in a menu drawer. Each companion is her Live2D model; until it is built, she is a lettered sigil that reacts to mood and voice level.

Original v1 brief:

First useful cast viewport:

- Stage: active companion (2D model or presence mark)
- Transcript with speaker labels
- Composer bound to active agent
- Compact cast strip: who is available; tap/name to summon
- Status: thinking / speaking / handoff
- Say that, Sample (multi-agent sample scripts later)

No dashboard of five chatting panels in v1.

---

## v1 build order

Each step ends with something usable. Do not parallelize the whole list.

Owner preference (28 Nov 2026): **VRM stage and responsive cast UI first**, then registry/brain.

1. **Stage + cast strip** (web / Mac browser / iOS Safari one client): load/dispose one model, emotion + lip amp, mark fallback. ✓ (built as a VRM stage; Live2D only since 3 Dec 2026)
2. **Registry + character notes** for five agents. ✓
3. **Active agent on threads** + speaker on messages + owner handoff API. ✓
4. **Summon / hand_back** parsing in the model path, with a one-turn intro by the arriving agent. ✓
5. **Usage meter** + daily summary + Logs UI. ✓
6. **Ollama provider slot**; one shared local `fast` model for all agents.
7. **Per-agent voice ids** on Say that (cloud or mocked); audition workflow documented in registry comments.
8. **Memory step** from BUILD-REFERENCE (remember + FTS) so handoffs share durable facts.
9. Then resume BUILD-REFERENCE connectors (search, news, …) with cast-aware confirmations.

Cloud Anthropic / paid ElevenLabs stay **opt-in** after meter + local feel checks.

---

## Exit check for “v1 cast loop done”

- Owner can chat with Nef, hand off to Capella, talk to Capella directly, hand back.
- Transcript shows who spoke; stage matches active agent.
- Local Ollama path works without cloud keys.
- Daily usage summary shows tokens (and speak seconds when used).
- At least two **licensed** 2D models (or one model + mark fallback) survive load → handoff → dispose on Mac browser without crashing; iOS Safari checked once Tailscale page works.
- No commercial game assets in the tree.

---

## Open owner choices (do not block coding)

- Exact Ollama model tags after a short bake-off on this M3 Air
- When to enable ElevenLabs paid tier vs staying on the local voices
- Phone / Tailscale + `NEF_DEVICE_TOKEN` enforcement

---

## Decision log

| Date | Decision |
| --- | --- |
| 28 Nov 2026 | Five-agent cast; direct talk to active agent; star handoffs not free mesh debate |
| 28 Nov 2026 | Web client only for Mac + iOS; hub stays on this Mac |
| 28 Nov 2026 | Anthropic for chat; Kokoro local TTS default; ElevenLabs opt-in; usage meter required |
| 28 Nov 2026 | EN \| JP locale toggle; per-agent Kokoro speeds |
| 28 Nov 2026 | One VRM loaded at a time; four emotions + audio lips |
| 28 Nov 2026 | Commercial game rips (Genshin, Star Rail, Wuthering Waves, etc.) forbidden as test assets |
| 28 Nov 2026 | Retired Phonon / Zonos / VoiceStudio paths removed from the repo |
| 29 Nov 2026 | Persona notes hold character only; hub appends shared stage rules and cast roster |
| 29 Nov 2026 | Thinking off for casual chat on fast agents, low effort for work-shaped messages, full for deep agents |
| 29 Nov 2026 | Qwen3-TTS VoiceDesign is the default local voice, Kokoro the fallback |
| 10 Dec 2026 | Kokoro removed: English is Qwen3-TTS only, Japanese is Irodori-TTS v4.1 only, no fallback and no Light voice set |
| 2 Dec 2026 | 2D view: licensed Live2D model per companion, recoloured to her design, behind a cast-wide 3D / 2D switch; model files and Live2D runtime never committed |
| 3 Dec 2026 | 3D removed: the stage is Live2D only. The VRM stage, three.js, the VRoid tools, and the 3D / 2D switch are gone; assets moved to `assets/live2d/`, served at `/live2d/`; a companion without a built model shows her sigil and a note |
