"""Tests for moving an off-pitch take back to her voice (mend.py). Needs pyworld in the speech venv."""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from dsp import median_f0  # noqa: E402
from mend import MAX_SHIFT_ST, mend, shift_stretch  # noqa: E402
from steady import Take, judge, report_lines, semitones  # noqa: E402
from test_steady import BAND, RATE, piece, sentence, shifted, voice  # noqa: E402

HER = 220.0


def measure(audio: np.ndarray):
    return judge(audio, RATE, HER, BAND)


class ShiftStretch(unittest.TestCase):
    def test_whole_clip_moves_and_keeps_length(self):
        audio = voice(2.5, shifted(HER, -4))
        out = shift_stretch(audio, RATE, 4.0)
        self.assertEqual(out.size, audio.size)
        self.assertAlmostEqual(semitones(median_f0(out, RATE), HER), 0.0, delta=0.6)

    def test_only_the_stretch_moves(self):
        audio = piece(sentence(2.0, HER, 1), sentence(2.0, shifted(HER, -5), 2))
        cut = audio.size // 2
        out = shift_stretch(audio, RATE, 5.0, cut / RATE + 0.2, audio.size / RATE)
        self.assertEqual(out.size, audio.size)
        np.testing.assert_array_equal(out[: int(RATE * 1.5)], audio[: int(RATE * 1.5)])  # the first sentence as rendered
        self.assertAlmostEqual(semitones(median_f0(out[cut + RATE // 2 :], RATE), HER), 0.0, delta=1.0)


class Mend(unittest.TestCase):
    def test_a_low_piece_comes_back_in_band(self):
        take = Take(voice(2.5, shifted(HER, -4.5)), measure(voice(2.5, shifted(HER, -4.5))), 7)
        self.assertFalse(take.good)
        fixed = mend(take, RATE, HER, measure)
        self.assertIsNotNone(fixed)
        self.assertTrue(fixed.verdict.ok, fixed.verdict)
        self.assertAlmostEqual(fixed.mended_st, 4.5, delta=0.7)
        self.assertEqual(fixed.seed, 7)

    def test_good_silent_and_far_takes_are_left(self):
        good = voice(2.5, HER)
        self.assertIsNone(mend(Take(good, measure(good), 7), RATE, HER, measure))
        quiet = np.zeros(RATE * 2, dtype=np.float32)
        self.assertIsNone(mend(Take(quiet, measure(quiet), 7), RATE, HER, measure))
        far = voice(2.5, shifted(HER, -(MAX_SHIFT_ST + 2)))
        self.assertIsNone(mend(Take(far, measure(far), 7), RATE, HER, measure))

    def test_a_babbling_take_is_left(self):
        low = voice(2.5, shifted(HER, -4.5))
        self.assertIsNone(mend(Take(low, measure(low), 7, capped=True), RATE, HER, measure))

    def test_logged_as_mended(self):
        low = voice(2.5, shifted(HER, -4.5))
        take = Take(low, measure(low), 7)
        fixed = mend(take, RATE, HER, measure)
        lines = report_lines("capella", "e", fixed, [take], HER, BAND)
        self.assertTrue(lines[-1].startswith("voice-steady mended: capella en take=1 seed=7 moved=+"), lines)


if __name__ == "__main__":
    unittest.main()
