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
from dataclasses import dataclass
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


# Sentence-final punctuation (plus soft ends: …, ♪, ～, ‼), then any closing
# quotes or brackets. Matches are cut at their end, so nothing is dropped.
_SENTENCE_END = re.compile(r"[.!?‼…。！？♪～]+[\"'”’)\]」』）】]*")
_CLAUSE_END = re.compile(r"(?<=[,;:、，])\s*|\s+[—–-]\s+")
# Last resorts inside an over-long run with no punctuation: after a space or a
# soft mark, then after a long-vowel mark (which can sit inside a word).
_SOFT_CUT = re.compile(r"(?<=[\s…～♪])")
_LONG_VOWEL_CUT = re.compile(r"(?<=ー)")
_OPENERS, _CLOSERS = "「『（【(", "」』）】)"
_CJK_STOPS = set("。！？‼…♪～")
# Words a full stop doesn't end a sentence after (compared lowercased, without
# their final dot), plus any single letter (initials).
_ABBREVIATIONS = {"mr", "mrs", "ms", "dr", "st", "jr", "sr", "vs", "etc", "e.g", "i.e", "a.m", "p.m", "u.s", "u.k"}

_WIDE = re.compile(r"[\u3000-\u30ff\u3400-\u9fff\uff00-\uffef]")
# Digits and the symbols read out as words ("1,250,000", "14:45", "3.5%")
# take several times longer to say than letters.
_SPELLED = re.compile(r"[\d%$¥€£&@#]")


def spoken_len(text: str) -> int:
    """Length weighted for speaking time: a Japanese character takes about
    twice as long to say as a Latin one, a digit or a symbol read as a word
    about five times."""
    return len(text) + len(_WIDE.findall(text)) + 4 * len(_SPELLED.findall(text))


def _is_wide(ch: str) -> bool:
    return bool(_WIDE.match(ch))


def _sentence_cuts(text: str) -> list[int]:
    """Indexes where one sentence ends and the next begins."""
    cuts: list[int] = []
    for m in _SENTENCE_END.finditer(text):
        end = m.end()
        if end >= len(text):
            continue
        run = m.group()
        # Inside a bracket or a Japanese quotation the sentence goes on.
        before = text[:end]
        if sum(before.count(c) for c in _OPENERS) > sum(before.count(c) for c in _CLOSERS):
            continue
        nxt = text[end]
        if nxt.isspace():
            if run[0] == "." and len(run.rstrip("\"'”’)]")) == 1:
                word = text[: m.start()].split()[-1:] or [""]
                word = word[0].lstrip("\"'“‘(").lower()
                if word in _ABBREVIATIONS or (len(word) == 1 and word.isalpha()) or (
                    "." in word and len(word.replace(".", "")) <= 3
                ):
                    continue
            cuts.append(end)
            continue
        # No space after: only Japanese ends a sentence this way, and a closing
        # quote followed by more text (「すごい！」って言った) is mid-sentence.
        closed = run[-1] in "\"'”’)]」』）】"
        wide = _is_wide(nxt) or (m.start() > 0 and _is_wide(text[m.start() - 1]))
        if wide and not closed and any(c in _CJK_STOPS for c in run):
            cuts.append(end)
    return cuts


