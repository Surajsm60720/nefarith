"""Mesh-aware recolouring of a Live2D model's textures for one companion.

Usage (run by `npm run live2d:rigs`; paths are arguments, nothing is read from cwd):
    tmp/kokoro/venv/bin/python -I tools/live2d/live2d_mesh_recolor.py <layout> <palette> <edge> <mesh.json> <out dir> <texture.png> [...]

<mesh.json> comes from tools/live2d/mesh-dump.mjs: every drawable's parts, texture
index, UVs and triangles, read from the moc3 by the Cubism Core. Each drawable's
triangles are rasterised on its atlas (plus a few pixels of fringe for the
anti-aliased edge and bilinear sampling), so a piece of hair is recoloured as hair
all the way to its strand tips and highlights, an eyeliner as eyeliner, whatever
colour its pixels happen to be. The role of a drawable comes from its parts
(LAYOUTS, by part id) and, for eyes, from the drawable's own colour statistics.

Within a role, colour changes are soft and luminance-preserving: each region keeps
its own shading by mapping the drawable's lightness range onto a [shadow, mid,
highlight] ramp, irises keep their value and take a new hue, and skin is detected
per pixel (softly) and left alone. Alpha is never changed, except where a layout
asks for an ear tip to be faded out or a fang cut back to an ordinary tooth line. No mesh, rig, or layout edits; the original
files are only read.
"""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage

Image.MAX_IMAGE_PIXELS = 300_000_000

# ---------- model layouts: part id → role ----------
# Roles: hair, eye, face (kept), body, wings, ribbon (all accent), backskirt, legs, mouth (kept).
LAYOUTS: dict[str, dict[str, str]] = {
    # Strawberry Angel (dreamboxworkshop).
    "angel": {
        "Part3": "hair", "Part28": "hair", "Part29": "hair",
        "Part4": "body",
        "Part10": "eye", "Part11": "eye",
        "Part13": "face", "Part31": "face", "Part5": "face", "Part6": "mouth", "Part7": "mouth", "Part8": "mouth", "Part9": "mouth",
        "Part14": "ribbon", "Part16": "ribbon", "Part26": "ribbon", "ArtMesh179_Skinning": "ribbon", "ArtMesh180_Skinning": "ribbon",
        "Part32": "ribbon", "Part33": "ribbon", "Part30": "ribbon",
        "Part15": "body", "Part18": "body", "Part17": "body", "Part24": "body", "Part25": "body", "Part23": "body",
        "Part22": "backskirt",
        "Part19": "legs", "Part20": "legs",
        "Part27": "wings",
    },
    # IceGirl (TianyeLulu). Crown and wings are hidden on stage by her own switches.
    "ice": {
        **{p: "hair" for p in ("Part7", "Part8", "Part9", "Part32", "Part33", "ArtMesh99_Skinning", "Part36", "Part92", "Part56", "ArtMesh327_Skinning", "ArtMesh327_Skinning2")},
        **{p: "eye" for p in ("Part14", "Part83", "Part84", "Part6")},
        **{p: "face" for p in ("Part15", "Part13", "Part17", "Part18", "Part81", "Part82", "Part88", "Part90", "Part91", "Part85", "Part86", "Part89", "Part87", "Part97", "Part61", "Part62")},
        **{p: "mouth" for p in ("Part12", "Part57", "Part58", "Part59", "Part60")},
        **{p: "ribbon" for p in ("Part3", "Part10", "Part19", "Part20", "Part25", "Part30", "Part73", "Part21", "Part24", "Part16", "Part79", "Part80")},
        **{p: "body" for p in ("Part22", "Part23", "Part26", "Part27", "Part28", "Part75", "Part76", "Part77", "Part78", "Part100", "Part98", "Part102", "Part99")},
        **{p: "legs" for p in ("Part29", "Part31", "Part74")},
        "Part34": "wings",
        **{p: "face" for p in ("Part35", "Part71", "Part72", "Part95", "Part96", "Part101", "Part103", "Part104", "Part105", "Part106", "Part107", "Part108")},
    },
    # TUBASA_014 (BTRP / BTraphen), for Sunny. Most pieces sit outside any part; see DRAWABLE_ROLES.
    "tubasa": {
        "Part12": "hair", "Part3": "hair",
        "Part4": "eye", "Part": "eye", "Part10": "eye", "Part11": "eye", "Part5": "eye", "Part6": "eye",
        "Part9": "face", "Part7": "face", "Mouth": "mouth", "Part8": "face", "ear": "face", "Part2": "body",
    },
    # CincauCincai, for Ellie (dress on, beret off).
    "cincau": {
        "Part2": "hair", "Part31": "hair", "Twintails": "hair",
        "Part3": "ribbon", "Part4": "ribbon", "Beret": "ribbon",
        "Mata": "eye", "Part5": "eye", "Part8": "eye", "Part6": "eye", "Part9": "eye", "Part7": "eye", "Part10": "eye",
        "Wajah": "face", "Hidung": "face", "Part16": "face", "Leher": "face", "Part15": "face", "Part12": "face",
        "Part11": "mouth", "Part13": "mouth", "Part14": "mouth",
        "Kerah": "body", "Dress": "body", "Dress2": "body", "Part24": "body", "Part27": "body", "Rok": "body",
        "Part28": "legs",
    },
    # Alexia, for Yuri. Sunglasses, the action pose, the pyjama set, animal ears and tail stay hidden.
    "alexia": {
        "Part37": "hair", "Part28": "hair", "ArtMesh45_Skinning": "hair",
        "Part66": "eye", "Part67": "eye", "Part68": "eye",
        "Part38": "face", "Part41": "face", "Part3": "face", "Part2": "face", "Part5": "face", "Part8": "face", "Part4": "face",
        "Part39": "mouth", "Part40": "mouth",
        "Part47": "ribbon", "Part48": "ribbon", "Part49": "ribbon", "Part44": "ribbon", "ArtMesh135_Skinning": "hair", "ArtMesh136_Skinning": "hair",
        "Part42": "body", "Part43": "body", "Part45": "body", "Part46": "body", "Part50": "body", "Part51": "body",
        "Part52": "body", "Part53": "body", "Part54": "body", "Part55": "body", "Part56": "body", "Part57": "body", "Part58": "body",
    },
}

