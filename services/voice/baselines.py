"""Each voice's baseline pitch for the pitch check (steady.py): measured once per voice, in the
background, and kept beside her reference (tmp/voices/<voice>.steady.json).

Her baseline is the median pitch of a few everyday lines rendered in that voice with its first
seed. Her reference clip is a calmer read than her replies, so it would be a poor centre. The
lines' own spread sets how wide her band is (steady.band_for).

Measuring takes a dozen renders, so it never runs inside a reply: a reply for a voice not yet
measured is sent seeded but unchecked, and the Calibrator measures that voice line by line while
the server is idle, with the model the voice needs already loaded (it never swaps a model in),
stepping aside for any request that arrives. A failed measurement is retried only after a
back-off, never on every reply.

No model imports here: serve.py hands in how to render a line.
"""

from __future__ import annotations

import hashlib
import json
import math
import os
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Sequence

import numpy as np

from steady import Band, band_for, f0_track

# Bump to measure every baseline again (the lines, or how a voice or the pitch track renders).
# 3: the pitch track keeps quieter frames, and the file records what it was measured from.
VERSION = 3
# A baseline outside this is a broken measurement, not a voice.
MIN_HZ, MAX_HZ = 60.0, 1100.0
BACKOFF_S = float(os.environ.get("NEF_STEADY_BACKOFF_S", "600"))
# The server counts as idle this long after its last request.
IDLE_S = 1.5

LINES = {
    "en": (
        "Okay. I'm here, so tell me what's going on.",
        "That sounds like a long day. Do you want to talk about it?",
        "Sure, I'll add it to the list and remind you tomorrow morning.",
        "Mm, fair enough. Let's start with the easy part first.",
        "Good morning. Did you sleep at all, or were you up again?",
        "Hey. I'm around, if you need anything.",
        "That's done. It'll show up on your phone the next time you open it.",
        "Hmm, I'm not sure that's right. Can you say it again?",
        "Fine, I'll do it. But you owe me a coffee.",
        "Okay, one thing at a time. What's first?",
    ),
    "j": (
        "うん、ちゃんと聞いてるよ。",
        "今日は長い一日だったね。少し話そうか。",
        "わかった、明日の朝に教えるね。",
        "じゃあ、簡単なところから始めよう。",
        "おはよう。昨日はよく眠れた？",
        "うん、それでいいと思うよ。",
        "ちょっと待って、確認してみるね。",
        "もう遅いから、そろそろ休もうか。",
        "それ、本当？もう一回言って。",
        "できたよ。次はどうする？",
    ),
}


class Busy(Exception):
    """The server isn't free to render a calibration line now (a request, or another model loaded):
    try that line again later. Not a failure."""


@dataclass(frozen=True)
class Baseline:
    hz: float
    lines: tuple[float, ...]
    band: Band


def file_digest(path: Path | None) -> str:
    """What a voice's reference file holds (size and a hash of it), so a new reference is measured anew."""
    if path is None:
        return ""
    try:
        data = path.read_bytes()
    except OSError:
        return ""
    return f"{len(data)}:{hashlib.sha1(data).hexdigest()[:16]}"


def valid_hz(value: object) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value) and MIN_HZ <= value <= MAX_HZ


def read(path: Path, key: dict) -> Baseline | None:
    """The baseline kept at `path`, if it was measured for exactly `key` and looks like a voice."""
    try:
        data = json.loads(path.read_text())
    except (OSError, ValueError, UnicodeError):
        return None
    if not isinstance(data, dict) or data.get("version") != VERSION or data.get("key") != key:
        return None
    hz = data.get("hz")
    lines = data.get("lines")
    if not valid_hz(hz) or not isinstance(lines, list) or not all(valid_hz(x) for x in lines):
        return None
    return Baseline(float(hz), tuple(float(x) for x in lines), band_for(lines, float(hz)))


def write(path: Path, key: dict, baseline: Baseline) -> None:
    """Kept atomically: a crash mid-write leaves the old file or none, never half of one."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    tmp.write_text(json.dumps({"version": VERSION, "key": key, "hz": round(baseline.hz, 1), "lines": [round(x, 1) for x in baseline.lines]}))
    os.replace(tmp, path)


def measure(medians: Sequence[float], min_lines: int = 5) -> Baseline | None:
    """Her baseline from her lines' median pitches, if enough of them read as a voice."""
    good = [float(m) for m in medians if valid_hz(m)]
    if len(good) < min_lines:
        return None
    hz = float(np.median(good))
    return Baseline(hz, tuple(good), band_for(good, hz))


def line_median(audio: np.ndarray, rate: int, min_voiced: int = 25) -> float:
    track = f0_track(audio, rate)
    voiced = track[track > 0]
    return float(np.median(voiced)) if voiced.size >= min_voiced else 0.0


class Activity:
    """How busy the server is: requests in flight and when the last one ended."""

    def __init__(self, clock: Callable[[], float] = time.monotonic) -> None:
        self.clock = clock
        self._lock = threading.Lock()
        self.active = 0
        self.last = clock()

    def __enter__(self) -> "Activity":
        with self._lock:
            self.active += 1
            self.last = self.clock()
        return self

    def __exit__(self, *exc: object) -> None:
        with self._lock:
            self.active -= 1
            self.last = self.clock()

    def idle(self) -> bool:
        return self.active == 0 and self.clock() - self.last >= IDLE_S


