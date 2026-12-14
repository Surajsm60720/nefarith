"""Tests for the render caps. Run with the speech server's venv:

  tmp/kokoro/venv/bin/python -I -m unittest discover -s services/voice -p 'test_*.py'
"""

from __future__ import annotations

import socket
import sys
import threading
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from dsp import Shaper  # noqa: E402
from render_guard import (  # noqa: E402
    IRODORI_PACE,
    MAX_TOKENS,
    QWEN_PACE,
    RenderCut,
    RenderGuard,
    audio_cap_s,
    client_gone,
    clause_breaks,
    clone_pieces,
    deadline_s_for,
    ends_sentence,
    locked,
    TOKENS_PER_S,
    _sentence_cuts,
    max_tokens_for,
    piece_max_tokens,
    ramp_pieces,
    spoken_len,
)


class FakeClock:
    def __init__(self) -> None:
        self.t = 0.0

    def __call__(self) -> float:
        return self.t


def endless(clock: FakeClock | None = None, step_s: float = 1.0, closed: list | None = None):
    """A model that never finds its end token."""
    try:
        while True:
            if clock:
                clock.t += step_s
            yield np.zeros(480, dtype=np.float32)
    finally:
        if closed is not None:
            closed.append(True)


class Caps(unittest.TestCase):
    def test_token_cap_grows_with_text_and_never_passes_the_model_default(self):
        short, long = max_tokens_for("Okay."), max_tokens_for("word " * 60)
        self.assertLess(short, long)
        self.assertEqual(max_tokens_for("x" * 4000), MAX_TOKENS)
        self.assertGreaterEqual(max_tokens_for(""), 25)

    def test_cap_leaves_room_for_any_real_reading(self):
        # Slow, careful speech: English ~8 chars/s, Japanese ~4 chars/s.
        en = "I went through everything you sent this morning, and most of it is fine."
        jp = "べ、別にあんたのために待ってたわけじゃないんだから！"
        self.assertGreater(audio_cap_s(en), len(en) / 8 * 1.5)
        self.assertGreater(audio_cap_s(jp), len(jp) / 4 * 1.5)
        # ...but a 30-character line can't run for minutes.
        self.assertLess(audio_cap_s(jp), 20)

    def test_deadline_ends_before_the_hub_gives_up(self):
        for text in ("Hi.", "x" * 200, "x" * 4096):
            self.assertLess(deadline_s_for(text), 180)
            self.assertGreater(deadline_s_for(text), audio_cap_s(text) * 0.9 if len(text) < 300 else 0)


class Guard(unittest.TestCase):
    def test_runaway_is_cut_at_the_deadline_and_the_model_closed(self):
        clock, closed = FakeClock(), []
        guard = RenderGuard("Okay.", clock=clock, deadline_s=10)
        got = 0
        with self.assertRaises(RenderCut) as cut:
            for _ in guard.watch(endless(clock, 1.0, closed)):
                got += 1
        self.assertEqual(cut.exception.reason, "deadline")
        self.assertLessEqual(got, 11)
        self.assertEqual(closed, [True])

    def test_hang_up_cancels(self):
        gone, closed = [False], []
        guard = RenderGuard("Okay.", cancelled=lambda: gone[0])
        chunks = guard.watch(endless(closed=closed))
        next(chunks)
        gone[0] = True
        with self.assertRaises(RenderCut) as cut:
            next(chunks)
        self.assertEqual(cut.exception.reason, "cancelled")
        self.assertEqual(closed, [True])

    def test_closing_the_consumer_stops_the_model(self):
        closed = []
        chunks = RenderGuard("Okay.").watch(endless(closed=closed))
        next(chunks)
        chunks.close()
        self.assertEqual(closed, [True])

    def test_normal_render_passes_untouched(self):
        items = list(RenderGuard("Okay.").watch(iter([1, 2, 3])))
        self.assertEqual(items, [1, 2, 3])


