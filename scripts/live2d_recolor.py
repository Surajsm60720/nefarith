"""Recolour Live2D's standard Haru for each companion, keeping its shading.

Usage (run by `npm run live2d:fetch`; paths are arguments, nothing is read from cwd):
    tmp/kokoro/venv/bin/python -I scripts/live2d_recolor.py <haru.1024 dir> <palettes.json> <out root> [id ...]

Writes <out root>/<id>/textures/texture_0{0,1,2}.png for every companion in
the palette table (web/src/live2d/palettes.json), or only the ids given.

Only colours change; the mesh, silhouette and proportions stay Haru's (the
Sample Data Terms forbid changing the body's proportions significantly).
Regions are rectangles on Haru's 1024 texture atlases (haru_ja.zip, checksum
pinned in scripts/live2d-fetch.mjs), refined by colour so skin inside a
rectangle is left alone. Each region's colour is a ramp [shadow, mid,
highlight] laid over the source pixel's lightness, normalised to the range
that region's fabric spans in Haru's art, so folds and shading carry over.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image

Rect = tuple[int, int, int, int]
Ramp = tuple[np.ndarray, np.ndarray, np.ndarray]

# The lightness each kind of source fabric spans in Haru's textures: (shadow, highlight).
WHITE_FABRIC = (0.55, 1.0)
NAVY_FABRIC = (0.08, 0.42)
TIGHTS = (0.1, 0.45)
HAIR = (0.12, 0.75)


def hexrgb(value: str) -> np.ndarray:
    value = value.lstrip("#")
    return np.array([int(value[i : i + 2], 16) for i in (0, 2, 4)], dtype=np.float32) / 255.0


def ramp_of(stops: list[str]) -> Ramp:
    dark, mid, light = (hexrgb(s) for s in stops)
    return dark, mid, light


def luminance(rgb: np.ndarray) -> np.ndarray:
    return rgb[..., 0] * 0.299 + rgb[..., 1] * 0.587 + rgb[..., 2] * 0.114


def saturation(rgb: np.ndarray) -> np.ndarray:
    hi = rgb.max(axis=-1)
    lo = rgb.min(axis=-1)
    return np.where(hi > 1e-4, (hi - lo) / np.maximum(hi, 1e-4), 0.0)


def boxes(shape: tuple[int, int], rects: list[Rect]) -> np.ndarray:
    mask = np.zeros(shape, dtype=bool)
    for x0, y0, x1, y1 in rects:
        mask[y0:y1, x0:x1] = True
    return mask


def ramp(rgb: np.ndarray, stops: Ramp, span: tuple[float, float]) -> np.ndarray:
    """The ramp colour for each pixel's lightness within `span` (shadow → mid at 0.5 → highlight)."""
    lo, hi = span
    t = np.clip((luminance(rgb) - lo) / (hi - lo), 0, 1)[..., None]
    dark, mid, light = stops
    low = dark + (mid - dark) * np.clip(t / 0.5, 0, 1)
    high = mid + (light - mid) * np.clip((t - 0.5) / 0.5, 0, 1)
    return np.where(t < 0.5, low, high)


def paint(rgb: np.ndarray, mask: np.ndarray, out: np.ndarray) -> None:
    rgb[mask] = out[mask]


def iris(rgb: np.ndarray, mask: np.ndarray, target: str) -> None:
    """Haru's blue irises take the target's hue and saturation; their value (shading) stays."""
    hue_sat = np.array(Image.fromarray(np.full((1, 1, 3), (hexrgb(target) * 255).astype(np.uint8)), "RGB").convert("HSV"))[0, 0]
    hsv = np.array(Image.fromarray((rgb * 255).astype(np.uint8), "RGB").convert("HSV")).astype(np.float32)
    hsv[..., 0] = np.where(mask, hue_sat[0], hsv[..., 0])
    hsv[..., 1] = np.where(mask, np.clip(hsv[..., 1] * 0.5 + hue_sat[1] * 0.5, 0, 255), hsv[..., 1])
    hsv[..., 2] = np.where(mask, np.clip(hsv[..., 2] * 1.08, 0, 255), hsv[..., 2])
    out = np.array(Image.fromarray(hsv.astype(np.uint8), "HSV").convert("RGB"), dtype=np.float32) / 255.0
    rgb[mask] = out[mask]


def face(rgb: np.ndarray, alpha: np.ndarray, palette: dict) -> None:
    """texture_00: face, eyes, hands. Only the irises change."""
    r, b = rgb[..., 0].copy(), rgb[..., 2].copy()
    iris(rgb, boxes(alpha.shape, [(500, 185, 670, 285)]) & alpha & (b > r + 18 / 255), palette["eyes"])


