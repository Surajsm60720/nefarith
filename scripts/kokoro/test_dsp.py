"""Tests for the delivery DSP. Run with the speech server's venv:

  tmp/kokoro/venv/bin/python -I -m unittest discover -s scripts/kokoro -p 'test_*.py'
"""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from dsp import SAMPLE_RATE, Shaper, clamp_delivery, shape, stretch  # noqa: E402

RATE = SAMPLE_RATE


def voice_like(seconds: float = 2.0, f0: float = 220.0, seed: int = 0) -> np.ndarray:
    """A gliding harmonic tone with syllable-like bursts and gaps."""
    rng = np.random.default_rng(seed)
    t = np.arange(int(RATE * seconds)) / RATE
    glide = f0 * (1 + 0.08 * np.sin(2 * np.pi * 1.3 * t))
    phase = 2 * np.pi * np.cumsum(glide) / RATE
    x = sum(np.sin(k * phase) / k for k in range(1, 12))
    env = (np.sin(2 * np.pi * 3 * t) > -0.3).astype(np.float64)
    env = np.convolve(env, np.hanning(480) / 240, "same")
    x = x * env + 0.01 * rng.standard_normal(t.size)
    return (0.5 * x / np.abs(x).max()).astype(np.float32)


def f0_of(x: np.ndarray) -> float:
    """Median pitch by autocorrelation over steady 40 ms frames."""
    frame = 960
    out = []
    for s in range(0, x.size - frame, 480):
        y = x[s : s + frame] - x[s : s + frame].mean()
        if np.sqrt(np.mean(y**2)) < 0.05:
            continue
        ac = np.correlate(y, y, "full")[frame - 1 :]
        lo, hi = RATE // 600, RATE // 70
        lag = lo + int(np.argmax(ac[lo:hi]))
        out.append(RATE / lag)
    return float(np.median(out))


def stream(shaper: Shaper, x: np.ndarray, sizes: list[int]) -> tuple[np.ndarray, list[int]]:
    parts, i, k = [], 0, 0
    while i < x.size:
        n = sizes[k % len(sizes)]
        parts.append(shaper.push(x[i : i + n]))
        i += n
        k += 1
    parts.append(shaper.flush())
    bounds = list(np.cumsum([p.size for p in parts])[:-1])
    return np.concatenate(parts), bounds


class StreamingMatchesWhole(unittest.TestCase):
    CASES = [(1.0, 0.0), (0.8, 0.0), (1.18, 0.0), (1.0, 1.5), (1.1, 1.0), (0.82, -1.5), (0.78, -1.0)]

    def test_chunking_never_changes_the_audio(self):
        x = voice_like(3.0)
        for tempo, semis in self.CASES:
            whole = shape(x, tempo, semis, 0.9)
            for sizes in ([480], [9600], [37, 4001, 1200, 2], [int(RATE * 0.4)]):
                streamed, _ = stream(Shaper(tempo, semis, 0.9), x, sizes)
                self.assertEqual(streamed.size, whole.size, (tempo, semis, sizes))
                self.assertLess(float(np.abs(streamed - whole).max()), 1e-4, (tempo, semis, sizes))

    def test_no_steps_at_chunk_boundaries(self):
        x = voice_like(3.0, seed=1)
        for tempo, semis in self.CASES:
            y, bounds = stream(Shaper(tempo, semis), x, [2400, 7000, 333])
            d = np.abs(np.diff(y))
            typical = float(np.percentile(d, 99.5))
            for b in bounds:
                lo, hi = max(0, b - 3), min(d.size, b + 3)
                if hi > lo:
                    self.assertLess(float(d[lo:hi].max()), 2 * typical + 1e-6, (tempo, semis, b))


