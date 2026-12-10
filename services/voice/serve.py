"""Keep Kokoro (and, when available, Qwen3-TTS VoiceDesign) loaded and serve
OpenAI-shaped speech for the Nefarith hub.

Requests may carry `segments`: [{text, speed, instruct}]. Each segment is one
mood run of a reply. Kokoro uses `speed`; Qwen uses `instruct`, a plain-language
voice description plus mood. Segments are joined with a short pause.

Requests may also carry `delivery`: {tempo, gain, pitch}, the reply's mood as
pace, volume and a small pitch shift in semitones (dsp.py). Every engine takes
the gain and pitch. Kokoro already speaks at the mood's pace (its segment
speeds); the Qwen clone can't take a speed or a style instruction, so its
audio is time-stretched to the tempo, pitch kept.
"""

from __future__ import annotations

import io
import json
import os
import sys
import threading
import time
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import numpy as np

# Versioned code lives here; HF cache + wav clips live under tmp/kokoro.
CODE_ROOT = Path(__file__).resolve().parent
# `python -I` leaves the script's folder off the path; the DSP lives beside it.
if str(CODE_ROOT) not in sys.path:
    sys.path.insert(0, str(CODE_ROOT))
from dsp import EdgeTrim, Shaper, clamp_delivery, median_f0  # noqa: E402
from render_guard import (  # noqa: E402
    TOKENS_PER_S,
    RenderCut,
    RenderGuard,
    client_gone,
    clone_pieces,
    locked as locked_by,
    max_tokens_for,
    piece_max_tokens,
)
from asr_lang import LanguageGate, clean_names, looks_like_echo  # noqa: E402
# One list of models, revisions and cache paths for the server, the CLI, the app and the hub.
from models import configure_cache, model as voice_model, reference_name  # noqa: E402


def watch_parent() -> None:
    """When the Mac app starts this server it passes its pid; exit if that app goes away,
    so a crash never leaves an orphan holding the port and the models in memory."""
    raw = os.environ.get("NEF_PARENT_PID", "").strip()
    if not raw.isdigit():
        return
    parent = int(raw)

    def loop() -> None:
        while True:
            time.sleep(2)
            try:
                os.kill(parent, 0)
            except ProcessLookupError:
                os._exit(0)
            except PermissionError:
                pass

    threading.Thread(target=loop, name="parent-watch", daemon=True).start()
ROOT = configure_cache()
# Models come only from an explicit download (Settings › Voice, or npm run voices:download),
# never silently on start: a missing model is reported as missing instead.
if os.environ.get("NEF_VOICE_ALLOW_DOWNLOAD") != "1":
    os.environ.setdefault("HF_HUB_OFFLINE", "1")


def load_error(exc: BaseException) -> str:
    """'missing' when the model just isn't downloaded, else the failure."""
    text = f"{type(exc).__name__}: {exc}"
    if "LocalEntryNotFound" in text or "offline" in text.lower() or "cannot find the requested files" in text:
        return "missing"
    return f"failed: {exc}"


from mlx_audio.tts.utils import load_model  # noqa: E402
from mlx_audio.utils import get_model_path  # noqa: E402

HOST = "127.0.0.1"
PORT = int(os.environ.get("NEF_KOKORO_PORT", "8792"))
MODEL_ID = voice_model("kokoro").repo
# Pinned revisions (models.py) keep a reinstall sounding the same.
MODEL_REV = voice_model("kokoro").revision
LIMIT = 4096
DEFAULT_VOICE = "af_heart"
DEFAULT_LANG = "a"
DEFAULT_SPEED = 1.0

# Cast map used by the listen page and e2e script.
CAST = [
    {
        "id": "nef",
        "name": "Nefarith",
        "voice": "af_heart",
        "lang": "a",
        "speed": 0.94,
        "line": "I'm here. Tell me what you need, and I'll keep us on track.",
        "jp_voice": "jf_alpha",
        "jp_line": "大丈夫。何が必要か教えて。私がまとめるから。",
    },
    {
        "id": "yuri",
        "name": "Yuri",
        "voice": "bf_emma",
        "lang": "b",
        "speed": 0.86,
        "line": "Let me look this over carefully before anyone rushes ahead.",
        "jp_voice": "jf_tebukuro",
        "jp_line": "急がなくていい。私が先にきちんと確認するわ。",
    },
    {
        "id": "capella",
        "name": "Capella",
        "voice": "af_sky",
        "lang": "a",
        "speed": 1.14,
        "line": "Fine. Give me the checklist and I'll finish it.",
        "jp_voice": "jf_nezumi",
        "jp_line": "べ、別にあんたのためじゃないけど。チェックリスト出して。",
    },
    {
        "id": "amethyst",
        "name": "Amethyst",
        "voice": "af_river",
        "lang": "a",
        "speed": 0.84,
        "line": "I can take the hard part. I won't let this slip.",
        "jp_voice": "jf_gongitsune",
        "jp_line": "難しいところ、私がやる。落とさないから。",
    },
    {
        "id": "sonora",
        "name": "Sonora",
        "voice": "af_aoede",
        "lang": "a",
        "speed": 1.18,
        "line": "Quick pass coming up — want me to draft something now?",
        "jp_voice": "jf_alpha",
        "jp_line": "さっと下書きするね！今やる？",
    },
]