# ---------- companion palettes ----------
# Ramps are [shadow, mid, highlight]; iris is a target colour (hue and saturation taken, value kept).
PALETTES: dict[str, dict] = {
    "nef": {
        "hair": ["#07080A", "#14151A", "#3C4352"],
        "hairGamma": 1.5,
        "iris": "#3E9C98",
        "liner": ["#06060A", "#16141A", "#3A3440"],
        "brow": ["#0C0C10", "#1E1E26", "#3E4050"],
        "fabric": ["#0A0A0D", "#17171C", "#3A3A46"],
        "accent": ["#6E4F17", "#B88A2E", "#F3DC8C"],
        "backskirt": ["#0A0A0D", "#141418", "#2E2E38"],
        "legs": ["#08080A", "#141418", "#34343E"],
        "wings": ["#0C0C10", "#24242C", "#6A6A7C"],
    },
    "capella": {
        "hair": ["#3A0812", "#8E2236", "#E0707E"],
        "iris": "#45A048",
        "liner": ["#1E0A0C", "#3A1A1C", "#5E3436"],
        "brow": ["#3A0C14", "#6A1E2A", "#9A4050"],
        "fabric": ["#B0A28C", "#EDE2CC", "#FFFBF2"],
        "accent": ["#3E0F1A", "#7A2236", "#B8506A"],
        "backskirt": ["#4A121E", "#7A2236", "#A84A5C"],
        "legs": ["#2A0C14", "#4A1A24", "#7A3442"],
        "wings": ["#C8B8A4", "#F2E8D8", "#FFFDF8"],
        "dark": ["#2A0810", "#5A1626", "#8E3446"],
    },
    "amethyst": {
        "hair": ["#3A2C5C", "#7E6AB0", "#C8B8EC"],
        "iris": "#8B6FD1",
        "liner": ["#1A1226", "#2E2240", "#4C3E66"],
        "brow": ["#3A2C5C", "#5E4C8A", "#8E7CBA"],
        "fabric": ["#B8B0C8", "#F0ECF8", "#FFFFFF"],
        "accent": ["#4A3A8A", "#8A76C8", "#C8B8F0"],
        "backskirt": ["#4A3A8A", "#8A76C8", "#C8B8F0"],
        "legs": ["#2A1F55", "#4A3A8A", "#8A76C8"],
        "wings": ["#B8B0C8", "#F0ECF8", "#FFFFFF"],
    },
    "sonora": {
        "hair": ["#8A4E14", "#E8A048", "#FFE2A0"],
        "iris": "#E0A030",
        "liner": ["#2A1608", "#4A2A12", "#6E4420"],
        "brow": ["#7A4416", "#A8682A", "#D49A50"],
        "fabric": ["#C4B08E", "#F4EAD6", "#FFFCF4"],
        "accent": ["#8A3A08", "#E07A1E", "#FAB860"],
        "dark": ["#24160C", "#4A2E1A", "#7A5232"],
        "backskirt": ["#4A2E1A", "#7A5232", "#A87A50"],
        "legs": ["#24160C", "#4A2E1A", "#7A5232"],
        "wings": ["#C4B08E", "#F4EAD6", "#FFFCF4"],
    },
    "yuri": {
        "hair": ["#1E0F24", "#5A3A5E", "#94729F"],
        "hairGamma": 1.4,
        "iris": "#8A73B0",
        "liner": ["#160C1A", "#2E1E34", "#4E3A56"],
        "brow": ["#2A1A2E", "#4A2E52", "#76587E"],
        "fabric": ["#7E7A8C", "#C8C4D4", "#F4F2FA"],
        "dark": ["#1E1024", "#4A2C55", "#86689A"],
        "silver": ["#7E7A8C", "#C8C4D4", "#F4F2FA"],
        "accent": ["#62626E", "#B4B4C2", "#F2F2F8"],
        "backskirt": ["#22132A", "#4A2C55", "#7E5E8C"],
        "legs": ["#0E0C10", "#1A171C", "#3A3440"],
        "wings": ["#7E7A8C", "#C8C4D4", "#F4F2FA"],
    },
}

