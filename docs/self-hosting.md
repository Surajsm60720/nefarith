# Self-hosting Nefarith

> **Keeping this current** (for maintainers; leave this note out when copying the guide to the website). This page is the source of truth for setting Nefarith up on a new machine. Update it in the same commit when you change any of these:
>
> - an npm script in `package.json`, or how the hub, web app or voice server is started (`tools/dev/`, `tools/hub/build.mjs`, the Mac app's `Services.swift`);
> - an environment variable the hub or the voice server reads (`apps/hub/config.ts`, `settings.ts`, `chat-backend.ts`, `services/voice/*.py`), or its default;
> - a port, or what a server listens on;
> - the voice models, their sizes, the Python version or `requirements.lock`;
> - the Live2D steps (`tools/live2d/`), where data is kept, or how a phone pairs.
>
> Then check that the README's quick start still matches.

Nefarith runs on your own computer. Your chats, memories, notes and reminders stay in one file on that machine, the voices are generated there, and only the chat itself goes to the model provider you pick.

This guide takes you from a clean machine to the web app talking out loud.

## What you're setting up

| Part | What it does | Address |
| --- | --- | --- |
| Hub | The server: chats, memory, reminders, model calls, and the web app once it's built | `http://127.0.0.1:8787` |
| Web app | The stage and chat, in a browser | served by the hub, or `http://127.0.0.1:5173` while developing |
| Voice server | Speaks replies and turns your speech into text, on the same machine | `http://127.0.0.1:8792` |
| Mac app (optional) | Menu bar item, setup, Settings, global shortcuts; starts the hub and voice server for you | — |
| iPhone app (optional) | A remote for the hub: records, plays her voice and draws the stage | — |

All three servers listen on `127.0.0.1` only. Other devices can't reach them until you turn that on (see [Reaching the hub from other devices](#reaching-the-hub-from-other-devices)).

## Requirements

| | Mac | Linux |
| --- | --- | --- |
| Hub and web app | Yes | Yes |
| Voice server (voices and speech recognition) | Apple Silicon only | No |
| Mac app | macOS 26 or later, Xcode 26 to build it | No |

Without the voice server everything else works: you type, and replies show as text.

On Linux, these limits stay as they are for now:

- **No voice server.** `requirements.lock` pins `mlx-metal`, which only installs on Apple Silicon, so `pip install` fails.
- **Voices only on the hub's own machine.** The voice server listens on `127.0.0.1` only, so a Mac can't lend its voices to a hub running on a Linux server.
- **Network access may not open.** The hub listens on `127.0.0.1` and opens its network listener on `::` on the same port. Linux can refuse that pair, depending on its IPv6 settings. If `/api/devices/access` shows an `error` after you turn network access on, reach the hub through a reverse proxy or an SSH tunnel instead (see [Reaching the hub from other devices](#reaching-the-hub-from-other-devices)).

You need:

- **Node.js 24 or later.** The repository has an `.nvmrc` for nvm.
- **Git.**
- **An API key for a chat model**, or a local model server (see [Choosing the chat model](#choosing-the-chat-model)).
- **For voices:** an Apple Silicon Mac, **Python 3.11** (the voice packages are pinned and tested on 3.11; Homebrew: `brew install python@3.11`), and:

| | Disk | Memory |
| --- | --- | --- |
| Node packages | about 200 MB | |
| Voice Python environment | about 1.7 GB | |
| Voice models | about 6.9 GB (four models, below) | |
| Voice server while running | | about 3 GB with the English voice and speech recognition loaded |
| Hub while running | | about 70–160 MB |
| Live2D models, built | about 130 MB | |

16 GB of memory is recommended for the voices. Keep about 10 GB of disk free before you start.

## 1. Get the code

```bash
git clone https://github.com/Surajsm60720/nefarith.git
cd nefarith
```

Every command in this guide runs from this folder.

## 2. Install dependencies

Node packages:

```bash
nvm use        # with nvm, from .nvmrc
npm install
```

Without nvm, any Node 24 or later on your PATH works: the installer from nodejs.org, `brew install node` on a Mac, or your Linux distribution's package (check `node -v`).

The voice environment (Mac with Apple Silicon only). It lives in `tmp/kokoro/venv`, which git ignores. The folder name is left over from an earlier voice model.

```bash
python3.11 -m venv tmp/kokoro/venv
tmp/kokoro/venv/bin/pip install -U pip
tmp/kokoro/venv/bin/pip install -r services/voice/requirements.lock
```

`requirements.lock` pins every package version, so your voices sound the same as the ones they were tuned on.

## 3. Configure

```bash
cp .env.example .env
chmod 600 .env     # it holds your keys: readable only by you
```

Open `.env` and set the key for your chat model. Never commit `.env`; git already ignores it.

The hub reads the `.env` in the repository folder, wherever it's started from. A variable already set in the environment wins over the same one in `.env`. The voice server does **not** read `.env`: set its variables in the shell that starts it.

`.env.example` lists every hub variable below, with the optional ones commented out.

### Hub variables

Only the chat key is required. Everything else has a working default.

**Chat**

| Variable | Default | What it does |
| --- | --- | --- |
| `ANTHROPIC_API_KEY` | none | Key for Claude, the default chat model. |
| `NEF_MODEL_FAST` | `claude-haiku-5-5` | The Claude model every reply runs on. |
| `NEF_MODEL_GLOSS` | `claude-haiku-5-5` | The Claude model that writes the small English line under Japanese replies. |
| `NEF_ANTHROPIC_BASE_URL` | `ANTHROPIC_BASE_URL`, then `https://api.anthropic.com` | Send Claude calls through a gateway or proxy. |
| `NEF_GATEWAY_HISTORY_MARK` | on | Through a gateway, the hub marks the conversation so far for caching. `0` turns that off. |
| `NEF_CHAT_PROVIDER` | `anthropic` | Another chat backend: `openai`, `openrouter`, `gemini`, `ollama`, `lmstudio` or `custom`. |
| `NEF_CHAT_MODEL` | none | The model for that backend. Required for anything but `anthropic`. |
| `NEF_CHAT_BASE_URL` | the provider's own | Server address, for `ollama`, `lmstudio` and `custom` only. |
| `OPENAI_API_KEY` | none | Key for `openai`. |
| `OPENROUTER_API_KEY` | none | Key for `openrouter`. |
| `GEMINI_API_KEY` | none | Key for `gemini`. |
| `NEF_CUSTOM_LLM_KEY` | none | Key for `custom`. Optional. |
| `NEF_CUSTOM_LLM_BASE_URL` | none | The `custom` key is sent only to this address. Set it to the same address as `NEF_CHAT_BASE_URL`. |

**Voice**

| Variable | Default | What it does |
| --- | --- | --- |
| `NEF_SPEECH` | `qwen` | `qwen` uses the local voice server. |
| `NEF_KOKORO_URL` | `http://127.0.0.1:8792` | Where the hub finds the voice server. Without one (Linux, or voices skipped) the hub chats in text, and its health says "Voice server isn't running … so replies are text only": that's expected. |
| `NEF_KOKORO_HOME` | `tmp/kokoro` | Where the voice environment and models live. Set the same value for the voice server. |
| `NEF_VOICE_PYTHON` | `$NEF_KOKORO_HOME/venv/bin/python` | The Python the hub uses to report which voice models are installed. |
| `NEF_MOOD_DELIVERY` | `tuned` | `classic` brings back the first table of how mood changes pace, pitch and volume. |
| `NEF_VOICE_REVISION` | none | Any new value retires every saved voice clip, for example after a voice was remade. |

**Network and devices**

| Variable | Default | What it does |
| --- | --- | --- |
| `NEF_PORT` | `8787` | The hub's port. The development page (`npm run dev`) sends its API calls to it. The Mac app always runs its hub on 8787 and ignores this. |
| `NEF_PHONE_ACCESS` | what Settings chose | `lan`, `tailnet`, or `tailnet,lan`: opens a second listener for devices on your home network or a Tailscale network, and keeps it open. Set, it is the access exactly, whatever Settings or the data folder saved. `off` keeps it shut (test hubs, a copy of your data). Any other word (`on`, `1`) is warned about at start and read as unset. A hub on another port than 8787 with this unset stays on this machine only, so a throwaway hub on copied data never opens the network; set it to open one on purpose. |
| `NEF_ALLOWED_HOSTS` | none | Extra host names the hub accepts, comma-separated, such as a domain on your reverse proxy. Private addresses, `.local`, `.lan`, `.home.arpa`, `.ts.net` and bare machine names are always accepted. |
| `NEF_TRUST_LOOPBACK` | on | `0` makes even requests from this machine pair first. Use it when a tunnel or proxy on this machine forwards other people's requests to the hub. The hub then prints a pairing code at start. Set `NEF_LOCAL_TOKEN` too, so you can still list and remove devices (see [Removing a lost phone](#removing-a-lost-phone)). |
| `NEF_LOCAL_TOKEN` | none | A secret that requests from this machine must show, in an `x-nef-local-token` header or a `nef_local` cookie. Unset, the hub trusts anything on `127.0.0.1`, including other programs and other people's accounts on the same computer. See [Requests from this machine](#requests-from-this-machine). With `NEF_TRUST_LOOPBACK=0`, a request on `127.0.0.1` that shows it is still treated as this machine. |
| `NEF_DEV_ORIGIN` | none | Pages on this machine at another port that may use the API, comma-separated (`http://127.0.0.1:3000`). Any other is refused (a site is the same whatever the port). `npm run dev` proxies `/api` through its own page, so it doesn't need this. |

**Notifications on the iPhone**

The hub sends them through [ntfy](https://ntfy.sh) once they're turned on in the iPhone app (Settings › Notifications). Nothing here is needed to use ntfy.sh. How it works and what passes through it: [apps/NOTIFICATIONS.md](apps/NOTIFICATIONS.md).

| Variable | Default | What it does |
| --- | --- | --- |
| `NEF_NTFY_URL` | `https://ntfy.sh` | Your own ntfy server. Set `upstream-base-url: "https://ntfy.sh"` on it, or iPhones may get alerts hours late. |
| `NEF_NTFY_TOKEN` | none | An access token for that server, if it asks for one. It's sent with every message. |

**Data and switches**

| Variable | Default | What it does |
| --- | --- | --- |
| `NEF_DATA_DIR` | `data` | Where the database and saved speech live, relative to the repository. |
| `NEF_LIVE2D_DIR` | `assets/live2d` | Where the Live2D runtime and built models are. |
| `NEF_BRIDGES` | on | `0` keeps app and window control off, whatever any app sets. |
| `NEF_SYSTEM_CONTROLS` | on | `0` keeps volume, brightness and music control off. |
| `NEF_CONNECTORS` | on | `0` keeps every connector off. |
| `NEF_CONNECTOR_<ID>_<KEY>` | none | A connector's token or setting, such as `NEF_CONNECTOR_GRAFANA_TOKEN`. The browser's Settings (the gear at the top right) shows each name under Connections. Connectors you sign in to (Google, GitHub) are set up only in the Mac app. |
| `ELEVENLABS_API_KEY`, `ELEVENLABS_VOICE_ID`, `ELEVENLABS_MODEL_ID`, `ELEVENLABS_BASE_URL` | none | Cloud voices. Not offered in the apps at the moment; leave them empty. |

The Mac app sets `NEF_PARENT_PID`, `NEF_LAUNCHER`, `NEF_LOCAL_TOKEN` and `NEF_VOICE_TOKEN` itself, with fresh secrets each time it opens. Don't set them for a hub the app starts.

### Voice server variables

| Variable | Default | What it does |
| --- | --- | --- |
| `NEF_KOKORO_PORT` | `8792` | The voice server's port. If you change it, set `NEF_KOKORO_URL` for the hub to match. |
| `NEF_VOICE_TOKEN` | none | A secret every request but `/health` and `/v1/models` must carry in an `x-nef-voice-token` header. The server writes it to `data/voice-token` (readable only by you) once it holds its port, and a hub started without the variable sends that. Unset, any program on the machine can use the voices. |
| `NEF_KOKORO_HOME` | `tmp/kokoro` | Same as for the hub. |
| `NEF_STT` | `1` | `0` turns speech recognition off and frees the memory it uses. You can still type. |
| `NEF_MLX_CACHE_MB` | `256` | How much freed GPU memory MLX keeps for reuse. Unlimited, a Japanese reply left the server at 5 GB (10 GB at its peak); at 256 MB it stays at 2 GB (5 GB at its peak) and renders as fast. `0` frees everything at once; a value that isn't a number uses the default. |
| `NEF_VOICE_ALLOW_DOWNLOAD` | off | `1` lets the server download a missing model when it starts. Normally you download with `npm run voices:download`. |
| `NEF_QWEN_MODEL`, `NEF_QWEN_CLONE_MODEL`, `NEF_IRODORI_MODEL`, `NEF_STT_MODEL` | pinned | Use a different model. This drops the pinned version unless you also set the matching `…_REVISION`. |
| `NEF_KOKORO_SOCKET_TIMEOUT` | `30` | Seconds a client may stop reading or sending before it's dropped, which frees a reply it held. |
| `NEF_STEADY` | `1` | The pitch check on every English reply piece. `0` turns it off: English streams as it renders, with no retries. |
| `NEF_STEADY_DRIFT_WINDOW` | `20` | How many of each companion's recent replies the live drift count keeps (Settings › Voice › Voice check). |
| `NEF_STEADY_SHORT_S`, `NEF_STEADY_FIRST_PIECE_CHARS`, `NEF_STEADY_FIRST_PIECE_CHARS_JA`, `NEF_STEADY_FIRST_BUDGET_S`, `NEF_STEADY_FIRST_BUDGET_S_JA`, `NEF_STEADY_FIRST_SPLIT_CHARS`, `NEF_STEADY_PAUSE_S`, `NEF_STEADY_PAUSE_BUDGET_S`, `NEF_STEADY_MEND`, and the `NEF_STEADY_*_ST` and `NEF_STEADY_BACKOFF_S` bands | tuned | Tuning for the pitch check: how long a first piece is, how long she may take to start, how long she may pause mid-reply for a retry, whether an off take is moved back to her pitch, and how far a piece may drift. Leave them unless you're tuning voices; `docs/apps/ARCHITECTURE.md` lists each. |
| `NEF_IRODORI_BAND_HZ` | `12` | How far (Hz) a Japanese piece may stray from her voice's pitch before it's rendered again. |

### Tool variables

| Variable | Default | What it does |
| --- | --- | --- |
| `NEF_HUB_URL` | `http://127.0.0.1:8787` | The hub `npm run voices` asks for the companions' voice designs. |
| `LIVE2D_STOCK` | off | `1` makes `npm run live2d:rigs` keep each model's own colours, for comparison. |

### Choosing the chat model

Claude is the default: set `ANTHROPIC_API_KEY` and you're done.

To use another backend, set it in `.env`:

```bash
# A hosted provider
NEF_CHAT_PROVIDER=openrouter
NEF_CHAT_MODEL=your-model-id
OPENROUTER_API_KEY=your-key-here

# Or a local model with Ollama
NEF_CHAT_PROVIDER=ollama
NEF_CHAT_MODEL=your-model-name
NEF_CHAT_BASE_URL=http://127.0.0.1:11434
```

With Ollama, start it with a context of at least 16384 tokens (`OLLAMA_CONTEXT_LENGTH=16384 ollama serve`). Ollama cuts longer prompts silently, and the hub warns about this in its health check.

A choice made in the Mac app's Settings wins over `.env`. If your `.env` change doesn't take, clear the saved choice:

```bash
curl -X PATCH http://127.0.0.1:8787/api/settings -H 'x-nef-client: macos' \
  -H 'content-type: application/json' -d '{"chat": null}'
```

`x-nef-client: macos` makes it count as the Mac app's own change; without it, a change that moves chats to another provider waits for a confirm (see [What other pages and devices can't do](#what-other-pages-and-devices-cant-do)). Add `-H "x-nef-local-token: $NEF_LOCAL_TOKEN"` if you set one.

Keys only ever come from the environment (or the Mac app's Keychain). They're never saved in the database.

## 4. Install the voice models

Mac with Apple Silicon only. Downloads go to `tmp/kokoro/hf-home/hub`.

```bash
npm run voices:download    # about 6.9 GB; resumes and repairs if interrupted
npm run voices             # what's installed, what's missing, free disk
npm run voices:verify      # checks every file; add -- --load to load each model once
```

| Model | Size | Used for |
| --- | --- | --- |
| Qwen3-TTS VoiceDesign | 2.7 GB | Makes each companion's English voice from a description of her, once |
| Qwen3-TTS (clone) | 1.7 GB | Speaks every English reply in her voice |
| Irodori-TTS | 1.5 GB | Speaks every Japanese reply |
| Qwen3-ASR | 1.0 GB | Turns what you say into text |

To fetch one model: `npm run voices:download -- --model KEY`, where `KEY` is `qwen-design`, `qwen-clone`, `irodori` or `qwen-asr`.

The voice server keeps **one speech model in memory at a time**. Switching between English and Japanese replies unloads one model and loads the other, so the first Japanese reply after English ones (or the reverse) takes a moment longer. Speech recognition is separate and stays loaded.

The first time each companion speaks English, the server designs her voice and saves it in `tmp/voices/`. These five small files are what make her sound like herself. Back them up: if one is lost, a new voice is designed and she'll sound different.

## 5. Add the Live2D models (optional)

The companions appear on stage as 2D Live2D models. The models are sold by their creators and licensed per person, so they're not in the repository and must never be committed. Without them, each companion shows as her initial; chat and voice work the same.

The list of which model each companion uses and where to get it is in the [README](../README.md#companions-on-stage-live2d). Buy or download your own copies, then:

1. Put each model in `assets/live2d/models/`, as its zip or as the unpacked folder (`strawberry-angel`, `alexia`, `cincau-cincai`, `icegirl`, `tubasa-014`).
2. Run:

   ```bash
   npm run live2d:import   # unpacks zips safely and checks each model
   npm run live2d:fetch    # downloads the Live2D Cubism runtime for the web
   npm run live2d:rigs     # builds each companion's recoloured model
   ```

`live2d:rigs` uses Pillow, numpy and scipy from the voice environment (`tmp/kokoro/venv`), or `python3` if that doesn't exist. On Linux, make a small venv at that path with just those three: `python3 -m venv tmp/kokoro/venv && tmp/kokoro/venv/bin/pip install pillow numpy scipy`.

The models are tuned for the listed ones. Another model placed in a companion's folder may load, but her movements and colours won't fit it.

Everything under `assets/live2d/` is ignored by git.

## 6. Run it

### With the Mac app

Build it once:

```bash
apps/macos/scripts/build-app.sh
open apps/macos/build/Nefarith.app
```

Its setup checks Node, installs packages, builds the web app, creates the voice environment and downloads the voices if you haven't already, and asks for your chat key, which it keeps in the Keychain. From then on it starts the voice server and the hub when it opens and stops them when it quits. If either stops on its own, the app starts it again after a short wait (1 s, then 3, 10, 30 and 60 s); after five stops in ten minutes it leaves it stopped and says so in Settings › Hub & Voices until you restart it. Logs are in `~/Library/Logs/Nefarith/`; if you move or delete that folder, the app starts new logs there. Settings › Voice › Voice check shows whether each companion keeps her own pitch: Check Voices has each say four lines (unheard) and reports Steady or Drifting, replies she has spoken are counted as they go, and Recalibrate measures a drifting voice again. On the stage, she says when her voice drops out and when it's back.

If a hub or voice server is already running in a terminal (`npm run dev`), the app uses it instead of starting its own.

Each time it opens, the app makes two new secrets and starts the hub and the voice server with them (`NEF_LOCAL_TOKEN`, `NEF_VOICE_TOKEN`). Other accounts on the Mac, web pages in your browsers and sandboxed apps then get `401` from both. Programs you run yourself outside a sandbox can still read the copies the hub and voice server keep in `data/local-token` and `data/voice-token` (readable only by you, like the database itself), so the secrets don't guard against those; they are there for the repository's check scripts (`tools/checks/`) and for a hub you start in a terminal.

The two ways of running things side by side:

- **`npm run dev` first, then the app.** The app uses that hub (it has no secret, so it takes the app's requests) and starts its own voice server if none is running; the terminal hub reads the voice server's secret from `data/voice-token`, so speech and listening work.
- **The app first.** Its hub holds port 8787, so a hub you start in a terminal stops with "address in use" and leaves the app's secret alone. Quit the app to run your own.

When the app opens and finds a hub from an earlier launch still running, it waits for that one to stop rather than use it. A second copy of the app, or a hub on 8787 started with a secret of its own, isn't used: the app says so and asks you to stop it.

### Without the Mac app

Build the web app once, then start the two servers in two terminals:

```bash
npm run build                                          # builds the web app into dist/web
tmp/kokoro/venv/bin/python services/voice/serve.py     # terminal 1: voices (Mac only)
npm start                                              # terminal 2: the hub
```

Open **http://127.0.0.1:8787**.

`npm start` bundles the hub into `dist/hub/index.mjs` (well under a second) and runs it on plain Node. Its start message shows the page's address, or "No page built yet: run npm run build" when there's only the API.

On Linux, skip the voice server.

### For development

```bash
npm run dev
```

This runs the hub from source with live reload, plus the web app with hot reload at **http://127.0.0.1:5173**. `npm run dev:server` runs only the hub, `npm run dev:web` only the page. The voice server doesn't reload: restart it yourself after changing it.

### Keeping it running on a server

To keep the hub up without a terminal, run `npm start` (or `node dist/hub/index.mjs` after `npm run build:hub`) under your system's service manager, such as systemd on Linux or launchd on a Mac. The hub finds the repository's `.env` on its own, so the working directory doesn't matter. Restart the service after updating.

### Check it works

```bash
curl -s http://127.0.0.1:8787/api/health
curl -s http://127.0.0.1:8792/health     # voice server
```

The hub's health shows whether the chat model and the voice server answer. The voice server's shows which models are ready.

With `NEF_LOCAL_TOKEN` set (always, under the Mac app), the hub's health tells a caller without it only the hub's id. Add the header to see the rest:

```bash
curl -s -H "x-nef-local-token: $(cat data/local-token)" http://127.0.0.1:8787/api/health
```

### Requests from this machine

Unless `NEF_LOCAL_TOKEN` is set, the hub treats every request that reaches `127.0.0.1` directly as you: no pairing, full access to chats and memories. That keeps `npm run dev` and the page at `:5173` simple, but it also trusts every other program on the machine, and every other person with an account on it.

To close that on a hub you run without the Mac app, pick a long random secret and start the hub with it:

```bash
NEF_LOCAL_TOKEN="$(openssl rand -base64 32)" npm start
```

Your own scripts then send it as `x-nef-local-token`. A browser on the hub's machine without it is treated like any other device: pair it with a code. Leave it unset only on a machine nobody else uses.

The hub also keeps its files to your account: the `data` folder is readable only by you, the database files are `0600`, and it warns at start when `.env` can be read by others (`chmod 600 .env` fixes that).

## Pairing an iPhone and other devices

Any device other than the hub's own machine pairs once and gets its own token. Nothing is reachable from other devices until you turn on network access.

### Reaching the hub from other devices

Pick what fits your network:

- **Home network.** In the Mac app: Settings › iPhone, "Let your iPhone connect". Without the Mac app, set `NEF_PHONE_ACCESS=lan` in `.env`. The hub then also listens on your network addresses, on the same port, and accepts only private addresses (`192.168.x.x`, `10.x.x.x`, `172.16–31.x.x`). Traffic on a home network isn't encrypted.
- **Tailscale or another private network.** `NEF_PHONE_ACCESS=tailnet` accepts devices on your Tailscale network (100.64.0.0/10). Use `tailnet,lan` for both.
- **A reverse proxy or tunnel.** Put your own proxy in front of `127.0.0.1:8787`. Requests that come through it with forwarding headers (`X-Forwarded-For`) must pair like any other device. If it reaches the hub under a public domain, add the name to `NEF_ALLOWED_HOSTS`. If your tunnel can't add forwarding headers, set `NEF_TRUST_LOOPBACK=0` so nothing is trusted just for arriving on this machine.
- **An SSH tunnel for yourself.** `ssh -L 8787:127.0.0.1:8787 your-server` from your laptop, then open `http://127.0.0.1:8787` there. The hub treats you as its own machine.

A browser on another device can open the page but can't use the microphone over plain `http://`: browsers only allow it on `https://` pages or on `127.0.0.1`. Typing works either way. To talk from another device's browser, serve the hub over HTTPS through your proxy, or use the iPhone app.

### Getting a pairing code

- **Mac app:** Settings › iPhone shows a QR code, a 6-digit code and a link.
- **A browser on the hub's machine:** Settings (the gear at the top right) shows the same.
- **A server without a screen:** run this on the server:

  ```bash
  curl -s -X POST http://127.0.0.1:8787/api/devices/pairing
  ```

  It answers with the 6-digit `code`, the `link` and the addresses a phone can use. A code lasts 10 minutes; asking again returns the same code while it has over 2 minutes left. With `NEF_TRUST_LOOPBACK=0`, the hub prints a code when it starts, and again when you run `kill -USR2 <hub pid>`.

### Pairing

- **iPhone:** open the iPhone app and scan the QR code, or open the `nefarith://pair` link on the phone. The iPhone app is built from source with Xcode; see [apps/ios/README.md](../apps/ios/README.md). It's set up for the project's own Apple developer team, so you'll pick your own team in Xcode when signing.
- **Another browser:** open the hub's address. You'll be sent to a pairing page; enter the 6-digit code.

Remove a device from Settings › iPhone on the Mac or in a browser on the hub's machine.

### Removing a lost phone

On the hub's machine, list the devices and remove one by its `id`:

```bash
curl -s http://127.0.0.1:8787/api/devices
curl -X DELETE http://127.0.0.1:8787/api/devices/<id>
```

Its token stops working at once, what it left waiting is dropped, and what it added is switched off. With `NEF_TRUST_LOOPBACK=0` these answer only to a request that shows `NEF_LOCAL_TOKEN`, so set one in `.env` (`openssl rand -base64 32`) and add `-H "x-nef-local-token: $NEF_LOCAL_TOKEN"` to both commands. Without it, nothing on the machine counts as you, and stopping the hub, then removing the `devices` rows from `data/nefarith.sqlite` is the only way left.

### What other pages and devices can't do

- A web page on another site can't use the hub, even one open in a browser on the same machine: changes from other pages are refused, and so is anything a browser says another site started. No page can show the hub inside a frame.
- A paired phone (or a paired browser) can't send your chats, her replies or what connectors read to a place of its choosing without you seeing it on the Mac. These wait, with nothing applied, until you confirm them there:
  - another chat provider, a cloud one too, or a chat server at a new address (Settings › Chat Model);
  - speech through ElevenLabs (Settings › Voice);
  - turning connectors on (Settings › Connections) or "Let her control apps and windows" (Settings › Permissions);
  - switching a connector or an MCP server on, letting it make changes, or changing its settings (on that connector's page in Settings › Connections). Connectors and MCP servers a phone adds start off, so they stay inactive until you confirm switching them on.

  Turning anything off from a phone goes through at once. A page in a browser on the Mac itself asks the same way for these settings. Without the Mac app, confirm on the hub's machine: `curl -s http://127.0.0.1:8787/api/settings` shows what waits (`chatPending`, `speechPending`, `bridgesPending`, `connectorsPending`, each with its `at`), and

  ```bash
  curl -X POST http://127.0.0.1:8787/api/settings/pending -H 'x-nef-client: macos' \
    -H "x-nef-local-token: $NEF_LOCAL_TOKEN" \
    -H 'content-type: application/json' -d '{"setting": "connectors", "confirm": true, "at": "<its at>"}'
  ```

  confirms one (`"confirm": false` drops it). Leave out the `x-nef-local-token` line if you didn't set `NEF_LOCAL_TOKEN`. Resetting chat or speech to the hub's own (`null`) is held the same way when it would move chats to another provider or replies to ElevenLabs.
- A phone removes only the connectors and MCP servers it added itself. Those added in the Mac app, and Files' folders, are removed on the Mac; a phone can still turn them off. When you remove a phone, what it left waiting is dropped and the MCP servers and connector files it added are switched off; a request it sent just before is refused, not applied afterwards. What a phone can still do: read connectors that are on, use her normally, and add a connector or an MCP server at an internet address, which stays off.
- Nothing can run up your model bill quickly. The hub answers at most 3 chats at once, starts at most 20 replies a minute and 600 an hour, and makes at most 60 Japanese-to-English glosses a minute. Past that it answers `429` with a `retry-after` header. Fired reminders are put in her words at most 20 times an hour; the rest use a plain line.
- A very long chat doesn't grow more expensive forever: each reply sends at most about 60,000 tokens of it, leaving out the oldest messages. Memories keep what matters across.

## Your data

Everything you'd miss lives in a few places in the repository folder:

| Path | What's in it |
| --- | --- |
| `data/nefarith.sqlite` (with `-wal` and `-shm` files beside it) | Chats, memories, notes added in the app, reminders, settings, paired devices, logs |
| `data/speech-cache/` | Saved voice clips (rebuilt on its own; no need to back up) |
| `data/local-token`, `data/voice-token` | The secrets of the hub and voice server the Mac app started (new each launch; no need to back up) |
| `data/file-backups/`, `data/mcp/` | Copies of files a companion changed, so they can be undone; the working folder for MCP servers |
| `tmp/voices/` | Each companion's designed voice |
| `notes/` | Markdown notes you dropped in for the companions to search |
| `.env` | Your keys and settings |
| `assets/live2d/models/` | The Live2D models you bought |

To move to another machine, set it up with this guide, stop the hub on both, and copy these over.

### Backups

The database is written while the hub runs, so either stop the hub and copy the `data/` folder, or take a consistent copy while it runs (needs the `sqlite3` command, built into macOS):

```bash
sqlite3 data/nefarith.sqlite ".backup 'nefarith-backup.sqlite'"
```

Copying only `nefarith.sqlite` while the hub runs can miss recent changes that are still in the `-wal` file.

Keep `.env` backups somewhere private: it holds your keys.

## Saved speech

When you touch a companion on stage, she answers with a short line. Those lines are rendered ahead of time, while the hub is idle, and kept in `data/speech-cache/` so they play at once, even after a restart. Replies are kept in memory only.

The folder is capped at **512 MB** by default (any whole number from 32 to 8192 MB). When it's full, the clips played least recently go first.

- **Mac app:** Settings › Voice › Saved speech shows how much is used, changes the limit, and clears it.
- **Without the Mac app:**

  ```bash
  curl -X PATCH http://127.0.0.1:8787/api/settings \
    -H 'content-type: application/json' -d '{"voiceCacheMB": 1024}'
  curl -s http://127.0.0.1:8787/api/speech-cache/stats
  ```

Lowering the limit removes the oldest clips at once. To start the saved lines over after a voice change, set `NEF_VOICE_REVISION` to any new value and restart the hub.

## Updating

```bash
git pull
npm install
tmp/kokoro/venv/bin/pip install -r services/voice/requirements.lock   # when it changed
npm run voices                                                         # when a model changed, then voices:download
npm run build
```

Then restart the voice server and the hub.

**Since 16 Dec 2026:** a hub on a port other than 8787 opens no network listener unless `NEF_PHONE_ACCESS` is set, whatever Settings › iPhone says. If your phone stopped connecting after updating, set `NEF_PHONE_ACCESS=lan` (or `tailnet`) in `.env`.

With the Mac app, quit and reopen it: it rebuilds the hub each time it starts, and the web app when its files are newer than the last build. Rebuild the Mac app itself with `apps/macos/scripts/build-app.sh` when its code changed.

If you changed a Live2D model, run `npm run live2d:rigs` and reload the page.

## Troubleshooting

**"ANTHROPIC_API_KEY is not set"** when the hub starts. `.env` is missing from the repository folder, or the key in it is empty.

**The page doesn't open at 8787, or `/` answers with an error.** The web app isn't built; the hub's start message says "No page built yet". Run `npm run build`, then reload.

**Port 8787 is already in use.** Another hub is running, perhaps one the Mac app started, or one from `npm run dev`. Stop it, or run this one with `NEF_PORT` (in `.env`, or `NEF_PORT=8788 npm start`).

**She doesn't speak.** Check `curl -s http://127.0.0.1:8792/health`. If nothing answers, start the voice server. If a model shows as missing, run `npm run voices`, then `npm run voices:download`. Without the right model, the server answers 503 and the reply still shows as text.

**The first Japanese reply is slow.** The server is swapping from the English model to the Japanese one. Later replies in the same language are quicker.

**A companion's voice changed.** Her file in `tmp/voices/` is gone, so a new voice was designed. Restore it from a backup and set `NEF_VOICE_REVISION` to a new value so old clips aren't replayed.

**Models download to the wrong place.** If `HF_HOME` or `HF_HUB_CACHE` is set in your shell, the voice tools use it instead of `tmp/kokoro/hf-home`. Unset it, or keep it consistent for the downloads and the voice server.

**`pip install` fails on Linux or an Intel Mac.** The voice packages need Apple Silicon. Run Nefarith without voices there.

**"Her 2D model isn't built yet."** Run `npm run live2d:fetch` and `npm run live2d:rigs`, then reload. `live2d:rigs` says which model it couldn't find.

**`live2d:fetch` refuses the runtime.** Live2D released a new version and its checksum changed. Read their release notes, then run `npm run live2d:fetch -- --accept-core-update`.

**A blank stage.** WebGL is off or the graphics context was lost. Use Try again, or look for `[live2d]` lines in the browser console.

**The chat model I set in `.env` isn't used.** A choice saved from the Mac app wins. Clear it (see [Choosing the chat model](#choosing-the-chat-model)).

**A phone can't connect.** Check that network access is on (`curl -s http://127.0.0.1:8787/api/devices/access` on the hub's machine shows `"listening": "network"`), that the phone is on the same network or tailnet, and that no firewall blocks port 8787. If the status shows an `error`, something else holds the port on the network addresses.

**`401` from `curl` on the hub's own machine.** The hub was started with `NEF_LOCAL_TOKEN` (the Mac app always does this). Send it: `-H "x-nef-local-token: $(cat data/local-token)"`. The voice server's secret is in `data/voice-token`, sent as `x-nef-voice-token`.

**"Blocked a change from another page."** The hub refuses changes from other web pages open on the same machine. Use the hub's own page, or `curl` without an `Origin` header.

**Ollama replies forget the start of the chat.** Its context is too small: restart it with `OLLAMA_CONTEXT_LENGTH=16384`.

## Uninstalling

1. Quit the Mac app, or stop the hub and voice server (Ctrl-C, or your service manager).
2. Back up anything you want to keep (see [Your data](#your-data)).
3. Delete the repository folder. That removes the database, voice models, voice environment and Live2D files.
4. If you used the Mac app, also remove:
   - the app, if you copied it elsewhere (it's built into `apps/macos/build/`);
   - its logs: `~/Library/Logs/Nefarith/`;
   - its preferences: `defaults delete com.nefarith.mac`;
   - its saved keys: in Keychain Access, search for `com.nefarith` and delete the entries;
   - its permissions, in System Settings › Privacy & Security (Microphone, Accessibility, Speech Recognition and any others you granted).
5. On the iPhone, delete the app.
