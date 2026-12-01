"""Keep Kokoro (and, when available, Qwen3-TTS VoiceDesign) loaded and serve
OpenAI-shaped speech for the Nefarith hub.

Requests may carry `segments`: [{text, speed, instruct}]. Each segment is one
mood run of a reply. Kokoro uses `speed`; Qwen uses `instruct`, a plain-language
voice description plus mood. Segments are joined with a short pause.

Requests may also carry `delivery`: {tempo, gain}, the reply's mood as pace
and volume. Every engine takes the gain. Kokoro already speaks at the mood's
pace (its segment speeds); the Qwen clone can't take a speed or a style
instruction, so its audio is time-stretched to the tempo, pitch kept, which
leaves the voice itself untouched.
"""

from __future__ import annotations

import io
import json
import os
import threading
import time
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import numpy as np

# Versioned code lives here; HF cache + wav clips live under tmp/kokoro.
CODE_ROOT = Path(__file__).resolve().parent
ROOT = Path(os.environ.get("NEF_KOKORO_HOME", Path(__file__).resolve().parents[2] / "tmp" / "kokoro"))
ROOT.mkdir(parents=True, exist_ok=True)
os.environ.setdefault("HF_HOME", str(ROOT / "hf-home"))
os.environ.setdefault("HF_HUB_CACHE", str(ROOT / "hf-home" / "hub"))

from mlx_audio.tts.utils import load_model  # noqa: E402
from mlx_audio.utils import get_model_path  # noqa: E402

HOST = "127.0.0.1"
PORT = int(os.environ.get("NEF_KOKORO_PORT", "8792"))
MODEL_ID = os.environ.get("NEF_KOKORO_MODEL", "mlx-community/Kokoro-82M-bf16")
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

print(f"Loading {MODEL_ID}…", flush=True)
model = load_model(MODEL_ID)
SAMPLE_RATE = int(getattr(model, "sample_rate", None) or 24000)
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
    """Step a model generator one chunk at a time under the model lock."""
    try:
        while True:
            with lock:
                try:
                    item = next(gen)
                except StopIteration:
                    return
            yield item
    finally:
        gen.close()
print(f"Kokoro ready rate={SAMPLE_RATE}", flush=True)

QWEN_ID = os.environ.get("NEF_QWEN_MODEL", "mlx-community/Qwen3-TTS-12Hz-1.7B-VoiceDesign-6bit")
# Replies are cloned from one designed reference per character, so a voice
# never changes mid-reply or between replies.
# 4-bit: about 25% faster per second of audio than 8-bit, same voice match (measured 29 Nov 2026).
QWEN_CLONE_ID = os.environ.get("NEF_QWEN_CLONE_MODEL", "mlx-community/Qwen3-TTS-12Hz-0.6B-Base-4bit")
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
qwen = None
qwen_clone = None
qwen_status = "off" if os.environ.get("NEF_QWEN", "1") == "0" else "loading"


def load_qwen() -> None:
    """Load the clone model that speaks every reply. VoiceDesign loads only when
    a new character voice must be designed, then is released (it is ~2 GB and
    the saved references make it unnecessary day to day)."""
    global qwen_clone, qwen_status
    try:
        get_model_path(QWEN_CLONE_ID)  # download (first run) outside the lock
        with lock:
            clone = load_model(QWEN_CLONE_ID)
        qwen_clone = clone
        qwen_status = "ready"
        print(f"Qwen3-TTS ready (clone {QWEN_CLONE_ID})", flush=True)
    except Exception as exc:  # noqa: BLE001 — keep Kokoro serving if Qwen can't load
        qwen_status = f"failed: {exc}"
        print(f"Qwen3-TTS unavailable, using Kokoro: {exc}", flush=True)


def designer():
    """Load VoiceDesign for a one-off reference design. Caller releases it."""
    global qwen
    if qwen is None:
        print(f"Loading {QWEN_ID} to design a voice…", flush=True)
        get_model_path(QWEN_ID)
        with lock:
            if qwen is None:  # another request may have loaded it while we waited
                qwen = load_model(QWEN_ID)
    return qwen