class Pieces(unittest.TestCase):
    """A long reply is cloned piece by piece so the voice can't drift or run on."""

    EN = (
        "Okay, okay, I have to tell you what happened this morning, because it was ridiculous. "
        "I went to the bakery near the station, the one with the yellow awning, and they had a brand new "
        "strawberry cream bun. I bought two, obviously, one for me and one for Ellie, but by the time I got "
        "home I had somehow eaten both of them! So now Ellie thinks I forgot her. Want to come with me?"
    )
    JP = (
        "ねえねえ、聞いて！今日ね、駅の近くのパン屋さんで新しいいちごクリームパンを見つけたの。"
        "二つ買ったんだけど、家に着く前に両方とも食べちゃった！エリーには怒られるし、ユリにはため息つかれるし。"
        "でもね、本当においしかったから後悔はしてないの。明日は四つ買ってくるから、一緒に食べようね！"
    )

    QUOTES = (
        'He said "Wow!" Then (quietly.) he left the room without another word. '
        "She laughed: 'Really?' And then [after a pause] she said it again, louder this time. "
        "「すごい！」って言ったら、みんな笑ったの。えっ？！本当！！『ほんとに？』って聞いたよ。"
        "Mr. Smith met Dr. Jones at 5 p.m. on St. Mark St., e.g. by the U.S. embassy, i.e. downtown."
    )

    def test_pieces_keep_every_word_in_order(self):
        for text in (self.EN, self.JP, self.QUOTES, self.QUOTES * 3, "word " * 98, "あいうえお" * 60):
            for limit in (40, 140):
                pieces = clone_pieces(text, limit)
                self.assertGreater(len(pieces), 1)
                self.assertEqual("".join("".join(pieces).split()), "".join(text.split()))

    def test_quotes_and_brackets_stay_with_their_sentence(self):
        def sentences(text: str) -> list[str]:
            cuts = [0, *_sentence_cuts(text), len(text)]
            return [text[a:b].strip() for a, b in zip(cuts, cuts[1:])]

        self.assertEqual(sentences('He said "Wow!" Then (quietly.) left.'), ['He said "Wow!"', "Then (quietly.)", "left."])
        self.assertEqual(sentences("「すごい！」って言った。次は？"), ["「すごい！」って言った。", "次は？"])
        self.assertEqual(sentences("えっ？！本当！！すごい"), ["えっ？！", "本当！！", "すごい"])
        self.assertEqual(sentences("「ねえ。聞いて！」"), ["「ねえ。聞いて！」"])

    def test_abbreviations_do_not_end_a_sentence(self):
        text = "Mr. Smith met Dr. Jones at 5 p.m. on St. Mark St. today. Then e.g. this, i.e. that. The U.S. is big. J. K. wrote."
        self.assertEqual(len(_sentence_cuts(text)), 3)

    def test_soft_ends_split_japanese(self):
        text = "静かめにするね……たぶん五分くらい♪ねえ～聞いて‼わかった"
        self.assertEqual(len(_sentence_cuts(text)), 4)

    def test_no_punctuation_still_splits(self):
        for text in ("word " * 98, "あいうえおかきくけこ" * 20, "ねえ" * 40 + "……" + "それでね" * 30 + "ー" + "もう" * 30):
            pieces = clone_pieces(text, 140)
            self.assertGreater(len(pieces), 1)
            self.assertTrue(all(spoken_len(p) <= 140 * 1.3 for p in pieces), [spoken_len(p) for p in pieces])
        # English is cut between words.
        self.assertTrue(all(p.endswith("word") for p in clone_pieces("word " * 98, 140)))

    def test_pieces_are_whole_sentences_within_the_limit(self):
        for text in (self.EN, self.JP):
            for piece in clone_pieces(text, 140):
                self.assertLessEqual(spoken_len(piece), 140 * 1.3)
                self.assertRegex(piece, r"[.!?。！？]$")

    def test_japanese_counts_double(self):
        self.assertEqual(spoken_len("Nef、いいよ"), 3 + 4 * 2)
        # 104 characters of Japanese is a long line, so it splits.
        self.assertGreater(len(clone_pieces(self.JP[:104], 140)), 1)

    def test_a_long_sentence_is_cut_at_a_clause(self):
        sentence = ", ".join(["and then we walked a bit further down the road"] * 8) + "."
        pieces = clone_pieces(sentence, 140)
        self.assertGreater(len(pieces), 1)
        self.assertTrue(all(spoken_len(p) <= 140 * 1.3 for p in pieces))

    def test_digits_and_prices_have_room_to_be_read(self):
        # How these are actually said, at a clean reading's 0.09 s per character.
        cases = {
            "2026-12-03 14:45:30": "twenty twenty-six, December the third, fourteen forty-five and thirty seconds",
            "It was $12.99, then $1,250,000, then 3.5% off at 14:45, and ¥3,480 for two.": (
                "It was twelve dollars ninety-nine, then one million two hundred and fifty thousand dollars, "
                "then three point five percent off at fourteen forty-five, and three thousand four hundred "
                "and eighty yen for two."
            ),
        }
        for written, said in cases.items():
            self.assertGreater(piece_max_tokens(written) / TOKENS_PER_S, 0.09 * len(said) + 1.0, written)

    def test_piece_cap_fits_a_clean_reading_but_not_a_runaway(self):
        # Measured: clean renders took <= 0.09 s per spoken character, runaways >= 0.12 s.
        for piece in clone_pieces(self.EN, 140) + clone_pieces(self.JP, 140) + ["えへへ。", "Ha!"]:
            cap_s = piece_max_tokens(piece) / TOKENS_PER_S
            self.assertGreater(cap_s, 0.09 * spoken_len(piece) + 1.0, piece)
            self.assertLess(cap_s, 0.12 * spoken_len(piece) + 3.0, piece)
            self.assertLessEqual(piece_max_tokens(piece), max_tokens_for(piece))

    def test_short_or_disabled_stays_whole(self):
        self.assertEqual(clone_pieces("Okay. Sure!", 140), ["Okay. Sure!"])
        self.assertEqual(clone_pieces(self.EN, 0), [" ".join(self.EN.split())])
        self.assertEqual(clone_pieces("   ", 140), [])