# Kokoro and Qwen3-TTS both speak at 24 kHz.
SAMPLE_RATE = 24000
# One lock for every model: MLX shares the GPU, and one model step at a time
# keeps memory flat on a 24 GB Air. It is held per rendered chunk, never while
# writing to a client, so a transcription can slip in between chunks of a
# long reply.
lock = threading.Lock()
# Held for a whole reply so two replies never interleave on the GPU. Take it
# before `lock`, never after.
tts_lock = threading.Lock()
# A client that stops reading (or sending) for this long is dropped, which
# releases any reply it was holding.
SOCKET_TIMEOUT_S = float(os.environ.get("NEF_KOKORO_SOCKET_TIMEOUT", "30"))


def locked(gen):
    """Step a model generator one chunk at a time under the model lock
    (released before the chunk is shaped or sent; see render_guard.locked)."""
    return locked_by(gen, lock)


QWEN_ID = voice_model("qwen-design").repo
QWEN_REV = voice_model("qwen-design").revision
# Replies are cloned from one designed reference per character, so a voice
# never changes mid-reply or between replies.
# 4-bit: about 25% faster per second of audio than 8-bit, same voice match (measured 29 Nov 2026).
QWEN_CLONE_ID = voice_model("qwen-clone").repo
QWEN_CLONE_REV = voice_model("qwen-clone").revision
VOICES_DIR = ROOT.parent / "voices"
REF_TEXT = (
    "Okay, I'm here and I'm listening. Tell me what happened today, "
    "and we'll work out the next step together."
)
# Median pitch below this reads as a male voice; the cast is all women.
MIN_REF_F0_HZ = float(os.environ.get("NEF_QWEN_MIN_F0", "165"))
REF_SEEDS = [7, 11, 23, 42, 99, 123]
QWEN_TEMPERATURE = float(os.environ.get("NEF_QWEN_TEMPERATURE", "0.5"))
# A fixed seed per render keeps a designed voice from drifting between lines.
QWEN_SEED = int(os.environ.get("NEF_QWEN_SEED", "7"))
SEGMENT_GAP_S = 0.18
# Japanese replies for the companions whose Japanese voice is Irodori (picked by ear,
# 10 Dec 2026). It speaks at 48 kHz; its audio is resampled to SAMPLE_RATE.
IRODORI_ID = voice_model("irodori").repo
IRODORI_REV = voice_model("irodori").revision
IRODORI_RATE = 48000
IRODORI_SEED = 7
IRODORI_REF_TEXT = "うん、ちゃんと聞いてるよ。今日あったこと、ゆっくり話して。次にどうするか、一緒に考えよう。"
TTS_REPOS = {
    "kokoro": (MODEL_ID, MODEL_REV),
    "qwen": (QWEN_CLONE_ID, QWEN_CLONE_REV),
    "design": (QWEN_ID, QWEN_REV),
    "irodori": (IRODORI_ID, IRODORI_REV),
}


class TtsSlot:
    """At most one speech model in memory. Asking for another frees the one
    held before loading it, so Kokoro, the Qwen clone, VoiceDesign and Irodori
    never sit in memory together (speech recognition is separate and stays loaded).

    Callers hold tts_lock (a reply, a design, startup), so a swap never lands
    in the middle of someone else's reply."""

    def __init__(self) -> None:
        self.key: str | None = None
        self.model = None

    def get(self, key: str):
        if self.key == key and self.model is not None:
            return self.model
        repo, rev = TTS_REPOS[key]
        get_model_path(repo, revision=rev)  # a missing model fails here, before anything is freed
        self.release()
        started = time.perf_counter()
        with lock:
            self.model = load_model(repo, revision=rev)
        self.key = key
        rate = int(getattr(self.model, "sample_rate", SAMPLE_RATE) or SAMPLE_RATE)
        if rate != (IRODORI_RATE if key == "irodori" else SAMPLE_RATE):
            print(f"warning: {repo} speaks at {rate} Hz, not {SAMPLE_RATE}", flush=True)
        print(f"Speech model: {key} ({repo}) loaded in {time.perf_counter() - started:.1f}s", flush=True)
        return self.model

    def release(self) -> None:
        if self.model is None:
            return
        import gc

        import mlx.core as mx

        held, self.model, self.key = self.key, None, None
        gc.collect()
        with lock:
            mx.clear_cache()
        print(f"Speech model: released {held}", flush=True)


tts = TtsSlot()
qwen_status = "off" if os.environ.get("NEF_QWEN", "1") == "0" else "loading"


def downloaded(repo: str, rev: str | None) -> str:
    """'ready' when a model's files are on disk (without loading it), else why not."""
    try:
        get_model_path(repo, revision=rev)
        return "ready"
    except Exception as exc:  # noqa: BLE001
        return load_error(exc)


kokoro_status = downloaded(MODEL_ID, MODEL_REV)
irodori_status = downloaded(IRODORI_ID, IRODORI_REV)
if kokoro_status != "ready":
    print(f"Kokoro not available: {kokoro_status}", flush=True)


def load_qwen() -> None:
    """Load the clone model that speaks every reply, in place of whatever the
    slot holds. VoiceDesign loads only when a new character voice must be
    designed, then is released."""
    global qwen_status
    try:
        get_model_path(QWEN_CLONE_ID, revision=QWEN_CLONE_REV)  # download (first run) outside the locks
        with tts_lock:
            tts.get("qwen")
            # Set before the lock is let go, or a reply waiting on it would
            # take the Kokoro path and swap the clone straight back out.
            qwen_status = "ready"
        print(f"Qwen3-TTS ready (clone {QWEN_CLONE_ID})", flush=True)
    except Exception as exc:  # noqa: BLE001 — Kokoro serves if Qwen can't load
        qwen_status = load_error(exc)
        print(f"Qwen3-TTS unavailable, using Kokoro: {exc}", flush=True)


