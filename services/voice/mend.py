"""Bring an off-pitch take back to her voice (25 Dec, the owner's pick: option 2 of the pitch fix).

When every take of a piece misses her band and there is no time for another, the closest one used to
go out as it was: a sentence or two a few semitones low, and muddier for it. Now the stretch that
missed is moved back by the WORLD vocoder (pyworld), which changes pitch while keeping the spectral
envelope, so she keeps her own timbre instead of sounding sped up or slowed down. Only the stretch the
check blamed is moved (the whole take when the piece itself is off), with short ramps at its edges, and
the rest of the take is her original audio. The mended take is judged again and sent only if it is
now closer than the original.
"""

from __future__ import annotations

from typing import Callable

import numpy as np

from dsp import median_f0
from steady import Take, Verdict, rank

# Never move a take further than this: past it the mended voice sounds processed, and a take that far
# out is better retried than mended.
MAX_SHIFT_ST = 6.0
# Smaller moves aren't worth the vocoder's touch.
MIN_SHIFT_ST = 0.5
FRAME_MS = 5.0
RAMP_S = 0.08
FADE_S = 0.03


def semitone_ratio(st: float) -> float:
    return float(2.0 ** (st / 12.0))


def shift_stretch(audio: np.ndarray, rate: int, st: float, start_s: float = 0.0, end_s: float | None = None) -> np.ndarray:
    """`audio` with [start_s, end_s] moved by `st` semitones (ramped in and out over RAMP_S), the
    spectral envelope kept. The whole clip when the stretch covers it. Same length as `audio`."""
    pw = _pyworld()
    if audio.size == 0 or abs(st) < 1e-3:
        return audio
    duration = audio.size / rate
    end_s = duration if end_s is None else min(end_s, duration)
    start_s = max(0.0, start_s)
    whole = start_s <= RAMP_S and end_s >= duration - RAMP_S
    # Only what the vocoder needs: the stretch and its ramps, plus a little context for the analysis.
    pad = 0.0 if whole else RAMP_S + FADE_S + 0.1
    a = 0 if whole else max(0, int((start_s - pad) * rate))
    b = audio.size if whole else min(audio.size, int((end_s + pad) * rate))
    x = audio[a:b].astype(np.float64)
    f0, t = pw.dio(x, rate, frame_period=FRAME_MS)
    f0 = pw.stonemask(x, f0, t, rate)
    sp = pw.cheaptrick(x, f0, t, rate)
    ap = pw.d4c(x, f0, t, rate)
    times = t + a / rate
    factor = np.ones_like(f0)
    ratio = semitone_ratio(st)
    if whole:
        factor[:] = ratio
    else:
        rise = np.clip((times - (start_s - RAMP_S)) / RAMP_S, 0.0, 1.0)
        fall = np.clip(((end_s + RAMP_S) - times) / RAMP_S, 0.0, 1.0)
        weight = np.minimum(rise, fall)
        factor = ratio ** weight
    y = pw.synthesize(f0 * factor, sp, ap, rate, frame_period=FRAME_MS).astype(np.float32)
    y = _fit(y, b - a)
    # Same loudness as what it replaces: WORLD's output level drifts a little.
    y *= _rms(audio[a:b]) / max(_rms(y), 1e-6)
    if whole:
        return np.clip(y, -1.0, 1.0)
    out = audio.astype(np.float32).copy()
    fade = min(int(FADE_S * rate), (b - a) // 4)
    if fade > 0:
        ramp = np.linspace(0.0, 1.0, fade, dtype=np.float32)
        y[:fade] = out[a : a + fade] * (1 - ramp) + y[:fade] * ramp
        y[-fade:] = y[-fade:] * (1 - ramp) + out[b - fade : b] * ramp
    out[a:b] = y
    return np.clip(out, -1.0, 1.0)


def mend(take: Take, rate: int, baseline_hz: float, measure: Callable[[np.ndarray], Verdict]) -> Take | None:
    """`take` (out of band) with the stretch the check blamed moved back, judged again by `measure`;
    None when it can't be mended or the mended take is no closer. A piece off as a whole goes back to
    her baseline; one stretch off from the rest goes to the rest of the piece when the piece sits near
    her baseline, else to her baseline; the second half of a split sentence (`join` with no stretch)
    goes to the first half. Silent, babbling or unjudged takes are left as they are."""
    verdict = take.verdict
    if take.good or take.capped or verdict.silent or verdict.reason in {"", "unjudged"} or baseline_hz <= 0:
        return None
    duration = take.audio.size / rate
    stretch = verdict.worst_to_s > verdict.worst_from_s and verdict.reason != "piece"
    tries: list[tuple[float, float, float]] = []  # (from, to, target Hz), best first
    if verdict.reason == "join" and not stretch:
        tries.append((0.0, duration, verdict.worst_hz))
    elif stretch:
        rest_hz = verdict.hz if verdict.hz > 0 and abs(verdict.off_st) <= 2.0 else baseline_hz
        tries.append((verdict.worst_from_s, verdict.worst_to_s, rest_hz))
        # The whole piece sits off too: moving all of it back is the smaller, safer move.
        if abs(verdict.off_st) > 2.0:
            tries.append((0.0, duration, baseline_hz))
    else:
        tries.append((0.0, duration, baseline_hz))
    for start_s, end_s, target_hz in tries:
        here_hz = verdict.hz if (start_s, end_s) == (0.0, duration) else median_f0(take.audio[int(start_s * rate) : int(end_s * rate)], rate)
        if here_hz <= 0 or target_hz <= 0:
            continue
        shift = 12.0 * float(np.log2(target_hz / here_hz))
        if abs(shift) < MIN_SHIFT_ST or abs(shift) > MAX_SHIFT_ST:
            continue
        audio = shift_stretch(take.audio, rate, shift, start_s, end_s)
        mended = Take(audio, measure(audio), take.seed, take.capped, mended_st=round(shift, 1))
        if rank(mended) < rank(take):
            return mended
    return None


def _pyworld():
    """pyworld, imported. Its 0.3.5 __init__ reads its own version through pkg_resources, which
    setuptools 81 and later no longer ship: a stand-in answers that one call from importlib.metadata."""
    import sys

    try:
        import pyworld
    except ModuleNotFoundError as exc:
        if exc.name != "pkg_resources":
            raise
        import types
        from importlib import metadata

        stand_in = types.ModuleType("pkg_resources")
        stand_in.get_distribution = lambda name: types.SimpleNamespace(version=metadata.version(name))  # type: ignore[attr-defined]
        sys.modules.setdefault("pkg_resources", stand_in)
        import pyworld
    return pyworld


def _fit(y: np.ndarray, size: int) -> np.ndarray:
    if y.size >= size:
        return y[:size]
    return np.concatenate([y, np.zeros(size - y.size, dtype=y.dtype)])


def _rms(x: np.ndarray) -> float:
    return float(np.sqrt(np.mean(np.square(x.astype(np.float64))))) if x.size else 0.0