# Drawables (by id) that take a palette's "silver" ramp instead of "fabric" (trim pieces).
SILVER_PIECES: dict[str, set[str]] = {}

# Single drawables whose role their parts don't tell (a hair piece filed under the head).
DRAWABLE_ROLES: dict[str, dict[str, str]] = {
    "ice": {
        **{d: "hair" for d in ("ArtMesh", "ArtMesh317", "ArtMesh99", "ArtMesh237", "ArtMesh326", "ArtMesh79", "ArtMesh381", "ArtMesh236")},
        **{d: "face" for d in ("ArtMesh308", "ArtMesh85", "ArtMesh84", "ArtMesh67", "ArtMesh342")},
    },
    "alexia": {"ArtMesh129": "hair", "ArtMesh200": "hair", "ArtMesh201": "hair"},
    "cincau": {"ArtMesh6": "ribbon"},
    "tubasa": {
        # Loose hair strands, the blue streak and inner layer: all hair.
        **{d: "hair" for d in ("ArtMesh50", "ArtMesh51", "ArtMesh15", "ArtMesh17", "ArtMesh8", "ArtMesh70")},
        # The bunny-ribbon headpiece and headband, ear cuffs and drop earrings: accents.
        **{d: "ribbon" for d in ("ArtMesh0", "ArtMesh1", "ArtMesh3", "ArtMesh5", "ArtMesh6", "ArtMesh", "ArtMesh47", "ArtMesh48", "ArtMesh49", "Sizuku", "ArtMesh90", "ArtMesh43")},
        # The skin-coloured shadow under the fringe, blush glows, small face marks.
        **{d: "face" for d in ("ArtMesh18", "ArtMesh40", "ArtMesh41", "ArtMesh9", "ArtMesh19", "ArtMesh99", "ArtMesh103", "ArtMesh94", "ArtMesh102", "ArtMesh91", "ArtMesh44", "ArtMesh42", "ArtMesh89")},
        **{d: "face" for d in ("Flush1", "Flush2", "Flush3", "Flush4", "Flush5", "Flush6", "Flush7")},
        # Irises (filed outside the eye parts).
        "ArtMesh80": "eye",
    },
}

