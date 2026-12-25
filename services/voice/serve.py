"""Serve OpenAI-shaped speech for the Nefarith hub.

English replies are cloned by Qwen3-TTS from each companion's designed
reference clip (VoiceDesign makes the clip once, when it is missing). Japanese
replies are spoken by Irodori-TTS from her Japanese caption. Every request
carries the companion's `design` ({key, description, pitchHz, ja}); without
one there is no voice to speak in, and the request is refused.

Requests may carry `segments`: [{text, instruct}], the reply's mood runs; the
text of all runs is spoken as one reply.

Requests may also carry `delivery`: {tempo, gain, pitch}, the reply's mood as
pace, volume and a small pitch shift in semitones (dsp.py). Neither model takes
a speed, so the audio is time-stretched to the tempo, pitch kept.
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

# Versioned code lives here; the HF cache lives under tmp/kokoro (the folder's old name).
CODE_ROOT = Path(__file__).resolve().parent
# `python -I` leaves the script's folder off the path; the DSP lives beside it.
if str(CODE_ROOT) not in sys.path:
    sys.path.insert(0, str(CODE_ROOT))
from dsp import EdgeTrim, Shaper, clamp_delivery, median_f0  # noqa: E402
from request_gate import publish_token, refusal, withdraw_token  # noqa: E402
from render_guard import (  # noqa: E402
    TOKENS_PER_S,
    RenderCut,
    RenderGuard,
    client_gone,
    clone_pieces,
    ends_sentence,
    locked as locked_by,
    max_tokens_for,
    piece_max_tokens,
    IRODORI_PACE,
    QWEN_PACE,
    Pace,
    ramp_pieces,
)
from spoken import say_units  # noqa: E402
from mend import mend  # noqa: E402
from asr_lang import LanguageGate, clean_names, looks_like_echo  # noqa: E402
from baselines import Activity, Baseline, Busy, Calibrator, file_digest  # noqa: E402
from steady import JOIN_GAP_S, Band, Frames, Pacing, Take, judge, judge_in_reply, judge_join, pick_take, report_lines, short_seeds  # noqa: E402
from voice_watch import DriftTally, ReplyWatch, check_lines  # noqa: E402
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
import mlx.core as _mx  # noqa: E402

# MLX keeps freed GPU buffers for reuse. Unbounded, a reply's render lifted the server's footprint
# from 2.0 to 5.0 GB; held to 256 MB it peaked at 3.8 GB and rendered no slower (16 Dec, Qwen3-TTS,
# four replies each way). NEF_MLX_CACHE_MB=0 frees every buffer at once.
def mlx_cache_mb(raw: str | None, default: float = 256.0) -> float:
    """NEF_MLX_CACHE_MB as a size in MB: the default when unset, not a number, or negative."""
    try:
        value = float(raw) if raw is not None and raw.strip() else default
    except ValueError:
        return default
    return value if value >= 0 and value == value and value != float("inf") else default


_mx.set_cache_limit(int(mlx_cache_mb(os.environ.get("NEF_MLX_CACHE_MB")) * 1024 * 1024))

HOST = "127.0.0.1"
PORT = int(os.environ.get("NEF_KOKORO_PORT", "8792"))
# The Mac app's per-launch secret, shared with the hub (request_gate.py). Unset: no token is asked for.
VOICE_TOKEN = os.environ.get("NEF_VOICE_TOKEN", "").strip()
# What a client hears when a render fails inside: the details go to voice.log (log_failure).
SERVER_ERROR = "The voice server couldn't do that. Details are in the voice log."
LIMIT = 4096

# Qwen3-TTS speaks at 24 kHz; Irodori is resampled to it.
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
# Every reply piece is cloned with a fixed seed (it used to be whatever the random state was, so the
# same line came out at a different pitch each time; Yuri swung from -3 to +8 semitones). A piece out
# of her pitch band is rendered again with the next seed (steady.py).
QWEN_CLONE_SEEDS = (QWEN_SEED, 11, 23)
# Sampling temperature for the clone (the model's own default is 0.9). None keeps the model default.
_clone_temp = os.environ.get("NEF_QWEN_CLONE_TEMPERATURE", "").strip()
QWEN_CLONE_TEMPERATURE: float | None = float(_clone_temp) if _clone_temp else None
# The pitch check on every piece (steady.py). NEF_STEADY=0 turns it off: English streams as it
# renders again (no buffering, no retries), and nothing is checked.
STEADY = os.environ.get("NEF_STEADY", "1") != "0"
# A piece whose takes are all shorter than this gets SHORT_SEEDS too when its usual seeds all miss:
# the cast's short lines ("Mm.", "うん。") were the ones still out of band after three takes.
SHORT_TAKE_S = float(os.environ.get("NEF_STEADY_SHORT_S", "3.0"))
SHORT_SEEDS = (42, 99)
# Japanese replies for the companions whose Japanese voice is Irodori (picked by ear,
# 10 Dec 2026). It speaks at 48 kHz; its audio is resampled to SAMPLE_RATE.
IRODORI_ID = voice_model("irodori").repo
IRODORI_REV = voice_model("irodori").revision
IRODORI_RATE = 48000
IRODORI_SEED = 7
# A caption voice is made fresh for every piece, so its pitch wanders with the words. With a
# target ("pitchHz" in her Japanese voice), a piece outside target ± IRODORI_BAND_HZ is rendered
# again with the next seed (at most IRODORI_RETRIES more) and the closest take is kept: steadier
# without pitch-shifting, which makes Irodori sound robotic.
IRODORI_BAND_HZ = float(os.environ.get("NEF_IRODORI_BAND_HZ", "12"))
# In this order: seed 11 lands nearest a low target most often (5 of 8 lines near 212 Hz, against 2 for seed 7).
IRODORI_STEADY_SEEDS = (11, IRODORI_SEED, 23)
# Every other Japanese voice: her usual seed first (the take she was picked by ear with), then these
# when a piece is out of her pitch band.
IRODORI_SEEDS = (IRODORI_SEED, 11, 23)
IRODORI_REF_TEXT = "うん、ちゃんと聞いてるよ。今日あったこと、ゆっくり話して。次にどうするか、一緒に考えよう。"
TTS_REPOS = {
    "qwen": (QWEN_CLONE_ID, QWEN_CLONE_REV),
    "design": (QWEN_ID, QWEN_REV),
    "irodori": (IRODORI_ID, IRODORI_REV),
}


class TtsSlot:
    """At most one speech model in memory. Asking for another frees the one
    held before loading it, so the Qwen clone, VoiceDesign and Irodori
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