def designer():
    """Swap VoiceDesign in for a one-off reference design (caller holds
    tts_lock). The next reply swaps the clone back."""
    print(f"Loading {QWEN_ID} to design a voice…", flush=True)
    return tts.get("design")


def release_designer() -> None:
    if tts.key == "design":
        tts.release()


if qwen_status == "loading":
    threading.Thread(target=load_qwen, daemon=True).start()
elif kokoro_status == "ready":
    with tts_lock:
        try:
            tts.get("kokoro")
        except Exception as exc:  # noqa: BLE001
            kokoro_status = load_error(exc)
            print(f"Kokoro not loaded: {kokoro_status}", flush=True)

# Speech-to-text for the owner's voice. Loads in the background like Qwen and
# shares the model lock, so a transcription never runs on the GPU at the same
# time as a render.
STT_ID = voice_model("qwen-asr").repo
STT_REV = voice_model("qwen-asr").revision
STT_RATE = 16000
STT_MAX_S = 60
# Peak level below this is silence; skipping it stops the model inventing words.
STT_SILENCE_PEAK = 0.01
STT_LANGS = {"en": "English", "ja": "Japanese"}
stt = None
stt_status = "off" if os.environ.get("NEF_STT", "1") == "0" else "loading"


def load_stt() -> None:
    global stt, stt_status
    try:
        from mlx_audio.stt.utils import load_model as load_stt_model

        get_model_path(STT_ID, revision=STT_REV)  # download (first run) outside the lock
        with lock:
            stt_model = load_stt_model(STT_ID, revision=STT_REV)
            # Warm up so the first real request isn't slowed by kernel compiles.
            stt_model.generate(np.zeros(STT_RATE, dtype=np.float32), **stt_lang_kwargs("en"))
        stt = stt_model
        stt_status = "ready"
        print(f"Transcription ready ({STT_ID})", flush=True)
    except Exception as exc:  # noqa: BLE001 — speech still works without it
        stt_status = load_error(exc)
        print(f"Transcription unavailable: {exc}", flush=True)


def stt_lang_kwargs(lang: str | None) -> dict:
    """Whisper takes ISO codes; the other mlx-audio models take language names."""
    if not lang:
        return {}
    return {"language": lang if "whisper" in STT_ID.lower() else STT_LANGS[lang]}