def release_designer() -> None:
    global qwen
    if qwen is None:
        return
    import gc

    import mlx.core as mx

    qwen = None
    gc.collect()
    with lock:
        mx.clear_cache()
    print("Released VoiceDesign", flush=True)


if qwen_status == "loading":
    threading.Thread(target=load_qwen, daemon=True).start()

# Speech-to-text for the owner's voice. Loads in the background like Qwen and
# shares the model lock, so a transcription never runs on the GPU at the same
# time as a render.
STT_ID = os.environ.get("NEF_STT_MODEL", "mlx-community/Qwen3-ASR-0.6B-8bit")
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

        get_model_path(STT_ID)  # download (first run) outside the lock
        with lock:
            stt_model = load_stt_model(STT_ID)
            # Warm up so the first real request isn't slowed by kernel compiles.
            stt_model.generate(np.zeros(STT_RATE, dtype=np.float32), **stt_lang_kwargs("en"))
        stt = stt_model
        stt_status = "ready"
        print(f"Transcription ready ({STT_ID})", flush=True)
    except Exception as exc:  # noqa: BLE001 — speech still works without it
        stt_status = f"failed: {exc}"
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


def transcribe(samples: np.ndarray, lang: str | None) -> tuple[str, str | None, int, int]:
    """Return text, the language heard (en/ja, else None), and the ms spent
    waiting for the model lock and running the model."""
    if float(np.max(np.abs(samples))) < STT_SILENCE_PEAK:
        return "", lang, 0, 0
    kwargs = stt_lang_kwargs(lang)
    if "whisper" not in STT_ID.lower():
        # Bound decoding so a repetition loop can't hold the lock: ~10 tokens/s
        # of audio is well above normal speech in either language.
        kwargs["max_tokens"] = 32 + int(samples.size / STT_RATE * 10)
    queued = time.perf_counter()
    with lock:
        started = time.perf_counter()
        result = stt.generate(samples, **kwargs)  # type: ignore[union-attr]
        done = time.perf_counter()
    heard = getattr(result, "language", None) or ""
    if isinstance(heard, (list, tuple)):  # Qwen3-ASR reports one language per chunk
        heard = heard[0] if heard else ""
    heard = str(heard).strip().lower()
    heard_code = {"english": "en", "japanese": "ja", "en": "en", "ja": "ja"}.get(heard)
    wait_ms, ms = round((started - queued) * 1000), round((done - started) * 1000)
    return str(result.text or "").strip(), lang or heard_code, ms, wait_ms


if stt_status == "loading":
    threading.Thread(target=load_stt, daemon=True).start()


def clamp_speed(value: object) -> float:
    try:
        speed = float(value)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return DEFAULT_SPEED
    return max(0.5, min(2.0, speed))


def synth(text: str, voice: str, lang: str, speed: float = DEFAULT_SPEED) -> np.ndarray:
    chunks = list(synth_chunks(text, voice, lang, speed))
    if not chunks:
        raise RuntimeError("Kokoro produced no audio")
    return np.concatenate(chunks)


def synth_chunks(text: str, voice: str, lang: str, speed: float = DEFAULT_SPEED):
    """Kokoro audio one model chunk at a time (about a sentence group each)."""
    for result in locked(model.generate(text=text, voice=voice, lang_code=lang, speed=speed)):
        yield np.asarray(result.audio, dtype=np.float32).reshape(-1)


def median_f0(audio: np.ndarray, rate: int = 24000) -> float:
    """Median pitch of voiced frames, by autocorrelation. 0 if nothing is voiced."""
    frame, hop = int(rate * 0.04), int(rate * 0.01)
    lo, hi = int(rate / 400), int(rate / 70)
    level = np.sqrt(np.mean(audio**2)) if audio.size else 0.0
    pitches: list[float] = []
    for start in range(0, max(0, audio.size - frame), hop):
        x = audio[start : start + frame]
        if np.sqrt(np.mean(x**2)) < 0.5 * level:
            continue
        x = x - x.mean()
        corr = np.correlate(x, x, mode="full")[frame - 1 :]
        if corr[0] <= 0:
            continue
        lag = lo + int(np.argmax(corr[lo:hi]))
        if corr[lag] / corr[0] > 0.45:
            pitches.append(rate / lag)
    return float(np.median(pitches)) if pitches else 0.0


