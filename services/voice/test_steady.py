"""Tests for the pitch check on every rendered piece. Run with the speech server's venv:

  tmp/kokoro/venv/bin/python -I -m unittest discover -s services/voice -p 'test_*.py'
"""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from dsp import median_f0  # noqa: E402
from steady import Band, Take, Verdict, f0_track, fold_octaves, judge, log_line, pick_take, report_lines, semitones, short_seeds, window_medians  # noqa: E402

RATE = 24000
BAND = Band(piece_st=3.0, window_st=6.0, window_s=0.6, window_min=15, min_voiced=25)


def voice(seconds: float, f0, seed: int = 0) -> np.ndarray:
    """Harmonic voice-like audio with syllable bursts. `f0` is Hz, or an array of Hz per sample."""
    rng = np.random.default_rng(seed)
    n = int(RATE * seconds)
    t = np.arange(n) / RATE
    base = np.broadcast_to(np.asarray(f0, dtype=np.float64), (n,))
    glide = base * (1 + 0.04 * np.sin(2 * np.pi * 1.3 * t))
    phase = 2 * np.pi * np.cumsum(glide) / RATE
    x = sum(np.sin(k * phase) / k for k in range(1, 10))
    env = (np.sin(2 * np.pi * 3 * t) > -0.5).astype(np.float64)
    env = np.convolve(env, np.hanning(480) / 240, "same")
    x = x * env + 0.005 * rng.standard_normal(n)
    return (0.5 * x / np.abs(x).max()).astype(np.float32)


def shifted(hz: float, st: float) -> float:
    return hz * 2 ** (st / 12)


def looped_median_f0(audio: np.ndarray, rate: int) -> float:
    """The per-frame loop median_f0 used before f0_track (one np.correlate per frame), kept to prove
    the FFT track reads the same pitch: references were chosen with it."""
    frame, hop = int(rate * 0.04), int(rate * 0.01)
    lo, hi = max(2, int(rate / 1000)), int(rate / 70)
    level = np.sqrt(np.mean(audio**2))
    pitches = []
    for start in range(0, max(0, audio.size - frame), hop):
        x = audio[start : start + frame]
        if np.sqrt(np.mean(x**2)) < 0.5 * level:
            continue
        x = x - x.mean()
        corr = np.correlate(x, x, mode="full")[frame - 1 :]
        if corr[0] <= 0:
            continue
        norm = corr[lo:hi] / (frame - np.arange(lo, hi))
        best = float(norm.max())
        if best <= 0 or corr[lo + int(np.argmax(norm))] / corr[0] <= 0.45:
            continue
        peaks = np.where((norm[1:-1] >= norm[:-2]) & (norm[1:-1] >= norm[2:]) & (norm[1:-1] >= 0.9 * best))[0] + 1
        pitches.append(rate / (lo + int(peaks[0] if peaks.size else np.argmax(norm))))
    return float(np.median(pitches)) if pitches else 0.0


class Track(unittest.TestCase):
    def test_reads_the_same_pitch_as_the_old_loop(self):
        for hz in (195.0, 247.0, 393.0, 530.0):
            x = voice(2.5, hz)
            self.assertAlmostEqual(median_f0(x, RATE), looped_median_f0(x, RATE), places=2)
            self.assertLess(abs(semitones(median_f0(x, RATE), hz)), 0.5)

    def test_48k_too(self):
        rate = 48000
        t = np.arange(rate * 2) / rate
        x = (0.4 * sum(np.sin(2 * np.pi * k * 212 * t) / k for k in range(1, 8))).astype(np.float32)
        track = f0_track(x, rate)
        self.assertLess(abs(semitones(float(np.median(track[track > 0])), 212)), 0.3)

    def test_silence_and_tiny_input(self):
        self.assertEqual(f0_track(np.zeros(RATE, dtype=np.float32), RATE).max(initial=0), 0)
        self.assertEqual(f0_track(np.zeros(10, dtype=np.float32), RATE).size, 0)

    def test_windows_follow_a_change(self):
        f0 = np.where(np.arange(RATE * 3) < RATE * 1.5, 220.0, 330.0)
        windows = window_medians(f0_track(voice(3, f0), RATE), 0.6)
        self.assertLess(abs(semitones(windows[0], 220)), 0.7)
        self.assertLess(abs(semitones(windows[-1], 330)), 0.7)


