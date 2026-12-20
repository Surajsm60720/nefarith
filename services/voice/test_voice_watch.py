"""Tests for the live drift count, the short check's lines, and judging a piece in its reply. Run with the
speech server's venv:

  tmp/kokoro/venv/bin/python -I -m unittest discover -s services/voice -p 'test_*.py'
"""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from steady import JOIN_GAP_S, Band, Frames, Verdict, f0_track, far, judge, judge_in_reply  # noqa: E402
from test_steady import RATE, piece, sentence, shifted  # noqa: E402
from voice_watch import CHECK_LINES, DriftTally, ReplyWatch, check_lines  # noqa: E402

WIDE = Band(piece_st=5.5, phrase_st=6.5)
HZ = 280.0


class DriftTallyTest(unittest.TestCase):
    def test_keeps_the_last_window_per_voice_and_language(self) -> None:
        tally = DriftTally(None, window=3, clock=lambda: 100.0)
        for ok in (False, True, True, False, False):
            tally.record("yuri", "en", ok, "contrast")
        tally.record("yuri", "j", True)
        view = {(v["agent"], v["lang"]): v for v in tally.view()}
        self.assertEqual((view[("yuri", "en")]["off"], view[("yuri", "en")]["of"]), (2, 3))
        self.assertEqual(view[("yuri", "en")]["reasons"], {"contrast": 2})
        self.assertEqual((view[("yuri", "ja")]["off"], view[("yuri", "ja")]["of"]), (0, 1))
        self.assertIsNone(view[("yuri", "ja")]["lastOffAt"])

    def test_survives_a_restart_and_forgets_after_recalibration(self) -> None:
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "live-drift.json"
            first = DriftTally(path, window=20)
            first.record("sonora", "en", False, "piece")
            first.record("sonora", "en", True)
            again = DriftTally(path, window=20)
            self.assertEqual(again.view()[0]["off"], 1)
            self.assertEqual(again.view()[0]["of"], 2)
            again.forget("sonora", "en")
            self.assertEqual(DriftTally(path).view(), [])

    def test_a_broken_file_is_ignored(self) -> None:
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "live-drift.json"
            path.write_text("{not json")
            self.assertEqual(DriftTally(path).view(), [])
            path.write_text(json.dumps({"version": 1, "voices": [{"agent": "nef"}]}))
            self.assertEqual(DriftTally(path).view(), [])


class CheckLinesTest(unittest.TestCase):
    def test_a_few_lines_per_language(self) -> None:
        self.assertEqual(check_lines("en", 4), list(CHECK_LINES["en"]))
        self.assertEqual(len(check_lines("j", 2)), 2)
        self.assertEqual(len(check_lines("ja", 0)), 1)
        self.assertEqual(len(check_lines("en", 99)), len(CHECK_LINES["en"]))


class ReplyWatchTest(unittest.TestCase):
    def test_unchecked_replies_are_not_judged(self) -> None:
        watch = ReplyWatch(RATE)
        watch.heard(sentence(1.5, HZ))
        self.assertIsNone(watch.verdict())

    def test_judges_the_whole_reply_as_sent(self) -> None:
        watch = ReplyWatch(RATE)
        watch.checked_against(HZ, WIDE)
        watch.heard(piece(sentence(1.6, HZ, 1), sentence(1.6, HZ, 2)))
        watch.heard(np.zeros(int(RATE * 0.3), dtype=np.float32))  # the pause between pieces
        watch.heard(sentence(1.6, shifted(HZ, 4.5), 3))
        verdict = watch.verdict()
        assert verdict is not None
        self.assertFalse(verdict.ok)
        self.assertEqual(verdict.reason, "contrast")