def reference_for(key: str, description: str, target_hz: float = 0.0) -> Path:
    """Design (once) and return the reference clip for a character's voice.

    With a target pitch, every seed is tried and the candidate closest to the
    target wins, which keeps the cast's voices apart. Without one, the first
    candidate above MIN_REF_F0_HZ wins.
    """
    import hashlib

    import mlx.core as mx

    digest = hashlib.sha1(f"{description}|{target_hz:.0f}".encode()).hexdigest()[:10]
    safe_key = "".join(ch for ch in key if ch.isalnum() or ch in "-_")[:40] or "voice"
    path = VOICES_DIR / f"{safe_key}-{digest}.wav"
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


def synth_clone(text: str, ref: Path, lang: str) -> np.ndarray:
    chunks = [
        np.asarray(r.audio, dtype=np.float32).reshape(-1)
        for r in locked(
            qwen_clone.generate(  # type: ignore[union-attr]
                text=text,
                ref_audio=str(ref),
                ref_text=REF_TEXT,
                lang_code="japanese" if lang == "j" else "english",
                split_pattern="",
            )
        )
    ]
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
):
    """Yield float32 audio pieces as the model produces them, plus the engine used.

    Qwen streams roughly every STREAM_INTERVAL_S of audio, so playback can
    start long before a clip finishes rendering. Kokoro yields per model chunk.
    The reply lock is held for the whole clip so replies never interleave; the
    model lock only while a chunk renders, never while it is being sent.
    """
    with tts_lock:
        yield from shape_stream(_stream_audio(segments, engine, voice, lang, speed, design), delivery)


def _stream_audio(
    segments: list[dict], engine: str, voice: str, lang: str, speed: float, design: dict | None
):
    if engine == "qwen" and qwen_clone is not None and design:
        text = " ".join(str(seg.get("text") or "").strip() for seg in segments).strip()[:LIMIT]
        if not text:
            raise RuntimeError("Nothing to say")
        try:
            target = float(design.get("pitchHz") or 0)
        except (TypeError, ValueError):
            target = 0.0
        ref = reference_for(str(design.get("key") or "voice"), str(design.get("description") or ""), target)
        for result in locked(
            qwen_clone.generate(
                text=text,
                ref_audio=str(ref),
                ref_text=REF_TEXT,
                lang_code="japanese" if lang == "j" else "english",
                split_pattern="",
                stream=True,
                streaming_interval=STREAM_INTERVAL_S,
            )
        ):
            yield np.asarray(result.audio, dtype=np.float32).reshape(-1), "qwen"
        return
    gap = np.zeros(int(SAMPLE_RATE * SEGMENT_GAP_S), dtype=np.float32)
    first = True
    for segment in segments:
        text = str(segment.get("text") or "").strip()[:LIMIT]
        if not text:
            continue
        if not first:
            yield gap, "kokoro"
        first = False
        produced = False
        for chunk in synth_chunks(text, voice=voice, lang=lang, speed=clamp_speed(segment.get("speed", speed))):
            produced = True
            yield chunk, "kokoro"
        if not produced:
            raise RuntimeError("Kokoro produced no audio")


def clamp_delivery(value: object) -> tuple[float, float]:
    """(tempo, gain) from a request's `delivery`. Anything missing or odd means no change."""
    if not isinstance(value, dict):
        return 1.0, 1.0

    def number(key: str) -> float:
        try:
            n = float(value.get(key, 1.0))  # type: ignore[arg-type]
        except (TypeError, ValueError):
            return 1.0
        return n if np.isfinite(n) else 1.0

    return max(0.7, min(1.3, number("tempo"))), max(0.2, min(1.0, number("gain")))


