"""Recolour and downscale a third-party Live2D model's textures for a companion.

Usage (run by `npm run live2d:rigs`; paths are arguments):
    tmp/kokoro/venv/bin/python -I scripts/live2d_rig_recolor.py <recipe> <edge> <out dir> <texture.png> [...]

Writes <out dir>/texture_00.png … scaled so no edge exceeds <edge>. The
originals are only read. Only colours change (and size): no mesh, rig, or
layout changes, which is what the Strawberry Angel and Narielle terms allow.

Recipes work on colour classes (hue, saturation, lightness), because a
model's atlas pieces are scattered; skin (warm, low-to-mid saturation) is
always left alone. Each rule recolours its class with a ramp over the pixel's
own lightness (shading kept) or swaps its hue (saturation and value kept).
"""

from __future__ import annotations

import os
import sys
from pathlib import Path

import numpy as np
from PIL import Image

Image.MAX_IMAGE_PIXELS = 300_000_000


def hexrgb(value: str) -> np.ndarray:
    value = value.lstrip("#")
    return np.array([int(value[i : i + 2], 16) for i in (0, 2, 4)], dtype=np.float32) / 255.0


def hsv_of(rgb: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    mx = rgb.max(-1)
    mn = rgb.min(-1)
    d = mx - mn
    s = np.where(mx > 1e-4, d / np.maximum(mx, 1e-4), 0)
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    h = np.zeros_like(mx)
    nz = d > 1e-5
    rm = nz & (mx == r)
    gm = nz & (mx == g) & ~rm
    bm = nz & ~rm & ~gm
    h[rm] = ((g - b)[rm] / d[rm]) % 6
    h[gm] = (b - r)[gm] / d[gm] + 2
    h[bm] = (r - g)[bm] / d[bm] + 4
    return h * 60.0, s, mx


def luminance(rgb: np.ndarray) -> np.ndarray:
    return rgb[..., 0] * 0.299 + rgb[..., 1] * 0.587 + rgb[..., 2] * 0.114


def ramp(rgb: np.ndarray, stops: list[str], span: tuple[float, float]) -> np.ndarray:
    lo, hi = span
    t = np.clip((luminance(rgb) - lo) / (hi - lo), 0, 1)[..., None]
    dark, mid, light = (hexrgb(c) for c in stops)
    low = dark + (mid - dark) * np.clip(t / 0.5, 0, 1)
    high = mid + (light - mid) * np.clip((t - 0.5) / 0.5, 0, 1)
    return np.where(t < 0.5, low, high)


def hue_swap(rgb: np.ndarray, hue: float, sat_scale: float = 1.0) -> np.ndarray:
    h, s, v = hsv_of(rgb)
    s = np.clip(s * sat_scale, 0, 1)
    hh = np.full_like(h, hue) / 60.0
    c = v * s
    x = c * (1 - np.abs(hh % 2 - 1))
    m = v - c
    i = np.floor(hh).astype(int) % 6
    out = np.zeros_like(rgb)
    for k, (a, b_, cc) in enumerate([(c, x, 0), (x, c, 0), (0, c, x), (0, x, c), (x, 0, c), (c, 0, x)]):
        sel = i == k
        for ch, val in enumerate((a, b_, cc)):
            arr = val if isinstance(val, np.ndarray) else np.zeros_like(c)
            out[..., ch] = np.where(sel, arr + m, out[..., ch])
    return out


def in_hue(h: np.ndarray, lo: float, hi: float) -> np.ndarray:
    return (h >= lo) & (h <= hi) if lo <= hi else (h >= lo) | (h <= hi)


# Each rule: a class (hue range in degrees, saturation and lightness bounds, optional atlas rectangles
# as fractions) and what it becomes; `keep` claims pixels so later rules leave them as they are.
RECIPES: dict[str, list[dict]] = {
    # Strawberry Angel → Nef: white hair, dress and wings to black (hair with a cool sheen),
    # pink ribbons and bows to gold, the violet-pink irises to teal.
    "angel-nef": [
        # The irises (two pieces of the atlas, by position: any saturated colour there is iris).
        {"rects": [(0.73, 0.665, 0.78, 0.715), (0.755, 0.205, 0.805, 0.25), (0.772, 0.115, 0.787, 0.245), (0.724, 0.213, 0.735, 0.243), (0.466, 0.263, 0.479, 0.372)], "sat": (0.15, 1), "light": (0.05, 1.01), "swap": 178, "satScale": 0.85},
        # The face base carries its own soft nose and mouth marks: leave that piece alone.
        {"rects": [(0.18, 0.715, 0.265, 0.795), (0.735, 0.098, 0.758, 0.118)], "sat": (0, 1), "light": (0, 1.01), "keep": True},
        # Hair, dress and wings are big pieces; tiny ones (nose and eye highlights, teeth) keep their colour.
        {"sat": (0, 0.14), "light": (0, 0.88), "ramp": ["#0B0C0F", "#17181D", "#333948"], "span": (0.3, 1.0), "skipSmall": True},
        {"sat": (0, 0.16), "light": (0.88, 1.01), "ramp": ["#121116", "#24222B", "#4A4654"], "span": (0.84, 1.0), "skipSmall": True},
        # The eyeliner and lash shading pieces share the ribbons' pink: keep their own warm tone rather than gold.
        {"rects": [(0.14, 0.31, 0.26, 0.34)], "sat": (0, 1), "light": (0, 1.01), "keep": True},
        {"hue": (318, 12), "sat": (0.12, 1), "light": (0.25, 1.01), "ramp": ["#6E4F17", "#B88A2E", "#F3DC8C"], "span": (0.35, 0.95)},
        {"hue": (180, 260), "sat": (0.12, 0.45), "light": (0.5, 1.01), "ramp": ["#0C3A3A", "#2E7C7A", "#7FC4C0"], "span": (0.5, 1.0)},
    ],
    # Kuro-chan → Yuri: dark brown hair to plum, the grey skirt to deep plum, the white shirt,
    # sleeves and socks to soft silver, the eyes violet. Skin and the black choker stay.
    "kuro-yuri": [
        {"hue": (285, 350), "sat": (0.25, 1), "light": (0.05, 1.01), "swap": 268, "satScale": 0.9},
        # Her amber irises (strongly saturated yellow) to Yuri's violet.
        {"hue": (35, 68), "sat": (0.45, 1), "light": (0.3, 0.97), "swap": 262, "satScale": 0.7},
        {"hue": (0, 60), "sat": (0.08, 0.7), "light": (0.04, 0.5), "ramp": ["#22142A", "#4E3352", "#8C6E96"], "span": (0.06, 0.48)},
        # The grey pleated skirt sits right around 10% saturation (a cool grey): take up to 18%.
        {"sat": (0, 0.18), "light": (0.12, 0.62), "ramp": ["#22132A", "#4A2C55", "#7E5E8C"], "span": (0.15, 0.6), "skipSmall": True},
        {"sat": (0, 0.12), "light": (0.62, 1.01), "ramp": ["#8E8A9C", "#D6D2E0", "#F6F4FA"], "span": (0.62, 1.0), "skipSmall": True},
    ],
    # Narielle → Amy (with her own black hair and violet eye sets chosen by parameter):
    # pink hair tips and accents, and the pale blue skirt, to amethyst.
    "narielle-amy": [
        {"hue": (290, 348), "sat": (0.18, 1), "light": (0.12, 1.01), "swap": 266, "satScale": 0.95},
        # Her pale blue skirt and sleeve bows to amethyst, as her design has it.
        {"hue": (170, 235), "sat": (0.12, 1), "light": (0.2, 1.01), "swap": 262, "satScale": 1.1},
    ],
}


def is_skin(rgb: np.ndarray, h: np.ndarray, s: np.ndarray) -> np.ndarray:
    """Warm and light: pale skin is barely saturated, so it's told from neutral grey/white hair by red over blue."""
    return in_hue(h, 0, 45) & (s < 0.55) & (rgb[..., 0] - rgb[..., 2] > 0.035) & (luminance(rgb) > 0.6)


def small_pieces(alpha: np.ndarray, fraction: float = 0.00016) -> np.ndarray:
    """Atlas pieces smaller than `fraction` of the texture (found at 1024 px, then scaled back up)."""
    from PIL import Image as _I
    from scipy import ndimage

    h, w = alpha.shape
    small = np.array(_I.fromarray(alpha.astype(np.uint8) * 255).resize((1024, 1024), _I.NEAREST)) > 0
    labels, n = ndimage.label(small)
    if n == 0:
        return np.zeros_like(alpha)
    sizes = ndimage.sum(small, labels, range(1, n + 1))
    tiny = np.isin(labels, np.nonzero(sizes < fraction * 1024 * 1024)[0] + 1)
    # Grow a little so antialiased edges come along.
    tiny = ndimage.binary_dilation(tiny, iterations=1)
    return np.array(_I.fromarray(tiny.astype(np.uint8) * 255).resize((w, h), _I.NEAREST)) > 0


def recolour(img: np.ndarray, rules: list[dict]) -> np.ndarray:
    rgb = img[..., :3].astype(np.float32) / 255.0
    alpha = img[..., 3] > 0
    h, s, _v = hsv_of(rgb)
    lum = luminance(rgb)
    skin = is_skin(rgb, h, s)
    height, width = alpha.shape
    src = rgb.copy()
    claimed = np.zeros(alpha.shape, dtype=bool)
    tiny = small_pieces(alpha) if any(r.get("skipSmall") for r in rules) else None
    for rule in rules:
        mask = alpha & ~claimed
        if rule.get("skipSmall") and tiny is not None:
            mask &= ~tiny
        if "rects" in rule:
            area = np.zeros_like(mask)
            for x0, y0, x1, y1 in rule["rects"]:
                area[int(y0 * height) : int(y1 * height), int(x0 * width) : int(x1 * width)] = True
            mask &= area
        if "hue" in rule:
            mask &= in_hue(h, *rule["hue"])
        mask &= ~skin
        mask &= (s >= rule["sat"][0]) & (s < rule["sat"][1]) & (lum >= rule["light"][0]) & (lum < rule["light"][1])
        if rule.get("keep"):
            claimed |= mask
            continue
        out = hue_swap(src, rule["swap"], rule.get("satScale", 1.0)) if "swap" in rule else ramp(src, rule["ramp"], rule["span"])
        rgb[mask] = out[mask]
        probe = os.environ.get("RECOLOR_PROBE")  # dev: "rule index:x0,y0,x1,y1" paints that rule's pixels green there
        if probe and probe.split(":")[0] == str(rules.index(rule)):
            x0, y0, x1, y1 = (float(v) for v in probe.split(":")[1].split(","))
            area = np.zeros_like(mask)
            area[int(y0 * height) : int(y1 * height), int(x0 * width) : int(x1 * width)] = True
            rgb[mask & area] = (0, 1, 0)
        claimed |= mask
    img = img.copy()
    img[..., :3] = np.clip(rgb * 255 + 0.5, 0, 255).astype(np.uint8)
    return img


def main() -> None:
    if len(sys.argv) < 5:
        sys.exit("usage: live2d_rig_recolor.py <recipe> <edge> <out dir> <texture.png> [...]")
    recipe, edge, out = sys.argv[1], int(sys.argv[2]), Path(sys.argv[3])
    rules = RECIPES[recipe]
    out.mkdir(parents=True, exist_ok=True)
    for i, path in enumerate(sys.argv[4:]):
        im = Image.open(path).convert("RGBA")
        if max(im.size) > edge:
            scale = edge / max(im.size)
            im = im.resize((round(im.width * scale), round(im.height * scale)), Image.LANCZOS)
        img = recolour(np.array(im), rules)
        Image.fromarray(img, "RGBA").save(out / f"texture_{i:02d}.png", optimize=False)
        print(f"  {recipe}: texture_{i:02d}.png {im.width}×{im.height}")


if __name__ == "__main__":
    main()
