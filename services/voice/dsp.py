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


# A 10 ms frame whose peak stays under this is silence (the clone's quiet
# floor sits around -70 to -85 dBFS; soft speech and breaths are well above).
SILENCE_PEAK = 10 ** (-60 / 20)


class EdgeTrim:
    """Streaming trim of the silence at a rendered piece's edges, so pieces
    joined with a fixed gap pause like one sentence after another instead of
    stacking the model's own lead-in and tail silence (joins ran 0.6-1 s).

    push() returns audio to play now; flush() at the piece's end returns its
    tail silence, capped to `keep_tail_s`. With `trim_lead`, silence before
    the first sound is cut to `keep_lead_s`. Silence inside the piece is kept
    as rendered: a silent run is only held back until sound follows it.
    """

    def __init__(
        self,
        trim_lead: bool,
        trim_tail: bool,
        keep_lead_s: float = 0.04,
        keep_tail_s: float = 0.1,
        rate: int = SAMPLE_RATE,
    ) -> None:
        self.frame = max(1, rate // 100)
        self.in_lead = trim_lead
        self.trim_tail = trim_tail
        self.keep_lead = int(rate * keep_lead_s)
        self.keep_tail = int(rate * keep_tail_s)
        self.held = np.zeros(0, dtype=np.float32)

    def _first_last_sound(self, x: np.ndarray) -> tuple[int, int] | None:
        loud = np.abs(x) > SILENCE_PEAK
        if not loud.any():
            return None
        idx = np.flatnonzero(loud)
        # Snap to frame edges so a lone sample doesn't decide where speech starts.
        return int(idx[0]) // self.frame * self.frame, min(x.size, (int(idx[-1]) // self.frame + 1) * self.frame)

    def push(self, samples: np.ndarray) -> np.ndarray:
        x = np.concatenate([self.held, np.asarray(samples, dtype=np.float32).reshape(-1)])
        span = self._first_last_sound(x)
        if span is None:
            # All silence so far: in the lead keep only the last bit, else hold it all.
            if self.in_lead:
                self.held = x[x.size - min(x.size, self.keep_lead) :]
            elif self.trim_tail:
                self.held = x
            else:
                self.held = x[:0]
                return x
            return x[:0]
        first, last = span
        if self.in_lead:
            x, last = x[max(0, first - self.keep_lead) :], last - max(0, first - self.keep_lead)
            self.in_lead = False
        if not self.trim_tail:
            self.held = x[:0]
            return x
        self.held = x[last:]
        return x[:last]

    def flush(self) -> np.ndarray:
        tail = self.held if not self.trim_tail else self.held[: self.keep_tail]
        self.held = np.zeros(0, dtype=np.float32)
        return tail if not self.in_lead else tail[:0]


F0_MIN_HZ = 70.0
F0_MAX_HZ = 1000.0


def median_f0(audio: np.ndarray, rate: int = SAMPLE_RATE) -> float:
    """Median pitch of voiced frames, by autocorrelation. 0 if nothing is voiced.

    The search reaches 1 kHz, and each frame takes the shortest lag whose
    correlation is close to the best one. Autocorrelation peaks at every
    multiple of the period, so a search capped at 400 Hz reads a 530 Hz voice
    as 265 Hz (an octave low): that is how Sonora's first reference, chosen
    as "closest to 300 Hz", came out at ~530 Hz.
    """
    audio = np.asarray(audio, dtype=np.float32).reshape(-1)
    frame, hop = int(rate * 0.04), int(rate * 0.01)
    lo, hi = max(2, int(rate / F0_MAX_HZ)), int(rate / F0_MIN_HZ)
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
        # Normalise for the shrinking overlap so long lags aren't favoured or penalised.
        norm = corr[lo:hi] / (frame - np.arange(lo, hi))
        best = float(norm.max())
        if best <= 0 or corr[lo + int(np.argmax(norm))] / corr[0] <= 0.45:
            continue
        # Local maxima within 10% of the best: the first one is the period.
        peaks = np.where((norm[1:-1] >= norm[:-2]) & (norm[1:-1] >= norm[2:]) & (norm[1:-1] >= 0.9 * best))[0] + 1
        lag = lo + int(peaks[0] if peaks.size else np.argmax(norm))
        pitches.append(rate / lag)
    return float(np.median(pitches)) if pitches else 0.0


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
