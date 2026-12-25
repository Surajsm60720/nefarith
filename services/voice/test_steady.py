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
from steady import (  # noqa: E402
    Band,
    far,
    judge_join,
    Pacing,
    Take,
    Verdict,
    band_for,
    f0_track,
    fold_from,
    fold_octaves,
    judge,
    log_line,
    phrases,
    pick_take,
    report_lines,
    semitones,
    short_seeds,
    window_medians,
)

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


def sentence(seconds: float, hz: float, seed: int = 0, fall_st: float = 2.0, gain: float = 1.0) -> np.ndarray:
    """A sentence: her pitch falling `fall_st` semitones from start to end (declination)."""
    n = int(RATE * seconds)
    f0 = hz * 2 ** ((fall_st / 2 - fall_st * np.arange(n) / n) / 12)
    return voice(seconds, f0, seed) * gain


def piece(*parts: np.ndarray, pause_s: float = 0.35) -> np.ndarray:
    """Sentences with a pause between them, as the clone renders a multi-sentence piece."""
    gap = np.zeros(int(RATE * pause_s), dtype=np.float32)
    out: list[np.ndarray] = []
    for k, part in enumerate(parts):
        if k:
            out.append(gap)
        out.append(part)
    return np.concatenate(out)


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
    def test_a_short_slip_is_folded_back(self):
        track = f0_track(voice(3, 200.0), RATE)
        voiced = np.nonzero(track > 0)[0]
        slip = voiced[100:108]  # 80 ms read an octave high
        track[slip] *= 2
        folded = fold_octaves(track)
        self.assertLess(max(abs(semitones(float(f), 200)) for f in folded[slip]), 1.5)

    def test_a_long_stretch_up_there_is_kept(self):
        # Eleven semitones up for a whole sentence is her voice going somewhere else, not the tracker.
        x = piece(sentence(2.5, 200, 1), sentence(2.5, shifted(200, 11), 2), sentence(2.5, 200, 3))
        track = f0_track(x, RATE)
        folded = fold_octaves(track)
        middle = folded[int(3.0 / 0.01) : int(4.9 / 0.01)]
        self.assertGreater(semitones(float(np.median(middle[middle > 0])), 200), 9)

    def test_a_real_shift_under_an_octave_is_kept(self):
        track = np.array([200] * 20 + [300] * 20 + [160] * 20, dtype=np.float32)
        self.assertEqual(fold_octaves(track).tolist(), track.tolist())

    def test_the_backstop_folds_against_the_piece(self):
        track = np.array([0, 200, 400, 100, 210, 0], dtype=np.float32)
        self.assertEqual(fold_from(track, 200).tolist(), [0, 200, 200, 200, 210, 0])


class Phrases(unittest.TestCase):
    def test_pauses_split_sentences(self):
        track = f0_track(piece(sentence(2, 200, 1), sentence(2, 200, 2), sentence(2, 200, 3), pause_s=0.4), RATE)
        self.assertEqual(len(phrases(track, 40)), 3)

    def test_quiet_sentence_is_measured(self):
        # A sentence at 30% of the level fell whole under the old gate (half the clip's RMS).
        x = piece(sentence(3, 200, 1), sentence(2.5, 200, 2, gain=0.3), sentence(3, 200, 3))
        quiet = slice(335, 585)
        self.assertGreater(np.count_nonzero(f0_track(x, RATE)[quiet] > 0), 120)
        self.assertLess(np.count_nonzero(f0_track(x, RATE, gate=0.5)[quiet] > 0), 120)


