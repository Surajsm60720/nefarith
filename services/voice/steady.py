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
import time
from dataclasses import dataclass, replace
from typing import Callable, Sequence

import numpy as np

F0_MIN_HZ = 70.0
F0_MAX_HZ = 1000.0
FRAME_S = 0.04
HOP_S = 0.01


# A frame quieter than this share of the piece's loud frames (their 95th percentile RMS, -20 dB) is
# skipped. It used to be half the clip's RMS, which dropped a quieter sentence whole: a stretch
# spoken softly in another register was never measured.
QUIET_SHARE = 0.1


@dataclass(eq=False)
class Frames:
    """A clip's pitch per 10 ms frame before the loudness gate (0 where unvoiced or silent), with what
    the gate needs, so a reply's earlier pieces are measured once (`then`) rather than on every piece."""

    pitch: np.ndarray  # Hz per frame, 0 where unvoiced
    rms: np.ndarray  # per frame
    sumsq: float  # sum of the squared samples, for the clip's RMS
    samples: int

    @staticmethod
    def of(audio: np.ndarray, rate: int) -> "Frames":
        audio = np.asarray(audio, dtype=np.float32).reshape(-1)
        pitch, rms = _frame_pitch(audio, rate)
        return Frames(pitch, rms, float(np.sum(audio.astype(np.float64) ** 2)), int(audio.size))

    def then(self, other: "Frames", gap_s: float, rate: int) -> "Frames":
        """This clip, `gap_s` of silence, then `other`: its frames start where they would in the joined
        audio (the few frames that would straddle the pause count as silence)."""
        gap = int(round(gap_s * rate))
        start = int(round((self.samples + gap) / int(rate * HOP_S)))
        zeros = np.zeros(max(0, start - self.pitch.size))
        return Frames(
            np.concatenate([self.pitch, zeros.astype(np.float32), other.pitch]),
            np.concatenate([self.rms, zeros, other.rms]),
            self.sumsq + other.sumsq,
            self.samples + gap + other.samples,
        )

    def track(self, gate: float | None = None) -> np.ndarray:
        """`f0_track` of the clip: quiet frames dropped (see there for `gate`)."""
        out = np.zeros(self.pitch.size, dtype=np.float32)
        if out.size == 0:
            return out
        if gate is None:
            loud = (self.rms > 0) & (self.rms >= QUIET_SHARE * float(np.percentile(self.rms, 95)))
        else:
            loud = self.rms >= gate * math.sqrt(self.sumsq / max(1, self.samples))
        out[loud] = self.pitch[loud]
        return out


def f0_track(audio: np.ndarray, rate: int, gate: float | None = None) -> np.ndarray:
    """Pitch per 10 ms frame (40 ms long), in Hz; 0 where a frame is quiet or unvoiced.

    Autocorrelation, all frames at once by FFT (a few ms for a sentence). A
    frame quieter than QUIET_SHARE of the loud frames is skipped (`gate`: the
    old rule instead, frames under `gate` x the clip's RMS, which
    dsp.median_f0 keeps so references are chosen as they always were); a
    voiced frame takes the shortest lag whose overlap-normalised correlation is
    within 10% of the best, so a high voice isn't read an octave low.
    """
    return Frames.of(audio, rate).track(gate)