def downloaded(repo: str, rev: str | None) -> str:
    """'ready' when a model's files are on disk (without loading it), else why not."""
    try:
        get_model_path(repo, revision=rev)
        return "ready"
    except Exception as exc:  # noqa: BLE001
        return load_error(exc)


# Whether the Qwen clone's files are on disk; the server is usable only when they are.
qwen_files = downloaded(QWEN_CLONE_ID, QWEN_CLONE_REV)
# loading, ready, missing or "failed: …" (the clone loads in the background at start).
qwen_status = "loading" if qwen_files == "ready" else qwen_files
irodori_status = downloaded(IRODORI_ID, IRODORI_REV)
if qwen_files != "ready":
    print(f"Qwen3-TTS not available: {qwen_files}", flush=True)


def refresh_downloads() -> None:
    """Pick up a model downloaded while the server runs (Settings › Voice)."""
    global qwen_files, qwen_status, irodori_status
    if qwen_files != "ready":
        qwen_files = downloaded(QWEN_CLONE_ID, QWEN_CLONE_REV)
        if qwen_files == "ready" and qwen_status == "missing":
            qwen_status = "ready"  # loads on the first reply
    if irodori_status != "ready":
        irodori_status = downloaded(IRODORI_ID, IRODORI_REV)


def load_qwen() -> None:
    """Load the clone model that speaks every English reply. VoiceDesign loads
    only when a new character voice must be designed, then is released."""
    global qwen_status
    try:
        with tts_lock:
            tts.get("qwen")
            qwen_status = "ready"
        print(f"Qwen3-TTS ready (clone {QWEN_CLONE_ID})", flush=True)
    except Exception as exc:  # noqa: BLE001 — reported in /health and on each request
        qwen_status = load_error(exc)
        print(f"Qwen3-TTS unavailable: {exc}", flush=True)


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
# A streamed reply's first piece, in spoken_len characters: with the pitch check a piece is sent only
# once it is rendered whole, so this is the wait before she speaks. Later pieces may each be 1.5 times the
# one before (render_guard.ramp_pieces), so each is ready before the one playing ends.
FIRST_PIECE_CHARS = int(os.environ.get("NEF_STEADY_FIRST_PIECE_CHARS", "40"))
# Irodori's first piece is longer: it costs about 1.3 s a piece whatever its length (and 0.036 s per
# spoken character), so short Japanese pieces each ended before the next was ready, a gap at every join.
FIRST_PIECE_CHARS_JA = int(os.environ.get("NEF_STEADY_FIRST_PIECE_CHARS_JA", "60"))
# How soon she should start (the owner's budget): a first piece may be tried again while her first
# audio still lands within this of the reply's start.
FIRST_BUDGET_S = float(os.environ.get("NEF_STEADY_FIRST_BUDGET_S", "3.0"))
FIRST_BUDGET_S_JA = float(os.environ.get("NEF_STEADY_FIRST_BUDGET_S_JA", "5.0"))
# An English first piece longer than this (spoken characters) is split once at a clause break, so she
# starts sooner (render_guard.ramp_pieces first_split); its second half is judged against its first
# (steady.judge_join). 0 keeps every sentence whole.
FIRST_SPLIT_CHARS = int(os.environ.get("NEF_STEADY_FIRST_SPLIT_CHARS", "70"))


def reply_pieces(
    text: str, streamed: bool, checked: bool = True, first_chars: int = FIRST_PIECE_CHARS, pace: Pace = QWEN_PACE, first_split: int = 0
) -> list[str]:
    """The pieces a reply is rendered in: short first when it streams through the pitch check."""
    if streamed and checked:
        return ramp_pieces(text, PIECE_CHARS, first_chars, pace=pace, first_split=first_split)
    return clone_pieces(text, PIECE_CHARS)


def may_retry(guard: RenderGuard) -> bool:
    """Retries never risk the reply's deadline: past half of it, the closest take so far stands."""
    return guard.clock() - guard.started <= guard.deadline_s / 2


NOTHING_SAID = np.zeros(0, dtype=np.float32)


def said_so_far(said: Frames | None, audio: np.ndarray, rate: int) -> Frames:
    """What she has said of a reply, with this piece added (a short pause between, as sent)."""
    piece = Frames.of(audio, rate)
    return piece if said is None else said.then(piece, JOIN_GAP_S, rate)


def retry_rule(guard: RenderGuard, pacing: Pacing):
    """pick_take's may_retry: within the reply's deadline, and worth the wait (steady.Pacing)."""
    return lambda extra_s, cost_s, far: may_retry(guard) and pacing.allows(extra_s, cost_s, far)


def report(who: str, lang: str, best: Take, takes: list[Take], baseline: Baseline) -> None:
    """One voice.log line per take out of band, and one for how the piece ended (steady.report_lines)."""
    for line in report_lines(who, lang, best, takes, baseline.hz, baseline.band):
        print(line, flush=True)


# 25 Dec, the owner's pick: a take still off after every retry is moved back to her pitch (mend.py)
# rather than sent as it is. NEF_STEADY_MEND=0 sends the closest take unchanged, as before.
MEND = os.environ.get("NEF_STEADY_MEND", "1") != "0"


def mended(best: Take, rate: int, baseline: Baseline, measure, who: str, lang: str) -> Take:
    """The take to send: `best`, or `best` moved back toward her pitch when it missed (mend.mend).
    A mend that throws sends `best` unchanged: the check must never cost her a reply."""
    if not MEND or best.good:
        return best
    try:
        return mend(best, rate, baseline.hz, measure) or best
    except Exception as exc:  # noqa: BLE001
        log_failure(f"voice-steady mend ({who} {'ja' if lang == 'j' else 'en'})", exc)
        return best


def check_failed(who: str, lang: str):
    """A pitch measurement that threw: logged, and the take goes out unjudged."""

    def note(exc: BaseException) -> None:
        log_failure(f"voice-steady check ({who} {'ja' if lang == 'j' else 'en'})", exc)

    return note