class PartialDrift(unittest.TestCase):
    """The owner's symptom: one sentence of a longer piece in another register, the rest hers.
    An 8.5 s piece whose 2.5 s middle sentence is moved; its median barely moves."""

    def drifted(self, st: float, gain: float = 1.0, hz: float = 220.0) -> np.ndarray:
        return piece(sentence(3, hz, 1), sentence(2.5, shifted(hz, st), 2, gain=gain), sentence(3, hz, 3))

    def test_each_probe_is_caught(self):
        for st, gain in ((4, 1.0), (5, 1.0), (7, 1.0), (11, 1.0), (-4, 1.0), (-6, 0.4), (-6, 0.3)):
            with self.subTest(st=st, gain=gain):
                verdict = judge(self.drifted(st, gain), RATE, 220.0)
                self.assertFalse(verdict.ok, verdict)
                self.assertIn(verdict.reason, ("phrase", "contrast"))
                self.assertLess(abs(verdict.off_st), Band().piece_st)

    def test_a_piece_that_stays_hers_passes(self):
        # Each sentence falls 2 st, and they sit a little apart: intonation, not drift.
        x = piece(sentence(3, shifted(220, 1.5), 1), sentence(2.5, shifted(220, -1), 2), sentence(3, 220, 3))
        self.assertTrue(judge(x, RATE, 220.0).ok)

    def test_two_sentences_either_side_of_her_pass(self):
        # One a little up and one a little down: neither is off her, so neither is the drift.
        x = piece(sentence(3, shifted(220, 2), 1), sentence(3, shifted(220, -2), 2))
        self.assertTrue(judge(x, RATE, 220.0).ok)

    def test_a_wide_voice_still_catches_a_moved_sentence(self):
        # Her lines spread 12 st, so her piece band opens; a sentence moving inside one piece is still out.
        band = band_for([220 * 2 ** (k / 12) for k in (-6, -4, -2, 0, 0, 1, 2, 3, 5, 6)], 220.0)
        self.assertGreater(band.piece_st, Band().piece_st)
        self.assertFalse(judge(self.drifted(5), RATE, 220.0, band).ok)


class PacingRules(unittest.TestCase):
    def test_first_piece_may_add_about_a_second_and_a_half(self):
        pacing = Pacing()
        self.assertTrue(pacing.allows(0.0, 1.4))
        self.assertFalse(pacing.allows(0.2, 1.4))

    def test_mid_reply_a_retry_must_beat_what_is_playing(self):
        now = [10.0]
        pacing = Pacing(pause_s=0.0, clock=lambda: now[0])
        pacing.sent(3.0)  # 3 s of her voice went out at t=10
        now[0] = 11.0
        self.assertTrue(pacing.allows(0.0, 2.0))  # done at 13.0: what was sent ends at 13.0
        self.assertFalse(pacing.allows(0.0, 2.5))  # done at 13.5: past 13.3
        pacing.sent(4.0)
        self.assertTrue(pacing.allows(5.0, 5.0))

    def test_a_clip_for_later_is_not_paced(self):
        self.assertTrue(Pacing(live=False).allows(30.0, 10.0))

    def test_first_piece_may_use_her_languages_budget(self):
        now = [0.0]
        pacing = Pacing(first_budget_s=5.0, clock=lambda: now[0])
        now[0] = 1.8  # a Japanese first take took 1.8 s
        self.assertTrue(pacing.allows(0.0, 1.8))  # she starts at 3.6 s: within 5
        now[0] = 3.6
        self.assertFalse(pacing.allows(1.8, 1.8))  # 5.4 s: past it
        self.assertTrue(pacing.allows(1.8, 1.8, far=True))  # unless the closest sounds like someone else

    def test_someone_else_is_worth_a_longer_wait(self):
        pacing = Pacing()
        self.assertFalse(pacing.allows(0.0, 2.5))
        self.assertTrue(pacing.allows(0.0, 2.5, far=True))  # her first words in another voice: wait
        self.assertFalse(pacing.allows(0.0, 3.5, far=True))
        now = [10.0]
        pacing = Pacing(pause_s=0.0, clock=lambda: now[0])
        pacing.sent(3.0)
        now[0] = 11.0
        self.assertFalse(pacing.allows(0.0, 2.5))
        self.assertTrue(pacing.allows(0.0, 2.5, far=True))  # a 1.2 s pause rather than another voice
        self.assertFalse(pacing.allows(0.0, 4.0, far=True))


    def test_mid_reply_a_near_miss_may_take_a_short_breath(self):
        # 25 Dec: off takes mid-reply went out with no retry; now a retry may leave up to a second's pause.
        now = [10.0]
        pacing = Pacing(clock=lambda: now[0])
        pacing.sent(3.0)  # plays until 13.0
        now[0] = 11.0
        self.assertTrue(pacing.allows(0.0, 3.2))  # done at 14.2: a 0.9 s pause past 13.3
        self.assertFalse(pacing.allows(0.0, 3.5))  # 14.5: past 14.3

    def test_pauses_in_one_reply_are_capped(self):
        now = [10.0]
        pacing = Pacing(pause_s=1.0, pause_budget_s=1.5, clock=lambda: now[0])
        pacing.sent(2.0)  # plays until 12.0
        now[0] = 13.0  # a retry ran: she waited 1 s before this piece
        pacing.sent(2.0)
        self.assertAlmostEqual(pacing.paused_s, 1.0)
        self.assertAlmostEqual(pacing.plays_until, 15.0)  # it starts when it arrives, not at 12.0
        now[0] = 13.5
        self.assertTrue(pacing.allows(0.0, 2.2))  # 15.7: 0.4 s past 15.3, within the 0.5 s left
        self.assertFalse(pacing.allows(0.0, 2.5))  # 16.0: past it