def _frame_pitch(audio: np.ndarray, rate: int) -> tuple[np.ndarray, np.ndarray]:
    """(pitch, rms) per frame: every frame with any sound is measured, the gate comes after."""
    frame, hop = int(rate * FRAME_S), int(rate * HOP_S)
    count = max(0, (audio.size - frame + hop - 1) // hop) if audio.size > frame else 0
    out = np.zeros(count, dtype=np.float32)
    if count == 0:
        return out, np.zeros(0)
    lo, hi = max(2, int(rate / F0_MAX_HZ)), int(rate / F0_MIN_HZ)
    frames = np.lib.stride_tricks.sliding_window_view(audio, frame)[::hop][:count].astype(np.float64)
    rms = np.sqrt(np.mean(frames**2, axis=1))
    idx = np.nonzero(rms > 0)[0]
    if idx.size == 0:
        return out, rms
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
    return out, rms


def semitones(hz: float, baseline_hz: float) -> float:
    """Signed distance from the baseline, in semitones (0 when either is unknown)."""
    if hz <= 0 or baseline_hz <= 0:
        return 0.0
    return 12.0 * math.log2(hz / baseline_hz)


@dataclass(frozen=True)
class Band:
    """How far a piece, or a phrase in it, may sit from her baseline before it is rendered again.

    `piece_st`: the whole piece's median pitch. `phrase_st`: one phrase (a
    stretch between pauses, a sentence or a clause, with at least
    `phrase_min` voiced frames: about a second and a half of speech) against
    her baseline; `contrast_st`: that phrase against the rest of the piece, in
    the same direction as it is off her baseline (a sentence that jumped
    register while the others stayed hers). `window_st`: any 1 s stretch,
    the last backstop for a jump inside one long phrase. Semitones, so one
    band fits Nef at ~200 Hz and Sonora at ~400 Hz alike. Pieces with fewer
    than `min_voiced` voiced frames (a breath, "Mm.") aren't judged.

    `band_for` widens `piece_st` and `phrase_st` for a voice whose own
    calibration lines spread wider (Yuri's ten English lines span 13
    semitones); `contrast_st` stays, so a sentence that moves inside a piece is
    still caught in the widest voice.
    """

    piece_st: float = float(os.environ.get("NEF_STEADY_PIECE_ST", "3.5"))
    phrase_st: float = float(os.environ.get("NEF_STEADY_PHRASE_ST", "4.5"))
    contrast_st: float = float(os.environ.get("NEF_STEADY_CONTRAST_ST", "3.5"))
    contrast_min_st: float = 3.0
    rest_st: float = 2.0
    window_st: float = float(os.environ.get("NEF_STEADY_WINDOW_ST", "8.0"))
    window_s: float = 1.0
    window_min: int = 30
    min_voiced: int = 25
    phrase_min: int = 80


# The widest a voice's own spread may open her bands (semitones).
MAX_PIECE_ST = 5.5
MAX_PHRASE_ST = 6.5
# A take this far past its band (or silent, or babbling past its end) sounds like someone else, not
# her on a lively line: worth a longer wait for another take than a near miss is (Pacing.far_extra_s).
FAR_ST = float(os.environ.get("NEF_STEADY_FAR_ST", "1.5"))
# Mid-reply, a retry may leave a pause of up to this before its piece (Pacing.pause_s), and the
# pauses of one reply add up to at most PAUSE_BUDGET_S (25 Dec).
PAUSE_RETRY_S = float(os.environ.get("NEF_STEADY_PAUSE_S", "1.0"))
PAUSE_BUDGET_S = float(os.environ.get("NEF_STEADY_PAUSE_BUDGET_S", "2.0"))


def band_for(lines_hz: Sequence[float], baseline_hz: float, base: Band = Band()) -> Band:
    """Her band, from how far her own calibration lines sit from her baseline: wide enough for all but
    her furthest line (one line may be an off take itself), never narrower than `base`, never wider
    than MAX_PIECE_ST / MAX_PHRASE_ST. The contrast and window bands are the same for everyone."""
    offs = sorted(abs(semitones(hz, baseline_hz)) for hz in lines_hz if hz > 0)
    if baseline_hz <= 0 or len(offs) < 5:
        return base
    spread = offs[-2] + 0.5
    return replace(
        base,
        piece_st=round(min(MAX_PIECE_ST, max(base.piece_st, spread)), 1),
        phrase_st=round(min(MAX_PHRASE_ST, max(base.phrase_st, spread + 1.0)), 1),
    )


@dataclass(frozen=True)
class Verdict:
    """One piece measured against her baseline."""

    hz: float  # the piece's median pitch (0: nothing voiced)
    off_st: float  # the piece's distance from the baseline, signed semitones
    worst_hz: float  # the phrase or stretch furthest out (0: none long enough)
    worst_st: float  # ... its distance from the baseline
    voiced: int  # voiced frames measured
    ok: bool
    reason: str  # "" when ok; else "piece", "phrase", "contrast", "join", "window", "silent" or "unjudged"
    over_st: float = 0.0  # how far past its band the failing measure lies (0 when ok)
    worst_from_s: float = 0.0  # where the stretch that failed (else the furthest out) starts in the clip
    worst_to_s: float = 0.0  # ... and ends; the whole clip for `piece`

    @property
    def miss(self) -> float:
        """How far out it is, for picking the closest take: the piece's distance, or 0.6 of its
        worst stretch's when that is larger (a stretch swings further with intonation alone)."""
        return max(abs(self.off_st), abs(self.worst_st) * 0.6)

    @property
    def silent(self) -> bool:
        """Nothing (or next to nothing) voiced: never the closest take while another has a voice."""
        return self.reason == "silent" or (self.hz <= 0 and self.reason != "unjudged")


OCTAVE_NEAR_ST = 1.5
OCTAVE_CONTEXT_S = 0.3
OCTAVE_RUN_S = 0.15


def fold_octaves(track: np.ndarray, centre_hz: float = 0.0) -> np.ndarray:
    """Frames read an octave off moved back: a frame within OCTAVE_NEAR_ST of 12 semitones from the
    median of the voiced frames around it (OCTAVE_CONTEXT_S each side). Autocorrelation slips to a
    double or half period on a creaky or breathy frame, and only for a few frames, so its
    neighbours still sit where the voice is; a whole stretch in another register is its own
    neighbourhood and is left as it is (`centre_hz` is unused, kept for callers)."""
    out = track.copy()
    idx = np.nonzero(out > 0)[0]
    if idx.size < 5:
        return out
    logs = np.log2(out[idx].astype(np.float64)) * 12
    reach = int(round(OCTAVE_CONTEXT_S / HOP_S))
    lo = np.searchsorted(idx, idx - reach)
    hi = np.searchsorted(idx, idx + reach, side="right")
    jumps = np.zeros(idx.size, dtype=np.int8)
    for k in range(idx.size):
        # A slip sits an octave from the frames on both sides of it; the first frame of a stretch
        # in another register sits apart from one side only.
        sides = [side for side in (logs[lo[k] : k], logs[k + 1 : hi[k]]) if side.size >= 3]
        if not sides:
            continue
        found = {int(np.sign(jump)) for jump in (logs[k] - float(np.median(side)) for side in sides) if abs(abs(jump) - 12) <= OCTAVE_NEAR_ST}
        if len(found) == 1 and sum(1 for side in sides if abs(abs(logs[k] - float(np.median(side))) - 12) <= OCTAVE_NEAR_ST) == len(sides):
            jumps[k] = found.pop()
    # Only short runs are slips; a run longer than OCTAVE_RUN_S is a stretch really sung up there.
    longest = int(round(OCTAVE_RUN_S / HOP_S))
    k = 0
    while k < idx.size:
        if not jumps[k]:
            k += 1
            continue
        j = k
        while j < idx.size and jumps[j] == jumps[k] and (j == k or idx[j] - idx[j - 1] <= 2):
            j += 1
        if j - k <= longest:
            out[idx[k:j]] = out[idx[k:j]] / 2 if jumps[k] > 0 else out[idx[k:j]] * 2
        k = j
    return out


def fold_from(track: np.ndarray, centre_hz: float = 0.0, ratio: float = 1.8) -> np.ndarray:
    """Every frame past `ratio` times (or under 1/`ratio` of) the centre moved back an octave: the
    centre is the track's median unless given. Blunt: a stretch really an octave off is folded too,
    so only the 1 s backstop uses it; stretches use fold_octaves."""
    out = track.copy()
    voiced = out[out > 0]
    centre = centre_hz or (float(np.median(voiced)) if voiced.size else 0.0)
    if centre <= 0:
        return out
    high = out > centre * ratio
    low = (out > 0) & (out < centre / ratio)
    out[high] /= 2
    out[low] *= 2
    return out


def window_medians(track: np.ndarray, window_s: float = 0.6, min_frames: int = 15) -> list[float]:
    """Median pitch of each stretch of `window_s` (half-overlapping), over its voiced frames."""
    return [hz for _, _, hz in window_spans(track, window_s, min_frames)]


def window_spans(track: np.ndarray, window_s: float = 0.6, min_frames: int = 15) -> list[tuple[int, int, float]]:
    """`window_medians` with each window's frames: (start, end, median Hz)."""
    size = max(1, int(round(window_s / HOP_S)))
    step = max(1, size // 2)
    out: list[tuple[int, int, float]] = []
    for start in range(0, max(1, track.size - size + step), step):
        seg = track[start : start + size]
        seg = seg[seg > 0]
        if seg.size >= min_frames:
            out.append((start, min(track.size, start + size), float(np.median(seg))))
    return out


PAUSE_S = 0.15


def phrases(track: np.ndarray, min_voiced: int = 40) -> list[tuple[int, int]]:
    """Frame spans of the voice between pauses (PAUSE_S or more with nothing voiced): sentences and
    clauses. A span with fewer than `min_voiced` voiced frames joins the neighbour it is closer to."""
    idx = np.nonzero(track > 0)[0]
    if idx.size == 0:
        return []
    breaks = np.nonzero(np.diff(idx) > int(round(PAUSE_S / HOP_S)))[0]
    starts = [int(idx[0]), *(int(i) for i in idx[breaks + 1])]
    ends = [*(int(i) + 1 for i in idx[breaks]), int(idx[-1]) + 1]
    spans = list(zip(starts, ends))

    def voiced(span: tuple[int, int]) -> int:
        return int(np.count_nonzero(track[span[0] : span[1]] > 0))

    while len(spans) > 1:
        small = [k for k, span in enumerate(spans) if voiced(span) < min_voiced]
        if not small:
            break
        k = small[0]
        gap_before = spans[k][0] - spans[k - 1][1] if k > 0 else None
        gap_after = spans[k + 1][0] - spans[k][1] if k + 1 < len(spans) else None
        j = k - 1 if gap_after is None or (gap_before is not None and gap_before <= gap_after) else k + 1
        a, b = sorted((k, j))
        spans[a : b + 1] = [(spans[a][0], spans[b][1])]
    return spans


RUN_MAX_S = 4.5


def stretches(track: np.ndarray, min_voiced: int = 80, max_s: float = RUN_MAX_S) -> list[tuple[int, int, float, int]]:
    """Every run of consecutive phrases (`phrases`: speech between pauses) holding at least
    `min_voiced` voiced frames and lasting at most `max_s`, as (start, end, median Hz, voiced
    frames): a sentence, a clause or two. A sentence that jumped register keeps its own
    intonation, so its clauses sit apart from one another as much as from her; some run of
    them is out, wherever its edges fall."""
    spans = phrases(track, 1)
    limit = int(round(max_s / HOP_S))
    out: list[tuple[int, int, float, int]] = []
    for a in range(len(spans)):
        for b in range(a, len(spans)):
            start, end = spans[a][0], spans[b][1]
            if end - start > limit and b > a:
                break
            seg = track[start:end]
            seg = seg[seg > 0]
            if seg.size >= min_voiced:
                out.append((start, end, float(np.median(seg)), int(seg.size)))
    return out


def judge(audio: np.ndarray, rate: int, baseline_hz: float, band: Band = Band()) -> Verdict:
    """Measure a piece against her baseline. No baseline: always ok.

    In order: the piece's median (`piece`); each phrase against her baseline
    (`phrase`) and against the rest of the piece (`contrast`), so one
    sentence that jumped register inside a longer piece is caught though the
    piece's median barely moves; any 1 s stretch (`window`)."""
    return judge_frames(Frames.of(audio, rate), rate, baseline_hz, band)


def judge_frames(frames: Frames, rate: int, baseline_hz: float, band: Band = Band(), blame_from_s: float = 0.0) -> Verdict:
    """`judge` of a measured clip. With `blame_from_s`, only a stretch reaching past that point can put
    it out of band (earlier ones still count toward its median and as the rest of the clip)."""
    track = fold_octaves(frames.track())
    voiced = track[track > 0]
    hz = float(np.median(voiced)) if voiced.size else 0.0
    duration = frames.samples / rate
    if baseline_hz <= 0:
        return Verdict(hz, 0.0, 0.0, 0.0, int(voiced.size), True, "")
    if voiced.size < band.min_voiced:
        # Too little voice to judge. A long piece with almost nothing voiced is
        # a broken render (noise, a hum), not a short word.
        long = duration > 2.5
        return Verdict(hz, semitones(hz, baseline_hz), 0.0, 0.0, int(voiced.size), not long, "silent" if long else "", FAR_ST if long else 0.0, 0.0, duration if long else 0.0)
    off = semitones(hz, baseline_hz)
    worst_hz, worst, reason = 0.0, 0.0, ""
    span = (0, 0)
    blame_from = int(round(blame_from_s / HOP_S))

    def note(stretch_hz: float, st: float, why: str, at: tuple[int, int]) -> None:
        nonlocal worst_hz, worst, reason, span
        if at[1] <= blame_from:
            why = ""
        if why and not reason:
            worst_hz, worst, reason, span = stretch_hz, st, why, at
        elif not reason and (not worst_hz or abs(st) > abs(worst)):
            worst_hz, worst, span = stretch_hz, st, at

    for start, end, stretch_hz, count in stretches(track, band.phrase_min):
        st = semitones(stretch_hz, baseline_hz)
        rest = np.concatenate([track[:start], track[end:]])
        rest = rest[rest > 0]
        rest_hz = float(np.median(rest)) if rest.size >= band.phrase_min else 0.0
        contrast = semitones(stretch_hz, rest_hz)
        if abs(st) > band.phrase_st:
            note(stretch_hz, st, "phrase", (start, end))
        elif (
            abs(st) >= band.contrast_min_st
            and abs(contrast) > band.contrast_st
            and contrast * st > 0
            and abs(semitones(rest_hz, baseline_hz)) <= band.rest_st
        ):
            note(stretch_hz, st, "contrast", (start, end))
        else:
            note(stretch_hz, st, "", (start, end))
    # The 1 s backstop as it always was: her louder frames only (a sentence's quiet tail falls and
    # creaks 9 st below her, no drift; a whole quiet stretch is a phrase above), and any frame past
    # an octave from the piece's median folded back (the tracker can read half pitch for a while;
    # a real jump that far is a stretch above).
    loud = fold_from(frames.track(gate=0.5))
    for start, end, w in window_spans(loud, band.window_s, band.window_min):
        st = semitones(w, baseline_hz)
        note(w, st, "window" if abs(st) > band.window_st else "", (start, end))
    from_s, to_s = span[0] * HOP_S, span[1] * HOP_S
    if abs(off) > band.piece_st:
        reason = "piece"
        from_s, to_s = 0.0, duration
    over = 0.0
    if reason:
        limit = band.window_st if reason == "window" else band.phrase_st
        over = max(0.0, abs(off) - band.piece_st, abs(worst) - limit)
    return Verdict(hz, off, worst_hz, worst, int(voiced.size), not reason, reason, round(over, 2), round(from_s, 2), round(to_s, 2))


@dataclass(eq=False)
class Take:
    """One rendering of a piece."""

    audio: np.ndarray
    verdict: Verdict
    seed: int
    # Ran to its token cap: it babbled past its end (render_guard.piece_max_tokens).
    capped: bool = False
    # Moved back toward her pitch by this many semitones (mend.py); 0 when sent as rendered.
    mended_st: float = 0.0

    @property
    def good(self) -> bool:
        return self.verdict.ok and not self.capped


def judge_join(verdict: Verdict, head_hz: float, band: Band = Band()) -> Verdict:
    """The second half of a sentence split in two (render_guard.ramp_pieces `first_split`), against
    the first half too: in her band, and within her phrase band of the first half's median, else
    "join" (half a sentence in another voice is the very drift the check is for)."""
    if not verdict.ok or head_hz <= 0 or verdict.hz <= 0:
        return verdict
    st = semitones(verdict.hz, head_hz)
    if abs(st) <= band.phrase_st:
        return verdict
    return Verdict(verdict.hz, verdict.off_st, head_hz, st, verdict.voiced, False, "join", round(abs(st) - band.phrase_st, 2))


JOIN_GAP_S = 0.12


def judge_in_reply(
    verdict: Verdict, before: "Frames | np.ndarray", audio: np.ndarray, rate: int, baseline_hz: float, band: Band = Band(),
) -> Verdict:
    """A later piece of a reply, judged in the reply: what she has already said of it (in band; its
    `Frames`, kept as the reply goes, or its audio) and this take, whole, as tools/checks/voice-steady.py
    judges a reply. Each piece alone can sit in her band while one sits apart from the rest (a clause
    split's second half 4 st above its first, in Yuri's wide band): that is the drift a listener hears.
    Only a stretch reaching into this take counts against it (audio already sent can't be mended by
    another take). Out only because of the join: `join`, which is always worth a retry (`far`)."""
    if not verdict.ok or baseline_hz <= 0:
        return verdict
    said = before if isinstance(before, Frames) else Frames.of(before, rate)
    if said.samples == 0:
        return verdict
    take_from_s = said.samples / rate + JOIN_GAP_S
    whole = judge_frames(said.then(Frames.of(audio, rate), JOIN_GAP_S, rate), rate, baseline_hz, band, blame_from_s=take_from_s)
    if whole.ok:
        return verdict
    return Verdict(
        verdict.hz, verdict.off_st, whole.worst_hz, whole.worst_st, verdict.voiced, False, "join", whole.over_st,
        round(max(0.0, whole.worst_from_s - take_from_s), 2), round(max(0.0, whole.worst_to_s - take_from_s), 2),
    )


UNJUDGED = Verdict(0.0, 0.0, 0.0, 0.0, 0, True, "unjudged")


def rank(take: "Take") -> tuple:
    """Lower is closer: in band before out, a voice before silence, whole before babbling past its
    end, then the smaller miss."""
    return (not take.good, take.verdict.silent, take.capped, not take.verdict.ok, take.verdict.miss)


def far(take: "Take | None") -> bool:
    """A take that sounds like someone else, or nothing: FAR_ST past its band, half a sentence off the
    other half (`join`), silent, or run to its cap."""
    # Half a sentence in another voice is the very drift the check is for: always worth a retry.
    return take is not None and (take.capped or take.verdict.silent or take.verdict.reason == "join" or take.verdict.over_st >= FAR_ST)


def pick_take(
    render: Callable[[int], tuple[np.ndarray, bool]],
    seeds: Sequence[int],
    measure: Callable[[np.ndarray], Verdict],
    may_retry: Callable[[float, float, bool], bool] = lambda extra_s, cost_s, far: True,
    settle: Callable[[Verdict], bool] = lambda verdict: True,
    more: Callable[[list[Take]], Sequence[int]] = lambda takes: (),
    on_error: Callable[[BaseException], None] = lambda exc: None,
    clock: Callable[[], float] = time.monotonic,
) -> tuple[Take, list[Take]]:
    """Render a piece with each seed in turn until a take is in band; return the
    take to send and every take made.

    `render(seed)` returns (audio, ran_to_cap). A take is good when its pitch is
    in band and it didn't run to its cap; `settle` may ask more of it (a caption
    voice with a pitch target keeps trying for one within a few Hz). When every
    seed is spent and none was good, `more(takes)` may name further seeds (a
    short piece is cheap to render again). Before each retry,
    `may_retry(extra_s, cost_s, far)` is asked whether there is time: `extra_s`
    already spent past the first take, `cost_s` what a take has cost so far,
    `far` whether the closest take so far is far out (`far`).
    When no take is good, the closest is sent (`rank`). A measurement that
    throws is reported to `on_error` and its take sent unjudged: the check
    must never cost her a reply.
    """
    takes: list[Take] = []
    best: Take | None = None
    first_done = 0.0
    spent: list[float] = []

    def attempts():
        yield from seeds
        if not any(take.good for take in takes):
            yield from more(takes)

    for attempt, seed in enumerate(attempts()):
        if attempt and not may_retry(clock() - first_done, float(np.mean(spent)), far(best)):
            break
        started = clock()
        audio, capped = render(seed)
        try:
            verdict = measure(audio)
        except Exception as exc:  # noqa: BLE001 — sent unjudged, never dropped
            on_error(exc)
            take = Take(audio, UNJUDGED, seed, capped)
            takes.append(take)
            best = take if best is None or best.verdict.silent or not best.good else best
            break
        spent.append(clock() - started)
        if attempt == 0:
            first_done = clock()
        take = Take(audio, verdict, seed, capped)
        takes.append(take)
        if best is None or rank(take) < rank(best):
            best = take
        if take.good and settle(take.verdict):
            break
    assert best is not None, "pick_take needs at least one seed"
    return best, takes


class Pacing:
    """Whether another take of a piece is worth its time, in a reply she is speaking now.

    Before anything is sent (the first piece), retries may add at most `first_extra_s` to
    when she starts, or more while she still starts within `first_budget_s` of the reply's
    start (her language's budget: a Japanese take costs 3 s, so 1.5 s alone allows none). Once audio
    is going out, a retry may finish up to `pause_s` after what was sent has played (plus `margin_s`):
    a short breath mid-reply rather than an off take (25 Dec, the owner's pick: option 1 of the pitch
    fix). Those pauses add up to at most `pause_budget_s` a reply, so a reply with several off pieces
    never stalls again and again; past it the closest take stands (mended, mend.py). A take that sounds
    like someone else (`far`) is worth `far_extra_s` more of either. Playback is followed as it really
    goes: audio sent after the last ran out starts when it arrives, and the wait before it counts as a
    pause. A whole clip rendered for later (`live` False) isn't paced: nobody is waiting on it."""

    def __init__(
        self,
        live: bool = True,
        first_extra_s: float = 1.5,
        margin_s: float = 0.3,
        far_extra_s: float = 1.5,
        first_budget_s: float = 0.0,
        pause_s: float = PAUSE_RETRY_S,
        pause_budget_s: float = PAUSE_BUDGET_S,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self.live = live
        self.first_budget_s = first_budget_s
        self.started = clock()
        self.first_extra_s = first_extra_s
        self.margin_s = margin_s
        self.far_extra_s = far_extra_s
        self.pause_s = pause_s
        self.pause_budget_s = pause_budget_s
        self.clock = clock
        self.first_sent: float | None = None
        self.sent_s = 0.0
        # When what was sent so far will have played, and how long she has waited mid-reply.
        self.plays_until: float | None = None
        self.paused_s = 0.0

    def sent(self, seconds: float) -> None:
        now = self.clock()
        if self.first_sent is None:
            self.first_sent = now
        self.sent_s += seconds
        if self.plays_until is None:
            self.plays_until = now
        elif now > self.plays_until:
            self.paused_s += now - self.plays_until
            self.plays_until = now
        self.plays_until += seconds

    def allows(self, extra_s: float, cost_s: float, far: bool = False) -> bool:
        if not self.live:
            return True
        more = self.far_extra_s if far else 0.0
        if self.first_sent is None or self.plays_until is None:
            return (
                extra_s + cost_s <= self.first_extra_s + more
                or self.clock() - self.started + cost_s <= self.first_budget_s + more
            )
        breath = min(self.pause_s, max(0.0, self.pause_budget_s - self.paused_s))
        return self.clock() + cost_s <= self.plays_until + self.margin_s + breath + more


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
        if take.verdict.reason == "unjudged":
            lines.append(log_line(who, lang, take.verdict, baseline_hz, band, "unjudged", attempt, take.seed))
            continue
        if not take.good:
            outcome = "off" if not take.verdict.ok else "capped"
            lines.append(log_line(who, lang, take.verdict, baseline_hz, band, outcome, attempt, take.seed))
    if best.verdict.reason == "unjudged":
        return lines
    if len(takes) > 1 or not best.good or best.mended_st:
        # A mended take (mend.py) is the closest one moved back: it carries that take's seed.
        chosen = next((i for i, take in enumerate(takes) if take is best or take.seed == best.seed), len(takes) - 1)
        outcome = "mended" if best.mended_st else "repaired" if best.good else "kept-closest"
        lines.append(log_line(who, lang, best.verdict, baseline_hz, band, outcome, chosen, best.seed, best.mended_st))
    return lines


def log_line(
    who: str, lang: str, verdict: Verdict, baseline_hz: float, band: Band, outcome: str, attempt: int, seed: int | None, moved_st: float = 0.0,
) -> str:
    """One voice.log line for a detection or a repair."""
    lang_name = "ja" if lang == "j" else "en"
    seed_part = f" seed={seed}" if seed is not None else ""
    seed_part += f" moved={moved_st:+.1f}st" if moved_st else ""
    return (
        f"voice-steady {outcome}: {who} {lang_name} take={attempt + 1}{seed_part} "
        f"median={verdict.hz:.0f}Hz ({verdict.off_st:+.1f} st) worst={verdict.worst_hz:.0f}Hz ({verdict.worst_st:+.1f} st) "
        f"baseline={baseline_hz:.0f}Hz band=±{band.piece_st:g}/±{band.phrase_st:g}/±{band.window_st:g} st reason={verdict.reason or 'ok'}"
    )
