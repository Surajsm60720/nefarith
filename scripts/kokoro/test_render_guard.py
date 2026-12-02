"""Tests for the render caps. Run with the speech server's venv:

  tmp/kokoro/venv/bin/python -I -m unittest discover -s scripts/kokoro -p 'test_*.py'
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
    MAX_TOKENS,
    RenderCut,
    RenderGuard,
    audio_cap_s,
    client_gone,
    deadline_s_for,
    locked,
    max_tokens_for,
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
