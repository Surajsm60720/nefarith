"""Text as it should be said: units the voices misread, written out before rendering.

25 Dec: "memory is at 19 of 24 GB" came out as "jelly bytes" from every voice. The clone model
reads a unit after a number as letters, badly. Only a unit right after a number is changed, so
"GB" in a name or a sentence of its own is left alone. The text shown in chat is never touched.
"""

from __future__ import annotations

import re

# Unit as written -> (English singular, English plural, Japanese).
UNITS: dict[str, tuple[str, str, str]] = {
    "KB": ("kilobyte", "kilobytes", "キロバイト"),
    "MB": ("megabyte", "megabytes", "メガバイト"),
    "GB": ("gigabyte", "gigabytes", "ギガバイト"),
    "TB": ("terabyte", "terabytes", "テラバイト"),
    "PB": ("petabyte", "petabytes", "ペタバイト"),
    "KiB": ("kilobyte", "kilobytes", "キロバイト"),
    "MiB": ("megabyte", "megabytes", "メガバイト"),
    "GiB": ("gigabyte", "gigabytes", "ギガバイト"),
    "TiB": ("terabyte", "terabytes", "テラバイト"),
    "KB/s": ("kilobyte per second", "kilobytes per second", "キロバイト毎秒"),
    "MB/s": ("megabyte per second", "megabytes per second", "メガバイト毎秒"),
    "GB/s": ("gigabyte per second", "gigabytes per second", "ギガバイト毎秒"),
    "Kbps": ("kilobit per second", "kilobits per second", "キロビーピーエス"),
    "Mbps": ("megabit per second", "megabits per second", "メガビーピーエス"),
    "Gbps": ("gigabit per second", "gigabits per second", "ギガビーピーエス"),
    "kHz": ("kilohertz", "kilohertz", "キロヘルツ"),
    "MHz": ("megahertz", "megahertz", "メガヘルツ"),
    "GHz": ("gigahertz", "gigahertz", "ギガヘルツ"),
    "ms": ("millisecond", "milliseconds", "ミリ秒"),
}

# Longest first, so "MB/s" wins over "MB". Case as written: "mb" or "Ms" stay as they are.
_UNIT = "|".join(re.escape(unit) for unit in sorted(UNITS, key=len, reverse=True))
# A number (1, 2.2, 1,024, ２４), optional space, the unit, then no further letter or digit.
_AFTER_NUMBER = re.compile(rf"(?P<num>\d[\d,]*(?:\.\d+)?)(?P<space>\s?)(?P<unit>{_UNIT})(?![A-Za-z0-9_/])")


def say_units(text: str, lang: str) -> str:
    """`text` with units after numbers written as words: English unless `lang` is "j"."""

    def word(match: re.Match[str]) -> str:
        one, many, ja = UNITS[match["unit"]]
        number = match["num"]
        if lang == "j":
            return f"{number}{ja}"
        return f"{number} {one if number == '1' else many}"

    return _AFTER_NUMBER.sub(word, text)