class FirstSplit(unittest.TestCase):
    """A long English first sentence may split once at a clause break, so she starts sooner."""

    def ramp(self, text: str) -> list[str]:
        return ramp_pieces(text, 140, 40, pace=QWEN_PACE, first_split=70)

    def test_no_clause_break_stays_whole(self):
        text = "Okay, I'll add it as an all-day event on Wednesday the 16th of December."
        self.assertEqual(self.ramp(text), [text])
        self.assertEqual(self.ramp(text + " Quick question first: does it repeat?")[0], text)

    def test_splits_at_a_joining_word(self):
        pieces = self.ramp("Done. It's waiting for LifeOS, which adds it the next time the app opens on your phone. Want a reminder?")
        self.assertEqual(pieces[:2], ["Done. It's waiting for LifeOS,", "which adds it the next time the app opens on your phone."])
        self.assertFalse(ends_sentence(pieces[0]))
        self.assertTrue(ends_sentence(pieces[1]))

    def test_list_commas_are_not_clause_breaks(self):
        text = "I picked up apples, pears, oranges, bananas, grapes, and plums from the market on the way home today."
        self.assertEqual(self.ramp(text), [text])
        self.assertEqual(clause_breaks("You're up late, or early, depending on how you count it."), [])

    def test_no_split_that_would_leave_a_pause(self):
        # "I moved the gym to six" plays 1.5 s; the rest takes 2.9 s to render: whole is better.
        text = "I moved the gym to six because lunch is with your sister and the slides still need the budget page done."
        self.assertEqual(self.ramp(text), [text])

    def test_short_first_sentences_and_japanese_never_split(self):
        text = "Hey. You're up late, or early, depending on how you count it. What's on your mind?"
        self.assertTrue(all(ends_sentence(p) for p in self.ramp(text)))
        ja = "わかった、リストに入れておくね、九時になったら教えるよ、だからほかに何かあったら言ってね、ゆっくりでいいから。"
        self.assertTrue(all(ends_sentence(p) for p in ramp_pieces(ja, 140, 60, pace=IRODORI_PACE)))

    def test_clause_breaks(self):
        sentence = "Sure, I can do that for you, but it might take a while because the sync is slow, so I'll ping you."
        words = [sentence[i:].split()[0] for i in clause_breaks(sentence)]
        self.assertEqual(words, ["I", "but", "because", "so"])