class Stretcher:
    """Streaming WSOLA time stretch: changes pace, keeps pitch, so the voice stays hers.

    Feed audio with push() as it renders and call flush() at the end. Output
    length is about input / tempo. Frames are 40 ms with 50% overlap; each one
    is taken from within +-10 ms of its ideal spot, wherever it best continues
    the previous frame, so pitch periods line up and nothing warbles.
    """

    FRAME = 960
    HOP = 480
    SEEK = 240

    def __init__(self, tempo: float) -> None:
        self.tempo = tempo
        n = np.arange(self.FRAME)
        # Periodic Hann: at 50% overlap the windows sum to exactly 1.
        self.window = (0.5 - 0.5 * np.cos(2 * np.pi * n / self.FRAME)).astype(np.float32)
        self.buf = np.zeros(0, dtype=np.float32)
        self.pos = 0.0  # ideal start of the next frame, in buf samples
        self.prev: int | None = None  # start of the last frame used, in buf samples
        self.acc = np.zeros(self.FRAME, dtype=np.float32)
        self.taken = 0  # samples pushed in
        self.given = 0  # samples handed out

    def _run(self, end: int) -> np.ndarray:
        out: list[np.ndarray] = []
        while True:
            ideal = int(round(self.pos))
            if ideal >= end:
                break
            if self.prev is None:
                start = ideal
                need = start + self.FRAME
            else:
                lo = max(0, ideal - self.SEEK)
                hi = ideal + self.SEEK
                natural = self.prev + self.HOP
                need = max(hi, natural) + self.FRAME
            if need > self.buf.size:
                break
            if self.prev is not None:
                template = self.buf[natural : natural + self.FRAME]
                region = self.buf[lo : hi + self.FRAME]
                start = lo + int(np.argmax(np.correlate(region, template, "valid")))
            self.acc += self.buf[start : start + self.FRAME] * self.window
            out.append(self.acc[: self.HOP].copy())
            self.acc = np.concatenate([self.acc[self.HOP :], np.zeros(self.HOP, dtype=np.float32)])
            self.prev = start
            self.pos += self.HOP * self.tempo
        # Drop input no later frame can reach.
        if self.prev is not None:
            drop = max(0, min(self.prev + self.HOP, int(self.pos) - self.SEEK))
            if drop:
                self.buf = self.buf[drop:]
                self.pos -= drop
                self.prev -= drop
        return np.concatenate(out) if out else np.zeros(0, dtype=np.float32)

    def push(self, samples: np.ndarray) -> np.ndarray:
        samples = np.asarray(samples, dtype=np.float32).reshape(-1)
        self.taken += samples.size
        self.buf = np.concatenate([self.buf, samples])
        out = self._run(self.buf.size)
        self.given += out.size
        return out

    def flush(self) -> np.ndarray:
        end = self.buf.size
        self.buf = np.concatenate([self.buf, np.zeros(self.FRAME + 2 * self.SEEK + self.HOP, dtype=np.float32)])
        tail = np.concatenate([self._run(end), self.acc[: self.HOP]])
        # The padding only finishes the last frames; don't hand back its silence.
        want = max(0, int(round(self.taken / self.tempo)) - self.given)
        return tail[:want]


def stretch(samples: np.ndarray, tempo: float) -> np.ndarray:
    if abs(tempo - 1.0) < 0.005:
        return samples
    s = Stretcher(tempo)
    return np.concatenate([s.push(samples), s.flush()])


def shape_stream(pieces, delivery: dict | None):
    """Apply a reply's delivery to streamed (samples, engine) pieces."""
    tempo, gain = clamp_delivery(delivery)
    stretcher: Stretcher | None = None
    try:
        for samples, used in pieces:
            # Kokoro already speaks at the mood's pace (segment speed).
            if used == "qwen" and abs(tempo - 1.0) >= 0.005:
                stretcher = stretcher or Stretcher(tempo)
                samples = stretcher.push(samples)
            yield samples * gain, used
        if stretcher is not None:
            yield stretcher.flush() * gain, "qwen"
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
) -> tuple[np.ndarray, str]:
    """Render a reply. Returns audio and the engine used.

    With a voice design and Qwen loaded, the text is cloned from that
    character's reference in one pass. Otherwise Kokoro renders each mood run
    at its own pace and the runs are joined.
    """
    with tts_lock:
        audio, used = _synth_segments(segments, engine, voice, lang, speed, design)
    tempo, gain = clamp_delivery(delivery)
    if used == "qwen":
        audio = stretch(audio, tempo)
    return audio * gain, used


