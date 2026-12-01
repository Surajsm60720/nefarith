"""Recolour Live2D's sample model Haru toward Nef's palette, keeping its shading.

Usage (run by `npm run live2d:fetch`; paths are arguments, nothing is read from cwd):
    tmp/kokoro/venv/bin/python -I scripts/live2d_recolor.py <Haru.2048 dir> <out dir>

Only colours change; the mesh and proportions stay Haru's (the Sample Data
Terms forbid changing the body's proportions significantly). Regions are
rectangles on Haru's 2048 texture atlases (CubismWebSamples, pinned commit in
scripts/live2d-fetch.mjs), refined by colour so skin inside a rectangle is
left alone.

Nef (character/appearance.md): black hime-cut hair, teal eyes #3E8C8A, a
black dress with gold details and a gilded jabot.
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
CLOTH_BLACK = hexrgb("#131216")
GOLD_DARK = hexrgb("#6E4F17")
GOLD_MID = hexrgb("#B88A2E")
GOLD_LIGHT = hexrgb("#F3DC8C")
TEAL_HUE = 178.0 / 360.0


def luminance(rgb: np.ndarray) -> np.ndarray:
    return rgb[..., 0] * 0.299 + rgb[..., 1] * 0.587 + rgb[..., 2] * 0.114


def saturation(rgb: np.ndarray) -> np.ndarray:
    hi = rgb.max(axis=-1)
    lo = rgb.min(axis=-1)
    return np.where(hi > 1e-4, (hi - lo) / np.maximum(hi, 1e-4), 0.0)


def smoothstep(a: float, b: float, x: np.ndarray) -> np.ndarray:
    t = np.clip((x - a) / (b - a), 0.0, 1.0)
    return t * t * (3 - 2 * t)


def rect_mask(shape: tuple[int, int], rects: list[tuple[int, int, int, int]]) -> np.ndarray:
    mask = np.zeros(shape, dtype=bool)
    for x0, y0, x1, y1 in rects:
        mask[y0:y1, x0:x1] = True
    return mask


def gold(l: np.ndarray) -> np.ndarray:
    """A gold ramp by lightness: shadowed bronze, warm gold, pale highlight."""
    l = l[..., None]
    low = GOLD_DARK + (GOLD_MID - GOLD_DARK) * np.clip(l / 0.6, 0, 1)
    return np.where(l < 0.6, low, GOLD_MID + (GOLD_LIGHT - GOLD_MID) * np.clip((l - 0.6) / 0.4, 0, 1))


def hair(rgb: np.ndarray, mask: np.ndarray) -> None:
    """Grey-violet hair to near black; the light bands keep a cool blue sheen."""
    l = luminance(rgb)
    base = HAIR_BLACK[None, None, :] * np.clip(l / 0.43, 0.25, 1.6)[..., None]
    sheen = smoothstep(0.42, 0.8, l)[..., None] * 0.6
    out = base + (HAIR_SHEEN - base) * sheen
    rgb[mask] = out[mask]


def cloth(rgb: np.ndarray, mask: np.ndarray) -> None:
    """Dark grey fabric to black, folds kept."""
    l = luminance(rgb)
    out = CLOTH_BLACK[None, None, :] * np.clip((l / 0.29) ** 1.15, 0.2, 2.6)[..., None]
    rgb[mask] = out[mask]


def gild(rgb: np.ndarray, mask: np.ndarray) -> None:
    out = gold(luminance(rgb))
    rgb[mask] = out[mask]


def teal_eyes(rgb: np.ndarray, mask: np.ndarray) -> None:
    """Blue irises turned teal: hue swapped, saturation and value kept."""
    hsv = np.array(Image.fromarray((rgb * 255).astype(np.uint8), "RGB").convert("HSV"), dtype=np.float32) / 255.0
    hsv[..., 0] = np.where(mask, TEAL_HUE, hsv[..., 0])
    hsv[..., 1] = np.where(mask, np.clip(hsv[..., 1] * 0.85, 0, 1), hsv[..., 1])
    hsv[..., 2] = np.where(mask, np.clip(hsv[..., 2] * 1.08, 0, 1), hsv[..., 2])
    out = np.array(Image.fromarray((hsv * 255).astype(np.uint8), "HSV").convert("RGB"), dtype=np.float32) / 255.0
    rgb[mask] = out[mask]


def recolour_face(img: np.ndarray) -> np.ndarray:
    """texture_00: hair (fringe, back, side locks), irises, tights and shoes."""
    rgb = img[..., :3].astype(np.float32) / 255.0
    alpha = img[..., 3] > 0
    shape = alpha.shape
    sat = saturation(rgb)
    lum = luminance(rgb)
    r, b = rgb[..., 0].copy(), rgb[..., 2].copy()

    # Hair is a cool grey-violet; skin inside the same boxes is warm (r well above b).
    hair_boxes = rect_mask(shape, [(730, 20, 1150, 400), (660, 400, 1210, 1040), (655, 1020, 830, 1330), (1050, 1020, 1215, 1330)])
    # The eye whites sit inside the back-hair box: they're far lighter than any hair.
    eye_whites = rect_mask(shape, [(1160, 890, 1330, 980)])
    hair_mask = hair_boxes & ~eye_whites & alpha & (b >= r - 12 / 255) & (sat < 0.35) & (lum < 0.8)
    hair(rgb, hair_mask)

    # Irises: the blue in the eye box.
    iris = rect_mask(shape, [(1510, 1150, 1720, 1280)]) & alpha & (b > r + 18 / 255)
    teal_eyes(rgb, iris)

    # Tights and shoes: plum-brown to neutral black. Their box touches the
    # hair's; the tights are warm (r >= b), the hair cool.
    legs = rect_mask(shape, [(0, 0, 720, 2048)]) & alpha & (lum < 0.5) & ~hair_mask & (r >= b - 4 / 255)
    rgb[legs] = (CLOTH_BLACK[None, None, :] * np.clip(lum / 0.17, 0.3, 2.8)[..., None])[legs]

    out = img.copy()
    out[..., :3] = np.clip(rgb * 255 + 0.5, 0, 255).astype(np.uint8)
    return out


def recolour_outfit(img: np.ndarray) -> np.ndarray:
    """texture_01: uniform to black with gold trim, striped scarf to black and gold, shirt front to a gilded jabot."""
    rgb = img[..., :3].astype(np.float32) / 255.0
    alpha = img[..., 3] > 0
    shape = alpha.shape
    sat = saturation(rgb)
    lum = luminance(rgb)

    scarf = rect_mask(shape, [(1560, 20, 2020, 430)]) & alpha
    shirt = rect_mask(shape, [(1370, 1690, 1670, 2040)]) & alpha
    curl = rect_mask(shape, [(1680, 1550, 2048, 2048)]) & alpha
    body = alpha & ~scarf & ~shirt & ~curl

    hair(rgb, curl)
    # Stripes: the blue goes black, the white and silver go gold.
    gild(rgb, scarf & (sat < 0.25) & (lum > 0.45))
    cloth(rgb, scarf & ~((sat < 0.25) & (lum > 0.45)))
    gild(rgb, shirt)
    # Uniform: light trim (cuffs, lapel edge, vest edge, name plate) to gold, the rest black.
    trim = body & (lum > 0.5) & (sat < 0.2)
    gild(rgb, trim)
    cloth(rgb, body & ~trim)

    out = img.copy()
    out[..., :3] = np.clip(rgb * 255 + 0.5, 0, 255).astype(np.uint8)
    return out


def main() -> None:
    if len(sys.argv) != 3:
        sys.exit("usage: live2d_recolor.py <Haru.2048 dir> <out dir>")
    src = Path(sys.argv[1])
    dst = Path(sys.argv[2])
    dst.mkdir(parents=True, exist_ok=True)
    for name, fn in (("texture_00.png", recolour_face), ("texture_01.png", recolour_outfit)):
        img = np.array(Image.open(src / name).convert("RGBA"))
        Image.fromarray(fn(img), "RGBA").save(dst / name, optimize=False)
        print(f"recoloured {name}")


if __name__ == "__main__":
    main()