@dataclass
class Job:
    name: str
    lang: str
    key: dict
    render: Callable[[str], np.ndarray]
    rate: int
    medians: list[float] = field(default_factory=list)
    done: threading.Event = field(default_factory=threading.Event)


class Calibrator:
    """Measures a voice's baseline once, in the background, while the server is idle."""

    def __init__(
        self,
        folder: Path,
        idle: Callable[[], bool],
        log: Callable[[str], None] = lambda line: print(line, flush=True),
        clock: Callable[[], float] = time.monotonic,
        backoff_s: float = BACKOFF_S,
        poll_s: float = 0.25,
    ) -> None:
        self.folder = folder
        self.idle = idle
        self.log = log
        self.clock = clock
        self.backoff_s = backoff_s
        self.poll_s = poll_s
        self._lock = threading.Lock()
        self._known: dict[str, Baseline] = {}
        self._failed: dict[str, float] = {}
        self._jobs: dict[str, Job] = {}
        # Voices to measure again (Recalibrate): the baseline they have stays in use until the new one is in.
        self._renew: set[str] = set()
        self._stop = threading.Event()

    def path(self, name: str) -> Path:
        return self.folder / f"{name}.steady.json"

    def get(self, name: str, lang: str, key: dict, render: Callable[[str], np.ndarray], rate: int) -> Baseline | None:
        """Her baseline if it is known; else None, and it is measured in the background (unless a
        measurement failed within the back-off)."""
        with self._lock:
            if name in self._known:
                if name in self._renew and name not in self._jobs:
                    self._start(Job(name, lang, key, render, rate))
                return self._known[name]
        found = read(self.path(name), key)
        with self._lock:
            if found is not None:
                self._known[name] = found
                return found
            failed = self._failed.get(name)
            if failed is not None and self.clock() - failed < self.backoff_s:
                return None
            if name not in self._jobs:
                self._start(Job(name, lang, key, render, rate))
        return None

    def _start(self, job: Job) -> None:
        # Caller holds self._lock.
        self._jobs[job.name] = job
        threading.Thread(target=self._run, args=(job,), name=f"calibrate {job.name}", daemon=True).start()

    def wait(self, name: str, timeout_s: float) -> Baseline | None:
        """For the check tool: her baseline once measured (None on failure or timeout)."""
        with self._lock:
            job = self._jobs.get(name)
            known = self._known.get(name)
        if known is not None or job is None:
            return known
        job.done.wait(timeout_s)
        with self._lock:
            return self._known.get(name)

    def renew(self, name: str) -> None:
        """Measure her again on next use (Settings' Recalibrate). The baseline she has stays in use
        until the new one is measured, and stays if that fails, so her pitch check is never left off."""
        with self._lock:
            self._renew.add(name)
            self._failed.pop(name, None)

    def renewed(self, name: str, timeout_s: float) -> tuple[Baseline | None, bool]:
        """After `renew` and a `get` that started it: (her baseline, whether it was measured again),
        once the new measurement ends or `timeout_s` passes."""
        with self._lock:
            job = self._jobs.get(name)
        if job is not None:
            job.done.wait(timeout_s)
        with self._lock:
            return self._known.get(name), name not in self._renew and name not in self._failed

    def failed(self, name: str) -> bool:
        with self._lock:
            return name in self._failed and name not in self._jobs

    def stop(self) -> None:
        self._stop.set()

    def _run(self, job: Job) -> None:
        started = self.clock()
        lines = LINES["j" if job.lang == "j" else "en"]
        try:
            while len(job.medians) < len(lines):
                if self._stop.is_set():
                    return
                if not self.idle():
                    self._stop.wait(self.poll_s)
                    continue
                try:
                    audio = job.render(lines[len(job.medians)])
                except Busy:
                    self._stop.wait(self.poll_s)
                    continue
                job.medians.append(line_median(np.asarray(audio, dtype=np.float32).reshape(-1), job.rate))
            baseline = measure(job.medians)
            if baseline is None:
                raise ValueError(f"only {sum(valid_hz(m) for m in job.medians)} of {len(lines)} lines read as a voice")
            write(self.path(job.name), job.key, baseline)
            with self._lock:
                self._known[job.name] = baseline
                self._failed.pop(job.name, None)
                self._renew.discard(job.name)
            self.log(
                f"voice-steady baseline: {job.name} {'ja' if job.lang == 'j' else 'en'} {baseline.hz:.0f}Hz "
                f"band=±{baseline.band.piece_st:g}/±{baseline.band.phrase_st:g} st from {len(baseline.lines)} lines "
                f"({', '.join(f'{m:.0f}' for m in baseline.lines)}) in {self.clock() - started:.1f}s"
            )
        except Exception as exc:  # noqa: BLE001 — a failed measurement leaves that voice unchecked, never breaks a reply
            with self._lock:
                self._failed[job.name] = self.clock()
                kept = job.name in self._known
                self._renew.discard(job.name)
            if kept:
                self.log(f"voice-steady baseline failed: {job.name} ({exc!r}); her baseline before stays")
            else:
                self.log(f"voice-steady baseline failed: {job.name} ({exc!r}); her pieces go unchecked, tried again in {self.backoff_s:.0f}s")
        finally:
            with self._lock:
                self._jobs.pop(job.name, None)
            job.done.set()