def _synth_segments(
    segments: list[dict], engine: str, voice: str, lang: str, speed: float, design: dict | None
) -> tuple[np.ndarray, str]:
    if engine == "qwen" and qwen_clone is not None and design:
        text = " ".join(str(seg.get("text") or "").strip() for seg in segments).strip()[:LIMIT]
        if not text:
            raise RuntimeError("Nothing to say")
        try:
            target = float(design.get("pitchHz") or 0)
        except (TypeError, ValueError):
            target = 0.0
        ref = reference_for(str(design.get("key") or "voice"), str(design.get("description") or ""), target)
        return synth_clone(text, ref, lang), "qwen"
    # Kokoro: each mood run at its own pace, joined with a short pause.
    gap = np.zeros(int(SAMPLE_RATE * SEGMENT_GAP_S), dtype=np.float32)
    parts: list[np.ndarray] = []
    for segment in segments:
        text = str(segment.get("text") or "").strip()[:LIMIT]
        if not text:
            continue
        parts.append(synth(text, voice=voice, lang=lang, speed=clamp_speed(segment.get("speed", speed))))
        parts.append(gap)
    if not parts:
        raise RuntimeError("Nothing to say")
    return np.concatenate(parts[:-1]), "kokoro"


def wav_bytes(samples: np.ndarray) -> bytes:
    pcm = (np.clip(samples, -1.0, 1.0) * 32767.0).astype(np.int16).tobytes()
    buf = io.BytesIO()
    with wave.open(buf, "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(SAMPLE_RATE)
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
        pieces = stream_audio(segments, engine, voice, lang, speed, design, delivery)
        try:
            first, used = next(pieces)
        except StopIteration:
            self._json(500, {"error": "No audio"})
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
            for samples, _ in pieces:
                write(samples)
            self.wfile.write(b"0\r\n\r\n")
            self.wfile.flush()
        except OSError:
            # The hub stopped listening (owner interrupted) or stalled past the
            # socket timeout; drop the connection and release the reply.
            self.close_connection = True
            pieces.close()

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
                    "ok": True,
                    "model": MODEL_ID,
                    "sample_rate": SAMPLE_RATE,
                    "default_voice": DEFAULT_VOICE,
                    "qwen": qwen_status,
                    "qwen_model": QWEN_ID,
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
        """POST /v1/audio/transcribe[?lang=en|ja] with a 16 kHz mono 16-bit WAV body.

        Replies {text, lang, ms, wait_ms}: `lang` is the hint, else the language
        heard (en/ja, or null); `ms` is model time and `wait_ms` time spent
        queued behind other model work. Leave `lang` off to auto-detect: a
        hint that doesn't match the speech makes the model translate rather
        than transcribe. The audio is never written to disk.
        """
        query = parse_qs(urlsplit(self.path).query)
        lang = (query.get("lang") or [""])[0].strip().lower() or None
        if lang is not None and lang not in STT_LANGS:
            self.close_connection = True
            self._json(400, {"error": "lang must be en or ja"})
            return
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
            text, heard, ms, wait_ms = transcribe(samples, lang)
        except Exception as exc:  # noqa: BLE001 — surface model errors to the hub
            self._json(500, {"error": str(exc)})
            return
        self._json(200, {"text": text, "lang": heard, "ms": ms, "wait_ms": wait_ms})

    def do_POST(self) -> None:
        path = self.path.split("?", 1)[0]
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
                segments, engine=engine, voice=voice, lang=lang, speed=speed, design=design, delivery=delivery
            )
            body = wav_bytes(audio)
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
    if os.environ.get("NEF_KOKORO_WRITE_CLIPS", "1") == "1":
        write_cast_clips()
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    print(f"Kokoro listen page on http://{HOST}:{PORT}", flush=True)
    server.serve_forever()