def read_pcm_wav(body: bytes) -> np.ndarray:
    """16 kHz mono 16-bit PCM WAV to float32. Raises ValueError with a reason."""
    try:
        with wave.open(io.BytesIO(body), "rb") as handle:
            channels, width, rate = handle.getnchannels(), handle.getsampwidth(), handle.getframerate()
            frames = handle.readframes(handle.getnframes())
    except (wave.Error, EOFError) as exc:
        raise ValueError(f"Not a PCM WAV file: {exc}") from exc
    if (channels, width, rate) != (1, 2, STT_RATE):
        raise ValueError(
            f"Expected 16 kHz mono 16-bit PCM, got {rate} Hz, {channels} channel(s), {width * 8}-bit"
        )
    samples = np.frombuffer(frames[: len(frames) // 2 * 2], dtype="<i2").astype(np.float32) / 32768.0
    if samples.size < STT_RATE // 10:
        raise ValueError("Audio is shorter than 0.1 s")
    return samples


def can_gate(model) -> bool:
    """Qwen3-ASR (and models shaped like it) can be kept to English and Japanese."""
    return all(hasattr(model, attr) for attr in ("stream_generate", "extract_language", "_tokenizer"))


def gated_transcribe(samples: np.ndarray, prefer: str, names: list[str], max_tokens: int) -> tuple[str, str | None, str | None]:
    """Auto-detect between English and Japanese only (see asr_lang.py). Returns
    text, the language written (model name, or None for no speech) and the
    language the model would have picked on its own."""
    import mlx.core as mx
    from mlx_audio.stt.utils import merge_hotwords

    gate = LanguageGate(stt._tokenizer, prefer)  # type: ignore[union-attr]
    tokens = [
        int(token)
        for token, _ in stt.stream_generate(  # type: ignore[union-attr]
            samples, max_tokens=max_tokens, logits_processors=[gate], system_prompt=merge_hotwords(None, names)
        )
    ]
    mx.clear_cache()
    heard, text = stt.extract_language(stt._tokenizer.decode(tokens, skip_special_tokens=True))  # type: ignore[union-attr]
    return str(text or "").strip(), heard, gate.detected


def transcribe(
    samples: np.ndarray, lang: str | None, prefer: str = "en", names: list[str] | None = None
) -> tuple[str, str | None, int, int, str | None]:
    """Return text, the language heard (en/ja, else None), the ms spent
    waiting for the model lock and running the model, and the language the
    model detected before it was kept to English or Japanese (for logs)."""
    if float(np.max(np.abs(samples))) < STT_SILENCE_PEAK:
        return "", lang, 0, 0, None
    names = names or []
    kwargs = stt_lang_kwargs(lang)
    max_tokens = 32 + int(samples.size / STT_RATE * 10)
    if "whisper" not in STT_ID.lower():
        # Bound decoding so a repetition loop can't hold the lock: ~10 tokens/s
        # of audio is well above normal speech in either language.
        kwargs["max_tokens"] = max_tokens
    gate = lang is None and can_gate(stt)
    if not gate and names and can_gate(stt):
        kwargs["hotwords"] = names
    detected: str | None = None
    queued = time.perf_counter()
    with lock:
        started = time.perf_counter()
        if gate:
            text, heard, detected = gated_transcribe(samples, prefer, names, max_tokens)
            if names and looks_like_echo(text, names, samples.size / STT_RATE, float(np.max(np.abs(samples)))):
                # The model read the name list back instead of hearing speech.
                text, heard, detected = gated_transcribe(samples, prefer, [], max_tokens)
        else:
            result = stt.generate(samples, **kwargs)  # type: ignore[union-attr]
            text, heard = str(result.text or "").strip(), getattr(result, "language", None)
        done = time.perf_counter()
    if isinstance(heard, (list, tuple)):  # Qwen3-ASR reports one language per chunk
        heard = heard[0] if heard else ""
    heard = str(heard or "").strip().lower()
    heard_code = {"english": "en", "japanese": "ja", "en": "en", "ja": "ja"}.get(heard)
    wait_ms, ms = round((started - queued) * 1000), round((done - started) * 1000)
    return text, lang or heard_code, ms, wait_ms, detected


if stt_status == "loading":
    threading.Thread(target=load_stt, daemon=True).start()


def clamp_speed(value: object) -> float:
    try:
        speed = float(value)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return DEFAULT_SPEED
    return max(0.5, min(2.0, speed))


def synth(text: str, voice: str, lang: str, speed: float = DEFAULT_SPEED, guard: RenderGuard | None = None) -> np.ndarray:
    gen = synth_chunks(text, voice, lang, speed)
    chunks = list(guard.watch(gen) if guard else gen)
    if not chunks:
        raise RuntimeError("Kokoro produced no audio")
    return np.concatenate(chunks)


def synth_chunks(text: str, voice: str, lang: str, speed: float = DEFAULT_SPEED):
    """Kokoro audio one model chunk at a time (about a sentence group each)."""
    kokoro = tts.get("kokoro")
    for result in locked(kokoro.generate(text=text, voice=voice, lang_code=lang, speed=speed)):
        yield np.asarray(result.audio, dtype=np.float32).reshape(-1)


def reference_for(key: str, description: str, target_hz: float = 0.0) -> Path:
    """Design (once) and return the reference clip for a character's voice.

    With a target pitch, every seed is tried and the candidate closest to the
    target wins, which keeps the cast's voices apart. Without one, the first
    candidate above MIN_REF_F0_HZ wins.
    """
    import mlx.core as mx

    path = VOICES_DIR / reference_name(key, description, target_hz)
    safe_key = path.stem.rsplit("-", 1)[0]
    if path.is_file():
        return path
    VOICES_DIR.mkdir(parents=True, exist_ok=True)
    best: tuple[float, float, np.ndarray] | None = None  # (score, f0, audio); lower score wins
    design_model = designer()
    for seed in REF_SEEDS:
        with lock:
            mx.random.seed(seed)
            audio = np.concatenate([
                np.asarray(r.audio, dtype=np.float32).reshape(-1)
                for r in design_model.generate_voice_design(
                    text=REF_TEXT, instruct=description, language="English", temperature=QWEN_TEMPERATURE
                )
            ])
        f0 = median_f0(audio, SAMPLE_RATE)
        print(f"voice {safe_key}: seed {seed} median pitch {f0:.0f} Hz", flush=True)
        too_low = f0 < MIN_REF_F0_HZ
        score = (1000.0 if too_low else 0.0) + (abs(f0 - target_hz) if target_hz else -f0)
        if best is None or score < best[0]:
            best = (score, f0, audio)
        if not target_hz and not too_low:
            break
    assert best is not None
    print(f"voice {safe_key}: chose {best[1]:.0f} Hz (target {target_hz:.0f})", flush=True)
    path.write_bytes(wav_bytes(best[2]))
    release_designer()
    return path


# Each piece of a reply is cloned fresh from the reference (render_guard.clone_pieces):
# one long generation drifts (Sonora's pitch and level slid down over a reply,
# and a missed end token babbled to the reply's cap). 0 renders a reply whole.
PIECE_CHARS = int(os.environ.get("NEF_QWEN_PIECE_CHARS", "140"))
PIECE_GAP_S = 0.12


def clone_chunks(text: str, ref: Path, lang: str, guard: RenderGuard, interval_s: float, retry_capped: bool = False):
    """Qwen clone audio in streamed chunks, piece by piece, bounded by the
    guard: each piece stops at its own token cap, and the reply's deadline or
    a hang-up is checked between chunks (closing the model generator, which
    frees both locks).

    With `retry_capped` (the whole-clip path, which nobody hears until it is
    done) a piece that ran to its cap, so babbled past its end, is rendered
    once more and the shorter take kept."""
    gap = np.zeros(int(SAMPLE_RATE * PIECE_GAP_S), dtype=np.float32)
    pieces = clone_pieces(text, PIECE_CHARS)
    clone = tts.get("qwen")

    def render(piece: str, cap: int):
        gen = clone.generate(
            text=piece,
            ref_audio=str(ref),
            ref_text=REF_TEXT,
            lang_code="japanese" if lang == "j" else "english",
            split_pattern="",
            max_tokens=cap,
            stream=True,
            streaming_interval=interval_s,
        )
        for result in guard.watch(locked(gen)):
            yield np.asarray(result.audio, dtype=np.float32).reshape(-1)

    for index, piece in enumerate(pieces):
        if index:
            yield gap
        cap = min(guard.max_tokens, piece_max_tokens(piece) if PIECE_CHARS > 0 else max_tokens_for(piece))
        audio = render(piece, cap)
        if retry_capped and PIECE_CHARS > 0:
            take = list(audio)
            if sum(c.size for c in take) >= (cap - 1) / TOKENS_PER_S * SAMPLE_RATE:
                print(f"clone piece ran to its cap ({cap} tokens), rendering it again", flush=True)
                again = list(render(piece, cap))
                take = min(take, again, key=lambda t: sum(c.size for c in t))
            audio = iter(take)
        # Trim the model's own silence where pieces meet, so a join pauses like
        # a sentence break; a reply's outer edges stay as rendered.
        edges = EdgeTrim(trim_lead=index > 0, trim_tail=index < len(pieces) - 1)
        for chunk in audio:
            samples = edges.push(chunk)
            if samples.size:
                yield samples
        tail = edges.flush()
        if tail.size:
            yield tail


# The whole-clip path still renders in chunks (so it can be cut), but long
# ones, so the decoder joins as few pieces as possible.
WHOLE_INTERVAL_S = 2.0


def synth_clone(text: str, ref: Path, lang: str, guard: RenderGuard | None = None) -> np.ndarray:
    chunks = list(clone_chunks(text, ref, lang, guard or RenderGuard(text), WHOLE_INTERVAL_S, retry_capped=True))
    if not chunks:
        raise RuntimeError("Qwen3-TTS produced no audio")
    return np.concatenate(chunks)


STREAM_INTERVAL_S = float(os.environ.get("NEF_QWEN_STREAM_INTERVAL", "0.4"))


def stream_audio(
    segments: list[dict],
    engine: str,
    voice: str,
    lang: str,
    speed: float,
    design: dict | None,
    delivery: dict | None = None,
    cancelled=None,
):
    """Yield float32 audio pieces as the model produces them, plus the engine used.

    Qwen streams roughly every STREAM_INTERVAL_S of audio, so playback can
    start long before a clip finishes rendering. Kokoro yields per model chunk.
    The reply lock is held for the whole clip so replies never interleave; the
    model lock only while a chunk renders, never while it is shaped or sent.
    A render past its deadline, or whose client hung up, raises RenderCut.
    """
    with tts_lock:
        yield from shape_stream(_stream_audio(segments, engine, voice, lang, speed, design, cancelled), delivery)


def japanese_voice(engine: str, lang: str, design: dict | None) -> dict | None:
    """Her Japanese voice when this is a Japanese reply on the expressive engine:
    {"engine": "kokoro"} (her Kokoro preset) or {"engine": "irodori", "caption",
    "mode": "caption"|"clone"}. None means the usual path."""
    if engine != "qwen" or lang != "j" or not design or not isinstance(design.get("ja"), dict):
        return None
    ja = design["ja"]
    if ja.get("engine") == "kokoro":
        return ja
    if ja.get("engine") == "irodori" and irodori_status == "ready" and str(ja.get("caption") or "").strip():
        return ja
    return None


def irodori_reference(key: str, caption: str) -> Path:
    """Make (once) and return the Japanese reference a cloned Irodori voice speaks from."""
    path = VOICES_DIR / reference_name(f"{key}-ja", caption)
    if path.is_file():
        return path
    VOICES_DIR.mkdir(parents=True, exist_ok=True)
    model = tts.get("irodori")
    with lock:
        audio = np.concatenate([
            np.asarray(r.audio, dtype=np.float32).reshape(-1)
            for r in model.generate(text=IRODORI_REF_TEXT, caption=caption, seed=IRODORI_SEED)
        ])
    path.write_bytes(wav_bytes(audio, IRODORI_RATE))
    print(f"voice {path.stem}: made a Japanese reference", flush=True)
    return path


def irodori_chunks(text: str, key: str, ja: dict, guard: RenderGuard):
    """Irodori audio piece by piece (it renders a piece whole), resampled to SAMPLE_RATE."""
    from scipy.signal import resample_poly

    caption = str(ja.get("caption") or "").strip()
    ref = irodori_reference(key, caption) if ja.get("mode") == "clone" else None
    model = tts.get("irodori")
    gap = np.zeros(int(SAMPLE_RATE * PIECE_GAP_S), dtype=np.float32)
    pieces = clone_pieces(text, PIECE_CHARS)
    for index, piece in enumerate(pieces):
        if index:
            yield gap
        voice = {"ref_audio": str(ref)} if ref else {"caption": caption}
        edges = EdgeTrim(trim_lead=index > 0, trim_tail=index < len(pieces) - 1)
        for result in guard.watch(locked(model.generate(text=piece, seed=IRODORI_SEED, **voice))):
            audio = np.asarray(result.audio, dtype=np.float32).reshape(-1)
            samples = edges.push(resample_poly(audio, SAMPLE_RATE, IRODORI_RATE).astype(np.float32))
            if samples.size:
                yield samples
        tail = edges.flush()
        if tail.size:
            yield tail


def _stream_audio(
    segments: list[dict], engine: str, voice: str, lang: str, speed: float, design: dict | None, cancelled=None
):
    ja = japanese_voice(engine, lang, design)
    if ja and ja["engine"] == "irodori":
        text = " ".join(str(seg.get("text") or "").strip() for seg in segments).strip()[:LIMIT]
        if not text:
            raise RuntimeError("Nothing to say")
        for samples in irodori_chunks(text, str(design.get("key") or "voice"), ja, RenderGuard(text, cancelled)):  # type: ignore[union-attr]
            yield samples, "irodori"
        return
    if engine == "qwen" and qwen_status == "ready" and design and not ja:
        text = " ".join(str(seg.get("text") or "").strip() for seg in segments).strip()[:LIMIT]
        if not text:
            raise RuntimeError("Nothing to say")
        try:
            target = float(design.get("pitchHz") or 0)
        except (TypeError, ValueError):
            target = 0.0
        ref = reference_for(str(design.get("key") or "voice"), str(design.get("description") or ""), target)
        guard = RenderGuard(text, cancelled)
        for samples in clone_chunks(text, ref, lang, guard, STREAM_INTERVAL_S):
            yield samples, "qwen"
        return
    gap = np.zeros(int(SAMPLE_RATE * SEGMENT_GAP_S), dtype=np.float32)
    guard = RenderGuard(" ".join(str(seg.get("text") or "") for seg in segments), cancelled)
    first = True
    for segment in segments:
        text = str(segment.get("text") or "").strip()[:LIMIT]
        if not text:
            continue
        if not first:
            yield gap, "kokoro"
        first = False
        produced = False
        for chunk in guard.watch(synth_chunks(text, voice=voice, lang=lang, speed=clamp_speed(segment.get("speed", speed)))):
            produced = True
            yield chunk, "kokoro"
        if not produced:
            raise RuntimeError("Kokoro produced no audio")


def shaper_for(delivery: dict | None, used: str) -> Shaper:
    """The delivery stage for a reply. Kokoro already speaks at the mood's pace
    (its segment speeds), so it only takes pitch and gain from here."""
    tempo, gain, semitones = clamp_delivery(delivery)
    return Shaper(tempo if used in ("qwen", "irodori") else 1.0, semitones, gain, SAMPLE_RATE)


def shape_stream(pieces, delivery: dict | None):
    """Apply a reply's delivery to streamed (samples, engine) pieces."""
    shaper: Shaper | None = None
    used = "kokoro"
    try:
        for samples, used in pieces:
            shaper = shaper or shaper_for(delivery, used)
            yield shaper.push(samples), used
        if shaper is not None:
            yield shaper.flush(), used
    finally:
        close = getattr(pieces, "close", None)
        if close:
            close()


def pcm16(samples: np.ndarray) -> bytes:
    return (np.clip(samples, -1.0, 1.0) * 32767.0).astype("<i2").tobytes()


def synth_segments(
    segments: list[dict],
    engine: str,
    voice: str,
    lang: str,
    speed: float,
    design: dict | None = None,
    delivery: dict | None = None,
    cancelled=None,
) -> tuple[np.ndarray, str]:
    """Render a reply. Returns audio and the engine used.

    With a voice design and Qwen loaded, the text is cloned from that
    character's reference in one pass. Otherwise Kokoro renders each mood run
    at its own pace and the runs are joined.
    """
    with tts_lock:
        audio, used = _synth_segments(segments, engine, voice, lang, speed, design, cancelled)
    # Shaping runs after both locks are released.
    shaper = shaper_for(delivery, used)
    return np.concatenate([shaper.push(audio), shaper.flush()]), used


def _synth_segments(
    segments: list[dict], engine: str, voice: str, lang: str, speed: float, design: dict | None, cancelled=None
) -> tuple[np.ndarray, str]:
    ja = japanese_voice(engine, lang, design)
    if ja and ja["engine"] == "irodori":
        text = " ".join(str(seg.get("text") or "").strip() for seg in segments).strip()[:LIMIT]
        if not text:
            raise RuntimeError("Nothing to say")
        chunks = list(irodori_chunks(text, str(design.get("key") or "voice"), ja, RenderGuard(text, cancelled)))  # type: ignore[union-attr]
        if not chunks:
            raise RuntimeError("Irodori produced no audio")
        return np.concatenate(chunks), "irodori"
    if engine == "qwen" and qwen_status == "ready" and design and not ja:
        text = " ".join(str(seg.get("text") or "").strip() for seg in segments).strip()[:LIMIT]
        if not text:
            raise RuntimeError("Nothing to say")
        try:
            target = float(design.get("pitchHz") or 0)
        except (TypeError, ValueError):
            target = 0.0
        ref = reference_for(str(design.get("key") or "voice"), str(design.get("description") or ""), target)
        return synth_clone(text, ref, lang, RenderGuard(text, cancelled)), "qwen"
    # Kokoro: each mood run at its own pace, joined with a short pause.
    gap = np.zeros(int(SAMPLE_RATE * SEGMENT_GAP_S), dtype=np.float32)
    parts: list[np.ndarray] = []
    guard = RenderGuard(" ".join(str(seg.get("text") or "") for seg in segments), cancelled)
    for segment in segments:
        text = str(segment.get("text") or "").strip()[:LIMIT]
        if not text:
            continue
        parts.append(synth(text, voice=voice, lang=lang, speed=clamp_speed(segment.get("speed", speed)), guard=guard))
        parts.append(gap)
    if not parts:
        raise RuntimeError("Nothing to say")
    return np.concatenate(parts[:-1]), "kokoro"


def wav_bytes(samples: np.ndarray, rate: int = SAMPLE_RATE) -> bytes:
    pcm = (np.clip(samples, -1.0, 1.0) * 32767.0).astype(np.int16).tobytes()
    buf = io.BytesIO()
    with wave.open(buf, "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(rate)
        handle.writeframes(pcm)
    return buf.getvalue()


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    # Read and write timeout on every connection (StreamRequestHandler applies it).
    timeout = SOCKET_TIMEOUT_S

    def _length(self, limit: int, too_large: str = "Body is too large") -> int | None:
        """The declared body length, or None after answering 400/413 and
        marking the connection to close (its unread body would desync it)."""
        raw = self.headers.get("content-length")
        try:
            length = int(raw) if raw is not None else -1
        except ValueError:
            length = -1
        if length <= 0 or length > limit:
            self.close_connection = True
            if length > limit:
                self._json(413, {"error": too_large})
            else:
                self._json(400, {"error": "A body with a numeric Content-Length is required"})
            return None
        return length

    def _stream(self, segments, engine, voice, lang, speed, design, delivery=None) -> None:
        """Raw 16-bit mono PCM, sent in HTTP chunks as the model produces it."""
        pieces = stream_audio(segments, engine, voice, lang, speed, design, delivery, self._client_gone)
        try:
            first, used = next(pieces)
        except StopIteration:
            self._json(500, {"error": "No audio"})
            return
        except RenderCut as cut:
            self._cut(cut)
            return
        except Exception as exc:  # noqa: BLE001 — surface model errors to the hub
            self._json(500, {"error": str(exc)})
            return
        self.send_response(200)
        self.send_header("content-type", "audio/pcm")
        self.send_header("x-sample-rate", str(SAMPLE_RATE))
        self.send_header("x-speech-engine", used)
        self.send_header("transfer-encoding", "chunked")
        self.send_header("cache-control", "no-store")
        self.end_headers()

        def write(samples: np.ndarray) -> None:
            data = pcm16(samples)
            if data:
                self.wfile.write(f"{len(data):x}\r\n".encode() + data + b"\r\n")
                self.wfile.flush()

        try:
            write(first)
            try:
                for samples, _ in pieces:
                    write(samples)
            except RenderCut as cut:
                print(f"stream cut ({cut.reason}): {cut}", flush=True)
                if cut.reason == "cancelled":
                    self.close_connection = True
                    return
                # Past the deadline: end the reply with what was said so far.
            except OSError:
                raise
            except Exception as exc:  # noqa: BLE001 — headers are sent; end the reply, don't crash the handler
                print(f"stream failed mid-reply, ending it with what was sent: {exc!r}", flush=True)
                pieces.close()
            self.wfile.write(b"0\r\n\r\n")
            self.wfile.flush()
        except OSError as exc:
            # The hub stopped listening (owner interrupted) or stalled past the
            # socket timeout; drop the connection and release the reply.
            print(f"stream cut (cancelled): the client hung up ({exc.__class__.__name__})", flush=True)
            self.close_connection = True
            pieces.close()

    def _client_gone(self) -> bool:
        return client_gone(self.connection)

    def _cut(self, cut: RenderCut) -> None:
        """Answer a render that was stopped before any audio was sent."""
        print(f"render cut ({cut.reason}): {cut}", flush=True)
        self.close_connection = True
        if cut.reason == "cancelled":
            return  # nobody is listening
        self._json(504, {"error": str(cut)})

    def log_message(self, fmt: str, *args) -> None:
        print(f"{self.address_string()} {fmt % args}", flush=True)

    def _send(self, status: int, body: bytes, content_type: str, extra: dict[str, str] | None = None) -> None:
        self.send_response(status)
        self.send_header("content-type", content_type)
        self.send_header("content-length", str(len(body)))
        self.send_header("cache-control", "no-store")
        for key, value in (extra or {}).items():
            self.send_header(key, value)
        self.end_headers()
        self.wfile.write(body)

    def _json(self, status: int, payload: dict) -> None:
        self._send(status, json.dumps(payload).encode(), "application/json")

    def do_GET(self) -> None:
        path = self.path.split("?", 1)[0]
        if path in ("/health", "/v1/models"):
            self._json(
                200,
                {
                    "ok": kokoro_status == "ready",
                    "kokoro": kokoro_status,
                    # The one speech model in memory right now (kokoro, qwen, design or null).
                    "loaded": tts.key,
                    "model": MODEL_ID,
                    "sample_rate": SAMPLE_RATE,
                    "default_voice": DEFAULT_VOICE,
                    "qwen": qwen_status,
                    "qwen_model": QWEN_ID,
                    "irodori": irodori_status,
                    "stt": stt_status,
                    "stt_model": STT_ID,
                    "data": [{"id": MODEL_ID, "object": "model"}],
                },
            )
            return
        if path == "/voices":
            self._json(200, {"default": DEFAULT_VOICE, "cast": CAST})
            return
        if path in ("/", "/index.html"):
            self._send(200, (CODE_ROOT / "listen.html").read_bytes(), "text/html; charset=utf-8")
            return
        if path.startswith("/out/") and path.endswith(".wav"):
            file = ROOT / "out" / Path(path).name
            if not file.is_file():
                self._json(404, {"error": "Clip not found"})
                return
            self._send(200, file.read_bytes(), "audio/wav")
            return
        self._json(404, {"error": "Not found"})

    def _transcribe(self) -> None:
        """POST /v1/audio/transcribe[?lang=en|ja][&prefer=en|ja][&names=Nef,Yuri,…]
        with a 16 kHz mono 16-bit WAV body.

        Replies {text, lang, ms, wait_ms, detected}: `lang` is the hint, else
        the language heard (en/ja, or null for no speech); `ms` is model time
        and `wait_ms` time spent queued behind other model work; `detected` is
        what the model would have picked before it was kept to English or
        Japanese. Leave `lang` off to auto-detect: a hint that doesn't match
        the speech makes the model translate rather than transcribe. `prefer`
        breaks the tie when the model hears neither English nor Japanese
        (asr_lang.py); `names` are hotwords that help it spell the cast. The
        audio is never written to disk.
        """
        query = parse_qs(urlsplit(self.path).query)
        lang = (query.get("lang") or [""])[0].strip().lower() or None
        if lang is not None and lang not in STT_LANGS:
            self.close_connection = True
            self._json(400, {"error": "lang must be en or ja"})
            return
        prefer = (query.get("prefer") or ["en"])[0].strip().lower() or "en"
        if prefer not in STT_LANGS:
            self.close_connection = True
            self._json(400, {"error": "prefer must be en or ja"})
            return
        names = clean_names((query.get("names") or [""])[0])
        if stt is None:
            self.close_connection = True
            self._json(503, {"error": "Transcription is not ready", "status": stt_status})
            return
        length = self._length(STT_RATE * 2 * STT_MAX_S + 1024, f"Audio is longer than {STT_MAX_S} s")
        if length is None:
            return
        body = self.rfile.read(length)
        if len(body) < length:
            self.close_connection = True
            self._json(400, {"error": "Body ended early"})
            return
        try:
            samples = read_pcm_wav(body)
        except ValueError as exc:
            self._json(400, {"error": str(exc)})
            return
        try:
            text, heard, ms, wait_ms, detected = transcribe(samples, lang, prefer, names)
        except Exception as exc:  # noqa: BLE001 — surface model errors to the hub
            self._json(500, {"error": str(exc)})
            return
        self._json(200, {"text": text, "lang": heard, "ms": ms, "wait_ms": wait_ms, "detected": detected})

    def do_POST(self) -> None:
        path = self.path.split("?", 1)[0]
        if kokoro_status != "ready" and path != "/v1/audio/transcribe":
            self._json(503, {"error": "The voices aren't downloaded. Download them in Settings › Voice, or run npm run voices:download.", "status": kokoro_status})
            return
        if path == "/v1/audio/transcribe":
            self._transcribe()
            return
        if path not in ("/v1/audio/speech", "/speak", "/v1/audio/stream"):
            self.close_connection = True
            self._json(404, {"error": "Not found"})
            return
        length = self._length(200_000)
        if length is None:
            return
        try:
            payload = json.loads(self.rfile.read(length))
        except (json.JSONDecodeError, UnicodeError):
            self._json(400, {"error": "Nothing to say"})
            return

        text = str(payload.get("input") or payload.get("text") or "").strip()[:LIMIT]
        voice = str(payload.get("voice") or DEFAULT_VOICE).strip()
        lang = str(payload.get("lang_code") or payload.get("lang") or DEFAULT_LANG).strip() or DEFAULT_LANG
        speed = clamp_speed(payload.get("speed", DEFAULT_SPEED))
        if not text:
            self._json(400, {"error": "Nothing to say"})
            return

        engine = str(payload.get("engine") or "kokoro").strip()
        segments = payload.get("segments")
        if not isinstance(segments, list) or not segments:
            segments = [{"text": text, "speed": speed}]

        design = payload.get("design") if isinstance(payload.get("design"), dict) else None
        delivery = payload.get("delivery") if isinstance(payload.get("delivery"), dict) else None
        if path == "/v1/audio/stream":
            self._stream(segments, engine, voice, lang, speed, design, delivery)
            return

        started = time.perf_counter()
        try:
            audio, used = synth_segments(
                segments, engine=engine, voice=voice, lang=lang, speed=speed, design=design, delivery=delivery,
                cancelled=self._client_gone,
            )
            body = wav_bytes(audio)
        except RenderCut as cut:
            self._cut(cut)
            return
        except Exception as exc:  # noqa: BLE001 — surface model errors to the hub
            self._json(500, {"error": str(exc)})
            return
        wall_ms = str(round((time.perf_counter() - started) * 1000))
        self._send(
            200,
            body,
            "audio/wav",
            {
                "x-kokoro-ms": wall_ms,
                "x-kokoro-voice": voice,
                "x-kokoro-lang": lang,
                "x-kokoro-speed": f"{speed:.2f}",
                "x-speech-engine": used,
            },
        )


def write_cast_clips() -> None:
    with tts_lock:
        _write_cast_clips()


def _write_cast_clips() -> None:
    out = ROOT / "out"
    out.mkdir(parents=True, exist_ok=True)
    for agent in CAST:
        samples = synth(agent["line"], voice=agent["voice"], lang=agent["lang"], speed=float(agent["speed"]))
        (out / f"{agent['id']}.wav").write_bytes(wav_bytes(samples))
        print(f"wrote {agent['id']}.wav voice={agent['voice']} speed={agent['speed']}", flush=True)
        jp_samples = synth(
            agent["jp_line"],
            voice=agent["jp_voice"],
            lang="j",
            speed=float(agent["speed"]),
        )
        (out / f"{agent['id']}-jp.wav").write_bytes(wav_bytes(jp_samples))
        print(f"wrote {agent['id']}-jp.wav voice={agent['jp_voice']} speed={agent['speed']}", flush=True)


if __name__ == "__main__":
    if kokoro_status == "ready" and os.environ.get("NEF_KOKORO_WRITE_CLIPS", "1") == "1":
        write_cast_clips()
    watch_parent()
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    print(f"Kokoro listen page on http://{HOST}:{PORT}", flush=True)
    server.serve_forever()
