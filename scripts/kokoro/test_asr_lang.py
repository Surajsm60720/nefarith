"""Tests for keeping speech-to-text to English and Japanese. Run with the speech server's venv:

  tmp/kokoro/venv/bin/python -I -m unittest discover -s scripts/kokoro -p 'test_*.py'
"""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

import mlx.core as mx

sys.path.insert(0, str(Path(__file__).resolve().parent))
from asr_lang import LanguageGate, clean_names, looks_like_echo, pick_language  # noqa: E402

VOCAB = {"language": 0, " English": 1, " Japanese": 2, " None": 3, " Chinese": 4, " Korean": 5, "hi": 6}


class FakeTokenizer:
    def encode(self, text: str) -> list[int]:
        return [VOCAB[text]] if text in VOCAB else [9, 9]

    def decode(self, ids: list[int]) -> str:
        names = {v: k for k, v in VOCAB.items()}
        return "".join(names.get(i, "?") for i in ids)


def logits(**scores: float) -> mx.array:
    row = [-10.0] * 8
    for name, value in scores.items():
        row[VOCAB[" " + name]] = value
    return mx.array([row])


ALLOWED = {"en": 1, "ja": 2, "none": 3}


class PickLanguage(unittest.TestCase):
    def test_keeps_the_models_own_english_japanese_or_none(self) -> None:
        for top in (1, 2, 3):
            self.assertEqual(pick_language(top, {1: 0.0, 2: 5.0, 3: 0.0}, ALLOWED, "en"), top)

    def test_other_languages_fall_to_the_preferred_one(self) -> None:
        self.assertEqual(pick_language(4, {1: 1.0, 2: 1.5, 3: 0.0}, ALLOWED, "en"), 1)
        self.assertEqual(pick_language(4, {1: 1.5, 2: 1.0, 3: 0.0}, ALLOWED, "ja"), 2)

    def test_unless_the_other_is_clearly_likelier(self) -> None:
        self.assertEqual(pick_language(5, {1: 1.0, 2: 4.0, 3: 0.0}, ALLOWED, "en"), 2)
        self.assertEqual(pick_language(4, {1: 4.0, 2: 1.0, 3: 0.0}, ALLOWED, "ja"), 1)


class Gate(unittest.TestCase):
    def test_only_touches_the_token_after_language(self) -> None:
        gate = LanguageGate(FakeTokenizer(), "en")
        before = logits(Chinese=5.0, English=1.0)
        same = gate(mx.array([6, 6]), before)
        self.assertTrue(mx.array_equal(same, before).item())
        self.assertFalse(gate.done)

    def test_chinese_becomes_english_and_is_remembered(self) -> None:
        gate = LanguageGate(FakeTokenizer(), "en")
        out = gate(mx.array([6, 0]), logits(Chinese=5.0, English=1.0, Japanese=1.2))
        self.assertEqual(int(mx.argmax(out, axis=-1).item()), VOCAB[" English"])
        self.assertEqual(gate.detected, "Chinese")
        # Later tokens are left alone, even another "language".
        again = logits(Chinese=5.0)
        self.assertTrue(mx.array_equal(gate(mx.array([0]), again), again).item())

    def test_japanese_thread_prefers_japanese(self) -> None:
        gate = LanguageGate(FakeTokenizer(), "ja")
        out = gate(mx.array([0]), logits(Korean=5.0, English=1.2, Japanese=1.0))
        self.assertEqual(int(mx.argmax(out, axis=-1).item()), VOCAB[" Japanese"])

    def test_english_stays_english(self) -> None:
        gate = LanguageGate(FakeTokenizer(), "ja")
        out = gate(mx.array([0]), logits(English=5.0, Japanese=4.0))
        self.assertEqual(int(mx.argmax(out, axis=-1).item()), VOCAB[" English"])
        self.assertEqual(gate.detected, "English")


NAMES = ["Nef", "Nefarith", "Yuri", "Ellie", "Capella", "Amy", "Amethyst", "Sunny", "Sonora", "ネフ", "ユリ", "エリー", "エイミー", "サニー"]


class Echo(unittest.TestCase):
    def test_spots_the_name_list_read_back(self) -> None:
        self.assertTrue(looks_like_echo("Nef, Nefarith, Yuri, Ellie, Capella, Amy, Amethyst, Sunny, Sonora.", NAMES))
        self.assertTrue(looks_like_echo("エリーユリ、エリー、エイミー、サニー、Sonora、ネフ、ユリ", NAMES))

    def test_a_short_or_quiet_clip_of_names_is_an_echo(self) -> None:
        self.assertTrue(looks_like_echo("Nef, Yuri, Amy, Ellie.", NAMES, seconds=0.6))
        self.assertTrue(looks_like_echo("Nef, Yuri, Amy, Ellie.", NAMES, seconds=3.0, peak=0.02))
        self.assertFalse(looks_like_echo("Nef, Yuri, Amy, Ellie.", NAMES, seconds=3.0, peak=0.4))

    def test_a_roll_call_is_not_an_echo(self) -> None:
        self.assertFalse(looks_like_echo("Nef, Yuri, Amy, Ellie, Sonora, come here.", NAMES, seconds=3.2, peak=0.5))
        self.assertFalse(looks_like_echo("Nef, Yuri, Amy, Ellie, Sonora, come here.", NAMES))

    def test_names_match_whole_words(self) -> None:
        # "benefit", "Amyx", "sunnyside" hold no names.
        self.assertFalse(looks_like_echo("benefit Yurist Amyx sunnyside capellas", NAMES, seconds=0.5))

    def test_leaves_real_speech_alone(self) -> None:
        self.assertFalse(looks_like_echo("Hey Amy, hi Yuri.", NAMES))
        self.assertFalse(looks_like_echo("Amy, Yuri, Ellie and Sunny, can you all look at the launch checklist with me?", NAMES))
        self.assertFalse(looks_like_echo("", NAMES))
        self.assertFalse(looks_like_echo("Nef Yuri Ellie Amy", ["Nef"]))


class Names(unittest.TestCase):
    def test_trims_dedupes_and_bounds(self) -> None:
        self.assertEqual(clean_names(" Nef, Yuri ,,Nef,"), ["Nef", "Yuri"])
        self.assertEqual(len(clean_names(",".join(f"n{i}" for i in range(100)))), 24)
        self.assertEqual(clean_names("x" * 100), ["x" * 40])
        self.assertEqual(clean_names(None), [])


if __name__ == "__main__":
    unittest.main()