def hair(rgb: np.ndarray, alpha: np.ndarray, palette: dict) -> None:
    """texture_01: all hair. The red twin-tail ties are saturated and stay."""
    paint(rgb, alpha & (saturation(rgb) < 0.45), ramp(rgb, ramp_of(palette["hair"]), HAIR))


def outfit(rgb: np.ndarray, alpha: np.ndarray, palette: dict) -> None:
    """texture_02: dress, sleeves, tights, ribbon. Skin (warm) is left alone."""
    shape = alpha.shape
    r, b = rgb[..., 0].copy(), rgb[..., 2].copy()
    lum = luminance(rgb)
    sat = saturation(rgb)
    skin = (r > b + 12 / 255) & (lum > 0.55)
    navy = (b > r + 18 / 255) & (lum < 0.45)
    light = (lum >= 0.5) & (sat < 0.2) & ~skin
    src = rgb.copy()
    stop = {key: ramp_of(palette[key]) for key in ("skirt", "bodice", "bands", "collar", "sleeves", "cuffs", "ribbon", "tights")}

    skirt = boxes(shape, [(0, 0, 535, 485)]) & alpha
    waist = boxes(shape, [(10, 475, 110, 530), (115, 530, 210, 582)]) & alpha
    bodice = boxes(shape, [(0, 540, 295, 1024)]) & alpha & ~waist
    collar = boxes(shape, [(15, 592, 285, 646)]) & alpha & light
    sleeves = boxes(shape, [(495, 0, 1024, 265), (700, 550, 1024, 845)]) & alpha
    tights = boxes(shape, [(325, 565, 690, 1015)]) & alpha & ~skin
    ribbon = boxes(shape, [(650, 875, 750, 1012)]) & alpha & ~skin

    # Dress: the white body takes the skirt/bodice colour; the navy waist and hem bands the band colour.
    paint(rgb, skirt & navy, ramp(src, stop["bands"], NAVY_FABRIC))
    paint(rgb, skirt & ~navy & ~skin, ramp(src, stop["skirt"], WHITE_FABRIC))
    paint(rgb, waist & ~skin, ramp(src, stop["bands"], NAVY_FABRIC))
    paint(rgb, collar, ramp(src, stop["collar"], WHITE_FABRIC))
    paint(rgb, bodice & light & ~collar, ramp(src, stop["bodice"], WHITE_FABRIC))
    # The navy at the bodice's shoulders belongs with the sleeves.
    paint(rgb, bodice & navy, ramp(src, stop["sleeves"], NAVY_FABRIC))
    paint(rgb, sleeves & navy, ramp(src, stop["sleeves"], NAVY_FABRIC))
    paint(rgb, sleeves & light, ramp(src, stop["cuffs"], WHITE_FABRIC))
    paint(rgb, tights, ramp(src, stop["tights"], TIGHTS))
    paint(rgb, ribbon, ramp(src, stop["ribbon"], WHITE_FABRIC))
    # Navy left outside the boxes (antialiased edges) follows the sleeves.
    leftover = alpha & (b > r + 18 / 255) & (lum < 0.45) & ~skirt & ~waist & ~bodice & ~sleeves
    paint(rgb, leftover, ramp(src, stop["sleeves"], NAVY_FABRIC))


def recolour(src: Path, dst: Path, palette: dict) -> None:
    dst.mkdir(parents=True, exist_ok=True)
    for name, fn in (("texture_00.png", face), ("texture_01.png", hair), ("texture_02.png", outfit)):
        img = np.array(Image.open(src / name).convert("RGBA"))
        rgb = img[..., :3].astype(np.float32) / 255.0
        fn(rgb, img[..., 3] > 0, palette)
        img[..., :3] = np.clip(rgb * 255 + 0.5, 0, 255).astype(np.uint8)
        Image.fromarray(img, "RGBA").save(dst / name)


def main() -> None:
    if len(sys.argv) < 4:
        sys.exit("usage: live2d_recolor.py <haru.1024 dir> <palettes.json> <out root> [id ...]")
    src, table_path, out = Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3])
    table = {k: v for k, v in json.loads(table_path.read_text()).items() if not k.startswith("$")}
    ids = sys.argv[4:] or list(table)
    for agent in ids:
        recolour(src, out / agent / "textures", table[agent])
        print(f"recoloured {agent}")


if __name__ == "__main__":
    main()