def _split_long(unit: str, max_chars: int) -> list[str]:
    """Cut a unit longer than ~1.3x max_chars: at a clause break if it has
    one, else after a space or a soft Japanese mark, then after ー, else at
    max_chars."""
    out: list[str] = []
    while spoken_len(unit) > max_chars * 1.3:
        cut = 0
        for pattern, hi in ((_CLAUSE_END, 1.1), (_SOFT_CUT, 1.0), (_LONG_VOWEL_CUT, 1.0)):
            ends = [
                m.end()
                for m in pattern.finditer(unit)
                if max_chars * 0.3 <= spoken_len(unit[: m.end()]) <= max_chars * hi
            ]
            if ends:
                cut = ends[-1]
                break
        if not cut:
            while cut < len(unit) - 1 and spoken_len(unit[: cut + 1]) <= max_chars:
                cut += 1
            cut = max(cut, 1)
        out.append(unit[:cut].strip())
        unit = unit[cut:].strip()
    if unit:
        out.append(unit)
    return out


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
    `max_chars` is cut at a clause break, else at a space or soft mark,
    else at `max_chars`. Nothing is dropped: the pieces joined are the text
    (give or take spaces). Lengths are
    spoken_len(), so Japanese pieces hold about half the characters. 0 keeps
    the text whole.
    """
    text = " ".join(text.split())
    if max_chars <= 0 or spoken_len(text) <= max_chars:
        return [text] if text else []
    bounds = [0, *_sentence_cuts(text), len(text)]
    sentences = [text[a:b].strip() for a, b in zip(bounds, bounds[1:]) if text[a:b].strip()]
    units = [unit for sentence in sentences for unit in _split_long(sentence, max_chars)]
    pieces: list[str] = []
    for unit in units:
        if pieces and spoken_len(pieces[-1]) + 1 + spoken_len(unit) <= max_chars:
            joiner = "" if _is_wide(pieces[-1][-1]) or _is_wide(unit[0]) else " "
            pieces[-1] = f"{pieces[-1]}{joiner}{unit}"
        else:
            pieces.append(unit)
    return pieces


@dataclass(frozen=True)
class Pace:
    """How fast an engine renders, for laying out a streamed reply's pieces: a piece of n spoken
    characters lasts about `audio_s` x n seconds and takes `fixed_s` + `per_char_s` x n to render."""

    fixed_s: float
    per_char_s: float
    audio_s: float

    def ready(self, playing: str, following: str) -> bool:
        """Would `following` be rendered before `playing` has played?"""
        return self.fixed_s + self.per_char_s * spoken_len(following) <= self.audio_s * spoken_len(playing)


# Measured on a quiet Mac (14 Dec 2026): the Qwen clone takes 0.3 s + 0.48 s per second of audio,
# English runs about 15 spoken characters a second; Irodori about 1.3 s a piece + 0.036 s a
# character, 0.095 s of audio a character.
QWEN_PACE = Pace(0.3, 0.48 / 15, 1 / 15)
IRODORI_PACE = Pace(1.3, 0.036, 0.095)


# Where a long first sentence may be split once (ramp_pieces `first_split`): after a comma or
# semicolon that a clause follows (a joining word or a subject), or before a joining word with no
# comma. "Okay, I'll add it as an all-day event on Wednesday the 16th of December." has none past
# its opening word, so it stays whole.
_JOINERS = {"which", "who", "whose", "where", "when", "while", "but", "so", "because", "since", "though",
            "although", "unless", "until", "if", "then", "yet"}
_SUBJECTS = {"i", "i'll", "i'm", "i've", "i'd", "you", "you're", "you'll", "you've", "you'd", "it", "it's", "it'll",
             "we", "we're", "we'll", "we've", "she", "she's", "he", "he's", "they", "they're", "they'll", "that's",
             "there's", "this", "let's", "and"}
_BARE_JOINERS = {"which", "but", "because", "so"}
_CLAUSE_WORD = re.compile(r"([,;])?\s+([A-Za-z']+)")
# The first half must be long enough to be worth sending alone, the second long enough to be a clause.
SPLIT_HEAD_MIN, SPLIT_TAIL_MIN = 20, 16
SPLIT_GAP_S = 0.4


def _word(raw: str) -> str:
    return raw.lower().replace("’", "'")


def clause_breaks(sentence: str) -> list[int]:
    """Indexes in an English sentence where a clause begins: after ", " / "; " when a joining word or
    a subject follows, or before a bare joining word (which, but, because, "so" + a subject)."""
    out = []
    for m in _CLAUSE_WORD.finditer(sentence):
        punct, word = m.group(1), _word(m.group(2))
        if punct:
            if word in _JOINERS or word in _SUBJECTS:
                after = sentence[m.end():].split()[:1]
                # ", and" only before a subject ("..., and I'll ..."), not in a list ("..., and plums").
                if word != "and" or (after and _word(after[0]) in _SUBJECTS - {"and"}):
                    out.append(m.start(2))
        elif word in _BARE_JOINERS:
            after = sentence[m.end():].split()[:1]
            if word != "so" or (after and _word(after[0]) in _SUBJECTS - {"and"}):
                out.append(m.start(2))
    return out


def ends_sentence(piece: str) -> bool:
    """Whether a piece ends where a sentence does (else the next piece finishes its sentence)."""
    m = None
    for m in _SENTENCE_END.finditer(piece.rstrip()):
        pass
    return m is not None and m.end() == len(piece.rstrip())


def _split_first(prefix: str, sentence: str, pace: Pace) -> tuple[str, str] | None:
    """The clause break to split a long first sentence at: the earliest whose second half is
    rendered by the time the first has played (give or take SPLIT_GAP_S); none if every break would
    leave a pause mid-sentence (a longer wait before she starts is better than that)."""
    for cut in clause_breaks(sentence):
        head, tail = sentence[:cut].strip(), sentence[cut:].strip()
        whole = f"{prefix} {head}".strip()
        if spoken_len(whole) < SPLIT_HEAD_MIN or spoken_len(tail) < SPLIT_TAIL_MIN:
            continue
        gap = pace.fixed_s + pace.per_char_s * spoken_len(tail) - pace.audio_s * spoken_len(whole)
        if gap <= SPLIT_GAP_S:
            return head, tail
    return None


def ramp_pieces(
    text: str, max_chars: int, first_chars: int, growth: float = 1.5, pace: Pace = QWEN_PACE, first_split: int = 0
) -> list[str]:
    """clone_pieces, but short first: the first piece holds the reply's first sentences up to about
    `first_chars`, and each later piece at most `growth` times the one before (up to `max_chars`).

    A checked piece is sent only once it is rendered whole (steady.py), so the
    first piece's length is the wait before she speaks, and each piece must be
    rendered before the one playing ends: a piece is closed only when the next
    sentence would be ready in time (`pace`), else that sentence joins it ("Hey."
    alone would leave a pause while the next sentence renders).

    Pieces are whole sentences: each piece is cloned on its own, so halves of
    one sentence could sit semitones apart with a pause between ("Okay, I'll
    add it as an all-day event" | "on Wednesday the 16th of December."). Only a
    sentence too long for any piece (past 1.3 x `max_chars`) is cut, at a
    clause break where it has one (clone_pieces). One exception, for how soon
    she starts: with `first_split`, a first piece longer than that is split
    once at a clause break of its last sentence (`clause_breaks`: "It's
    waiting for LifeOS," | "which adds it ..."), never mid-phrase; with no
    clause break it stays whole. The second half is judged against the first
    (serve.py). Nothing is dropped."""
    text = " ".join(text.split())
    if max_chars <= 0 or first_chars <= 0 or first_chars >= max_chars:
        return clone_pieces(text, max_chars)
    if not text:
        return []
    bounds = [0, *_sentence_cuts(text), len(text)]
    sentences = [text[a:b].strip() for a, b in zip(bounds, bounds[1:]) if text[a:b].strip()]
    units = [unit for sentence in sentences for unit in _split_long(sentence, max_chars)]

    def joined(head: str, unit: str) -> str:
        return f"{head}{'' if _is_wide(head[-1]) or _is_wide(unit[0]) else ' '}{unit}"

    def grow(units: list[str], pieces: list[str], cap: int, closed: bool) -> list[str]:
        for unit in units:
            if pieces:
                if not closed:
                    merged = joined(pieces[-1], unit)
                    fits = spoken_len(merged) <= cap
                    late = not pace.ready(pieces[-1], unit) and spoken_len(merged) <= max_chars
                    if fits or late:
                        pieces[-1] = merged
                        continue
                closed = False
                cap = min(max_chars, round(max(cap, spoken_len(pieces[-1])) * growth))
            pieces.append(unit)
        return pieces

    pieces = grow(units, [], first_chars, False)
    if first_split and len(units) and spoken_len(pieces[0]) > first_split:
        taken, head = 0, ""
        while taken < len(units) and head != pieces[0]:
            head = joined(head, units[taken]) if head else units[taken]
            taken += 1
        prefix = " ".join(units[: taken - 1])
        split = _split_first(prefix, units[taken - 1], pace)
        if split:
            first = joined(prefix, split[0]) if prefix else split[0]
            return grow([split[1], *units[taken:]], [first], first_chars, True)
    return pieces