# Per-model colour handling: which hue counts as the source model's accent (pink by
# default), whether hair keeps accent pixels apart (hair ties), a lightness below
# which body pixels are "dark fabric", and ear pieces trimmed to a rounded ear.
OPTIONS: dict[str, dict] = {
    # Ellie on Cincau: the teal dress and white blouse go ivory; navy straps, cuffs and the skirt wine;
    # gold trim and buttons wine as well.
    "cincau": {"accentHue": (48, 22, 32), "accentSat": (0.3, 0.45), "darkBelow": 0.32, "hairSpan": (0.2, 0.85)},
    # Yuri on Alexia: the black top and jacket take the plum ramp through "dark"; greys go silver.
    "alexia": {
        "darkBelow": 0.42,
        "hairSpan": (0.45, 0.95),
        # Vampire fangs → ordinary teeth: her upper-teeth drawable has a pointed canine at each
        # corner. Each one is cut back to the tooth line running from the outer edge to the
        # incisors' edge (trim_fangs), so her teeth read as normal at every mouth shape.
        "fangTrim": {"ArtMesh116": [(0.1696, 0.5315, 0.2640, 0.6496), (0.7526, 0.6496, 0.8469, 0.5236)]},
    },
    "tubasa": {
        "accentHue": (215, 32, 46),
        "accentSat": (0.28, 0.4),
        # Only the bright blue is trim; navy is dark fabric.
        "accentLight": (0.3, 0.4),
        "hairAccent": False,
        "darkBelow": 0.34,
        # Elf ears → human ears: in each ear drawable's UV box (fractions), keep an ellipse
        # (centre x, y, radius x, y) and feather the pointed tip away to transparent.
        "earTrim": {"ArtMesh46": (0.80, 0.52, 0.27, 0.62, 0.05), "ArtMesh92": (0.80, 0.52, 0.27, 0.62, 0.05)},
    },
}

# Parts holding the eyebrows (they take the palette's brow ramp).
BROW_PARTS: dict[str, set[str]] = {"ice": {"Part6"}}
# Eyebrow drawables by id prefix, for models whose brows share a part with the eyes.
BROW_PREFIXES: dict[str, tuple[str, ...]] = {"cincau": ("Alis",)}

# Light, warm drawables are taken as skin and kept whole; list any that are fabric despite a
# warm cream colour, by model.
FABRIC_PIECES: dict[str, set[str]] = {}


def hexrgb(value: str) -> np.ndarray:
    value = value.lstrip("#")
    return np.array([int(value[i : i + 2], 16) for i in (0, 2, 4)], dtype=np.float32) / 255.0


def luminance(rgb: np.ndarray) -> np.ndarray:
    return rgb[..., 0] * 0.299 + rgb[..., 1] * 0.587 + rgb[..., 2] * 0.114


