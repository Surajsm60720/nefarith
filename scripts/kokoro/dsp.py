"""Delivery DSP for the speech server: pace, pitch and volume for a reply's mood.

Pure numpy (plus soxr, already installed with mlx-audio), with no model
imports, so the voice lab and the tests can use exactly what the server runs.

Everything streams: push() audio as the model renders it, flush() at the end.
Output is continuous across push() boundaries, so a streamed reply sounds the
same as one rendered whole.
"""

from __future__ import annotations

import numpy as np

SAMPLE_RATE = 24000
# Shifts beyond this start to change who is speaking (formants move with pitch).
MAX_SEMITONES = 3.0
# Qwen peaks around 0.5 (0.8 at most) and Kokoro lower, so a mood may be up to
# ~3 dB louder; the soft limiter bends the rare peak that would pass full scale.
MAX_GAIN = 1.4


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


KNEE = 0.9


def soft_limit(x: np.ndarray) -> np.ndarray:
    """Leave everything under KNEE alone; bend anything above it smoothly
    under full scale. Stateless, so it is the same in every chunk. It only
    acts on the rare overshoot a resample can ring up from near-full-scale
    audio, where a hard clip would crackle."""
    over = np.abs(x) > KNEE
    if not over.any():
        return x
    y = x.copy()
    a = np.abs(x[over])
    y[over] = np.sign(x[over]) * (KNEE + (1 - KNEE) * np.tanh((a - KNEE) / (1 - KNEE)))
    return y


class Shaper:
    """A reply's delivery as one streaming stage: tempo (pace, pitch kept),
    semitones (pitch, pace kept) and gain.

    Pitch is WSOLA to tempo/ratio, then a resample by the pitch ratio: the
    resample restores the pace and moves the pitch. Formants move with it, so
    keep shifts small (a semitone or two) or the voice stops sounding like her.
    """

    def __init__(self, tempo: float = 1.0, semitones: float = 0.0, gain: float = 1.0, rate: int = SAMPLE_RATE) -> None:
        self.ratio = float(2.0 ** (semitones / 12.0))
        self.gain = float(gain)
        stretch_by = tempo / self.ratio
        self.stretcher = Stretcher(stretch_by) if abs(stretch_by - 1.0) >= 0.005 else None
        self.resampler = None
        if abs(semitones) >= 0.05:
            import soxr

            self.resampler = soxr.ResampleStream(rate * self.ratio, rate, 1, dtype="float32", quality="HQ")

    @property
    def active(self) -> bool:
        return self.stretcher is not None or self.resampler is not None or abs(self.gain - 1.0) >= 0.005

    def push(self, samples: np.ndarray) -> np.ndarray:
        out = np.asarray(samples, dtype=np.float32).reshape(-1)
        if self.stretcher is not None:
            out = self.stretcher.push(out)
        if self.resampler is not None:
            out = self.resampler.resample_chunk(out)
        return self._finish(out)

    def _finish(self, out: np.ndarray) -> np.ndarray:
        out = (out * self.gain).astype(np.float32, copy=False)
        # A cut alone never overshoots; reshaped or boosted audio goes through the limiter.
        reshaped = self.stretcher is not None or self.resampler is not None
        return soft_limit(out) if reshaped or self.gain > 1.0 else out

    def flush(self) -> np.ndarray:
        out = self.stretcher.flush() if self.stretcher is not None else np.zeros(0, dtype=np.float32)
        if self.resampler is not None:
            out = self.resampler.resample_chunk(out, last=True)
        return self._finish(out)


def shape(samples: np.ndarray, tempo: float = 1.0, semitones: float = 0.0, gain: float = 1.0) -> np.ndarray:
    """Whole-clip version of Shaper."""
    shaper = Shaper(tempo, semitones, gain)
    return np.concatenate([shaper.push(samples), shaper.flush()])


def stretch(samples: np.ndarray, tempo: float) -> np.ndarray:
    if abs(tempo - 1.0) < 0.005:
        return samples
    s = Stretcher(tempo)
    return np.concatenate([s.push(samples), s.flush()])


def clamp_delivery(value: object) -> tuple[float, float, float]:
    """(tempo, gain, semitones) from a request's `delivery`. Anything missing or odd means no change."""
    if not isinstance(value, dict):
        return 1.0, 1.0, 0.0

    def number(key: str, default: float) -> float:
        try:
            n = float(value.get(key, default))  # type: ignore[arg-type]
        except (TypeError, ValueError):
            return default
        return n if np.isfinite(n) else default

    return (
        max(0.7, min(1.3, number("tempo", 1.0))),
        max(0.2, min(MAX_GAIN, number("gain", 1.0))),
        max(-MAX_SEMITONES, min(MAX_SEMITONES, number("pitch", 0.0))),
    )