def sliced(audio: np.ndarray, seconds: float):
    """A checked piece handed on in stream-sized chunks, as it would have streamed."""
    step = max(1, int(SAMPLE_RATE * seconds))
    for start in range(0, audio.size, step):
        yield audio[start : start + step]


def clone_chunks(
    text: str,
    ref: Path,
    lang: str,
    guard: RenderGuard,
    interval_s: float,
    who: str = "voice",
    baseline: Baseline | None = None,
    streamed: bool = False,
    pacing: Pacing | None = None,
    watch: ReplyWatch | None = None,
):
    """Qwen clone audio in chunks, piece by piece, bounded by the guard: each
    piece stops at its own token cap, and the reply's deadline or a hang-up is
    checked between chunks (closing the model generator, which frees both locks).

    Each piece is cloned with a fixed seed, whole, and checked before any of it
    is handed on (steady.py): a piece out of her pitch band, or one that ran to
    its cap (babbled past its end), is rendered again with the next seed and
    the closest take is sent, retries paced so she neither starts late nor
    stops mid-reply (`pacing`). With no baseline (NEF_STEADY=0, a voice not
    measured yet, or a request with "steady": false) a piece streams as it
    renders, seeded but unchecked."""
    import mlx.core as mx

    checked = STEADY and baseline is not None
    if checked and watch is not None:
        watch.checked_against(baseline.hz, baseline.band)  # type: ignore[union-attr]
    pacing = pacing or Pacing(live=False)
    gap = np.zeros(int(SAMPLE_RATE * PIECE_GAP_S), dtype=np.float32)
    pieces = reply_pieces(text, streamed, checked, first_split=FIRST_SPLIT_CHARS if lang != "j" else 0)
    # A first piece that ends mid-sentence (split at a clause break): the next finishes the sentence
    # and must sound like the same voice as it, not just sit in her band.
    head_hz = 0.0
    # What she has said of this reply so far, while all of it was in band: each later piece is judged
    # in it too (steady.judge_in_reply), so a sentence that sits apart from the rest is rendered again.
    # Measured once per piece (steady.Frames), not again for every piece after it.
    said: Frames | None = None
    said_ok = True
    clone = tts.get("qwen")
    options = {} if QWEN_CLONE_TEMPERATURE is None else {"temperature": QWEN_CLONE_TEMPERATURE}

    def render(piece: str, cap: int, seed: int, interval: float):
        def seeded():
            # Seeded inside the first locked step, so nothing else on the GPU moves the random state in between.
            mx.random.seed(seed)
            yield from clone.generate(
                text=piece,
                ref_audio=str(ref),
                ref_text=REF_TEXT,
                lang_code="japanese" if lang == "j" else "english",
                split_pattern="",
                max_tokens=cap,
                stream=True,
                streaming_interval=interval,
                **options,
            )

        for result in guard.watch(locked(seeded())):
            yield np.asarray(result.audio, dtype=np.float32).reshape(-1)

    for index, piece in enumerate(pieces):
        if index:
            pacing.sent(gap.size / SAMPLE_RATE)
            yield gap
        cap = min(guard.max_tokens, piece_max_tokens(piece) if PIECE_CHARS > 0 else max_tokens_for(piece))
        # Trim the model's own silence where pieces meet, so a join pauses like
        # a sentence break; a reply's outer edges stay as rendered.
        edges = EdgeTrim(trim_lead=index > 0, trim_tail=index < len(pieces) - 1)
        if not checked:
            for chunk in render(piece, cap, QWEN_CLONE_SEEDS[0], interval_s):
                samples = edges.push(chunk)
                if samples.size:
                    pacing.sent(samples.size / SAMPLE_RATE)
                    yield samples
        else:
            assert baseline is not None
            def take(seed: int, piece=piece, cap=cap) -> tuple[np.ndarray, bool]:
                # Decoded in long chunks (fewer decoder joins): nobody hears it until it is checked.
                parts = list(render(piece, cap, seed, WHOLE_INTERVAL_S))
                audio = np.concatenate(parts) if parts else np.zeros(0, dtype=np.float32)
                return audio, PIECE_CHARS > 0 and audio.size >= (cap - 1) / TOKENS_PER_S * SAMPLE_RATE

            joins = index == 1 and not ends_sentence(pieces[0])

            context = said if said is not None and said_ok else NOTHING_SAID

            def measure(audio, band=baseline.band, joins=joins, context=context):
                verdict = judge(audio, SAMPLE_RATE, baseline.hz, band)
                verdict = judge_join(verdict, head_hz, band) if joins else verdict
                return judge_in_reply(verdict, context, audio, SAMPLE_RATE, baseline.hz, band)

            best, takes = pick_take(
                take,
                QWEN_CLONE_SEEDS,
                measure,
                may_retry=retry_rule(guard, pacing),
                more=lambda takes: short_seeds(takes, SAMPLE_RATE, SHORT_TAKE_S, SHORT_SEEDS),
                on_error=check_failed(who, lang),
            )
            best = mended(best, SAMPLE_RATE, baseline, measure, who, lang)
            report(who, lang, best, takes, baseline)
            if index == 0:
                head_hz = best.verdict.hz
            said_ok = said_ok and best.good
            if said_ok:
                said = said_so_far(said, best.audio, SAMPLE_RATE)
            for chunk in sliced(best.audio, interval_s):
                samples = edges.push(chunk)
                if samples.size:
                    pacing.sent(samples.size / SAMPLE_RATE)
                    yield samples
        tail = edges.flush()
        if tail.size:
            pacing.sent(tail.size / SAMPLE_RATE)
            yield tail


# The whole-clip path still renders in chunks (so it can be cut), but long
# ones, so the decoder joins as few pieces as possible.
WHOLE_INTERVAL_S = 2.0


def synth_clone(
    text: str, ref: Path, lang: str, guard: RenderGuard | None = None, who: str = "voice", baseline: Baseline | None = None
) -> np.ndarray:
    chunks = list(clone_chunks(text, ref, lang, guard or RenderGuard(text), WHOLE_INTERVAL_S, who, baseline))
    if not chunks:
        raise RuntimeError("Qwen3-TTS produced no audio")
    return np.concatenate(chunks)


STREAM_INTERVAL_S = float(os.environ.get("NEF_QWEN_STREAM_INTERVAL", "0.4"))


