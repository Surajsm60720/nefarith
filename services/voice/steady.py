"""Is a rendered piece still her voice? A fast pitch check against her baseline.

A speech model sometimes renders a piece (a sentence or two) in a pitch far
from how she normally talks, and the very next piece is normal again. Every
piece is measured here before it is sent: its median pitch (F0) and the median
of each stretch of it ("windows", so a piece that goes off only halfway
through is caught too), in semitones from her baseline. A piece outside the
band is rendered again with the next seed (serve.py).

No model imports here, so it is testable on its own and the check tool
(tools/checks/voice-steady.py) measures with exactly what the server runs.
"""

from __future__ import annotations

import math
import os
from dataclasses import dataclass
from typing import Callable, Sequence

import numpy as np

F0_MIN_HZ = 70.0
F0_MAX_HZ = 1000.0
FRAME_S = 0.04
HOP_S = 0.01


def f0_track(audio: np.ndarray, rate: int) -> np.ndarray:
    """Pitch per 10 ms frame (40 ms long), in Hz; 0 where a frame is quiet or unvoiced.

    Autocorrelation, all frames at once by FFT (a few ms for a sentence). A
    frame quieter than half the clip's RMS is skipped; a voiced frame takes the
    shortest lag whose overlap-normalised correlation is within 10% of the best,
    so a high voice isn't read an octave low (see dsp.median_f0, which uses this).
    """
    audio = np.asarray(audio, dtype=np.float32).reshape(-1)
    frame, hop = int(rate * FRAME_S), int(rate * HOP_S)
    count = max(0, (audio.size - frame + hop - 1) // hop) if audio.size > frame else 0
    out = np.zeros(count, dtype=np.float32)
    if count == 0:
        return out
    lo, hi = max(2, int(rate / F0_MAX_HZ)), int(rate / F0_MIN_HZ)
    level = float(np.sqrt(np.mean(audio.astype(np.float64) ** 2)))
    frames = np.lib.stride_tricks.sliding_window_view(audio, frame)[::hop][:count].astype(np.float64)
    loud = np.sqrt(np.mean(frames**2, axis=1)) >= 0.5 * level
    idx = np.nonzero(loud)[0]
    if idx.size == 0:
        return out
    x = frames[idx]
    x = x - x.mean(axis=1, keepdims=True)
    nfft = 1 << int(math.ceil(math.log2(2 * frame)))
    spec = np.fft.rfft(x, nfft, axis=1)
    corr = np.fft.irfft(spec.real**2 + spec.imag**2, nfft, axis=1)[:, :frame]
    zero = corr[:, 0]
    norm = corr[:, lo:hi] / (frame - np.arange(lo, hi))
    best_at = np.argmax(norm, axis=1)
    best = norm[np.arange(norm.shape[0]), best_at]
    with np.errstate(divide="ignore", invalid="ignore"):
        strength = corr[np.arange(corr.shape[0]), lo + best_at] / zero
    voiced = (zero > 0) & (best > 0) & (strength > 0.45)
    # Local maxima within 10% of the best: the first one is the period.
    inner = norm[:, 1:-1]
    peak = (inner >= norm[:, :-2]) & (inner >= norm[:, 2:]) & (inner >= 0.9 * best[:, None])
    has_peak = peak.any(axis=1)
    first = np.where(has_peak, np.argmax(peak, axis=1) + 1, best_at)
    lag = lo + first
    out[idx[voiced]] = (rate / lag[voiced]).astype(np.float32)
    return out


def semitones(hz: float, baseline_hz: float) -> float:
    """Signed distance from the baseline, in semitones (0 when either is unknown)."""
    if hz <= 0 or baseline_hz <= 0:
        return 0.0
    return 12.0 * math.log2(hz / baseline_hz)


@dataclass(frozen=True)
class Band:
    """How far a piece may sit from her baseline before it is rendered again.

    `piece_st`: the whole piece's median pitch. `window_st`: any one stretch
    of `window_s` seconds (a piece that goes off partway), over windows with
    at least `window_min` voiced frames. Semitones, so one band fits Nef at
    ~200 Hz and Sonora at ~400 Hz alike. Pieces with fewer than `min_voiced`
    voiced frames (a breath, "Mm.") aren't judged.

    Measured over 180 English takes of the cast (14 Dec 2026): a normal piece
    sits within about 2.5 st of her baseline, and its 1 s stretches swing up to
    7-8 st with intonation (Yuri and Sonora the most), so the stretch band is
    wide and catches only a whole clause in another register.
    """

    piece_st: float = float(os.environ.get("NEF_STEADY_PIECE_ST", "3.5"))
    window_st: float = float(os.environ.get("NEF_STEADY_WINDOW_ST", "8.0"))
    window_s: float = 1.0
    window_min: int = 30
    min_voiced: int = 25


@dataclass(frozen=True)
class Verdict:
    """One piece measured against her baseline."""

    hz: float  # the piece's median pitch (0: nothing voiced)
    off_st: float  # the piece's distance from the baseline, signed semitones
    worst_hz: float  # the stretch furthest from the baseline (0: none long enough)
    worst_st: float
    voiced: int  # voiced frames measured
    ok: bool
    reason: str  # "" when ok; else "piece", "window" or "silent"

    @property
    def miss(self) -> float:
        """How far out it is, for picking the closest take: the piece's distance, or 0.6 of its
        worst stretch's when that is larger (a stretch swings further with intonation alone)."""
        return max(abs(self.off_st), abs(self.worst_st) * 0.6)


def fold_octaves(track: np.ndarray, centre_hz: float) -> np.ndarray:
    """Frames read an octave off (past 1.8x or under 1/1.8 of the piece's median) moved back by an
    octave: autocorrelation slips to a double or half period on creaky or breathy frames, and a voice
    doesn't really leap an octave for a stretch."""
    out = track.copy()
    if centre_hz <= 0:
        return out
    high = out > centre_hz * 1.8
    low = (out > 0) & (out < centre_hz / 1.8)
    out[high] /= 2
    out[low] *= 2
    return out


def window_medians(track: np.ndarray, window_s: float = 0.6, min_frames: int = 15) -> list[float]:
    """Median pitch of each stretch of `window_s` (half-overlapping), over its voiced frames."""
    size = max(1, int(round(window_s / HOP_S)))
    step = max(1, size // 2)
    out: list[float] = []
    for start in range(0, max(1, track.size - size + step), step):
        seg = track[start : start + size]
        seg = seg[seg > 0]
        if seg.size >= min_frames:
            out.append(float(np.median(seg)))
    return out


def judge(audio: np.ndarray, rate: int, baseline_hz: float, band: Band = Band()) -> Verdict:
    """Measure a piece against her baseline. No baseline: always ok."""
    track = f0_track(audio, rate)
    voiced = track[track > 0]
    hz = float(np.median(voiced)) if voiced.size else 0.0
    if baseline_hz <= 0:
        return Verdict(hz, 0.0, 0.0, 0.0, int(voiced.size), True, "")
    if voiced.size < band.min_voiced:
        # Too little voice to judge. A long piece with almost nothing voiced is
        # a broken render (noise, a hum), not a short word.
        long = audio.size / rate > 2.5
        return Verdict(hz, semitones(hz, baseline_hz), 0.0, 0.0, int(voiced.size), not long, "silent" if long else "")
    off = semitones(hz, baseline_hz)
    windows = window_medians(fold_octaves(track, hz), band.window_s, band.window_min)
    worst_hz, worst = 0.0, 0.0
    for w in windows:
        st = semitones(w, baseline_hz)
        if not worst_hz or abs(st) > abs(worst):
            worst_hz, worst = w, st
    if abs(off) > band.piece_st:
        return Verdict(hz, off, worst_hz, worst, int(voiced.size), False, "piece")
    if abs(worst) > band.window_st:
        return Verdict(hz, off, worst_hz, worst, int(voiced.size), False, "window")
    return Verdict(hz, off, worst_hz, worst, int(voiced.size), True, "")


@dataclass(eq=False)
class Take:
    """One rendering of a piece."""

    audio: np.ndarray
    verdict: Verdict
    seed: int
    # Ran to its token cap: it babbled past its end (render_guard.piece_max_tokens).
    capped: bool = False

    @property
    def good(self) -> bool:
        return self.verdict.ok and not self.capped


def pick_take(
    render: Callable[[int], tuple[np.ndarray, bool]],
    seeds: Sequence[int],
    measure: Callable[[np.ndarray], Verdict],
    may_retry: Callable[[], bool] = lambda: True,
    settle: Callable[[Verdict], bool] = lambda verdict: True,
    more: Callable[[list[Take]], Sequence[int]] = lambda takes: (),
) -> tuple[Take, list[Take]]:
    """Render a piece with each seed in turn until a take is in band; return the
    take to send and every take made.

    `render(seed)` returns (audio, ran_to_cap). A take is good when its pitch is
    in band and it didn't run to its cap; `settle` may ask more of it (a caption
    voice with a pitch target keeps trying for one within a few Hz). When every
    seed is spent with no good take, `more(takes)` may name further seeds (a
    short piece is cheap to render again). Retries stop early when
    `may_retry()` says the reply's time is running out. When no
    take is good, the closest one is sent: uncapped before capped, then the
    smallest miss.
    """
    takes: list[Take] = []
    best: Take | None = None

    def attempts():
        yield from seeds
        yield from more(takes)

    for attempt, seed in enumerate(attempts()):
        if attempt and not may_retry():
            break
        audio, capped = render(seed)
        take = Take(audio, measure(audio), seed, capped)
        takes.append(take)
        if best is None or (take.capped, not take.verdict.ok, take.verdict.miss) < (best.capped, not best.verdict.ok, best.verdict.miss):
            best = take
        if take.good and settle(take.verdict):
            break
    assert best is not None, "pick_take needs at least one seed"
    return best, takes


def short_seeds(takes: Sequence[Take], rate: int, seconds: float, seeds: Sequence[int]) -> tuple[int, ...]:
    """The extra seeds for a piece whose every take so far was shorter than `seconds`: a word or two
    swings further in pitch than a sentence, and another take of it costs little; a long piece is
    not tried again past its usual seeds, so a reply never waits on several long renders."""
    if takes and all(take.audio.size < seconds * rate for take in takes):
        return tuple(seed for seed in seeds if seed not in {take.seed for take in takes})
    return ()


def report_lines(who: str, lang: str, best: Take, takes: list[Take], baseline_hz: float, band: Band) -> list[str]:
    """voice.log lines for one piece: one per take out of band (`off`, or `capped` when only its
    length was wrong), then how the piece ended when anything was wrong: `repaired` (a later take
    was in band) or `kept-closest` (none was; the closest was sent). Nothing when the first take was good."""
    lines: list[str] = []
    for attempt, take in enumerate(takes):
        if not take.good:
            outcome = "off" if not take.verdict.ok else "capped"
            lines.append(log_line(who, lang, take.verdict, baseline_hz, band, outcome, attempt, take.seed))
    if len(takes) > 1 or not best.good:
        chosen = next(i for i, take in enumerate(takes) if take is best)
        outcome = "repaired" if best.good else "kept-closest"
        lines.append(log_line(who, lang, best.verdict, baseline_hz, band, outcome, chosen, best.seed))
    return lines


def log_line(who: str, lang: str, verdict: Verdict, baseline_hz: float, band: Band, outcome: str, attempt: int, seed: int | None) -> str:
    """One voice.log line for a detection or a repair."""
    lang_name = "ja" if lang == "j" else "en"
    seed_part = f" seed={seed}" if seed is not None else ""
    return (
        f"voice-steady {outcome}: {who} {lang_name} take={attempt + 1}{seed_part} "
        f"median={verdict.hz:.0f}Hz ({verdict.off_st:+.1f} st) worst={verdict.worst_hz:.0f}Hz ({verdict.worst_st:+.1f} st) "
        f"baseline={baseline_hz:.0f}Hz band=±{band.piece_st:g}/±{band.window_st:g} st reason={verdict.reason or 'ok'}"
    )
