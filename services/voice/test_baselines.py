"""Tests for each voice's baseline: the file it is kept in, and measuring it in the background.

  tmp/kokoro/venv/bin/python -I -m unittest discover -s services/voice -p 'test_*.py'
"""

from __future__ import annotations

import json
import sys
import tempfile
import time
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import baselines  # noqa: E402
from baselines import LINES, VERSION, Activity, Busy, Calibrator, file_digest, measure, read, write  # noqa: E402
from steady import Band  # noqa: E402

RATE = 24000
KEY = {"lang": "en", "model": "m@1", "ref": "3:abc", "seed": 7}


def tone(hz: float, seconds: float = 1.0) -> np.ndarray:
    t = np.arange(int(RATE * seconds)) / RATE
    return (0.3 * sum(np.sin(2 * np.pi * k * hz * t) / k for k in range(1, 6))).astype(np.float32)


class File(unittest.TestCase):
    def setUp(self) -> None:
        self.dir = Path(tempfile.mkdtemp())
        self.path = self.dir / "nef.steady.json"

    def test_round_trip(self):
        baseline = measure([200, 205, 195, 210, 190, 200])
        assert baseline is not None
        write(self.path, KEY, baseline)
        again = read(self.path, KEY)
        self.assertIsNotNone(again)
        self.assertAlmostEqual(again.hz, baseline.hz, places=1)
        self.assertEqual(again.band, baseline.band)

    def test_another_key_is_not_hers(self):
        write(self.path, KEY, measure([200] * 6))
        self.assertIsNone(read(self.path, {**KEY, "ref": "4:def"}))
        self.assertIsNone(read(self.path, {**KEY, "model": "m@2"}))

    def test_bad_files_are_measured_again_not_a_crash(self):
        for text in ("[1, 2]", '"x"', "null", "{", json.dumps({"version": VERSION, "key": KEY, "hz": float("nan"), "lines": []}).replace("NaN", "NaN"),
                     json.dumps({"version": VERSION, "key": KEY, "hz": -5, "lines": [200]}),
                     json.dumps({"version": VERSION, "key": KEY, "hz": 3, "lines": [200]}),
                     json.dumps({"version": VERSION, "key": KEY, "hz": 200, "lines": "no"}),
                     json.dumps({"version": VERSION - 1, "key": KEY, "hz": 200, "lines": [200]})):
            with self.subTest(text=text):
                self.path.write_text(text)
                self.assertIsNone(read(self.path, KEY))
        self.assertIsNone(read(self.dir / "missing.json", KEY))

    def test_write_is_atomic(self):
        write(self.path, KEY, measure([200] * 6))
        self.assertEqual([p.name for p in self.dir.iterdir()], ["nef.steady.json"])

    def test_digest_follows_the_file(self):
        ref = self.dir / "ref.wav"
        ref.write_bytes(b"one")
        first = file_digest(ref)
        ref.write_bytes(b"two")
        self.assertNotEqual(first, file_digest(ref))
        self.assertEqual(file_digest(None), "")
        self.assertEqual(file_digest(self.dir / "none.wav"), "")


class Measure(unittest.TestCase):
    def test_too_few_voiced_lines(self):
        self.assertIsNone(measure([200, 0, 0, 0, 0, 0]))

    def test_wide_lines_open_her_band(self):
        wide = measure([200 * 2 ** (k / 12) for k in (-6, -4, -1, 0, 0, 1, 2, 4, 6, 7)])
        assert wide is not None
        self.assertGreater(wide.band.piece_st, Band().piece_st)