class Octaves(unittest.TestCase):
    def test_octave_slips_are_folded_back(self):
        track = np.array([0, 200, 400, 100, 210, 0], dtype=np.float32)
        self.assertEqual(fold_octaves(track, 200).tolist(), [0, 200, 200, 200, 210, 0])

    def test_a_real_shift_under_an_octave_is_kept(self):
        track = np.array([200, 320, 140], dtype=np.float32)
        self.assertEqual(fold_octaves(track, 200).tolist(), [200, 320, 140])

    def test_an_octave_slip_alone_is_not_a_shift(self):
        # A stretch the tracker read an octave high is not her going off.
        x = voice(3, 200.0)
        track = f0_track(x, RATE)
        track[track.size // 2 :][track[track.size // 2 :] > 0] *= 2
        windows = window_medians(fold_octaves(track, 200), 0.6)
        self.assertLess(max(abs(semitones(w, 200)) for w in windows), 1.0)


class Defaults(unittest.TestCase):
    def test_default_band_is_wide_for_stretches(self):
        band = Band()
        self.assertGreaterEqual(band.window_st, band.piece_st)
        self.assertGreaterEqual(band.window_s, 0.6)


class Semitones(unittest.TestCase):
    def test_signed_and_octave(self):
        self.assertAlmostEqual(semitones(440, 220), 12.0)
        self.assertAlmostEqual(semitones(220, 440), -12.0)
        self.assertEqual(semitones(0, 220), 0.0)
        self.assertEqual(semitones(220, 0), 0.0)


class Judge(unittest.TestCase):
    def test_in_band(self):
        verdict = judge(voice(2.5, 210), RATE, 200, BAND)
        self.assertTrue(verdict.ok)
        self.assertEqual(verdict.reason, "")
        self.assertLess(abs(verdict.off_st), 1.5)

    def test_whole_piece_off(self):
        verdict = judge(voice(2.5, shifted(200, 5)), RATE, 200, BAND)
        self.assertFalse(verdict.ok)
        self.assertEqual(verdict.reason, "piece")
        self.assertGreater(verdict.off_st, 4)

    def test_whole_piece_off_low(self):
        verdict = judge(voice(2.5, shifted(300, -4)), RATE, 300, BAND)
        self.assertFalse(verdict.ok)
        self.assertLess(verdict.off_st, -3)

    def test_part_of_a_piece_off(self):
        # The last third goes up 8 semitones: the piece's median stays in band, a stretch doesn't.
        n = RATE * 3
        f0 = np.where(np.arange(n) < n * 2 // 3, 200.0, shifted(200, 8))
        verdict = judge(voice(3, f0), RATE, 200, BAND)
        self.assertFalse(verdict.ok)
        self.assertEqual(verdict.reason, "window")
        self.assertGreater(verdict.worst_st, 6)
        self.assertLess(abs(verdict.off_st), BAND.piece_st)

    def test_short_word_is_not_judged(self):
        verdict = judge(voice(0.25, shifted(200, 9)), RATE, 200, BAND)
        self.assertTrue(verdict.ok)

    def test_long_noise_is_a_broken_render(self):
        noise = (0.2 * np.random.default_rng(1).standard_normal(RATE * 3)).astype(np.float32)
        verdict = judge(noise, RATE, 200, BAND)
        self.assertFalse(verdict.ok)
        self.assertEqual(verdict.reason, "silent")

    def test_no_baseline_is_always_ok(self):
        self.assertTrue(judge(voice(2, 500), RATE, 0, BAND).ok)

    def test_log_line_has_everything(self):
        verdict = judge(voice(2.5, shifted(200, 5)), RATE, 200, BAND)
        line = log_line("nef", "en", verdict, 200, BAND, "off", 0, 7)
        for part in ("voice-steady off", "nef en", "take=1", "seed=7", "baseline=200Hz", "band=±3/±6 st", "reason=piece"):
            self.assertIn(part, line)
        self.assertIn("ja", log_line("nef", "j", verdict, 200, BAND, "repaired", 1, 11))


def verdict(off: float, ok: bool | None = None) -> Verdict:
    ok = abs(off) <= 3 if ok is None else ok
    return Verdict(200 * 2 ** (off / 12), off, 0.0, 0.0, 100, ok, "" if ok else "piece")


class PickTake(unittest.TestCase):
    def run_pick(self, offs: dict[int, float], seeds=(7, 11, 23), capped=(), **kw):
        rendered: list[int] = []

        def render(seed: int):
            rendered.append(seed)
            return np.full(10, float(offs[seed]), dtype=np.float32), seed in capped

        best, takes = pick_take(render, seeds, lambda audio: verdict(float(audio[0])), **kw)
        return best, takes, rendered

    def test_first_take_in_band_is_sent_without_retry(self):
        best, takes, rendered = self.run_pick({7: 1.0, 11: 0.0, 23: 0.0})
        self.assertEqual(rendered, [7])
        self.assertEqual(best.seed, 7)

    def test_off_take_is_rendered_again(self):
        best, takes, rendered = self.run_pick({7: 6.0, 11: 0.5, 23: 0.0})
        self.assertEqual(rendered, [7, 11])
        self.assertEqual(best.seed, 11)
        self.assertTrue(best.good)

    def test_short_piece_gets_more_seeds_when_all_miss(self):
        more = lambda takes: short_seeds(takes, rate=10, seconds=2.0, seeds=(42, 99))
        best, takes, rendered = self.run_pick({7: 6.0, 11: -5.0, 23: 7.0, 42: 0.5, 99: 0.0}, more=more)
        self.assertEqual(rendered, [7, 11, 23, 42])
        self.assertEqual(best.seed, 42)

    def test_more_seeds_wait_until_the_usual_ones_miss(self):
        more = lambda takes: short_seeds(takes, rate=10, seconds=2.0, seeds=(42, 99))
        _, _, rendered = self.run_pick({7: 6.0, 11: 0.0, 23: 0.0, 42: 0.0, 99: 0.0}, more=more)
        self.assertEqual(rendered, [7, 11])

    def test_long_piece_gets_no_more_seeds(self):
        # 10 samples at 10 Hz is 1 s: past a 0.5 s limit.
        more = lambda takes: short_seeds(takes, rate=10, seconds=0.5, seeds=(42, 99))
        best, _, rendered = self.run_pick({7: 6.0, 11: -5.0, 23: 7.0, 42: 0.0, 99: 0.0}, more=more)
        self.assertEqual(rendered, [7, 11, 23])
        self.assertEqual(best.seed, 11)

    def test_more_seeds_still_stop_at_the_deadline(self):
        more = lambda takes: short_seeds(takes, rate=10, seconds=2.0, seeds=(42, 99))
        calls = iter([True, True, False])
        _, _, rendered = self.run_pick({7: 6.0, 11: -5.0, 23: 7.0, 42: 0.0, 99: 0.0}, more=more, may_retry=lambda: next(calls))
        self.assertEqual(rendered, [7, 11, 23])

    def test_all_off_keeps_the_closest(self):
        best, takes, rendered = self.run_pick({7: 6.0, 11: -4.0, 23: 8.0})
        self.assertEqual(rendered, [7, 11, 23])
        self.assertEqual(best.seed, 11)
        self.assertFalse(best.good)

    def test_capped_take_loses_to_an_uncapped_one(self):
        best, _, rendered = self.run_pick({7: 0.0, 11: 5.0, 23: 6.0}, capped=(7,))
        self.assertEqual(rendered, [7, 11, 23])
        self.assertEqual(best.seed, 11)

    def test_no_time_left_stops_retries(self):
        best, _, rendered = self.run_pick({7: 6.0, 11: 0.0, 23: 0.0}, may_retry=lambda: False)
        self.assertEqual(rendered, [7])
        self.assertEqual(best.seed, 7)

    def test_settle_keeps_trying_for_a_closer_take(self):
        best, _, rendered = self.run_pick({7: 2.0, 11: 1.5, 23: 0.2}, settle=lambda v: abs(v.off_st) < 0.5)
        self.assertEqual(rendered, [7, 11, 23])
        self.assertEqual(best.seed, 23)

    def test_settle_unmet_still_sends_the_closest_good_take(self):
        best, _, _ = self.run_pick({7: 2.0, 11: 1.5, 23: 2.5}, settle=lambda v: abs(v.off_st) < 0.5)
        self.assertEqual(best.seed, 11)

    def test_report_lines(self):
        # Real audio arrays in each take: the chosen take is found by identity, never by comparing arrays.
        best, takes, _ = self.run_pick({7: 6.0, 11: 0.5, 23: 0.0})
        lines = report_lines("yuri", "en", best, takes, 200, BAND)
        self.assertEqual(len(lines), 2)
        self.assertIn("voice-steady off: yuri en take=1 seed=7", lines[0])
        self.assertIn("voice-steady repaired: yuri en take=2 seed=11", lines[1])
        best, takes, _ = self.run_pick({7: 6.0, 11: -4.0, 23: 8.0})
        lines = report_lines("sonora", "j", best, takes, 400, BAND)
        self.assertEqual(len(lines), 4)
        self.assertIn("voice-steady kept-closest: sonora ja take=2 seed=11", lines[-1])
        best, takes, _ = self.run_pick({7: 0.0, 11: 0.0, 23: 0.0})
        self.assertEqual(report_lines("nef", "en", best, takes, 200, BAND), [])
        best, takes, _ = self.run_pick({7: 0.0, 11: 0.0, 23: 0.0}, capped=(7,))
        self.assertIn("voice-steady capped:", report_lines("nef", "en", best, takes, 200, BAND)[0])

    def test_take_good(self):
        self.assertTrue(Take(np.zeros(1), verdict(0), 7).good)
        self.assertFalse(Take(np.zeros(1), verdict(0), 7, capped=True).good)
        self.assertFalse(Take(np.zeros(1), verdict(5), 7).good)


if __name__ == "__main__":
    unittest.main()