class JudgeInReplyTest(unittest.TestCase):
    def test_a_piece_in_her_band_alone_but_apart_from_the_reply_is_a_join(self) -> None:
        before = piece(sentence(1.6, HZ, 1), sentence(1.6, HZ, 2))
        apart = sentence(1.6, shifted(HZ, 4.5), 3)
        alone = judge(apart, RATE, HZ, WIDE)
        self.assertTrue(alone.ok)
        verdict = judge_in_reply(alone, before, apart, RATE, HZ, WIDE)
        self.assertFalse(verdict.ok)
        self.assertEqual(verdict.reason, "join")
        self.assertTrue(far(type("T", (), {"capped": False, "verdict": verdict})()))
        # Her own pitch after the same start is fine.
        same = sentence(1.6, HZ, 4)
        self.assertTrue(judge_in_reply(judge(same, RATE, HZ, WIDE), before, same, RATE, HZ, WIDE).ok)

    def test_what_was_said_before_sitting_apart_is_not_this_takes_fault(self) -> None:
        before = sentence(1.6, shifted(HZ, 4.5), 1)
        after = piece(sentence(1.6, HZ, 2), sentence(1.6, HZ, 3))
        verdict = judge(after, RATE, HZ, WIDE)
        self.assertTrue(verdict.ok)
        self.assertTrue(judge_in_reply(verdict, before, after, RATE, HZ, WIDE).ok)

    def test_the_reply_so_far_measured_once_judges_as_its_audio_does(self) -> None:
        first, second = sentence(1.6, HZ, 1), sentence(1.6, HZ, 2)
        apart = sentence(1.6, shifted(HZ, 4.5), 3)
        said = Frames.of(first, RATE).then(Frames.of(second, RATE), JOIN_GAP_S, RATE)
        gap = np.zeros(int(RATE * JOIN_GAP_S), dtype=np.float32)
        joined = np.concatenate([first, gap, second])
        # Frame for frame as measuring the joined audio, but for the frames that straddle the pause.
        a, b = said.track(), f0_track(joined, RATE)
        self.assertLessEqual(abs(a.size - b.size), 4)
        n = min(a.size, b.size)
        self.assertGreater(np.mean(np.abs(a[:n] - b[:n]) < 1.0), 0.97)
        alone = judge(apart, RATE, HZ, WIDE)
        cached = judge_in_reply(alone, said, apart, RATE, HZ, WIDE)
        self.assertEqual(cached.reason, "join")
        # Where in this take the stretch that sits apart lies.
        self.assertGreaterEqual(cached.worst_from_s, 0.0)
        self.assertGreater(cached.worst_to_s, cached.worst_from_s)
        self.assertLessEqual(cached.worst_to_s, apart.size / RATE + 0.05)

    def test_judge_says_where_the_stretch_out_of_band_lies(self) -> None:
        audio = piece(sentence(1.6, HZ, 1), sentence(1.6, HZ, 3), sentence(1.6, shifted(HZ, 8), 2))
        verdict = judge(audio, RATE, HZ, WIDE)
        self.assertFalse(verdict.ok)
        self.assertNotEqual(verdict.reason, "piece")
        self.assertGreater(verdict.worst_from_s, 1.5)  # not the first sentence
        self.assertGreater(verdict.worst_to_s, 4.5)  # the last
        whole = judge(piece(sentence(1.6, shifted(HZ, 8), 1), sentence(1.6, shifted(HZ, 8), 2)), RATE, HZ, WIDE)
        self.assertEqual(whole.reason, "piece")
        self.assertEqual(whole.worst_from_s, 0.0)

    def test_nothing_before_or_already_off_is_left_as_it_is(self) -> None:
        audio = sentence(1.6, HZ, 1)
        verdict = judge(audio, RATE, HZ, WIDE)
        self.assertIs(judge_in_reply(verdict, np.zeros(0, dtype=np.float32), audio, RATE, HZ, WIDE), verdict)
        off = Verdict(400.0, 6.0, 0.0, 0.0, 100, False, "piece", 0.5)
        self.assertIs(judge_in_reply(off, sentence(1.6, HZ), audio, RATE, HZ, WIDE), off)


if __name__ == "__main__":
    unittest.main()