class SpeechRefused(Exception):
    """A request this server can't speak: `status` is the HTTP answer."""

    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status = status


DOWNLOAD_HINT = "Download it in Settings › Voice, or run npm run voices:download."


def japanese_voice(lang: str, design: dict | None) -> dict | None:
    """Her Japanese voice for a Japanese reply: {"engine": "irodori", "caption",
    "mode": "caption"|"clone"}. None for an English reply."""
    if lang != "j":
        return None
    ja = design.get("ja") if design else None
    if not isinstance(ja, dict) or ja.get("engine") != "irodori" or not str(ja.get("caption") or "").strip():
        raise SpeechRefused(400, "This companion has no Japanese voice (design.ja with an Irodori caption).")
    return ja


def check_request(lang: str, design: dict | None) -> dict | None:
    """Refuse what can't be spoken before any model work: no design (400), or
    the model it needs isn't downloaded (503). Returns her Japanese voice for a
    Japanese reply."""
    if not design:
        raise SpeechRefused(400, "A voice design is required: {key, description, pitchHz, ja}.")
    refresh_downloads()
    ja = japanese_voice(lang, design)
    if ja is not None:
        if irodori_status != "ready":
            raise SpeechRefused(503, f"The Japanese voice (Irodori-TTS) isn't downloaded. {DOWNLOAD_HINT}")
        return ja
    if qwen_files != "ready":
        raise SpeechRefused(503, f"The English voice (Qwen3-TTS) isn't downloaded. {DOWNLOAD_HINT}")
    if qwen_status.startswith("failed"):
        raise SpeechRefused(503, f"The English voice (Qwen3-TTS) didn't load: {qwen_status}")
    return None


def reply_text(segments: list[dict], lang: str = "e") -> str:
    """The reply as she says it: units after numbers written out (spoken.say_units, 25 Dec "jelly bytes")."""
    text = " ".join(str(seg.get("text") or "").strip() for seg in segments).strip()[:LIMIT]
    if not text:
        raise SpeechRefused(400, "Nothing to say")
    return say_units(text, lang)


def stream_audio(
    segments: list[dict], lang: str, design: dict, delivery: dict | None = None, cancelled=None, checked: bool = True,
    tally: bool = True, watch: ReplyWatch | None = None,
):
    """Yield float32 audio pieces as the model produces them, plus the engine used.

    Qwen streams roughly every STREAM_INTERVAL_S of audio, so playback can
    start long before a clip finishes rendering; Irodori yields per piece.
    The reply lock is held for the whole clip so replies never interleave; the
    model lock only while a chunk renders, never while it is shaped or sent.
    A render past its deadline, or whose client hung up, raises RenderCut.
    """
    with tts_lock:
        yield from shape_stream(_stream_audio(segments, lang, design, cancelled, checked, tally, watch), delivery)


def irodori_reference(key: str, caption: str, target_hz: float = 0.0) -> Path:
    """Make (once) and return the Japanese reference a cloned Irodori voice speaks from.

    With a target pitch, each of REF_SEEDS is tried and the take nearest the target is kept, so every
    sentence after speaks in one voice at that pitch (a caption voice is made fresh per sentence and
    wanders). Without one, seed IRODORI_SEED, as before (its file name is unchanged)."""
    path = VOICES_DIR / reference_name(f"{key}-ja", caption, target_hz)
    if path.is_file():
        return path
    VOICES_DIR.mkdir(parents=True, exist_ok=True)
    model = tts.get("irodori")
    best: tuple[float, float, np.ndarray] | None = None  # (miss, f0, audio)
    for seed in REF_SEEDS if target_hz else (IRODORI_SEED,):
        with lock:
            audio = np.concatenate([
                np.asarray(r.audio, dtype=np.float32).reshape(-1)
                for r in model.generate(text=IRODORI_REF_TEXT, caption=caption, seed=seed)
            ])
        f0 = median_f0(audio, IRODORI_RATE)
        miss = abs(f0 - target_hz) if target_hz else 0.0
        if target_hz:
            print(f"voice {key}-ja: seed {seed} median pitch {f0:.0f} Hz", flush=True)
        if best is None or miss < best[0]:
            best = (miss, f0, audio)
    assert best is not None
    path.write_bytes(wav_bytes(best[2], IRODORI_RATE))
    print(f"voice {path.stem}: made a Japanese reference ({best[1]:.0f} Hz)", flush=True)
    return path


# The baseline endpoint waits this long for a voice to be measured.
BASELINE_WAIT_S = 300.0
# One check or recalibration at a time (a second gets 409): each holds the voice model for minutes.
check_lock = threading.Lock()
# Between a check's lines, a live reply goes first: the check waits up to this long for the server to be free.
CHECK_YIELD_S = 120.0
# What Settings shows when her baseline can't be measured (the details are in voice.log).
BASELINE_ERROR = "Couldn't measure her usual pitch. Try again in a minute."
# Her baseline pitch, per voice (baselines.py): measured once in the background while the server is
# idle, never inside a reply; until then her pieces go out seeded but unchecked.
activity = Activity()
calibrator = Calibrator(VOICES_DIR, activity.idle)


def model_key(key: str) -> str:
    repo, rev = TTS_REPOS[key]
    return f"{repo}@{rev or 'main'}"


def calibration_render(model: str, make):
    """A calibration line rendered with the voice's first seed, only when the server is free: the
    reply lock is free, the model is already loaded (never swapped in for this) and no request is
    waiting. A request arriving mid-line stops it (Busy), and the line is tried again later.
    `make(model_obj, line)` yields the model's results."""

    def render(line: str) -> np.ndarray:
        if not tts_lock.acquire(timeout=0.1):
            raise Busy()
        try:
            if tts.key != model or tts.model is None:
                raise Busy()
            steps = locked(make(tts.model, line))
            parts: list[np.ndarray] = []
            try:
                for result in steps:
                    parts.append(np.asarray(result.audio, dtype=np.float32).reshape(-1))
                    if activity.active:
                        raise Busy()
            finally:
                steps.close()
            return np.concatenate(parts) if parts else np.zeros(0, dtype=np.float32)
        finally:
            tts_lock.release()

    return render


