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


_WORD = re.compile(r"[\w぀-ヿ一-鿿]+")


def looks_like_echo(text: str, names: Iterable[str]) -> bool:
    """True when the transcript is mostly the hotword list read back:
    four or more different names that make up most of what was "heard"."""
    names = [n for n in names if n]
    if not text or len(names) < 4:
        return False
    lowered = text.lower()
    found = [n for n in names if n.lower() in lowered]
    if len(found) < 4:
        return False
    rest = lowered
    for name in sorted(found, key=len, reverse=True):
        rest = rest.replace(name.lower(), " ")
    total = sum(len(w) for w in _WORD.findall(lowered))
    left = sum(len(w) for w in _WORD.findall(rest))
    return total > 0 and left / total < 0.3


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