class Calibrating(unittest.TestCase):
    def setUp(self) -> None:
        self.dir = Path(tempfile.mkdtemp())
        self.logs: list[str] = []
        self.idle = True

    def calibrator(self, **kw) -> Calibrator:
        return Calibrator(self.dir, lambda: self.idle, log=self.logs.append, poll_s=0.01, **kw)

    def test_measured_once_in_the_background(self):
        calls: list[str] = []
        cal = self.calibrator()

        def render(line: str) -> np.ndarray:
            calls.append(line)
            return tone(210)

        self.assertIsNone(cal.get("nef", "en", KEY, render, RATE))
        self.assertIsNone(cal.get("nef", "en", KEY, render, RATE))  # one job, not two
        got = cal.wait("nef", 5)
        self.assertIsNotNone(got)
        self.assertEqual(len(calls), len(LINES["en"]))
        self.assertLess(abs(got.hz - 210), 5)
        self.assertEqual(cal.get("nef", "en", KEY, render, RATE), got)
        self.assertTrue((self.dir / "nef.steady.json").is_file())
        self.assertIn("voice-steady baseline: nef en", self.logs[-1])

    def test_waits_while_busy_and_yields_to_requests(self):
        self.idle = False
        busy = iter([True, True])
        lines: list[str] = []

        def render(line: str) -> np.ndarray:
            if next(busy, False):
                raise Busy()
            lines.append(line)
            return tone(200)

        cal = self.calibrator()
        cal.get("nef", "en", KEY, render, RATE)
        time.sleep(0.1)
        self.assertEqual(lines, [])  # never while the server is busy
        self.idle = True
        self.assertIsNotNone(cal.wait("nef", 5))
        self.assertEqual(len(lines), len(LINES["en"]))  # a Busy line is tried again, not skipped

    def test_failure_backs_off(self):
        now = [100.0]
        cal = self.calibrator(clock=lambda: now[0], backoff_s=60)
        calls = [0]

        def broken(line: str) -> np.ndarray:
            calls[0] += 1
            raise RuntimeError("model gone")

        cal.get("nef", "en", KEY, broken, RATE)
        self.assertIsNone(cal.wait("nef", 5))
        self.assertTrue(cal.failed("nef"))
        self.assertIn("voice-steady baseline failed: nef", self.logs[-1])
        self.assertIsNone(cal.get("nef", "en", KEY, broken, RATE))
        time.sleep(0.05)
        self.assertEqual(calls[0], 1)  # not again within the back-off
        now[0] += 61
        cal.get("nef", "en", KEY, broken, RATE)
        cal.wait("nef", 5)
        self.assertEqual(calls[0], 2)

    def test_recalibrating_keeps_her_baseline_until_the_new_one_is_in(self):
        cal = self.calibrator()
        cal.get("nef", "en", KEY, lambda line: tone(200), RATE)
        old = cal.wait("nef", 5)
        assert old is not None
        cal.renew("nef")
        self.idle = False  # the new measurement waits for a quiet server
        self.assertIs(cal.get("nef", "en", KEY, lambda line: tone(240), RATE), old)  # still checked meanwhile
        self.assertIs(cal.get("nef", "en", KEY, lambda line: tone(240), RATE), old)
        self.idle = True
        new, fresh = cal.renewed("nef", 5)
        self.assertTrue(fresh)
        assert new is not None
        self.assertLess(abs(new.hz - 240), 5)
        self.assertIs(cal.get("nef", "en", KEY, lambda line: tone(240), RATE), new)

    def test_a_failed_recalibration_leaves_her_baseline_as_it_was(self):
        cal = self.calibrator()
        cal.get("nef", "en", KEY, lambda line: tone(200), RATE)
        old = cal.wait("nef", 5)
        cal.renew("nef")

        def broken(line: str) -> np.ndarray:
            raise RuntimeError("model gone")

        cal.get("nef", "en", KEY, broken, RATE)
        kept, fresh = cal.renewed("nef", 5)
        self.assertFalse(fresh)
        self.assertIs(kept, old)
        self.assertIs(cal.get("nef", "en", KEY, broken, RATE), old)
        self.assertIn("her baseline before stays", self.logs[-1])
        self.assertTrue((self.dir / "nef.steady.json").is_file())

    def test_silent_lines_fail_rather_than_guess(self):
        cal = self.calibrator()
        cal.get("nef", "en", KEY, lambda line: np.zeros(RATE, dtype=np.float32), RATE)
        self.assertIsNone(cal.wait("nef", 5))
        self.assertTrue(cal.failed("nef"))

    def test_stop_cancels(self):
        self.idle = False
        cal = self.calibrator()
        cal.get("nef", "en", KEY, lambda line: tone(200), RATE)
        cal.stop()
        self.assertIsNone(cal.wait("nef", 2))


class Activity_(unittest.TestCase):
    def test_idle_after_the_last_request(self):
        now = [0.0]
        activity = Activity(clock=lambda: now[0])
        now[0] = 10.0
        self.assertTrue(activity.idle())
        with activity:
            self.assertFalse(activity.idle())
        self.assertFalse(activity.idle())  # just ended
        now[0] += baselines.IDLE_S
        self.assertTrue(activity.idle())

    def test_counts_concurrent_requests(self):
        activity = Activity()
        with activity, activity:
            self.assertEqual(activity.active, 2)
        self.assertEqual(activity.active, 0)


if __name__ == "__main__":
    unittest.main()