class BandFor(unittest.TestCase):
    def test_narrow_voice_keeps_the_default(self):
        self.assertEqual(band_for([220, 225, 215, 230, 210, 220], 220.0), Band())

    def test_wide_voice_opens_but_is_capped(self):
        band = band_for([220 * 2 ** (k / 12) for k in (-9, -8, 0, 0, 1, 8, 9)], 220.0)
        self.assertLessEqual(band.piece_st, 5.5)
        self.assertGreater(band.piece_st, 3.5)
        self.assertEqual(band.contrast_st, Band().contrast_st)

    def test_too_few_lines_or_no_baseline(self):
        self.assertEqual(band_for([300, 400], 220.0), Band())
        self.assertEqual(band_for([300] * 8, 0.0), Band())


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
        self.assertAlmostEqual(verdict.over_st, verdict.off_st - BAND.piece_st, places=1)
        self.assertEqual(judge(voice(2.5, 210), RATE, 200, BAND).over_st, 0.0)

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
        self.assertIn(verdict.reason, ("phrase", "contrast", "window"))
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
        for part in ("voice-steady off", "nef en", "take=1", "seed=7", "baseline=200Hz", "band=±3/±4.5/±6 st", "reason=piece"):
            self.assertIn(part, line)
        self.assertIn("ja", log_line("nef", "j", verdict, 200, BAND, "repaired", 1, 11))


def verdict(off: float, ok: bool | None = None) -> Verdict:
    ok = abs(off) <= 3 if ok is None else ok
    return Verdict(200 * 2 ** (off / 12), off, 0.0, 0.0, 100, ok, "" if ok else "piece")