def english_baseline(ref: Path, checked: bool = True) -> Baseline | None:
    """Her English baseline if it is known (else it is measured in the background: None for now)."""
    if not STEADY or not checked:
        return None
    import mlx.core as mx

    options = {} if QWEN_CLONE_TEMPERATURE is None else {"temperature": QWEN_CLONE_TEMPERATURE}

    def make(clone, line: str):
        mx.random.seed(QWEN_CLONE_SEEDS[0])
        yield from clone.generate(
            text=line, ref_audio=str(ref), ref_text=REF_TEXT, lang_code="english", split_pattern="",
            max_tokens=piece_max_tokens(line), stream=True, streaming_interval=WHOLE_INTERVAL_S, **options,
        )

    key = {
        "lang": "en", "model": model_key("qwen"), "ref": file_digest(ref), "seed": QWEN_CLONE_SEEDS[0],
        "temperature": QWEN_CLONE_TEMPERATURE or "model",
    }
    return calibrator.get(ref.stem, "en", key, calibration_render("qwen", make), SAMPLE_RATE)


def japanese_setup(key: str, ja: dict, checked: bool = True) -> tuple[dict, tuple[int, ...], Baseline | None, float]:
    """Her Japanese voice as Irodori arguments, the seeds to try in order, her baseline (None: not
    measured yet, or not checked), and the pitch target a caption voice settles near (0: none).
    Caller holds tts_lock."""
    caption = str(ja.get("caption") or "").strip()
    target = float(ja.get("pitchHz") or 0)
    ref = irodori_reference(key, caption, target) if ja.get("mode") == "clone" else None
    voice = {"ref_audio": str(ref)} if ref else {"caption": caption}
    if ref is None and target:
        # A caption voice with a pitch target: steered to within IRODORI_BAND_HZ of it (seed 11 first).
        return voice, IRODORI_STEADY_SEEDS, Baseline(target, (), Band()), target
    if not STEADY or not checked:
        return voice, IRODORI_SEEDS, None, 0.0

    def make(model, line: str):
        yield from model.generate(text=line, seed=IRODORI_SEED, **voice)

    name = japanese_name(key, ja)
    calibration_key = {
        "lang": "ja", "model": model_key("irodori"), "ref": file_digest(ref) if ref else f"caption:{caption}", "seed": IRODORI_SEED,
    }
    return voice, IRODORI_SEEDS, calibrator.get(name, "j", calibration_key, calibration_render("irodori", make), IRODORI_RATE), 0.0


def japanese_name(key: str, ja: dict) -> str:
    """The file stem her Japanese baseline is kept under: her reference's, or her caption voice's."""
    caption = str(ja.get("caption") or "").strip()
    if ja.get("mode") == "clone":
        return Path(reference_name(f"{key}-ja", caption, float(ja.get("pitchHz") or 0))).stem
    return Path(reference_name(f"{key}-ja-caption", caption)).stem


def voice_name(lang: str, design: dict) -> str:
    ja = japanese_voice(lang, design)
    return japanese_name(str(design.get("key") or "voice"), ja) if ja is not None else english_reference(design).stem


def irodori_chunks(
    text: str, key: str, ja: dict, guard: RenderGuard, streamed: bool = False, checked: bool = True, pacing: Pacing | None = None,
    watch: ReplyWatch | None = None,
):
    """Irodori audio piece by piece (it renders a piece whole), resampled to SAMPLE_RATE.

    Each piece is checked against her pitch band before it is handed on (steady.py) and rendered
    again with the next seed when it is out, retries paced (steady.Pacing); a caption voice with a
    pitch target also keeps trying for a take within IRODORI_BAND_HZ of it."""
    from scipy.signal import resample_poly

    voice, seeds, baseline, target = japanese_setup(key, ja, checked)
    if baseline is not None and watch is not None:
        watch.checked_against(baseline.hz, baseline.band)
    # Making her reference (once per voice) doesn't count against this reply's deadline.
    guard.started = guard.clock()
    pacing = pacing or Pacing(live=False)
    model = tts.get("irodori")
    gap = np.zeros(int(SAMPLE_RATE * PIECE_GAP_S), dtype=np.float32)
    check = baseline is not None
    pieces = reply_pieces(text, streamed, check, FIRST_PIECE_CHARS_JA, IRODORI_PACE)
    settle = (lambda verdict: abs(verdict.hz - target) <= IRODORI_BAND_HZ) if target else (lambda verdict: True)
    # As in clone_chunks: each later piece is judged in what she has said so far (in band).
    said: Frames | None = None
    said_ok = True
    for index, piece in enumerate(pieces):
        if index:
            pacing.sent(gap.size / SAMPLE_RATE)
            yield gap

        def take(seed: int, piece=piece) -> tuple[np.ndarray, bool]:
            parts = [np.asarray(r.audio, dtype=np.float32).reshape(-1) for r in guard.watch(locked(model.generate(text=piece, seed=seed, **voice)))]
            return (np.concatenate(parts) if parts else np.zeros(0, dtype=np.float32)), False

        context = said if said is not None and said_ok else NOTHING_SAID

        def measure(audio, context=context):
            if baseline is None:
                return judge(audio, IRODORI_RATE, 0.0)
            verdict = judge(audio, IRODORI_RATE, baseline.hz, baseline.band)
            return judge_in_reply(verdict, context, audio, IRODORI_RATE, baseline.hz, baseline.band)

        best, takes = pick_take(
            take,
            seeds if check else seeds[:1],
            measure,
            may_retry=retry_rule(guard, pacing),
            settle=settle,
            more=(lambda takes: short_seeds(takes, IRODORI_RATE, SHORT_TAKE_S, SHORT_SEEDS)) if check else (lambda takes: ()),
            on_error=check_failed(key, "j"),
        )
        if baseline is not None:
            best = mended(best, IRODORI_RATE, baseline, measure, key, "j")
            report(key, "j", best, takes, baseline)
            said_ok = said_ok and best.good
            if said_ok:
                said = said_so_far(said, best.audio, IRODORI_RATE)
        edges = EdgeTrim(trim_lead=index > 0, trim_tail=index < len(pieces) - 1)
        samples = edges.push(resample_poly(best.audio, SAMPLE_RATE, IRODORI_RATE).astype(np.float32))
        if samples.size:
            pacing.sent(samples.size / SAMPLE_RATE)
            yield samples
        tail = edges.flush()
        if tail.size:
            pacing.sent(tail.size / SAMPLE_RATE)
            yield tail


