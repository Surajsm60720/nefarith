"""Recolour Live2D's sample model Haru (the standard twin-tail Haru) toward Nef's palette, keeping its shading.

Usage (run by `npm run live2d:fetch`; paths are arguments, nothing is read from cwd):
    tmp/kokoro/venv/bin/python -I scripts/live2d_recolor.py <haru.1024 dir> <out dir>

Only colours change; the mesh, silhouette and proportions stay Haru's (the
Sample Data Terms forbid changing the body's proportions significantly).
Regions are rectangles on Haru's 1024 texture atlases (haru_ja.zip, checksum
pinned in scripts/live2d-fetch.mjs), refined by colour so skin inside a
rectangle is left alone.

Nef's 3D look (character/appearance.md): black hime-cut hair, teal eyes
#3E8C8A, a black dress whose white details turned gold, a gilded jabot. Here:
dress body black, the navy waist and hem bands gold, puffed sleeves black with
gold cuff frills, lace collar warm gold, ribbon and tights black, twin tails
near-black with a cool sheen.
"""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
from PIL import Image


def hexrgb(value: str) -> np.ndarray:
    value = value.lstrip("#")
    return np.array([int(value[i : i + 2], 16) for i in (0, 2, 4)], dtype=np.float32) / 255.0


HAIR_BLACK = hexrgb("#1A1B21")
HAIR_SHEEN = hexrgb("#4A5F86")
CLOTH_BLACK = hexrgb("#141317")
GOLD_DARK = hexrgb("#6E4F17")
GOLD_MID = hexrgb("#B88A2E")
GOLD_LIGHT = hexrgb("#F3DC8C")
TEAL_HUE = 178.0 / 360.0

Rect = tuple[int, int, int, int]


def luminance(rgb: np.ndarray) -> np.ndarray:
    return rgb[..., 0] * 0.299 + rgb[..., 1] * 0.587 + rgb[..., 2] * 0.114


def saturation(rgb: np.ndarray) -> np.ndarray:
    hi = rgb.max(axis=-1)
    lo = rgb.min(axis=-1)
    return np.where(hi > 1e-4, (hi - lo) / np.maximum(hi, 1e-4), 0.0)


def smoothstep(a: float, b: float, x: np.ndarray) -> np.ndarray:
    t = np.clip((x - a) / (b - a), 0.0, 1.0)
    return t * t * (3 - 2 * t)


def boxes(shape: tuple[int, int], rects: list[Rect]) -> np.ndarray:
    mask = np.zeros(shape, dtype=bool)
    for x0, y0, x1, y1 in rects:
        mask[y0:y1, x0:x1] = True
    return mask


def gold(l: np.ndarray) -> np.ndarray:
    """A gold ramp by lightness 0..1: shadowed bronze, warm gold, pale highlight."""
    l = l[..., None]
    low = GOLD_DARK + (GOLD_MID - GOLD_DARK) * np.clip(l / 0.6, 0, 1)
    return np.where(l < 0.6, low, GOLD_MID + (GOLD_LIGHT - GOLD_MID) * np.clip((l - 0.6) / 0.4, 0, 1))


def paint(rgb: np.ndarray, mask: np.ndarray, out: np.ndarray) -> None:
    rgb[mask] = out[mask]


def hair(rgb: np.ndarray) -> np.ndarray:
    """Grey-violet hair to near black; the light bands keep a cool blue sheen."""
    l = luminance(rgb)
    base = HAIR_BLACK[None, None, :] * np.clip(l / 0.43, 0.25, 1.6)[..., None]
    sheen = smoothstep(0.42, 0.8, l)[..., None] * 0.6
    return base + (HAIR_SHEEN - base) * sheen


def black_from_white(rgb: np.ndarray) -> np.ndarray:
    """White fabric to black; its narrow shading range is stretched so folds still read."""
    l = luminance(rgb)
    k = np.clip(0.45 + 2.2 * (l - 0.7) / 0.3, 0.3, 2.8)
    return CLOTH_BLACK[None, None, :] * k[..., None]


def black_from_dark(rgb: np.ndarray) -> np.ndarray:
    """Navy or dark fabric to black, folds kept."""
    l = luminance(rgb)
    return CLOTH_BLACK[None, None, :] * np.clip((l / 0.24) ** 1.1, 0.25, 2.8)[..., None]


def gold_from_navy(rgb: np.ndarray) -> np.ndarray:
    l = luminance(rgb)
    return gold(np.clip((l - 0.08) / 0.3, 0, 1) * 0.95)


def gold_from_white(rgb: np.ndarray) -> np.ndarray:
    l = luminance(rgb)
    return gold(np.clip((l - 0.45) / 0.55, 0, 1) * 0.9 + 0.1)