class JudgeJoin(unittest.TestCase):
    def test_second_half_against_the_first(self):
        band = Band()
        near = Verdict(220.0, 1.6, 0.0, 0.0, 100, True, "")
        self.assertIs(judge_join(near, 200.0, band), near)  # +1.6 st from the first half
        far = Verdict(270.0, 3.0, 0.0, 0.0, 100, True, "")  # in her band, but +5.2 st from the first half
        joined = judge_join(far, 200.0, band)
        self.assertFalse(joined.ok)
        self.assertEqual(joined.reason, "join")
        self.assertAlmostEqual(joined.worst_st, 5.2, places=1)
        self.assertGreater(joined.over_st, 0)
        self.assertIs(judge_join(far, 0.0, band), far)  # first half unmeasured: her band only

    def test_a_join_miss_is_far(self):
        # Just past her phrase band from the first half (over 0.1 st): still worth the longer wait.
        joined = judge_join(Verdict(233.0, 2.0, 0.0, 0.0, 100, True, ""), 178.0, Band())  # +4.7 st
        self.assertEqual(joined.reason, "join")
        self.assertLess(joined.over_st, 1.5)
        self.assertTrue(far(Take(np.zeros(1), joined, 7)))
        self.assertFalse(far(Take(np.zeros(1), Verdict(260.0, 4.0, 0.0, 0.0, 100, False, "piece", 0.5), 7)))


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
        _, _, rendered = self.run_pick({7: 6.0, 11: -5.0, 23: 7.0, 42: 0.0, 99: 0.0}, more=more, may_retry=lambda extra, cost, far: next(calls))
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
        best, _, rendered = self.run_pick({7: 6.0, 11: 0.0, 23: 0.0}, may_retry=lambda extra, cost, far: False)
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

    def test_settle_unmet_asks_for_no_extra_seeds(self):
        # A good take that only missed the settle doesn't open the short-piece seeds.
        more = lambda takes: short_seeds(takes, rate=10, seconds=2.0, seeds=(42, 99))
        _, _, rendered = self.run_pick({7: 2.0, 11: 1.5, 23: 2.5, 42: 0.0}, settle=lambda v: abs(v.off_st) < 0.5, more=more)
        self.assertEqual(rendered, [7, 11, 23])

    def test_silent_take_is_never_the_closest(self):
        def render(seed: int):
            return np.full(10, float(seed), dtype=np.float32), False

        def measure(audio: np.ndarray) -> Verdict:
            if audio[0] == 7:
                return Verdict(0.0, 0.0, 0.0, 0.0, 0, False, "silent")
            return verdict(6.0)

        best, _ = pick_take(render, (7, 11), measure)
        self.assertEqual(best.seed, 11)

    def test_a_measurement_that_throws_sends_the_take_unjudged(self):
        errors: list[BaseException] = []

        def measure(audio: np.ndarray) -> Verdict:
            raise ValueError("bad track")

        best, takes = pick_take(lambda seed: (np.zeros(10, dtype=np.float32), False), (7, 11), measure, on_error=errors.append)
        self.assertEqual(len(takes), 1)
        self.assertEqual(best.verdict.reason, "unjudged")
        self.assertTrue(best.verdict.ok)
        self.assertEqual(len(errors), 1)
        lines = report_lines("nef", "en", best, takes, 200, BAND)
        self.assertEqual(len(lines), 1)
        self.assertIn("voice-steady unjudged: nef en take=1", lines[0])

    def test_retry_is_told_when_the_closest_is_far_out(self):
        told: list[bool] = []

        def may_retry(extra: float, cost: float, far: bool) -> bool:
            told.append(far)
            return True

        # +4 st past a ±3 band is a near miss (over 1 st); +6 is far (over 3 st).
        def measure(audio):
            off = float(audio[0])
            return Verdict(200.0, off, 0.0, 0.0, 100, abs(off) <= 3, "" if abs(off) <= 3 else "piece", max(0.0, abs(off) - 3))

        pick_take(lambda seed: (np.full(10, {7: 6.0, 11: 4.0, 23: 0.0}[seed], dtype=np.float32), False), (7, 11, 23), measure, may_retry=may_retry)
        self.assertEqual(told, [True, False])

    def test_retry_is_asked_with_the_time_spent_and_a_take_cost(self):
        now = [0.0]
        asked: list[tuple[float, float]] = []

        def render(seed: int):
            now[0] += 2.0  # every take takes 2 s
            return np.full(10, 6.0, dtype=np.float32), False

        def may_retry(extra: float, cost: float, far: bool) -> bool:
            asked.append((extra, cost))
            return extra + cost <= 3.0

        _, takes = pick_take(render, (7, 11, 23), lambda audio: verdict(float(audio[0])), may_retry=may_retry, clock=lambda: now[0])
        self.assertEqual(len(takes), 2)
        self.assertEqual(asked, [(0.0, 2.0), (2.0, 2.0)])

    def test_take_good(self):
        self.assertTrue(Take(np.zeros(1), verdict(0), 7).good)
        self.assertFalse(Take(np.zeros(1), verdict(0), 7, capped=True).good)
        self.assertFalse(Take(np.zeros(1), verdict(5), 7).good)


if __name__ == "__main__":
    unittest.main()
