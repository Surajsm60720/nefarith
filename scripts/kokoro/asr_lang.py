"""Keep Qwen3-ASR to the app's two languages, and bias it toward the cast's names.

Qwen3-ASR writes `language <Name><asr_text><text>`. Left alone it sometimes
hears short English (or Japanese) as Chinese, Cantonese, Korean, Malay… and
then writes that language, garbling names: "Hey Amy, hi Yuri" came back as
「有 Amy，有 Rick。」. Forcing a language through the prompt is no fix: a
hint that doesn't match the speech makes the model translate.

`LanguageGate` is a logits processor for `model.stream_generate`. It leaves
every token alone except the one language name right after `language`: there
it allows only English, Japanese and None (no speech). When the model's own
pick was English, Japanese or None the output is exactly what it would have
been (greedy decoding, same argmax). When it picked anything else, the gate
chooses between English and Japanese: the thread's preferred language unless
the other is clearly more likely. Then the model transcribes freely in that
language.

Names go in as hotwords (the model's supported context biasing, folded into
the system prompt). On near-silent or very short audio the model sometimes
reads the hotword list back as the transcript; `looks_like_echo` spots that so
the caller can transcribe again without them.
"""

from __future__ import annotations

import math
import re
from typing import Callable, Iterable

# Choose the non-preferred language only when the model thinks it is at least
# this many times likelier than the preferred one.
SWITCH_ODDS = 4.0
LANG_CODES = {"English": "en", "Japanese": "ja"}


def pick_language(top: int, scores: dict[int, float], allowed: dict[str, int], prefer: str) -> int:
    """The language token to keep.

    `top` is the model's own pick, `scores` the logits of the allowed tokens,
    `allowed` maps "en"/"ja"/"none" to token ids, `prefer` is "en" or "ja".
    """
    if top in allowed.values():
        return top
    preferred = allowed["ja"] if prefer == "ja" else allowed["en"]
    other = allowed["en"] if prefer == "ja" else allowed["ja"]
    if scores[other] - scores[preferred] > math.log(SWITCH_ODDS):
        return other
    return preferred


class LanguageGate:
    """Logits processor: at the language tag, only English, Japanese or None."""

    def __init__(self, tokenizer, prefer: str = "en") -> None:
        def one(text: str) -> int:
            ids = tokenizer.encode(text)
            if len(ids) != 1:
                raise ValueError(f"{text!r} is not one token for this tokenizer")
            return ids[0]

        self.tag = one("language")
        self.allowed = {"en": one(" English"), "ja": one(" Japanese"), "none": one(" None")}
        self.prefer = "ja" if prefer == "ja" else "en"
        self.done = False
        # What the model would have said unconstrained, for logs.
        self.detected: str | None = None
        self.decode: Callable[[list[int]], str] = lambda ids: tokenizer.decode(ids)

    def __call__(self, tokens, logits):
        if self.done or int(tokens[-1].item()) != self.tag:
            return logits
        import mlx.core as mx

        self.done = True
        top = int(mx.argmax(logits, axis=-1).item())
        self.detected = self.decode([top]).strip() or None
        scores = {token: float(logits[0, token].item()) for token in self.allowed.values()}
        keep = pick_language(top, scores, self.allowed, self.prefer)
        mask = mx.full(logits.shape, -1e9, dtype=logits.dtype)
        mask[:, keep] = 0
        return logits + mask


_WORD = re.compile(r"[\w\u3040-\u30ff\u4e00-\u9fff]+")
# Below this long, or this loud at peak, a clip that comes back as four
# names is the model reading its list, not someone calling the cast.
ECHO_SHORT_S = 1.0
ECHO_QUIET_PEAK = 0.05


def _name_pattern(names: list[str]) -> re.Pattern[str]:
    """Names as whole words ("Nef" is not in "benefit"); Japanese has no word gaps."""
    parts = []
    for name in sorted(names, key=len, reverse=True):
        escaped = re.escape(name)
        parts.append(rf"(?<![A-Za-z]){escaped}(?![A-Za-z])" if name.isascii() else escaped)
    return re.compile("|".join(parts), re.IGNORECASE)


def looks_like_echo(text: str, names: Iterable[str], seconds: float | None = None, peak: float | None = None) -> bool:
    """True when the transcript is the hotword list read back, not speech.

    Either the names come back in the list's own order (four or more in a
    row) with next to nothing else, or a short or quiet clip came back as
    four or more names and little else. A real roll call ("Nef, Yuri, Amy,
    Ellie, Sonora, come here.") is neither.
    """
    names = [n for n in names if n]
    if not text or len(names) < 4:
        return False
    order = {n.lower(): i for i, n in enumerate(names)}
    found = [m.group(0) for m in _name_pattern(names).finditer(text)]
    if len({f.lower() for f in found}) < 4:
        return False
    rest = _name_pattern(names).sub(" ", text)
    total = sum(len(w) for w in _WORD.findall(text))
    left = sum(len(w) for w in _WORD.findall(rest)) / total if total else 1.0
    run = best = 1
    indexes = [order[f.lower()] for f in found]
    for previous, current in zip(indexes, indexes[1:]):
        run = run + 1 if current > previous else 1
        best = max(best, run)
    if best >= 4 and left <= 0.1:
        return True
    faint = (seconds is not None and seconds < ECHO_SHORT_S) or (peak is not None and peak < ECHO_QUIET_PEAK)
    return faint and left < 0.3


def clean_names(raw: str | None, limit: int = 24, longest: int = 40) -> list[str]:
    """Hotwords from a comma-separated query value: trimmed, deduped, bounded."""
    out: list[str] = []
    for part in (raw or "").split(","):
        name = part.strip()[:longest]
        if name and name not in out:
            out.append(name)
        if len(out) >= limit:
            break
    return out