def _stream_audio(
    segments: list[dict], lang: str, design: dict, cancelled=None, checked: bool = True, tally: bool = True,
    watch: ReplyWatch | None = None,
):
    ja = japanese_voice(lang, design)
    text = reply_text(segments, lang)
    key = str(design.get("key") or "voice")
    # She is speaking now: retries are paced so she neither starts late nor stops mid-reply.
    pacing = Pacing(live=True, first_budget_s=FIRST_BUDGET_S_JA if ja is not None else FIRST_BUDGET_S)
    # The whole reply as sent, judged once it ends: the live drift count (voice_watch.py).
    watch = watch or ReplyWatch(SAMPLE_RATE)
    if ja is not None:
        for samples in irodori_chunks(text, key, ja, RenderGuard(text, cancelled), streamed=True, checked=checked, pacing=pacing, watch=watch):
            watch.heard(samples)
            yield samples, "irodori"
    else:
        ref = english_reference(design)
        baseline = english_baseline(ref, checked)
        guard = RenderGuard(text, cancelled)
        for samples in clone_chunks(text, ref, lang, guard, STREAM_INTERVAL_S, key, baseline, streamed=True, pacing=pacing, watch=watch):
            watch.heard(samples)
            yield samples, "qwen"
    if tally:
        # Judged off the reply lock, so the next reply never waits on it.
        threading.Thread(target=count_reply, args=(key, lang, watch), name=f"drift {key}", daemon=True).start()


# Live replies per voice that went out off her pitch, judged whole (voice_watch.py): GET /v1/voice/drift.
drift = DriftTally(VOICES_DIR / "live-drift.json")


def count_reply(key: str, lang: str, watch: ReplyWatch) -> None:
    """Judge a finished live reply whole and count it; one voice.log line when it went out off her pitch.
    A measurement that throws is logged and not counted: the count must never cost her a reply."""
    try:
        verdict = watch.verdict()
    except Exception as exc:  # noqa: BLE001
        log_failure(f"voice-steady reply ({key})", exc)
        return
    if verdict is None:
        return
    drift.record(key, lang, verdict.ok, verdict.reason)
    if not verdict.ok:
        print(
            f"voice-steady reply-off: {key} {'ja' if lang == 'j' else 'en'} median={verdict.hz:.0f}Hz ({verdict.off_st:+.1f} st) "
            f"worst={verdict.worst_hz:.0f}Hz ({verdict.worst_st:+.1f} st) baseline={watch.baseline_hz:.0f}Hz reason={verdict.reason}",
            flush=True,
        )


def english_reference(design: dict) -> Path:
    try:
        target = float(design.get("pitchHz") or 0)
    except (TypeError, ValueError):
        target = 0.0
    return reference_for(str(design.get("key") or "voice"), str(design.get("description") or ""), target)


def shaper_for(delivery: dict | None) -> Shaper:
    """The delivery stage for a reply: mood pace, pitch and gain."""
    tempo, gain, semitones = clamp_delivery(delivery)
    return Shaper(tempo, semitones, gain, SAMPLE_RATE)


def shape_stream(pieces, delivery: dict | None):
    """Apply a reply's delivery to streamed (samples, engine) pieces."""
    shaper: Shaper | None = None
    used = "qwen"
    try:
        for samples, used in pieces:
            shaper = shaper or shaper_for(delivery)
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
    segments: list[dict], lang: str, design: dict, delivery: dict | None = None, cancelled=None, checked: bool = True
) -> tuple[np.ndarray, str]:
    """Render a whole reply. Returns audio and the engine used."""
    with tts_lock:
        audio, used = _synth_segments(segments, lang, design, cancelled, checked)
    # Shaping runs after both locks are released.
    shaper = shaper_for(delivery)
    return np.concatenate([shaper.push(audio), shaper.flush()]), used


def _synth_segments(segments: list[dict], lang: str, design: dict, cancelled=None, checked: bool = True) -> tuple[np.ndarray, str]:
    ja = japanese_voice(lang, design)
    text = reply_text(segments, lang)
    if ja is not None:
        chunks = list(irodori_chunks(text, str(design.get("key") or "voice"), ja, RenderGuard(text, cancelled), checked=checked))
        if not chunks:
            raise RuntimeError("Irodori produced no audio")
        return np.concatenate(chunks), "irodori"
    ref = english_reference(design)
    key = str(design.get("key") or "voice")
    return synth_clone(text, ref, lang, RenderGuard(text, cancelled), key, english_baseline(ref, checked)), "qwen"


