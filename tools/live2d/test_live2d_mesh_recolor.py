"""Fang trimming in the Live2D recolour (tools/live2d/live2d_mesh_recolor.py).

    tmp/kokoro/venv/bin/python -I -m unittest discover -s tools/live2d -p 'test_live2d_mesh_recolor.py'
"""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent))
from live2d_mesh_recolor import OPTIONS, trim_fangs  # noqa: E402

SIZE = 200


def teeth() -> tuple[Image.Image, dict]:
    """A 100×40 drawable at (50, 80): a white tooth bar on rows 80..99 with a dark outline on
    rows 100..102 and a white fang hanging below it at x 60..69 down to row 115."""
    img = np.zeros((SIZE, SIZE, 4), dtype=np.uint8)
    img[80:100, 50:150] = (240, 236, 236, 255)
    img[100:103, 50:150] = (110, 20, 20, 255)
    img[100:116, 60:70] = (255, 255, 255, 255)
    # One quad covering the drawable's box; UV v runs up from the bottom of the texture.
    x0, y0, x1, y1 = 50 / SIZE, 80 / SIZE, 150 / SIZE, 120 / SIZE
    d = {"id": "Teeth", "texture": 0, "uvs": [x0, 1 - y0, x1, 1 - y0, x1, 1 - y1, x0, 1 - y1], "indices": [0, 1, 2, 0, 2, 3]}
    return Image.fromarray(img, "RGBA"), d


class TrimFangs(unittest.TestCase):
    def test_cuts_the_fang_back_to_the_tooth_line(self) -> None:
        im, d = teeth()
        # Tooth line at row 100 (v = 0.5 of the 40-row box) across x 55..75 (u 0.05..0.25).
        self.assertTrue(trim_fangs(im, d, [(0.05, 0.5, 0.25, 0.5)]))
        out = np.array(im)
        self.assertEqual(out[110, 65, 3], 0, "the fang tip is gone")
        self.assertEqual(out[106, 62, 3], 0, "the fang below the line band is gone")
        self.assertLess(int(out[101, 65, :3].mean()), 120, "the line across the cut takes the outline colour")
        self.assertEqual(out[101, 65, 3], 255)
        np.testing.assert_array_equal(out[80:99, 50:150], np.array(teeth()[0])[80:99, 50:150], "the teeth above are untouched")

    def test_leaves_everything_outside_the_segment_alone(self) -> None:
        im, d = teeth()
        before = np.array(im)
        trim_fangs(im, d, [(0.6, 0.5, 0.8, 0.5)])
        np.testing.assert_array_equal(np.array(im)[:, :105], before[:, :105])

    def test_needs_an_outline_to_match(self) -> None:
        im = Image.new("RGBA", (SIZE, SIZE), (255, 255, 255, 255))
        _, d = teeth()
        self.assertFalse(trim_fangs(im, d, [(0.05, 0.5, 0.25, 0.5)]))

    def test_yuri_trims_both_fangs_on_alexias_upper_teeth(self) -> None:
        segments = OPTIONS["alexia"]["fangTrim"]["ArtMesh116"]
        self.assertEqual(len(segments), 2)
        left, right = sorted(segments)
        for seg in segments:
            self.assertTrue(all(0 <= v <= 1 for v in seg), seg)
        self.assertLess(max(left[0], left[2]), 0.5, "one fang on the left half")
        self.assertGreater(min(right[0], right[2]), 0.5, "one on the right half")


if __name__ == "__main__":
    unittest.main()