class Ramp(unittest.TestCase):
    """Streamed replies send a piece only once it is checked whole: the first is short, each later one
    at most 1.5 times the last, every piece whole sentences, and the next one ready in time."""

    def test_keeps_every_word_in_order(self):
        for text in (Pieces.EN, Pieces.JP, Pieces.QUOTES, "word " * 98, "あいうえお" * 60):
            pieces = ramp_pieces(text, 140, 40)
            self.assertEqual("".join("".join(pieces).split()), "".join(text.split()))

    def test_pieces_end_at_sentence_ends(self):
        for text in (Pieces.EN, Pieces.JP):
            for piece in ramp_pieces(text, 140, 40)[:-1]:
                self.assertIn(piece.rstrip("\"'”’)]」』")[-1], ".!?。！？…", piece)

    def test_a_long_first_sentence_stays_whole(self):
        text = "Okay, I'll add it as an all-day event on Wednesday the 16th of December. Quick question first: does it repeat?"
        self.assertEqual(ramp_pieces(text, 140, 40)[0], "Okay, I'll add it as an all-day event on Wednesday the 16th of December.")

    def test_a_tiny_first_sentence_waits_for_the_next(self):
        # "Hey." alone would play in half a second while the next sentence takes two to render.
        pieces = ramp_pieces("Hey. You're up late, or early, depending on how you count it. What's on your mind?", 140, 40)
        self.assertEqual(pieces[0], "Hey. You're up late, or early, depending on how you count it.")

    def test_each_next_piece_is_ready_in_time(self):
        for text, pace in ((Pieces.EN, QWEN_PACE), (Pieces.JP, IRODORI_PACE)):
            pieces = ramp_pieces(text, 140, 40 if pace is QWEN_PACE else 60, pace=pace)
            for playing, following in zip(pieces, pieces[1:]):
                if spoken_len(playing) + 1 + spoken_len(following) <= 140:
                    self.assertTrue(pace.ready(playing, following), (playing, following))

    def test_no_piece_past_the_piece_limit(self):
        for text in (Pieces.EN, Pieces.JP, "word " * 98):
            self.assertLessEqual(max(spoken_len(p) for p in ramp_pieces(text, 140, 40)), 140 * 1.3)

    def test_only_a_sentence_too_long_for_any_piece_is_cut(self):
        long = "This sentence runs on and on, " * 8 + "and then it ends."
        pieces = ramp_pieces(long, 140, 40)
        self.assertGreater(len(pieces), 1)
        self.assertTrue(all(p.endswith(",") or p.endswith(".") for p in pieces), pieces)

    def test_short_reply_stays_whole_and_off_is_clone_pieces(self):
        self.assertEqual(ramp_pieces("Okay. Sure!", 140, 40), ["Okay. Sure!"])
        self.assertEqual(ramp_pieces(Pieces.EN, 140, 0), clone_pieces(Pieces.EN, 140))
        self.assertEqual(ramp_pieces(Pieces.EN, 0, 40), clone_pieces(Pieces.EN, 0))
        self.assertEqual(ramp_pieces("   ", 140, 40), [])


class LockRule(unittest.TestCase):
    def test_model_lock_held_only_while_rendering_never_while_shaping(self):
        lock = threading.Lock()
        held_inside = []

        def model():
            for _ in range(5):
                held_inside.append(lock.locked())
                yield np.random.default_rng(0).standard_normal(4800).astype(np.float32) * 0.1

        shaper = Shaper(1.12, 0.7, 1.1)
        for samples in RenderGuard("Okay.").watch(locked(model(), lock)):
            # The DSP stage and the write happen here: the lock must be free.
            self.assertFalse(lock.locked())
            shaper.push(samples)
        shaper.flush()
        self.assertEqual(held_inside, [True] * 5)
        self.assertFalse(lock.locked())

    def test_a_cut_frees_the_lock_for_the_next_request(self):
        lock = threading.Lock()
        clock = FakeClock()
        with self.assertRaises(RenderCut):
            for _ in RenderGuard("Okay.", clock=clock, deadline_s=3).watch(locked(endless(clock), lock)):
                pass
        self.assertTrue(lock.acquire(timeout=0.1))
        lock.release()


class ClientGone(unittest.TestCase):
    def test_detects_a_closed_peer_without_blocking(self):
        a, b = socket.socketpair()
        try:
            self.assertFalse(client_gone(a))
            b.close()
            self.assertTrue(client_gone(a))
        finally:
            a.close()
        self.assertFalse(client_gone(None))


if __name__ == "__main__":
    unittest.main()