def wav_bytes(samples: np.ndarray, rate: int = SAMPLE_RATE) -> bytes:
    pcm = (np.clip(samples, -1.0, 1.0) * 32767.0).astype(np.int16).tobytes()
    buf = io.BytesIO()
    with wave.open(buf, "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(rate)
        handle.writeframes(pcm)
    return buf.getvalue()


def log_failure(what: str, exc: BaseException) -> None:
    """A render that failed with a 500: the traceback goes to voice.log, so it can be found."""
    import traceback

    print(f"{what} failed: {exc!r}\n{''.join(traceback.format_exception(exc)).rstrip()}", flush=True)


def wait_baseline(lang: str, design: dict, ja: dict | None) -> Baseline | None:
    """Her baseline, measured now if it isn't yet (her model is loaded for it; it is measured in the
    background while the server is idle, so the caller must not count as activity). None when it
    can't be measured within BASELINE_WAIT_S."""
    key = str(design.get("key") or "voice")

    def lookup() -> Baseline | None:
        with tts_lock:
            if ja is not None:
                tts.get("irodori")
                return japanese_setup(key, ja)[2]
            tts.get("qwen")
            return english_baseline(english_reference(design))

    baseline = lookup()
    deadline = time.monotonic() + BASELINE_WAIT_S
    while baseline is None and time.monotonic() < deadline:
        time.sleep(0.5)
        baseline = lookup()
        if baseline is None and calibrator.failed(voice_name(lang, design)):
            break
    return baseline


def baseline_json(baseline: Baseline) -> dict:
    band = baseline.band
    return {
        "hz": round(baseline.hz, 1), "steady": True, "band_st": band.piece_st, "phrase_st": band.phrase_st,
        "contrast_st": band.contrast_st, "window_st": band.window_st, "lines": [round(x, 1) for x in baseline.lines],
    }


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

    def _stream(self, segments, lang, design, delivery=None, checked: bool = True, tally: bool = True) -> None:
        """Raw 16-bit mono PCM, sent in HTTP chunks as the model produces it."""
        pieces = stream_audio(segments, lang, design, delivery, self._client_gone, checked, tally)
        try:
            first, used = next(pieces)
        except StopIteration:
            self._json(500, {"error": "No audio"})
            return
        except RenderCut as cut:
            self._cut(cut)
            return
        except SpeechRefused as refused:
            self._json(refused.status, {"error": str(refused)})
            return
        except Exception as exc:  # noqa: BLE001 — the details go to voice.log
            log_failure("stream", exc)
            self._json(500, {"error": SERVER_ERROR})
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

    def _refused(self, method: str, path: str) -> bool:
        """Answers a request request_gate.py refuses (wrong Host, a browser, no token, wrong type)."""
        why = refusal(method, path, self.headers, PORT, VOICE_TOKEN)
        if why is None:
            return False
        self.close_connection = True
        self._json(why[0], {"error": why[1]})
        return True

    def do_GET(self) -> None:
        path = self.path.split("?", 1)[0]
        if self._refused("GET", path):
            return
        if path == "/v1/voice/drift":
            # Live replies that went out off her pitch, per voice and language (voice_watch.DriftTally).
            self._json(200, {"window": drift.window, "voices": drift.view()})
            return
        if path in ("/health", "/v1/models"):
            refresh_downloads()
            self._json(
                200,
                {
                    # Usable: the English voice's files are on disk (Japanese needs Irodori too).
                    "ok": qwen_files == "ready" and not qwen_status.startswith("failed"),
                    # The one speech model in memory right now (qwen, design, irodori or null).
                    "loaded": tts.key,
                    "model": QWEN_CLONE_ID,
                    "sample_rate": SAMPLE_RATE,
                    "qwen": qwen_status,
                    "qwen_model": QWEN_CLONE_ID,
                    "irodori": irodori_status,
                    "irodori_model": IRODORI_ID,
                    "stt": stt_status,
                    "stt_model": STT_ID,
                    "data": [{"id": QWEN_CLONE_ID, "object": "model"}],
                },
            )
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
        except Exception as exc:  # noqa: BLE001 — the details go to voice.log
            log_failure("transcribe", exc)
            self._json(500, {"error": SERVER_ERROR})
            return
        self._json(200, {"text": text, "lang": heard, "ms": ms, "wait_ms": wait_ms, "detected": detected})

    def _baseline(self) -> None:
        """POST /v1/voice/baseline?lang=en|ja with {design}: her baseline pitch and band for the
        pitch check, {hz, band_st, phrase_st, contrast_st, window_st}. A voice not measured yet is
        measured now (her model is loaded for it; a minute or two, once per voice) and the answer
        waits for it; 503 when it can't be measured. tools/checks/voice-steady.py reads it."""
        lang = "j" if (parse_qs(urlsplit(self.path).query).get("lang") or ["en"])[0] in ("j", "ja") else "en"
        length = self._length(200_000)
        if length is None:
            return
        try:
            payload = json.loads(self.rfile.read(length))
        except (json.JSONDecodeError, UnicodeError):
            payload = None
        design = payload.get("design") if isinstance(payload, dict) and isinstance(payload.get("design"), dict) else None
        if not STEADY:
            self._json(200, {"hz": 0, "steady": False})
            return
        try:
            ja = check_request(lang, design)
            baseline = wait_baseline(lang, design, ja)  # type: ignore[arg-type]
        except SpeechRefused as refused:
            self._json(refused.status, {"error": str(refused)})
            return
        except Exception as exc:  # noqa: BLE001 — the details go to voice.log
            log_failure("baseline", exc)
            self._json(500, {"error": SERVER_ERROR})
            return
        if baseline is None:
            self._json(503, {"error": "Her baseline couldn't be measured (see voice.log: voice-steady baseline failed)."})
            return
        self._json(200, baseline_json(baseline))

    def _design_body(self) -> tuple[str, dict | None, dict] | None:
        """?lang=en|ja and a JSON body with {design, …}: (lang, design, body), or None after answering 400."""
        lang = "j" if (parse_qs(urlsplit(self.path).query).get("lang") or ["en"])[0] in ("j", "ja") else "en"
        length = self._length(200_000)
        if length is None:
            return None
        try:
            payload = json.loads(self.rfile.read(length))
        except (json.JSONDecodeError, UnicodeError):
            payload = None
        if not isinstance(payload, dict):
            self._json(400, {"error": "A JSON body with {design} is required"})
            return None
        design = payload.get("design") if isinstance(payload.get("design"), dict) else None
        return lang, design, payload

    def _check(self) -> None:
        """POST /v1/voice/check?lang=en|ja with {design, lines?}: a few of the check tool's replies
        (voice_watch.CHECK_LINES, 4 by default) through the live streaming path, each judged whole
        against her baseline as tools/checks/voice-steady.py judges it. Not counted as live drift.
        Answers {agent, lang, baselineHz, off, of, lines: [{text, ok, reason, hz, offSt, worstSt}]}."""
        parsed = self._design_body()
        if parsed is None:
            return
        lang, design, payload = parsed
        if not STEADY:
            self._json(409, {"error": "The pitch check is off on this server (NEF_STEADY=0)."})
            return
        try:
            count = int(payload.get("lines") or 4)
        except (TypeError, ValueError):
            count = 4
        try:
            ja = check_request(lang, design)
            baseline = wait_baseline(lang, design, ja)  # type: ignore[arg-type]
            if baseline is None:
                self._json(503, {"error": BASELINE_ERROR})
                return
            rows = []
            for text in check_lines(lang, count):
                # A live reply waiting for the model goes before the next line.
                deadline = time.monotonic() + CHECK_YIELD_S
                while activity.active and time.monotonic() < deadline and not self._client_gone():
                    time.sleep(0.2)
                if self._client_gone():
                    self.close_connection = True
                    return
                watch = ReplyWatch(SAMPLE_RATE)
                with activity:
                    for _ in stream_audio([{"text": text}], lang, design, None, self._client_gone, True, tally=False, watch=watch):  # type: ignore[arg-type]
                        pass
                verdict = watch.verdict()
                if verdict is None:
                    continue
                rows.append({
                    "text": text, "ok": verdict.ok, "reason": verdict.reason, "hz": round(verdict.hz, 1),
                    "offSt": round(verdict.off_st, 2), "worstSt": round(verdict.worst_st, 2),
                })
        except RenderCut as cut:
            self._cut(cut)
            return
        except SpeechRefused as refused:
            self._json(refused.status, {"error": str(refused)})
            return
        except Exception as exc:  # noqa: BLE001 — the details go to voice.log
            log_failure("voice check", exc)
            self._json(500, {"error": SERVER_ERROR})
            return
        off = sum(not row["ok"] for row in rows)
        key = str(design.get("key") or "voice")  # type: ignore[union-attr]
        print(f"voice-steady check: {key} {'ja' if lang == 'j' else 'en'} {off} of {len(rows)} lines off", flush=True)
        self._json(200, {
            "agent": key, "lang": "ja" if lang == "j" else "en", "baselineHz": round(baseline.hz, 1),
            "off": off, "of": len(rows), "lines": rows,
        })

    def _recalibrate(self) -> None:
        """POST /v1/voice/recalibrate?lang=en|ja with {design}: measure her baseline again (as on first
        use: in the background while idle, a minute or two) and start her live drift count over. The
        baseline she had stays in use until the new one is in, and stays if it can't be measured (503).
        Answers her new baseline as /v1/voice/baseline does."""
        parsed = self._design_body()
        if parsed is None:
            return
        lang, design, _ = parsed
        if not STEADY:
            self._json(409, {"error": "The pitch check is off on this server (NEF_STEADY=0)."})
            return
        try:
            ja = check_request(lang, design)
            name = voice_name(lang, design)  # type: ignore[arg-type]
            calibrator.renew(name)
            print(f"voice-steady recalibrate: {name}", flush=True)
            # Starts the new measurement (her baseline before is answered meanwhile), then waits for it.
            wait_baseline(lang, design, ja)  # type: ignore[arg-type]
            baseline, fresh = calibrator.renewed(name, BASELINE_WAIT_S)
            if fresh:
                drift.forget(str(design.get("key") or "voice"), lang)  # type: ignore[union-attr]
        except SpeechRefused as refused:
            self._json(refused.status, {"error": str(refused)})
            return
        except Exception as exc:  # noqa: BLE001 — the details go to voice.log
            log_failure("recalibrate", exc)
            self._json(500, {"error": SERVER_ERROR})
            return
        if baseline is None or not fresh:
            self._json(503, {"error": BASELINE_ERROR})
            return
        self._json(200, baseline_json(baseline))

    def do_POST(self) -> None:
        path = self.path.split("?", 1)[0]
        if self._refused("POST", path):
            return
        if path == "/v1/voice/baseline":
            # Not counted as activity: it waits for the idle-time measurement it asked for.
            self._baseline()
            return
        if path in ("/v1/voice/recalibrate", "/v1/voice/check"):
            if not check_lock.acquire(blocking=False):
                self._json(409, {"error": "A voice check is already running."})
                return
            try:
                # Neither counts as activity while it waits for a baseline; each line a check speaks
                # does (inside _check).
                (self._recalibrate if path == "/v1/voice/recalibrate" else self._check)()
            finally:
                check_lock.release()
            return
        # Requests in flight keep a voice's baseline measurement (baselines.Calibrator) out of the way.
        with activity:
            self._post(path)

    def _post(self, path: str) -> None:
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

        if not isinstance(payload, dict):
            self._json(400, {"error": "Nothing to say"})
            return
        text = str(payload.get("input") or payload.get("text") or "").strip()[:LIMIT]
        # "j" is Japanese; anything else is English.
        lang = "j" if str(payload.get("lang_code") or payload.get("lang") or "").strip() == "j" else "en"
        if not text:
            self._json(400, {"error": "Nothing to say"})
            return

        segments = payload.get("segments")
        if not isinstance(segments, list) or not segments:
            segments = [{"text": text}]

        design = payload.get("design") if isinstance(payload.get("design"), dict) else None
        delivery = payload.get("delivery") if isinstance(payload.get("delivery"), dict) else None
        # "steady": false skips the pitch check for this request (tools/checks/voice-steady.py --raw);
        # "tally": false keeps a check's reply out of the live drift count (voice_watch.py).
        checked = payload.get("steady") is not False
        tally = payload.get("tally") is not False
        try:
            check_request(lang, design)
        except SpeechRefused as refused:
            self._json(refused.status, {"error": str(refused)})
            return
        if path == "/v1/audio/stream":
            self._stream(segments, lang, design, delivery, checked, tally)
            return

        started = time.perf_counter()
        try:
            audio, used = synth_segments(segments, lang, design, delivery, cancelled=self._client_gone, checked=checked)  # type: ignore[arg-type]
            body = wav_bytes(audio)
        except RenderCut as cut:
            self._cut(cut)
            return
        except SpeechRefused as refused:
            self._json(refused.status, {"error": str(refused)})
            return
        except Exception as exc:  # noqa: BLE001 — the details go to voice.log
            log_failure("speech", exc)
            self._json(500, {"error": SERVER_ERROR})
            return
        wall_ms = str(round((time.perf_counter() - started) * 1000))
        self._send(200, body, "audio/wav", {"x-speech-ms": wall_ms, "x-speech-lang": lang, "x-speech-engine": used})


if __name__ == "__main__":
    watch_parent()
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    # Only once the port is ours: a second server that couldn't bind never touches the first one's token.
    token_file = Path(__file__).resolve().parents[2] / "data" / "voice-token"
    publish_token(token_file, VOICE_TOKEN)
    import atexit
    import signal

    atexit.register(withdraw_token, token_file, VOICE_TOKEN)

    def _stopped(signum: int, _frame: object) -> None:
        # SIGTERM (the Mac app stopping it) skips atexit: take the token back, then end as SIGTERM always did.
        withdraw_token(token_file, VOICE_TOKEN)
        signal.signal(signum, signal.SIG_DFL)
        os.kill(os.getpid(), signum)

    signal.signal(signal.SIGTERM, _stopped)
    print(f"Voice server on http://{HOST}:{PORT}", flush=True)
    server.serve_forever()
