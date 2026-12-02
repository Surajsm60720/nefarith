"""Objective measures for one clip of speech (24 kHz mono float32).

Pitch, pace, loudness, and indicators of processing damage. All numpy; no
model imports. See docs/voice/mood-delivery.md for how they are read.
"""

from __future__ import annotations

import re
import unicodedata

import numpy as np

RATE = 24000
FRAME = 1024
HOP = 240
F0_LO, F0_HI = 70.0, 650.0


def frames(x: np.ndarray, size: int = FRAME, hop: int = HOP) -> np.ndarray:
    if x.size < size:
        x = np.pad(x, (0, size - x.size))
    n = 1 + (x.size - size) // hop
    idx = np.arange(size)[None, :] + hop * np.arange(n)[:, None]
    return x[idx]


def active_mask(rms: np.ndarray, floor_db: float = -40.0) -> np.ndarray:
    peak = float(rms.max()) if rms.size else 0.0
    return (rms > peak * 10 ** (floor_db / 20)) & (rms > 1e-4)


def pitch_track(f: np.ndarray, active: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """f0 (Hz, 0 when unvoiced) and periodicity (0..1) per frame, by
    normalized autocorrelation with a subharmonic guard."""
    size = f.shape[1]
    x = f - f.mean(axis=1, keepdims=True)
    spec = np.fft.rfft(x * np.hanning(size)[None, :], 2 * size, axis=1)
    ac = np.fft.irfft(np.abs(spec) ** 2, axis=1)[:, :size]
    w = np.hanning(size)
    wac = np.fft.irfft(np.abs(np.fft.rfft(w, 2 * size)) ** 2)[:size]
    ac = ac / np.maximum(wac[None, :], 1e-9)  # undo the window's own decay
    ac = ac / np.maximum(ac[:, :1], 1e-12)
    lo, hi = int(RATE / F0_HI), int(RATE / F0_LO)
    seg = ac[:, lo:hi]
    best = seg.max(axis=1)
    # Smallest lag within 92% of the best peak: avoids picking a subharmonic.
    cand = seg >= (0.92 * best)[:, None]
    # require a local maximum
    left = np.concatenate([seg[:, :1], seg[:, :-1]], axis=1)
    right = np.concatenate([seg[:, 1:], seg[:, -1:]], axis=1)
    cand &= (seg >= left) & (seg >= right)
    first = np.where(cand.any(axis=1), cand.argmax(axis=1), seg.argmax(axis=1))
    lag = lo + first
    # Parabolic refinement.
    i = np.clip(lag, 1, size - 2)
    rows = np.arange(len(lag))
    a, b, c = ac[rows, i - 1], ac[rows, i], ac[rows, i + 1]
    denom = a - 2 * b + c
    shift = np.where(np.abs(denom) > 1e-9, 0.5 * (a - c) / denom, 0.0)
    period = lag + np.clip(shift, -1, 1)
    per = ac[rows, lag]
    voiced = active & (per > 0.5)
    f0 = np.where(voiced, RATE / period, 0.0)
    return f0, per


def band_power(f: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    spec = np.abs(np.fft.rfft(f * np.hanning(f.shape[1])[None, :], axis=1)) ** 2
    freqs = np.fft.rfftfreq(f.shape[1], 1 / RATE)
    band = (freqs >= 100) & (freqs <= 8000)
    return spec[:, band] + 1e-12, freqs[band]


def analyze(x: np.ndarray) -> dict:
    x = np.asarray(x, dtype=np.float32).reshape(-1)
    f = frames(x)
    rms = np.sqrt(np.mean(f**2, axis=1))
    act = active_mask(rms)
    if not act.any():
        return {"dur": 0.0}
    on = np.flatnonzero(act)
    dur = (on[-1] - on[0]) * HOP / RATE + FRAME / RATE
    loud = 10 * np.log10(np.mean(rms[act] ** 2))
    f0, per = pitch_track(f, act)
    v = f0 > 0
    out: dict = {
        "dur": round(float(dur), 4),
        "loud_db": round(float(loud), 2),
        "peak": round(float(np.abs(x).max()), 4),
        "voiced_frac": round(float(v[act].mean()), 3),
    }
    if v.sum() >= 5:
        st = 12 * np.log2(f0[v] / 100.0)
        p10, p50, p90 = np.percentile(f0[v], [10, 50, 90])
        # Jitter: frame-to-frame pitch jumps between consecutive voiced frames.
        cons = v[1:] & v[:-1]
        jumps = np.abs(np.diff(12 * np.log2(np.where(v, f0, 1.0))))[cons]
        out.update(
            f0_med=round(float(p50), 1),
            f0_st=round(float(np.median(st)), 3),
            f0_range_st=round(float(12 * np.log2(p90 / p10)), 3),
            jitter_st=round(float(np.median(jumps)) if jumps.size else 0.0, 4),
            octave_jumps=round(float((jumps > 5).mean()) if jumps.size else 0.0, 4),
            harmonicity=round(float(per[v].mean()), 4),
        )
    power, _ = band_power(f)
    flat = np.exp(np.mean(np.log(power), axis=1)) / np.mean(power, axis=1)
    out["flatness"] = round(float(np.mean(flat[act])), 5)
    logp = 10 * np.log10(power)
    flux = np.maximum(0, np.diff(logp, axis=0)).mean(axis=1)
    fa = act[1:] & act[:-1]
    out["flux_p95"] = round(float(np.percentile(flux[fa], 95)) if fa.any() else 0.0, 3)
    # Spectral centroid of voiced frames: tracks formant/brightness shifts.
    freqs = np.fft.rfftfreq(FRAME, 1 / RATE)
    band = (freqs >= 100) & (freqs <= 8000)
    if v.any():
        centroid = (power[v] * freqs[band][None, :]).sum(axis=1) / power[v].sum(axis=1)
        out["centroid_hz"] = round(float(np.median(centroid)), 1)
    return out


def _mel_bank(n_mels: int = 40) -> np.ndarray:
    freqs = np.fft.rfftfreq(FRAME, 1 / RATE)
    band = (freqs >= 100) & (freqs <= 8000)
    f = freqs[band]
    mel = lambda hz: 2595 * np.log10(1 + hz / 700)  # noqa: E731
    edges = np.linspace(mel(100), mel(8000), n_mels + 2)
    m = mel(f)
    bank = np.zeros((n_mels, f.size))
    for i in range(n_mels):
        lo, mid, hi = edges[i], edges[i + 1], edges[i + 2]
        bank[i] = np.clip(np.minimum((m - lo) / (mid - lo), (hi - m) / (hi - mid)), 0, None)
    return bank


_BANK = _mel_bank()


def _logmel(x: np.ndarray, hop: int = HOP) -> tuple[np.ndarray, np.ndarray]:
    f = frames(x, FRAME, hop)
    power, _ = band_power(f)
    mel = 10 * np.log10(power @ _BANK.T + 1e-10)
    mel = np.maximum(mel, mel.max() - 60)  # ignore what's 60 dB under the loudest band
    rms = np.sqrt(np.mean(f**2, axis=1))
    return mel, active_mask(rms)


def lsd(a: np.ndarray, b: np.ndarray, band: int = 20, hop: int = 60) -> float:
    """Log-mel spectral distance (dB) between two clips of the same speech.
    Each active frame of `a` is matched to the closest frame of `b` within
    +-`band` hops (50 ms) of where it should be, on a 2.5 ms grid, so WSOLA's small timing
    shifts don't count as damage. 0 is identical."""
    ma, act = _logmel(a, hop)
    mb, _ = _logmel(b, hop)
    n, m = len(ma), len(mb)
    best = np.zeros(n)
    for i in range(n):
        centre = int(round(i * (m - 1) / max(1, n - 1)))
        lo, hi = max(0, centre - band), min(m, centre + band + 1)
        best[i] = np.sqrt(np.mean((ma[i][None, :] - mb[lo:hi]) ** 2, axis=1)).min()
    return round(float(best[act].mean()) if act.any() else 0.0, 3)


def boundary_clicks(x: np.ndarray, boundaries: list[int], radius: int = 48) -> float:
    """Largest second difference within `radius` samples of a chunk boundary,
    relative to the clip's 99.9th percentile second difference. Above ~1.5
    means a step at a boundary stands out from the speech around it."""
    d2 = np.abs(np.diff(np.asarray(x, dtype=np.float64), 2))
    ref = float(np.percentile(d2, 99.9)) + 1e-9
    worst = 0.0
    for b in boundaries:
        lo, hi = max(0, b - radius), min(d2.size, b + radius)
        if hi > lo:
            worst = max(worst, float(d2[lo:hi].max()) / ref)
    return round(worst, 3)


# --- text for intelligibility -------------------------------------------------

_NUM_WORDS = {
    "0": "zero", "1": "one", "2": "two", "3": "three", "4": "four", "5": "five",
    "6": "six", "7": "seven", "8": "eight", "9": "nine",
}


def norm_text(text: str, lang: str) -> str:
    t = unicodedata.normalize("NFKC", text).lower()
    if lang == "jp":
        return re.sub(r"[\s、。！？!?,.・「」『』…ー〜~]", "", t)
    t = t.replace("mr.", "mister").replace("&", " and ")
    t = re.sub(r"[^a-z0-9' ]+", " ", t)
    t = re.sub(r"\d", lambda m: f" {_NUM_WORDS[m.group(0)]} ", t)
    return " ".join(t.replace("'", "").split())


def edit_distance(a: list | str, b: list | str) -> int:
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        cur = [i] + [0] * len(b)
        for j, cb in enumerate(b, 1):
            cur[j] = min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ca != cb))
        prev = cur
    return prev[-1]


def error_rate(ref: str, hyp: str, lang: str) -> float:
    """CER on normalized text (letters, spaces removed): robust to how the STT
    writes numbers and to Japanese having no word breaks."""
    r, h = norm_text(ref, lang).replace(" ", ""), norm_text(hyp, lang).replace(" ", "")
    if not r:
        return 0.0
    return round(edit_distance(r, h) / len(r), 4)
