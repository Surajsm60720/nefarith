"""Entry-name decoding for third-party Live2D archives."""

from __future__ import annotations

import io
import sys
import unittest
import zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from live2d_import import decode_names  # noqa: E402


def archive(entries: list[tuple[bytes, bool]]) -> zipfile.ZipFile:
    """A zip whose entries carry exactly the given raw names and UTF-8 flags."""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        for raw, utf8 in entries:
            info = zipfile.ZipInfo(raw.decode("utf-8") if utf8 else raw.decode("cp437"))
            zf.writestr(info, b"x")
    data = bytearray(buf.getvalue())
    # zipfile sets the flag itself for non-ASCII names; force each entry's flag as asked.
    out = zipfile.ZipFile(io.BytesIO(bytes(data)))
    for info, (_, utf8) in zip(out.infolist(), entries):
        if utf8:
            info.flag_bits |= 0x800
        else:
            info.flag_bits &= ~0x800
    return out


class DecodeNames(unittest.TestCase):
    def test_mixed_flags_keep_utf8_names(self) -> None:
        zf = archive([("260826/items_pinned_to_model.json".encode(), False), ("260826/쿠로 psd1.moc3".encode(), True)])
        names, _ = decode_names(zf)
        self.assertEqual(names, ["260826/items_pinned_to_model.json", "260826/쿠로 psd1.moc3"])

    def test_all_utf8(self) -> None:
        zf = archive([("白发天使/曲奇小羊.moc3".encode(), True)])
        self.assertEqual(decode_names(zf), (["白发天使/曲奇小羊.moc3"], "utf-8"))

    def test_unflagged_cp936(self) -> None:
        zf = archive([("白发天使/a.moc3".encode("cp936"), False)])
        names, codec = decode_names(zf)
        self.assertEqual((names, codec), (["白发天使/a.moc3"], "cp936"))


if __name__ == "__main__":
    unittest.main()