class LengthAndPitch(unittest.TestCase):
    def test_length_follows_tempo_only(self):
        x = voice_like(2.0)
        for tempo in (0.75, 0.88, 1.0, 1.1, 1.3):
            for semis in (-2.0, 0.0, 1.5):
                y = shape(x, tempo, semis)
                expected = x.size / tempo
                self.assertLess(abs(y.size - expected), 0.003 * expected + 16, (tempo, semis, y.size, expected))

    def test_pitch_moves_by_the_semitones_asked(self):
        x = voice_like(2.0, f0=200.0)
        base = f0_of(x)
        for semis in (-1.5, 1.0, 2.0):
            got = 12 * np.log2(f0_of(shape(x, 1.0, semis)) / base)
            self.assertAlmostEqual(got, semis, delta=0.35)

    def test_tempo_keeps_pitch(self):
        x = voice_like(2.0, f0=240.0)
        for tempo in (0.8, 1.2):
            got = 12 * np.log2(f0_of(stretch(x, tempo)) / f0_of(x))
            self.assertLess(abs(got), 0.35)

    def test_neutral_is_untouched(self):
        x = voice_like(1.0)
        np.testing.assert_array_equal(shape(x, 1.0, 0.0, 1.0), x)
        self.assertFalse(Shaper().active)


class NoClipping(unittest.TestCase):
    def test_full_scale_input_stays_in_range(self):
        t = np.arange(RATE * 2) / RATE
        x = (0.99 * np.sign(np.sin(2 * np.pi * 180 * t))).astype(np.float32)  # square wave: worst ringing
        for tempo, semis in ((1.0, 2.0), (1.0, -2.0), (0.8, 1.5), (1.2, -1.0)):
            y = shape(x, tempo, semis)
            # Resampling rings a square wave past full scale; the soft limiter
            # must keep it under, so the server never hard-clips.
            self.assertLess(float(np.abs(y).max()), 1.0, (tempo, semis))
        speech = voice_like(2.0) * 1.9  # peaks at 0.95
        for tempo, semis in ((1.0, 2.0), (0.8, -1.5)):
            self.assertLess(float(np.abs(shape(speech, tempo, semis)).max()), 1.0)

    def test_limiter_leaves_normal_levels_alone(self):
        x = voice_like(1.0) * 1.7  # peaks at 0.85, under the knee
        np.testing.assert_allclose(shape(x, 1.0, 0.0, 0.9), x * 0.9, atol=1e-6)

    def test_a_boost_never_clips_and_streams_seamlessly(self):
        loud = voice_like(2.0) * 1.6  # peaks at 0.8, Qwen's loudest
        for tempo, semis in ((1.0, 0.0), (1.12, 0.5)):
            whole = shape(loud, tempo, semis, 1.3)
            self.assertLess(float(np.abs(whole).max()), 1.0)
            streamed, _ = stream(Shaper(tempo, semis, 1.3), loud, [777, 5000])
            self.assertLess(float(np.abs(streamed - whole).max()), 1e-4)
        quiet = voice_like(1.0) * 1.2  # peaks at 0.6: a boost to 0.78 passes untouched
        np.testing.assert_allclose(shape(quiet, 1.0, 0.0, 1.3), quiet * 1.3, atol=1e-6)

    def test_gain_only_scales(self):
        x = voice_like(1.0)
        np.testing.assert_allclose(shape(x, 1.0, 0.0, 0.5), x * 0.5, atol=1e-7)


class Clamp(unittest.TestCase):
    def test_clamps_and_defaults(self):
        self.assertEqual(clamp_delivery(None), (1.0, 1.0, 0.0))
        self.assertEqual(clamp_delivery({"tempo": 1.1, "gain": 0.8}), (1.1, 0.8, 0.0))
        self.assertEqual(clamp_delivery({"tempo": 9, "gain": 3, "pitch": 12}), (1.3, 1.4, 3.0))
        self.assertEqual(clamp_delivery({"tempo": "x", "gain": float("nan"), "pitch": -9}), (1.0, 1.0, -3.0))


if __name__ == "__main__":
    unittest.main()
