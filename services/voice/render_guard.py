"""Bounds on one speech render, so a runaway can never hold the GPU.

Qwen sometimes misses its end token and keeps generating (seen once in ~290
renders: a short Japanese line ran past 5 minutes while the hub had long
given up). Every clone render therefore gets:

- a token cap from the text's length (`max_tokens`), generous enough that no
  real reading of the text comes close, so the model itself stops;
- a wall-clock deadline, checked between streamed chunks, that stops the
  render and releases the locks;
- a cancel check (the client hung up), checked at the same points.

No model imports here, so it is testable on its own. `locked()` is also here:
the model lock is held only while the model produces a chunk, never while
the caller shapes (DSP) or writes it.
"""

from __future__ import annotations

import os
import re
import select
import socket
import time
from typing import Callable, Iterator

# Qwen3-TTS emits 12.5 codec tokens per second of audio.
TOKENS_PER_S = 12.5
# Slowest plausible reading: 0.35 s per character (about 3 characters a second;
# normal English is ~15, Japanese ~8), plus a few seconds for breath and pauses.
SECONDS_PER_CHAR = float(os.environ.get("NEF_QWEN_SECONDS_PER_CHAR", "0.35"))
SECONDS_BASE = 4.0
# Never more than the model's own default.
MAX_TOKENS = 2048
# Renders run faster than real time; the deadline still allows real time plus
# a margin, and always ends before the hub's 180 s request timeout.
WALL_BASE_S = 20.0
WALL_MAX_S = float(os.environ.get("NEF_QWEN_MAX_RENDER_S", "150"))


class RenderCut(RuntimeError):
    """A render stopped early. `reason` is "deadline" or "cancelled"."""

    def __init__(self, reason: str, detail: str) -> None:
        super().__init__(detail)
        self.reason = reason


def audio_cap_s(text: str) -> float:
    """Longest believable audio for this text, in seconds."""
    return SECONDS_BASE + SECONDS_PER_CHAR * len(text.strip())


def max_tokens_for(text: str) -> int:
    return max(25, min(MAX_TOKENS, int(round(audio_cap_s(text) * TOKENS_PER_S))))


def deadline_s_for(text: str) -> float:
    return min(WALL_MAX_S, WALL_BASE_S + audio_cap_s(text))


class RenderGuard:
    """Checked between chunks: raises RenderCut past the deadline or once the
    client is gone."""

    def __init__(
        self,
        text: str,
        cancelled: Callable[[], bool] | None = None,
        clock: Callable[[], float] = time.monotonic,
        deadline_s: float | None = None,
    ) -> None:
        self.text = text
        self.max_tokens = max_tokens_for(text)
        self.deadline_s = deadline_s if deadline_s is not None else deadline_s_for(text)
        self.cancelled = cancelled or (lambda: False)
        self.clock = clock
        self.started = clock()

    def check(self) -> None:
        if self.cancelled():
            raise RenderCut("cancelled", "The client closed the request")
        elapsed = self.clock() - self.started
        if elapsed > self.deadline_s:
            raise RenderCut(
                "deadline",
                f"Speech render stopped after {elapsed:.0f} s (limit {self.deadline_s:.0f} s for {len(self.text)} characters)",
            )

    def watch(self, chunks: Iterator) -> Iterator:
        """Pass chunks through, checking before each one is pulled. Closing
        this generator (or a cut) closes `chunks`, which stops the model."""
        try:
            while True:
                self.check()
                try:
                    item = next(chunks)
                except StopIteration:
                    return
                yield item
        finally:
            close = getattr(chunks, "close", None)
            if close:
                close()


def locked(gen: Iterator, lock) -> Iterator:
    """Step a model generator one chunk at a time under the model lock. The
    lock is released before the chunk is handed on, so shaping or sending it
    never blocks other model work (a transcription can slip in between)."""
    try:
        while True:
            with lock:
                try:
                    item = next(gen)
                except StopIteration:
                    return
            yield item
    finally:
        gen.close()


def client_gone(sock: socket.socket | None) -> bool:
    """True once the peer has closed the connection. Never blocks; a request
    body has been fully read by then, so readable-with-no-data means EOF."""
    if sock is None:
        return False
    try:
        readable, _, _ = select.select([sock], [], [], 0)
        if not readable:
            return False
        return sock.recv(1, socket.MSG_PEEK) == b""
    except (OSError, ValueError):
        return True


# Sentence ends: Latin punctuation followed by a space, or CJK punctuation.
_SENTENCE_END = re.compile(r"(?<=[.!?…])[\"'”’)\]]*\s+|(?<=[。！？])[」』）]*\s*")
_CLAUSE_END = re.compile(r"(?<=[,;:、，])\s*|\s+[—–-]\s+")


_WIDE = re.compile(r"[\u3000-\u30ff\u3400-\u9fff\uff00-\uffef]")


def spoken_len(text: str) -> int:
    """Length weighted for speaking time: a Japanese character takes about
    twice as long to say as a Latin one."""
    return len(text) + len(_WIDE.findall(text))


# A piece's own cap is far tighter than a reply's: measured over the cast, a
# clean render takes at most ~0.09 s per spoken_len() character (Japanese
# included) and every runaway took 0.12 s or more. A piece that hits this cap
# babbled past its end token; the cap keeps that to a few seconds.
PIECE_SECONDS_BASE = 2.5
PIECE_SECONDS_PER_CHAR = float(os.environ.get("NEF_QWEN_PIECE_SECONDS_PER_CHAR", "0.11"))


def piece_max_tokens(piece: str) -> int:
    seconds = PIECE_SECONDS_BASE + PIECE_SECONDS_PER_CHAR * spoken_len(piece.strip())
    return max(25, min(MAX_TOKENS, int(round(seconds * TOKENS_PER_S))))


def clone_pieces(text: str, max_chars: int) -> list[str]:
    """Split a reply into pieces of whole sentences, each at most about
    `max_chars`, for the clone to render one at a time from the reference.

    One long generation lets a voice drift (pitch, level and timbre slide as
    the model leans on what it already said instead of the reference) and a
    missed end token babbles until the reply's cap. A piece starts fresh from
    the reference and has its own small cap. A sentence longer than
    `max_chars` is cut at a clause break when it has one. Lengths are
    spoken_len(), so Japanese pieces hold about half the characters. 0 keeps
    the text whole.
    """
    text = " ".join(text.split())
    if max_chars <= 0 or spoken_len(text) <= max_chars:
        return [text] if text else []
    sentences = [s.strip() for s in _SENTENCE_END.split(text) if s and s.strip()]
    units: list[str] = []
    for sentence in sentences:
        while spoken_len(sentence) > max_chars * 1.3:
            cuts = [
                m.end()
                for m in _CLAUSE_END.finditer(sentence)
                if max_chars * 0.3 <= spoken_len(sentence[: m.end()]) <= max_chars * 1.1
            ]
            if not cuts:
                break
            units.append(sentence[: cuts[-1]].strip())
            sentence = sentence[cuts[-1] :].strip()
        units.append(sentence)
    pieces: list[str] = []
    for unit in units:
        if pieces and spoken_len(pieces[-1]) + 1 + spoken_len(unit) <= max_chars:
            joiner = "" if re.search(r"[。！？」』）]$", pieces[-1]) else " "
            pieces[-1] = f"{pieces[-1]}{joiner}{unit}"
        else:
            pieces.append(unit)
    return pieces