def hsv(rgb: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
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


def from_hsv(h: np.ndarray, s: np.ndarray, v: np.ndarray) -> np.ndarray:
    hh = (h % 360) / 60.0
    c = v * s
    x = c * (1 - np.abs(hh % 2 - 1))
    m = v - c
    i = np.floor(hh).astype(int) % 6
    zero = np.zeros_like(c)
    table = [(c, x, zero), (x, c, zero), (zero, c, x), (zero, x, c), (x, zero, c), (c, zero, x)]
    out = np.zeros(h.shape + (3,), dtype=np.float32)
    for k, (a, b, cc) in enumerate(table):
        sel = i == k
        out[..., 0] = np.where(sel, a + m, out[..., 0])
        out[..., 1] = np.where(sel, b + m, out[..., 1])
        out[..., 2] = np.where(sel, cc + m, out[..., 2])
    return out


def smooth(a: float, b: float, x: np.ndarray) -> np.ndarray:
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def hue_near(h: np.ndarray, centre: float, inner: float, outer: float) -> np.ndarray:
    d = np.abs((h - centre + 180) % 360 - 180)
    return 1 - smooth(inner, outer, d)


def ramp(lum: np.ndarray, stops: list[str], span: tuple[float, float], gamma: float = 1.0) -> np.ndarray:
    lo, hi = span
    t = np.clip((lum - lo) / max(hi - lo, 1e-3), 0, 1)[..., None] ** gamma
    dark, mid, light = (hexrgb(c) for c in stops)
    low = dark + (mid - dark) * np.clip(t / 0.5, 0, 1)
    high = mid + (light - mid) * np.clip((t - 0.5) / 0.5, 0, 1)
    return np.where(t < 0.5, low, high)


def span_of(lum: np.ndarray, weight: np.ndarray, default: tuple[float, float]) -> tuple[float, float]:
    sel = lum[weight > 0.5]
    if sel.size < 40:
        return default
    lo, hi = np.percentile(sel, 3), np.percentile(sel, 97)
    if hi - lo < 0.18:
        centre = (hi + lo) / 2
        lo, hi = centre - 0.09, centre + 0.09
    return float(lo), float(hi)


def skin_weight(h: np.ndarray, s: np.ndarray, lum: np.ndarray) -> np.ndarray:
    """Warm, lightly saturated, light: skin (and the face's soft shading)."""
    return hue_near(h, 20, 14, 26) * smooth(0.1, 0.16, s) * (1 - smooth(0.42, 0.55, s)) * smooth(0.5, 0.62, lum)


def is_skin_drawable(rgb: np.ndarray, alpha: np.ndarray) -> bool:
    """A whole drawable of light, warm, lightly saturated colour: a skin piece (face, arms, chest)."""
    sel = alpha > 0.5
    if sel.sum() < 8:
        return False
    px = rgb[sel]
    h, s, _ = hsv(px)
    hue, sat, lum = float(np.median(h)), float(np.median(s)), float(np.median(luminance(px)))
    return 3 <= hue <= 45 and 0.035 <= sat <= 0.3 and lum > 0.72


def accent_weight(h: np.ndarray, s: np.ndarray, opts: dict | None = None, lum: np.ndarray | None = None) -> np.ndarray:
    """The source model's accent colour (pink and red by default: ribbons, bows, trims, the heart)."""
    centre, inner, outer = (opts or {}).get("accentHue", (350, 18, 26))
    lo, hi = (opts or {}).get("accentSat", (0.14, 0.24))
    w = hue_near(h, centre, inner, outer) * smooth(lo, hi, s)
    if lum is not None and "accentLight" in (opts or {}):
        a, b = opts["accentLight"]
        w = w * smooth(a, b, lum)
    return w


def classify_eye(rgb: np.ndarray, alpha: np.ndarray) -> str:
    sel = alpha > 0.5
    if sel.sum() < 4:
        return "keep"
    px = rgb[sel]
    h, s, _ = hsv(px)
    lum = luminance(px)
    l, sat = float(np.median(lum)), float(np.median(s))
    hue = float(np.median(h))
    warm = 5 <= hue <= 40 or hue >= 355
    if l > 0.85 and sat < 0.1:
        return "keep"  # eye whites, highlights
    if sat >= 0.18 and 0.12 <= l <= 0.78 and not (warm and sat < 0.45):
        return "iris"
    if l < 0.55:
        return "liner"
    return "keep"  # lid shading, skin-coloured pieces


def recolour_drawable(rgb: np.ndarray, alpha: np.ndarray, role: str, kind: str, pal: dict, opts: dict | None = None) -> np.ndarray:
    opts = opts or {}
    h, s, v = hsv(rgb)
    lum = luminance(rgb)
    opaque = (alpha > 0.5).astype(np.float32)
    if role in ("face", "mouth") or kind == "keep":
        return rgb
    if role == "eye":
        if kind == "iris":
            th, ts, _ = hsv(hexrgb(pal["iris"])[None, :])
            return from_hsv(np.full_like(h, th[0]), np.clip(s * 0.4 + ts[0] * 0.6, 0, 1), np.clip(v * 1.04, 0, 1))
        if kind == "brow":
            return ramp(lum, pal["brow"], span_of(lum, opaque, (0.1, 0.7)))
        return ramp(lum, pal["liner"], span_of(lum, opaque, (0.05, 0.6)))
    skin = skin_weight(h, s, lum)
    accent = accent_weight(h, s, opts, lum) * (1 - skin)
    # Hair across all its pieces shares one lightness span when the model sets one, so a darker
    # piece (shadow under a hat) stays only as much darker as it was.
    hair_span = opts.get("hairSpan") or span_of(lum, opaque, (0.3, 0.95))
    if role == "hair" and not opts.get("hairAccent", True):
        return ramp(lum, pal["hair"], hair_span, pal.get("hairGamma", 1.0))
    if role == "hair":
        base = ramp(lum, pal["hair"], hair_span, pal.get("hairGamma", 1.0))
        tie = ramp(lum, pal["accent"], span_of(lum, accent, (0.3, 0.9)))
        w = accent[..., None]
        return base * (1 - w) + tie * w
    if role == "ribbon":
        return ramp(lum, pal["accent"], span_of(lum, opaque * (1 - skin), (0.3, 0.95))) * (1 - skin[..., None]) + rgb * skin[..., None]
    region = {"wings": "wings", "backskirt": "backskirt", "legs": "legs"}.get(role, "fabric")
    if kind == "silver":
        region = "silver"
    dark = np.zeros_like(lum)
    if "darkBelow" in opts and "dark" in pal and region == "fabric":
        cut = opts["darkBelow"]
        dark = (1 - smooth(cut - 0.06, cut + 0.04, lum)) * (1 - skin) * (1 - accent)
    fabric_w = opaque * (1 - skin) * (1 - accent) * (1 - dark)
    fabric = ramp(lum, pal[region], span_of(lum, fabric_w, (0.45, 1.0)))
    acc = ramp(lum, pal["accent"], span_of(lum, accent, (0.3, 0.9)))
    drk = ramp(lum, pal["dark"], span_of(lum, dark * opaque, (0.05, 0.35))) if dark.any() else fabric
    ws, wa, wd = skin[..., None], accent[..., None], dark[..., None]
    return rgb * ws + acc * wa + drk * wd + fabric * np.clip(1 - ws - wa - wd, 0, 1)


def rasterise(d: dict, width: int, height: int) -> tuple[tuple[int, int, int, int], np.ndarray] | None:
    uv = d["uvs"]
    pts = [(uv[2 * k] * width, (1 - uv[2 * k + 1]) * height) for k in range(len(uv) // 2)]
    if not pts or not d["indices"]:
        return None
    xs = [p[0] for p in pts]
    ys = [p[1] for p in pts]
    pad = 4
    x0, y0 = max(int(min(xs)) - pad, 0), max(int(min(ys)) - pad, 0)
    x1, y1 = min(int(max(xs)) + pad + 1, width), min(int(max(ys)) + pad + 1, height)
    if x1 <= x0 or y1 <= y0:
        return None
    m = Image.new("L", (x1 - x0, y1 - y0), 0)
    dr = ImageDraw.Draw(m)
    tri = d["indices"]
    for t in range(0, len(tri) - 2, 3):
        dr.polygon([(pts[k][0] - x0, pts[k][1] - y0) for k in tri[t : t + 3]], fill=255)
    return (x0, y0, x1, y1), np.array(m) > 0


# fangTrim: {drawable id: [(u0, v0, u1, v1), ...]}. Each segment is a straight tooth line in
# fractions of the drawable's UV box (u right, v down). Between u0 and u1, whatever lies below the
# line is cut away: a band of the drawable's own outline colour (FANG_LINE of the box height) is
# drawn along the line and everything under it turns transparent. Applied to the source texture
# before it is scaled, so the cut is anti-aliased at full resolution.
FANG_LINE = 0.1


def trim_fangs(im: Image.Image, d: dict, segments: list[tuple[float, float, float, float]]) -> bool:
    """Cut a drawable's fangs back to the tooth line, in place (see fangTrim above)."""
    width, height = im.size
    r = rasterise(d, width, height)
    if r is None:
        return False
    (x0, y0, x1, y1), m = r
    m = ndimage.binary_dilation(m, iterations=2)
    uv = d["uvs"]
    us, vs = [uv[2 * k] * width for k in range(len(uv) // 2)], [(1 - uv[2 * k + 1]) * height for k in range(len(uv) // 2)]
    bx, by, bw, bh = min(us), min(vs), max(max(us) - min(us), 1e-3), max(max(vs) - min(vs), 1e-3)
    sub = np.array(im.crop((x0, y0, x1, y1))).astype(np.float32) / 255.0
    rgb, alpha = sub[..., :3], sub[..., 3]
    dark = m & (alpha > 0.8) & (luminance(rgb) < 0.45)
    if dark.sum() < 4:
        return False
    ink = np.median(rgb[dark], axis=0)
    ys, xs = np.mgrid[y0:y1, x0:x1].astype(np.float32) + 0.5
    thick = FANG_LINE * bh
    for u0, v0, u1, v1 in segments:
        (ax, ay), (cx, cy) = sorted([(bx + u0 * bw, by + v0 * bh), (bx + u1 * bw, by + v1 * bh)])
        within = m & (xs >= ax) & (xs <= cx)
        below = ys - (ay + (cy - ay) * np.clip((xs - ax) / max(cx - ax, 1e-3), 0, 1))
        inked = smooth(-0.5, 0.5, below) * within
        rgb = rgb * (1 - inked[..., None]) + ink * inked[..., None]
        alpha = np.where(within, alpha * (1 - smooth(thick - 0.5, thick + 0.5, below)), alpha)
    sub = np.concatenate([rgb, alpha[..., None]], axis=-1)
    im.paste(Image.fromarray(np.clip(sub * 255 + 0.5, 0, 255).astype(np.uint8), "RGBA"), (x0, y0))
    return True


def main() -> None:
    if len(sys.argv) < 7:
        sys.exit("usage: live2d_mesh_recolor.py <layout> <palette> <edge> <mesh.json> <out dir> <texture.png> [...]")
    layout_id, palette_id, edge = sys.argv[1], sys.argv[2], int(sys.argv[3])
    mesh = json.loads(Path(sys.argv[4]).read_text())
    out = Path(sys.argv[5])
    textures = sys.argv[6:]
    layout, pal = LAYOUTS[layout_id], PALETTES[palette_id]
    silver = SILVER_PIECES.get(layout_id, set())
    fabric_ids = FABRIC_PIECES.get(layout_id, set())
    brow_parts = BROW_PARTS.get(layout_id, set())
    opts = OPTIONS.get(layout_id, {})
    out.mkdir(parents=True, exist_ok=True)
    counts: dict[str, int] = {}
    for ti, path in enumerate(textures):
        im = Image.open(path).convert("RGBA")
        for d in mesh["drawables"]:
            segments = opts.get("fangTrim", {}).get(d["id"])
            if segments and d["texture"] == ti and trim_fangs(im, d, segments):
                counts["fang-trim"] = counts.get("fang-trim", 0) + 1
        if max(im.size) > edge:
            scale = edge / max(im.size)
            im = im.resize((round(im.width * scale), round(im.height * scale)), Image.LANCZOS)
        size = im.width
        img = np.array(im)
        rgb = img[..., :3].astype(np.float32) / 255.0
        alpha = img[..., 3].astype(np.float32) / 255.0
        result = rgb.copy()
        owner = np.full(alpha.shape, -1, dtype=np.int32)
        pieces = []
        # Exact triangles first (draw order low to high), then a fringe for edge pixels nobody owns.
        for idx, d in enumerate(mesh["drawables"]):
            if d["texture"] != ti:
                continue
            role = DRAWABLE_ROLES.get(layout_id, {}).get(d["id"]) or next((layout[p] for p in d["parts"] if p in layout), "body")
            r = rasterise(d, im.width, im.height)
            if r is None:
                continue
            (x0, y0, x1, y1), m = r
            view = owner[y0:y1, x0:x1]
            view[m & (view < 0)] = idx
            pieces.append((idx, d, role, (x0, y0, x1, y1), m))
        for idx, d, role, (x0, y0, x1, y1), m in pieces:
            ring = ndimage.binary_dilation(m, iterations=max(2, size // 1024)) & ~m
            view = owner[y0:y1, x0:x1]
            view[ring & (view < 0)] = idx
        for idx, d, role, (x0, y0, x1, y1), _m in pieces:
            sel = owner[y0:y1, x0:x1] == idx
            if not sel.any():
                continue
            sub_rgb = rgb[y0:y1, x0:x1]
            sub_a = alpha[y0:y1, x0:x1] * sel
            kind = "fabric"
            if role == "eye":
                is_brow = any(p in brow_parts for p in d["parts"]) or d["id"].startswith(BROW_PREFIXES.get(layout_id, ("\0",)))
                kind = "brow" if is_brow else classify_eye(sub_rgb, sub_a)
                if kind == "brow" and classify_eye(sub_rgb, sub_a) == "keep" and layout_id not in ("ice", "cincau"):
                    kind = "keep"
            if d["id"] in silver:
                kind = "silver"
            elif role in ("body", "legs") and d["id"] not in fabric_ids and is_skin_drawable(sub_rgb, sub_a):
                kind = "keep"
            counts[f"{role}:{kind}"] = counts.get(f"{role}:{kind}", 0) + 1
            new = recolour_drawable(sub_rgb, sub_a, role, kind, pal, opts)
            probe = os.environ.get("MESH_PROBE")  # dev: "role:<r>" or "id:<a,b>" paints those drawables green
            if probe and ((probe.startswith("role:") and role != probe[5:]) or (probe.startswith("id:") and d["id"] in probe[3:].split(","))):
                new = np.zeros_like(new) + np.array([0, 1, 0], dtype=np.float32)
            region = result[y0:y1, x0:x1]
            region[sel] = new[sel]
        img[..., :3] = np.clip(result * 255 + 0.5, 0, 255).astype(np.uint8)
        for idx, d, role, (x0, y0, x1, y1), m in pieces:
            trim = opts.get("earTrim", {}).get(d["id"])
            if not trim:
                continue
            cx, cy, rx, ry, feather = trim
            ys, xs = np.mgrid[y0:y1, x0:x1]
            u = (xs - x0) / max(x1 - x0, 1)
            v = (ys - y0) / max(y1 - y0, 1)
            dist = np.sqrt(((u - cx) / rx) ** 2 + ((v - cy) / ry) ** 2)
            keep = 1 - smooth(1 - feather / max(rx, 1e-3), 1 + feather / max(rx, 1e-3), dist)
            sel = owner[y0:y1, x0:x1] == idx
            a = img[y0:y1, x0:x1, 3].astype(np.float32)
            img[y0:y1, x0:x1, 3] = np.where(sel, a * keep, a).astype(np.uint8)
            counts["ear-trim"] = counts.get("ear-trim", 0) + 1
        Image.fromarray(img, "RGBA").save(out / f"texture_{ti:02d}.png")
        print(f"  {palette_id} on {layout_id}: texture_{ti:02d}.png {im.width}×{im.height}")
    print("  roles: " + ", ".join(f"{k} {v}" for k, v in sorted(counts.items())))


if __name__ == "__main__":
    main()