def teal_eyes(rgb: np.ndarray, mask: np.ndarray) -> None:
    """Blue irises turned teal: hue swapped, saturation and value kept."""
    hsv = np.array(Image.fromarray((rgb * 255).astype(np.uint8), "RGB").convert("HSV"), dtype=np.float32) / 255.0
    hsv[..., 0] = np.where(mask, TEAL_HUE, hsv[..., 0])
    hsv[..., 1] = np.where(mask, np.clip(hsv[..., 1] * 0.85, 0, 1), hsv[..., 1])
    hsv[..., 2] = np.where(mask, np.clip(hsv[..., 2] * 1.08, 0, 1), hsv[..., 2])
    out = np.array(Image.fromarray((hsv * 255).astype(np.uint8), "HSV").convert("RGB"), dtype=np.float32) / 255.0
    rgb[mask] = out[mask]


def recolour_face(rgb: np.ndarray, alpha: np.ndarray) -> None:
    """texture_00: face, eyes, hands. Only the irises change."""
    r, b = rgb[..., 0], rgb[..., 2]
    iris = boxes(alpha.shape, [(500, 185, 670, 285)]) & alpha & (b > r + 18 / 255)
    teal_eyes(rgb, iris)


def recolour_hair(rgb: np.ndarray, alpha: np.ndarray) -> None:
    """texture_01: all hair (fringe, back, side locks, twin tails)."""
    paint(rgb, alpha & (saturation(rgb) < 0.45), hair(rgb))


def recolour_outfit(rgb: np.ndarray, alpha: np.ndarray) -> None:
    """texture_02: dress, sleeves, tights, ribbon. Skin (warm) is left alone."""
    shape = alpha.shape
    r, b = rgb[..., 0].copy(), rgb[..., 2].copy()
    lum = luminance(rgb)
    sat = saturation(rgb)
    skin = (r > b + 12 / 255) & (lum > 0.55)
    navy = (b > r + 18 / 255) & (lum < 0.45)
    light = (lum >= 0.5) & (sat < 0.2) & ~skin

    skirt = boxes(shape, [(0, 0, 535, 485)]) & alpha
    waist = boxes(shape, [(10, 475, 110, 530), (115, 530, 210, 582)]) & alpha
    bodice = boxes(shape, [(0, 540, 295, 1024)]) & alpha & ~waist
    collar = boxes(shape, [(15, 592, 285, 646)]) & alpha
    sleeves = boxes(shape, [(495, 0, 1024, 265), (700, 550, 1024, 845)]) & alpha
    tights = boxes(shape, [(325, 565, 690, 1015)]) & alpha
    ribbon = boxes(shape, [(650, 875, 750, 1012)]) & alpha

    # Dress: white body to black, the navy waist and hem bands to gold.
    paint(rgb, skirt & navy, gold_from_navy(rgb))
    paint(rgb, skirt & ~navy & ~skin, black_from_white(rgb))
    paint(rgb, waist & ~skin, gold_from_navy(rgb))
    # Bodice: lace collar to warm gold, everything else black.
    paint(rgb, collar & light, gold_from_white(rgb))
    paint(rgb, bodice & ~(collar & light) & light, black_from_white(rgb))
    paint(rgb, bodice & navy, black_from_dark(rgb))
    # Puffed sleeves black, their lace cuff frills gold.
    paint(rgb, sleeves & navy, black_from_dark(rgb))
    paint(rgb, sleeves & light, gold_from_white(rgb))
    # Tights and ribbon black.
    paint(rgb, tights & ~skin, black_from_dark(rgb))
    paint(rgb, ribbon & ~skin, black_from_white(rgb))
    # Any navy left outside the boxes (antialiased edges) goes black too.
    r2, b2 = rgb[..., 0], rgb[..., 2]
    leftover = alpha & (b2 > r2 + 18 / 255) & (luminance(rgb) < 0.45)
    paint(rgb, leftover, black_from_dark(rgb))


def main() -> None:
    if len(sys.argv) != 3:
        sys.exit("usage: live2d_recolor.py <haru.1024 dir> <out dir>")
    src = Path(sys.argv[1])
    dst = Path(sys.argv[2])
    dst.mkdir(parents=True, exist_ok=True)
    for name, fn in (("texture_00.png", recolour_face), ("texture_01.png", recolour_hair), ("texture_02.png", recolour_outfit)):
        img = np.array(Image.open(src / name).convert("RGBA"))
        rgb = img[..., :3].astype(np.float32) / 255.0
        fn(rgb, img[..., 3] > 0)
        img[..., :3] = np.clip(rgb * 255 + 0.5, 0, 255).astype(np.uint8)
        Image.fromarray(img, "RGBA").save(dst / name)
        print(f"recoloured {name}")


if __name__ == "__main__":
    main()
