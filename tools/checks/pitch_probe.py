"""Partial-drift probes for tools/checks/voice-steady.py: a real piece with one sentence moved to
another pitch (or made quiet and low), the shape of the owner's report ("part of a sentence sounds
like someone else, the next is fine").

pitch_shift keeps the length: resample (pitch and length change together), then WSOLA back to the
original length. Rough to the ear, but its pitch is exactly what a pitch tracker should see.
"""

from __future__ import annotations

import numpy as np
from scipy.signal import resample_poly


def wsola(x: np.ndarray, factor: float, rate: int) -> np.ndarray:
    """Time-stretch x to len(x) x factor, pitch unchanged."""
    win = int(0.03 * rate)
    hop_out = win // 2
    hop_in = hop_out / factor
    tol = int(0.01 * rate)
    window = np.hanning(win).astype(np.float32)
    n_out = int(len(x) * factor)
    out = np.zeros(n_out + win, dtype=np.float32)
    norm = np.zeros(n_out + win, dtype=np.float32)
    prev: np.ndarray | None = None
    pos_in = 0.0
    for pos_out in range(0, n_out, hop_out):
        centre = int(pos_in)
        lo, hi = max(0, centre - tol), min(len(x) - win, centre + tol)
        if hi <= lo:
            break
        if prev is None:
            best = max(0, min(centre, len(x) - win))
        else:
            # The candidate that best continues what was just written.
            candidates = np.arange(lo, hi)
            best = int(candidates[int(np.argmax([float(np.dot(x[c : c + hop_out], prev)) for c in candidates]))])
        out[pos_out : pos_out + win] += x[best : best + win] * window
        norm[pos_out : pos_out + win] += window
        prev = x[best + hop_out : best + 2 * hop_out]
        if prev.size < hop_out:
            break
        pos_in += hop_in
    norm[norm < 1e-3] = 1.0
    return (out / norm)[:n_out]


def pitch_shift(x: np.ndarray, semitones: float, rate: int) -> np.ndarray:
    """x at another pitch, the same length."""
    ratio = 2 ** (semitones / 12)
    y = resample_poly(x, int(round(1000 / ratio)), 1000).astype(np.float32)
    y = wsola(y, len(x) / max(1, len(y)), rate)
    if y.size < x.size:
        y = np.pad(y, (0, x.size - y.size))
    return y[: x.size]


def moved(audio: np.ndarray, rate: int, start_s: float, length_s: float, semitones: float, gain: float = 1.0) -> np.ndarray:
    """audio with [start, start + length) moved `semitones` and scaled by `gain`, 20 ms crossfades."""
    a, b = int(start_s * rate), int((start_s + length_s) * rate)
    out = audio.copy()
    middle = pitch_shift(audio[a:b], semitones, rate) * gain
    fade = min(int(0.02 * rate), middle.size // 2)
    if fade:
        ramp = np.linspace(0, 1, fade, dtype=np.float32)
        middle[:fade] = middle[:fade] * ramp + audio[a : a + fade] * (1 - ramp)
        middle[-fade:] = middle[-fade:] * ramp[::-1] + audio[b - fade : b] * (1 - ramp[::-1])
    out[a:b] = middle
    return out


# The probes the check must catch: the middle sentence of three moved this far (semitones, level).
PROBES = ((4, 1.0), (5, 1.0), (7, 1.0), (11, 1.0), (-4, 1.0), (-6, 0.4))


def triples(takes: list[np.ndarray], rate: int, pause_s: float = 0.25) -> list[tuple[np.ndarray, float, float]]:
    """Three of her takes in a row as one piece: (audio, middle start, middle length)."""
    gap = np.zeros(int(pause_s * rate), dtype=np.float32)
    out = []
    for i in range(len(takes) - 2):
        first, middle, last = takes[i : i + 3]
        out.append((np.concatenate([first, gap, middle, gap, last]), (first.size + gap.size) / rate, middle.size / rate))
    return out
