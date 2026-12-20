"""How her voice has held up: a running count of live replies that went out off her pitch, and the
short check Settings runs on demand.

Every live reply that went through the pitch check (steady.py) is judged once more, whole, when it
ends, exactly as tools/checks/voice-steady.py judges a reply: the pieces were each checked on their
own, but a sentence can still sit apart from the rest of the reply. The last WINDOW replies per voice
and language are kept, so the app can say "Yuri drifted in 3 of the last 20 lines" and offer to
measure her again. Kept in tmp/voices/live-drift.json, so a restart doesn't forget them.

No model imports here, so it is testable on its own.
"""

from __future__ import annotations

import json
import os
import threading
import time
from collections import deque
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

WINDOW = int(os.environ.get("NEF_STEADY_DRIFT_WINDOW", "20"))
VERSION = 1

# The short check (POST /v1/voice/check): a few of the check tool's replies per language, chosen
# for the shapes that drift: two sentences in one clip, a clause split, a long multi-sentence reply.
CHECK_LINES = {
    "en": (
        "Hey. You're up late, or early, depending on how you count it.",
        "Done. It's waiting for LifeOS, which adds it the next time the app opens on your phone.",
        "Hmph. Fine — I'll do it, but only because you asked nicely.",
        "Okay, that's on the list. I'll remind you at nine. Anything else before you go? I'm not going anywhere, so take your time.",
    ),
    "ja": (
        "ご飯食べたんだ、よかった。",
        "ん、まあ……ありがとう。わたしも、そう思ってるよ。",
        "わかった、リストに入れておくね。九時になったら教えるよ。ほかに何かある？",
        "うーん、それは違うと思う。もう一回カレンダーを見てみるね。うん、二十二日だよ。",
    ),
}


@dataclass(frozen=True)
class Line:
    ok: bool
    reason: str
    at: float


class DriftTally:
    """The last `window` live replies per (voice, language): whether each went out in her band."""

    def __init__(self, path: Path | None, window: int = WINDOW, clock: Callable[[], float] = time.time) -> None:
        self.path = path
        self.window = max(1, window)
        self.clock = clock
        self._lock = threading.Lock()
        self._lines: dict[tuple[str, str], deque[Line]] = {}
        self._load()

    def record(self, agent: str, lang: str, ok: bool, reason: str = "") -> None:
        lang = "ja" if lang in ("j", "ja") else "en"
        with self._lock:
            lines = self._lines.setdefault((agent, lang), deque(maxlen=self.window))
            lines.append(Line(ok, "" if ok else (reason or "off"), self.clock()))
            self._save()

    def forget(self, agent: str, lang: str) -> None:
        """After she was measured again: her count starts over."""
        lang = "ja" if lang in ("j", "ja") else "en"
        with self._lock:
            if self._lines.pop((agent, lang), None) is not None:
                self._save()

    def view(self) -> list[dict]:
        """One entry per voice and language with a reply on record: {agent, lang, off, of, reasons, lastOffAt}."""
        with self._lock:
            out = []
            for (agent, lang), lines in sorted(self._lines.items()):
                off = [line for line in lines if not line.ok]
                reasons: dict[str, int] = {}
                for line in off:
                    reasons[line.reason] = reasons.get(line.reason, 0) + 1
                out.append({
                    "agent": agent, "lang": lang, "off": len(off), "of": len(lines), "reasons": reasons,
                    "lastOffAt": max((line.at for line in off), default=None),
                })
            return out

    def _load(self) -> None:
        if self.path is None:
            return
        try:
            data = json.loads(self.path.read_text())
        except (OSError, ValueError, UnicodeError):
            return
        if not isinstance(data, dict) or data.get("version") != VERSION or not isinstance(data.get("voices"), list):
            return
        for entry in data["voices"]:
            try:
                agent, lang = str(entry["agent"]), str(entry["lang"])
                lines = deque(
                    (Line(bool(x["ok"]), str(x.get("reason") or ""), float(x["at"])) for x in entry["lines"]),
                    maxlen=self.window,
                )
            except (KeyError, TypeError, ValueError):
                continue
            if lang in ("en", "ja") and agent:
                self._lines[(agent, lang)] = lines

    def _save(self) -> None:
        """Atomic: a crash mid-write leaves the old file. Caller holds the lock."""
        if self.path is None:
            return
        data = {
            "version": VERSION,
            "voices": [
                {"agent": agent, "lang": lang, "lines": [{"ok": x.ok, "reason": x.reason, "at": round(x.at, 1)} for x in lines]}
                for (agent, lang), lines in self._lines.items()
            ],
        }
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            tmp = self.path.with_name(f".{self.path.name}.{os.getpid()}.tmp")
            tmp.write_text(json.dumps(data))
            os.replace(tmp, self.path)
        except OSError:
            pass  # a count that can't be kept never costs her a reply


def check_lines(lang: str, count: int) -> list[str]:
    """The first `count` (1 to all) lines of the short check for a language."""
    lines = CHECK_LINES["ja" if lang in ("j", "ja") else "en"]
    return list(lines[: max(1, min(len(lines), count))])


class ReplyWatch:
    """One reply's audio as it was sent (before its mood's pace and pitch, which are meant), and the
    baseline its pieces were checked against; judged whole once the reply ends."""

    def __init__(self, rate: int) -> None:
        self.rate = rate
        self.parts: list = []
        self.baseline_hz = 0.0
        self.band = None

    def checked_against(self, baseline_hz: float, band) -> None:
        self.baseline_hz = baseline_hz
        self.band = band

    def heard(self, samples) -> None:
        self.parts.append(samples)

    def verdict(self):
        """steady.judge over the whole reply, or None when it wasn't checked (no baseline) or said nothing."""
        import numpy as np

        from steady import judge

        if self.baseline_hz <= 0 or self.band is None or not self.parts:
            return None
        audio = np.concatenate([np.asarray(p, dtype=np.float32).reshape(-1) for p in self.parts])
        return judge(audio, self.rate, self.baseline_hz, self.band) if audio.size else None
