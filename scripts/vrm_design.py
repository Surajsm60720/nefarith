"""Finish a companion's VRM: palette, hand-placed texture paint, and extra geometry.

Usage (repo root):  npm run vrm:design -- nef
Reads assets/vrm/source/<id>.original.vrm (the VRoid export) and writes
assets/vrm/<id>.vrm. Runs are repeatable: it always starts from the export.

What VRoid can't do is done here:
- palette per material (via vrm_recolor's shading-preserving recolour)
- paint on known texture layouts (trim, bands, motifs)
- new rigid meshes attached to a bone (e.g. Nef's crown on her head)
"""

from __future__ import annotations

import io
import math
import struct
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

sys.path.insert(0, str(Path(__file__).resolve().parent))
from vrm_recolor import read_glb, recolor, write_glb  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]
VRM_DIR = ROOT / "assets" / "vrm"


# ---------- texture helpers ----------

def load(png: bytes) -> Image.Image:
    return Image.open(io.BytesIO(png)).convert("RGBA")


def save(image: Image.Image) -> bytes:
    out = io.BytesIO()
    image.save(out, "PNG", optimize=True)
    return out.getvalue()


def gold_ramp(lightness: np.ndarray) -> np.ndarray:
    """Map 0..1 lightness to a gold ramp: deep antique gold in shadow, pale gold in light."""
    dark = np.array([0.42, 0.29, 0.07])
    mid = np.array([0.80, 0.62, 0.22])
    light = np.array([0.99, 0.90, 0.58])
    t = np.clip(lightness, 0, 1)[..., None]
    low = dark + (mid - dark) * np.clip(t * 2, 0, 1)
    high = mid + (light - mid) * np.clip(t * 2 - 1, 0, 1)
    return np.where(t < 0.5, low, high)


def gilded_black(png: bytes) -> Image.Image:
    """White details become gold (keeping their shading); the black fabric warms slightly."""
    image = load(png)
    data = np.asarray(image).astype(np.float32) / 255
    rgb, alpha = data[..., :3], data[..., 3:]
    lightness = rgb.mean(-1)
    white = (lightness > 0.55) & (alpha[..., 0] > 0.05)
    # Whites land in the middle of the ramp: rich gold, with the brightest folds catching light.
    gold = gold_ramp((lightness - 0.55) / 0.45 * 0.55 + 0.22)
    fabric = rgb * np.array([1.02, 0.98, 0.92])  # a touch warmer than blue-black
    out = np.where(white[..., None], gold, fabric)
    return Image.fromarray((np.concatenate([out, alpha], -1) * 255).round().astype(np.uint8), "RGBA")


def gold_line(draw: ImageDraw.ImageDraw, x0: float, x1: float, y: float, width: float, size: int) -> None:
    """A gold band with a bright centre line and dark edges, like a stitched trim."""
    s = size
    draw.rectangle([x0 * s, (y - width) * s, x1 * s, (y + width) * s], fill=(122, 88, 22, 255))
    draw.rectangle([x0 * s, (y - width * 0.6) * s, x1 * s, (y + width * 0.6) * s], fill=(212, 170, 66, 255))
    draw.rectangle([x0 * s, (y - width * 0.15) * s, x1 * s, (y + width * 0.15) * s], fill=(250, 226, 140, 255))


def diamonds(draw: ImageDraw.ImageDraw, x0: float, x1: float, y: float, h: float, step: float, size: int) -> None:
    """A row of small gold diamonds (a simple heraldic motif)."""
    s = size
    x = x0 + step / 2
    while x < x1:
        pts = [(x * s, (y - h) * s), ((x + h * 0.6) * s, y * s), (x * s, (y + h) * s), ((x - h * 0.6) * s, y * s)]
        draw.polygon(pts, fill=(200, 158, 58, 255))
        inner = [(x * s, (y - h * 0.45) * s), ((x + h * 0.27) * s, y * s), (x * s, (y + h * 0.45) * s), ((x - h * 0.27) * s, y * s)]
        draw.polygon(inner, fill=(250, 224, 130, 255))
        x += step


def nef_gown(png: bytes) -> bytes:
    """Black gown with gold collar, cuffs, buttons, lace; gold waist seam and a heraldic hem band.
    Coordinates follow VRoid's long-coat/one-piece layout (fractions of the 2048 texture)."""
    image = gilded_black(png)
    size = image.size[0]
    draw = ImageDraw.Draw(image)
    skirt = (0.197, 0.803)  # skirt and bodice span across the texture
    gold_line(draw, *skirt, 0.458, 0.0045, size)  # waist seam
    gold_line(draw, *skirt, 0.935, 0.007, size)  # hem band above the lace
    diamonds(draw, *skirt, 0.905, 0.012, 0.03, size)  # motif row above the band
    gold_line(draw, *skirt, 0.882, 0.0025, size)  # fine line above the motif
    # Gold piping either side of the buttons, from the collar to the waist.
    for x in (0.472, 0.528):
        draw.rectangle([(x - 0.0022) * size, 0.27 * size, (x + 0.0022) * size, 0.455 * size], fill=(212, 170, 66, 255))
    # Gold bands where the sleeves meet the cuffs.
    for x in (0.103, 0.897):
        draw.rectangle([(x - 0.004) * size, 0.005 * size, (x + 0.004) * size, 0.2 * size], fill=(212, 170, 66, 255))
    return save(image)


def ramp(t: np.ndarray, dark, mid, light) -> np.ndarray:
    """Three-stop colour ramp over 0..1 (hex stops)."""
    stops = [np.array([int(h[i:i + 2], 16) / 255 for i in (1, 3, 5)]) for h in (dark, mid, light)]
    t = np.clip(t, 0, 1)[..., None]
    low = stops[0] + (stops[1] - stops[0]) * np.clip(t * 2, 0, 1)
    high = stops[1] + (stops[2] - stops[1]) * np.clip(t * 2 - 1, 0, 1)
    return np.where(t < 0.5, low, high)


def capella_dress(png: bytes) -> bytes:
    """VRoid's pink party dress, re-dyed: ivory fabric, cherry-wine waistband and hem band, wine roses
    along the hem. Bands are found by row (fractions of the texture) on the dress layout."""
    image = load(png)
    data = np.asarray(image).astype(np.float32) / 255
    rgb, alpha = data[..., :3], data[..., 3:]
    h = rgb.shape[0]
    y = (np.arange(h) / h)[:, None]
    lightness = rgb.mean(-1)
    redness = rgb[..., 0] - rgb[..., 1]
    # Ivory: keep each pixel's shading relative to the pale pink it was (lightness ≈ 0.876).
    ivory = np.clip(np.array([0.975, 0.945, 0.895]) * (lightness / 0.876)[..., None], 0, 1)
    bands = ((y > 0.488) & (y < 0.530)) | ((y > 0.916) & (y < 0.950))
    wine = ramp((lightness - 0.55) / 0.33, "#3E0F1A", "#7A2236", "#B0485C")
    roses = (y > 0.893) & (y < 0.920) & (redness < 0.06) & (lightness > 0.85)
    out = np.where(bands[..., None], wine, ivory)
    out = np.where(roses[..., None], ramp(np.full_like(lightness, 0.5), "#5A1828", "#8A2A40", "#B0485C"), out)
    return save(Image.fromarray((np.concatenate([out, alpha], -1) * 255).round().astype(np.uint8), "RGBA"))


# ---------- geometry helpers ----------

def node_world_positions(doc: dict) -> dict[int, np.ndarray]:
    """World translation of every node (VRoid rest pose has no rotation or scale on bones)."""
    parent = {}
    for i, node in enumerate(doc["nodes"]):
        for child in node.get("children", []):
            parent[child] = i
    cache: dict[int, np.ndarray] = {}

    def world(i: int) -> np.ndarray:
        if i not in cache:
            t = np.array(doc["nodes"][i].get("translation", [0, 0, 0]), dtype=np.float64)
            cache[i] = t + (world(parent[i]) if i in parent else 0)
        return cache[i]

    return {i: world(i) for i in range(len(doc["nodes"]))}


def hair_top(doc: dict) -> float:
    """Highest point of the hair meshes in rest pose."""
    top = 0.0
    hair_materials = {i for i, m in enumerate(doc["materials"]) if "HAIR" in m.get("name", "")}
    for mesh in doc["meshes"]:
        for prim in mesh["primitives"]:
            if prim.get("material") in hair_materials:
                top = max(top, doc["accessors"][prim["attributes"]["POSITION"]]["max"][1])
    return top


def faceted(triangles: list[tuple[np.ndarray, np.ndarray, np.ndarray]]):
    """Flat-shaded triangle soup → positions, normals, indices."""
    pos, nor = [], []
    for a, b, c in triangles:
        n = np.cross(b - a, c - a)
        n = n / (np.linalg.norm(n) or 1)
        pos += [a, b, c]
        nor += [n, n, n]
    p = np.array(pos, dtype=np.float32)
    return p, np.array(nor, dtype=np.float32), np.arange(len(p), dtype=np.uint32)


def crown_geometry(radius: float = 0.052, band: float = 0.018, points: int = 8, peak: float = 0.028):
    """A small crown: a band, alternating tall and short points with beads, and a front gem.
    Returns (gold_triangles, gem_triangles) in a frame where y is up and +z is her front."""
    gold, gem = [], []
    segs = points * 4

    def ring(r: float, y: float, i: int) -> np.ndarray:
        a = 2 * math.pi * i / segs
        return np.array([r * math.sin(a), y, r * math.cos(a)])

    # Band: outer and inner wall, top and bottom rims (slightly flared outward at the top).
    for i in range(segs):
        o0, o1 = ring(radius, 0, i), ring(radius, 0, i + 1)
        t0, t1 = ring(radius * 1.04, band, i), ring(radius * 1.04, band, i + 1)
        ib0, ib1 = ring(radius * 0.92, 0, i), ring(radius * 0.92, 0, i + 1)
        it0, it1 = ring(radius * 0.96, band, i), ring(radius * 0.96, band, i + 1)
        gold += [(o0, t1, t0), (o0, o1, t1), (ib0, it0, it1), (ib0, it1, ib1), (t0, t1, it1), (t0, it1, it0), (o0, ib1, o1), (o0, ib0, ib1)]
    # Points: a pyramid on every 4th segment, tall and short alternating, each with a small bead.
    for k in range(points):
        i0 = k * 4
        h = peak * (1.0 if k % 2 == 0 else 0.62)
        a = ring(radius * 1.04, band, i0)
        b = ring(radius * 1.04, band, i0 + 2)
        c = ring(radius * 0.96, band, i0 + 2)
        d = ring(radius * 0.96, band, i0)
        mid = (a + b + c + d) / 4
        tip = mid + np.array([0, h, 0]) + (mid - np.array([0, mid[1], 0])) * 0.08
        gold += [(a, b, tip), (b, c, tip), (c, d, tip), (d, a, tip)]
        bead = 0.0055 if k % 2 == 0 else 0.004
        gold += octahedron(tip + np.array([0, bead * 0.8, 0]), bead)
    # Front gem: a faceted citrine set into the band's front, bulging outward.
    front = np.array([0, band * 0.55, radius * 1.06])
    gem += octahedron(front, 0.016, stretch=(0.8, 1.15, 0.55))
    return gold, gem


def octahedron(c: np.ndarray, r: float, stretch=(1.0, 1.0, 1.0)):
    sx, sy, sz = stretch
    px, nx = c + [r * sx, 0, 0], c - [r * sx, 0, 0]
    py, ny = c + [0, r * sy, 0], c - [0, r * sy, 0]
    pz, nz = c + [0, 0, r * sz], c - [0, 0, r * sz]
    return [(py, pz, px), (py, nx, pz), (py, nz, nx), (py, px, nz), (ny, px, pz), (ny, pz, nx), (ny, nx, nz), (ny, nz, px)]


def add_rigid_mesh(doc: dict, views: list[bytes], parent_node: int, local: np.ndarray, rotation_x: float,
                   parts: list[tuple[str, list, dict]], name: str = "Crown") -> None:
    """Append a mesh (one primitive per material) as a child node of `parent_node`."""
    primitives = []
    for part, triangles, material in parts:
        pos, nor, idx = faceted(triangles)
        accessors = []
        for data, kind, ctype in ((pos, "VEC3", 5126), (nor, "VEC3", 5126), (idx, "SCALAR", 5125)):
            views.append(data.tobytes())
            doc["bufferViews"].append({"buffer": 0, "byteOffset": 0, "byteLength": len(views[-1]),
                                       **({"target": 34963} if kind == "SCALAR" else {"target": 34962})})
            acc = {"bufferView": len(doc["bufferViews"]) - 1, "componentType": ctype, "count": len(data), "type": kind}
            if data is pos:
                acc["min"] = pos.min(0).tolist()
                acc["max"] = pos.max(0).tolist()
            doc["accessors"].append(acc)
            accessors.append(len(doc["accessors"]) - 1)
        doc["materials"].append({"name": part, **material})
        primitives.append({"attributes": {"POSITION": accessors[0], "NORMAL": accessors[1]}, "indices": accessors[2],
                           "material": len(doc["materials"]) - 1})
    doc["meshes"].append({"name": name, "primitives": primitives})
    half = rotation_x / 2
    doc["nodes"].append({"name": name, "mesh": len(doc["meshes"]) - 1, "translation": local.tolist(),
                         "rotation": [math.sin(half), 0, 0, math.cos(half)]})
    doc["nodes"][parent_node].setdefault("children", []).append(len(doc["nodes"]) - 1)


GOLD = {"pbrMetallicRoughness": {"baseColorFactor": [1.0, 0.77, 0.3, 1], "metallicFactor": 0.35, "roughnessFactor": 0.32},
        "emissiveFactor": [0.12, 0.08, 0.01]}
CITRINE = {"pbrMetallicRoughness": {"baseColorFactor": [1.0, 0.82, 0.12, 1], "metallicFactor": 0.0, "roughnessFactor": 0.08},
           "emissiveFactor": [0.55, 0.38, 0.02]}


def nef_crown(doc: dict, views: list[bytes]) -> None:
    head = doc["extensions"]["VRMC_vrm"]["humanoid"]["humanBones"]["head"]["node"]
    world = node_world_positions(doc)
    head_pos = world[head]
    top = hair_top(doc)
    # Sit on the crown of the head: a little below the hair's highest point, slightly back,
    # tipped back a few degrees the way a crown is worn.
    target = np.array([head_pos[0], top - 0.04, head_pos[2] + 0.004])
    gold, gem = crown_geometry(radius=0.062, band=0.024, peak=0.034)
    add_rigid_mesh(doc, views, head, target - head_pos, rotation_x=-0.3,
                   parts=[("Crown_Gold", gold, GOLD), ("Crown_Citrine", gem, CITRINE)])
    print(f"  crown on head node {head}, {len(gold) + len(gem)} triangles, top of hair at {top:.3f} m")


def vertex_positions(doc: dict, views: list[bytes], accessor: int) -> np.ndarray:
    acc = doc["accessors"][accessor]
    stride = doc["bufferViews"][acc["bufferView"]].get("byteStride", 12)
    raw = np.frombuffer(views[acc["bufferView"]], dtype=np.uint8)
    start = acc.get("byteOffset", 0)
    rows = raw[start: start + stride * (acc["count"] - 1) + 12]
    return np.lib.stride_tricks.as_strided(rows.view(np.float32), shape=(acc["count"], 3), strides=(stride, 4)).copy()


def hair_triangles(doc: dict, views: list[bytes]) -> np.ndarray:
    """Every hair triangle in rest pose, shape (n, 3, 3)."""
    hair_materials = {i for i, m in enumerate(doc["materials"]) if "HAIR" in m.get("name", "")}
    parts = []
    for mesh in doc["meshes"]:
        for prim in mesh["primitives"]:
            if prim.get("material") not in hair_materials:
                continue
            acc = doc["accessors"][prim["indices"]]
            dtype = {5121: np.uint8, 5123: np.uint16, 5125: np.uint32}[acc["componentType"]]
            idx = np.frombuffer(views[acc["bufferView"]], dtype=dtype, count=acc["count"], offset=acc.get("byteOffset", 0))
            parts.append(vertex_positions(doc, views, prim["attributes"]["POSITION"])[idx.reshape(-1, 3)])
    return np.concatenate(parts)


def furthest_hit(tris: np.ndarray, origin: np.ndarray, direction: np.ndarray) -> float:
    """Distance to the furthest triangle a ray crosses (Möller–Trumbore over all triangles), or nan."""
    a, e1, e2 = tris[:, 0], tris[:, 1] - tris[:, 0], tris[:, 2] - tris[:, 0]
    p = np.cross(direction, e2)
    det = np.einsum("ij,ij->i", e1, p)
    ok = np.abs(det) > 1e-12
    inv = np.where(ok, 1 / np.where(ok, det, 1), 0)
    t_vec = origin - a
    u = np.einsum("ij,ij->i", t_vec, p) * inv
    q = np.cross(t_vec, e1)
    v = (q @ direction) * inv
    dist = np.einsum("ij,ij->i", e2, q) * inv
    hit = ok & (u >= 0) & (v >= 0) & (u + v <= 1) & (dist > 0)
    return float(dist[hit].max()) if hit.any() else float("nan")


def headband_geometry(hair: np.ndarray, centre: np.ndarray, tilt: float, width: float = 0.011,
                      thickness: float = 0.0035, lift: float = 0.004, top_lift: float = 0.014, span: float = 1.72, steps: int = 61):
    """A hairband that hugs the hair: in a plane through `centre` (tilted `tilt` rad toward her front),
    cast rays from ear to ear against the hair triangles, and lay a strip just outside the furthest hit
    across the band's width. Stray strands (an ahoge) are ignored by a median over neighbouring rays."""
    x_axis = np.array([1.0, 0.0, 0.0])
    up = np.array([0.0, math.cos(tilt), math.sin(tilt)])
    normal = np.cross(x_axis, up)
    # Only triangles near the band's plane can be hit; that keeps the ray tests cheap.
    near = hair[np.abs((hair.mean(1) - centre) @ normal) < 0.06]
    thetas = np.linspace(-span, span, steps)
    radius = np.array([np.nanmax([furthest_hit(near, centre + normal * o, math.sin(t) * x_axis + math.cos(t) * up)
                                  for o in (-width, 0.0, width)] + [np.nan]) for t in thetas])
    radius = np.where(np.isnan(radius), np.nanmedian(radius), radius)
    k = 4  # median over 9 rays removes thin spikes like an ahoge
    padded = np.pad(radius, k, mode="edge")
    radius = np.array([np.median(padded[i:i + 2 * k + 1]) for i in range(steps)])
    radius = np.convolve(np.pad(radius, 2, mode="edge"), np.ones(5) / 5, mode="valid")
    outer, inner = [], []
    for t, r in zip(thetas, radius):
        d = math.sin(t) * x_axis + math.cos(t) * up
        # Spring bones let the fringe settle outward at runtime, most of all on top: lift more there.
        clear = lift + top_lift * math.cos(t) ** 2
        o = centre + d * (r + clear + thickness)
        i = centre + d * (r + clear)
        outer.append((o - normal * width, o + normal * width))
        inner.append((i - normal * width, i + normal * width))
    tris = []
    for s in range(steps - 1):
        (a0, a1), (b0, b1) = outer[s], outer[s + 1]
        (c0, c1), (e0, e1) = inner[s], inner[s + 1]
        tris += [(a0, b0, b1), (a0, b1, a1)]  # outside face
        tris += [(c0, e1, e0), (c0, c1, e1)]  # inside face
        tris += [(a1, b1, e1), (a1, e1, c1)]  # front edge
        tris += [(a0, c0, e0), (a0, e0, b0)]  # back edge
    for (o0, o1), (i0, i1) in ((outer[0], inner[0]), (outer[-1], inner[-1])):
        tris += [(o0, o1, i1), (o0, i1, i0)]  # end caps
    return tris


SATIN_BLACK = {"pbrMetallicRoughness": {"baseColorFactor": [0.05, 0.04, 0.045, 1], "metallicFactor": 0.1, "roughnessFactor": 0.38},
               "doubleSided": True}


def capella_headband(doc: dict, views: list[bytes]) -> None:
    head = doc["extensions"]["VRMC_vrm"]["humanoid"]["humanBones"]["head"]["node"]
    head_pos = node_world_positions(doc)[head]
    top = hair_top(doc)
    centre = np.array([head_pos[0], head_pos[1] + (top - head_pos[1]) * 0.42, head_pos[2] + 0.005])
    band = headband_geometry(hair_triangles(doc, views), centre, tilt=0.7)
    add_rigid_mesh(doc, views, head, np.zeros(3), rotation_x=0.0,
                   parts=[("Headband_Satin", [tuple(p - head_pos for p in tri) for tri in band], SATIN_BLACK)], name="Headband")
    print(f"  headband on head node {head}, {len(band)} triangles")


def sonora_jacket(png: bytes) -> bytes:
    """VRoid's colour-block cropped jacket in Sunny's colours: peach body → cream, salmon panels →
    amber, mint trim → orange. Greys and whites stay. Shading is kept through each pixel's lightness."""
    image = load(png)
    data = np.asarray(image).astype(np.float32) / 255
    rgb, alpha = data[..., :3], data[..., 3:]
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    lightness = rgb.mean(-1)
    spread = rgb.max(-1) - rgb.min(-1)
    salmon = (spread > 0.12) & (r - g > 0.18)
    mint = (spread > 0.08) & (g > r + 0.04)
    peach = (spread > 0.08) & ~salmon & ~mint
    out = rgb.copy()
    cream = np.clip(np.array([1.0, 0.965, 0.9]) * (lightness / 0.86)[..., None], 0, 1)
    out = np.where(peach[..., None], cream, out)
    out = np.where(salmon[..., None], ramp((lightness - 0.45) / 0.4, "#8A4A08", "#E0A030", "#F8D27A"), out)
    out = np.where(mint[..., None], ramp((lightness - 0.45) / 0.4, "#7A3A08", "#E07820", "#F6A85A"), out)
    return save(Image.fromarray((np.concatenate([out, alpha], -1) * 255).round().astype(np.uint8), "RGBA"))


def dye(dark: str, mid: str, light: str, low: float = 0.08, high: float = 0.45):
    """Painter that re-dyes a dark fabric onto a colour ramp, keeping its shading (lightness low..high → ramp)."""
    def painter(png: bytes) -> bytes:
        image = load(png)
        data = np.asarray(image).astype(np.float32) / 255
        rgb, alpha = data[..., :3], data[..., 3:]
        t = (rgb.mean(-1) - low) / (high - low)
        out = ramp(t, dark, mid, light)
        return save(Image.fromarray((np.concatenate([out, alpha], -1) * 255).round().astype(np.uint8), "RGBA"))
    return painter


AMETHYST = {"pbrMetallicRoughness": {"baseColorFactor": [0.62, 0.45, 0.95, 1], "metallicFactor": 0.0, "roughnessFactor": 0.1},
            "emissiveFactor": [0.22, 0.12, 0.4]}


def amethyst_clip(doc: dict, views: list[bytes]) -> None:
    """Her name on her hair: a faceted amethyst clip at her left temple, sitting on the hair surface."""
    head = doc["extensions"]["VRMC_vrm"]["humanoid"]["humanBones"]["head"]["node"]
    head_pos = node_world_positions(doc)[head]
    top = hair_top(doc)
    centre = np.array([head_pos[0], head_pos[1] + (top - head_pos[1]) * 0.45, head_pos[2] + 0.01])
    direction = np.array([0.82, 0.32, 0.47])  # her left (+x), a little up and forward
    direction /= np.linalg.norm(direction)
    reach = furthest_hit(hair_triangles(doc, views), centre, direction)
    spot = centre + direction * ((reach if reach == reach else 0.1) + 0.016)  # clear of hair that settles outward
    gem = octahedron(spot, 0.014, stretch=(0.7, 1.3, 0.5))
    gem += octahedron(spot + np.array([0.0, -0.026, 0.004]), 0.009, stretch=(0.7, 1.2, 0.5))
    add_rigid_mesh(doc, views, head, np.zeros(3), rotation_x=0.0, name="HairClip",
                   parts=[("HairClip_Amethyst", [tuple(p - head_pos for p in tri) for tri in gem], AMETHYST)])
    print(f"  amethyst clip at {np.round(spot, 3)}")


def cylinder_x(centre: np.ndarray, radius: float, x0: float, x1: float, segments: int = 24):
    """A closed cylinder along x from centre.x+x0 to centre.x+x1 (flat-shaded triangles)."""
    tris = []
    ring = [np.array([0.0, radius * math.cos(2 * math.pi * i / segments), radius * math.sin(2 * math.pi * i / segments)])
            for i in range(segments)]
    a, b = centre + [x0, 0, 0], centre + [x1, 0, 0]
    for i in range(segments):
        p, q = ring[i], ring[(i + 1) % segments]
        tris += [(a + p, b + p, b + q), (a + p, b + q, a + q)]  # wall
        tris += [(b, b + q, b + p) if x1 > x0 else (b, b + p, b + q)]  # outer cap
        tris += [(a, a + p, a + q) if x1 > x0 else (a, a + q, a + p)]  # inner cap
    return tris


HP_WHITE = {"pbrMetallicRoughness": {"baseColorFactor": [0.93, 0.92, 0.9, 1], "metallicFactor": 0.0, "roughnessFactor": 0.35},
            "doubleSided": True}
HP_AMBER = {"pbrMetallicRoughness": {"baseColorFactor": [0.95, 0.58, 0.12, 1], "metallicFactor": 0.1, "roughnessFactor": 0.3},
            "emissiveFactor": [0.18, 0.08, 0.0]}
HP_CUSHION = {"pbrMetallicRoughness": {"baseColorFactor": [0.12, 0.11, 0.11, 1], "metallicFactor": 0.0, "roughnessFactor": 0.7}}


def sonora_headphones(doc: dict, views: list[bytes]) -> None:
    """Over-ear headphones: a band that hugs the hair from ear to ear, an amber cup on each end."""
    head = doc["extensions"]["VRMC_vrm"]["humanoid"]["humanBones"]["head"]["node"]
    head_pos = node_world_positions(doc)[head]
    centre = np.array([head_pos[0], head_pos[1] + 0.05, head_pos[2] - 0.005])
    band = headband_geometry(hair_triangles(doc, views), centre, tilt=-0.08, width=0.012, thickness=0.006,
                             lift=0.003, top_lift=0.008, span=1.5)
    verts = np.array([p for tri in band for p in tri])
    cups, cushions = [], []
    for side in (-1, 1):
        end = verts[(np.sign(verts[:, 0]) == side) & (np.abs(verts[:, 0]) > np.abs(verts[:, 0]).max() * 0.97)].mean(0)
        end[1] -= 0.012  # cups sit a little below where the band stops
        cushions += cylinder_x(end, 0.036, -side * 0.008, side * 0.004)
        cups += cylinder_x(end, 0.032, side * 0.004, side * 0.022)
    local = lambda tris: [tuple(p - head_pos for p in tri) for tri in tris]  # noqa: E731
    add_rigid_mesh(doc, views, head, np.zeros(3), rotation_x=0.0, name="Headphones",
                   parts=[("Headphones_Band", local(band), HP_WHITE), ("Headphones_Cups", local(cups), HP_AMBER),
                          ("Headphones_Cushions", local(cushions), HP_CUSHION)])
    print(f"  headphones on head node {head}, {len(band) + len(cups) + len(cushions)} triangles")


# ---------- per-companion recipes ----------

DESIGNS = {
    "nef": {
        "palette": [("HairBack", "#17171B"), ("_Hair_", "#1B1B20"), ("EyeIris", "#3E8C8A"), ("FaceBrow", "#1A1A1E"), ("Shoes", "#18181A")],
        "paint": [("Tops", nef_gown)],
        "extras": [nef_crown],
    },
    # Yuri: built in VRoid after a reference look (braids, ruffled blouse and corset, layered skirt,
    # garter thigh-highs), made hers: plum hair with a centre part, VRoid's plum-and-silver dress,
    # 170 cm with a fuller figure. Export with Default materials: atlasing shares the iris texture with the face.
    "yuri": {
        "palette": [("EyeIris", "#8A73B0"), ("FaceBrow", "#3E2A40")],
    },
    # Amy: built in VRoid after a reference look (long dark hair with heavy bangs, white frilled blouse,
    # full ruffled skirt), made hers: indigo-black hair, amethyst skirt and bows, amethyst clip, 155 cm.
    "amethyst": {
        "palette": [("EyeIris", "#8B6FD1"), ("FaceBrow", "#2A2440")],
        "paint": [("002_03_Tops_01_CLOTH_01", dye("#1E1640", "#4A3A8A", "#8A76C8")),
                  ("002_03_Tops_01_CLOTH_03", dye("#2A1F55", "#6A55B0", "#A994E6")),
                  ("Accessory_Tie", dye("#2A1F55", "#6A55B0", "#A994E6"))],
        "extras": [amethyst_clip],
    },
    # Sunny: built in VRoid after a reference look (open cropped jacket, crop top, shorts, knee socks,
    # sneakers, headphones), made hers: honey-orange hair, amber-and-cream jacket, amber eyes, 152 cm.
    "sonora": {
        "palette": [("EyeIris", "#E0A030"), ("FaceBrow", "#9A5A20")],
        "paint": [("007_03_Tops_01_CLOTH_01", sonora_jacket)],
        "extras": [sonora_headphones],
    },
    # Ellie: built in VRoid after a reference look (long hair, upright ahoge, party dress, strap shoes),
    # then made hers: cherry hair (set in VRoid), ivory dress with wine trim, green eyes, black hairband.
    "capella": {
        "palette": [("EyeIris", "#4E9E4A"), ("FaceBrow", "#5A1E2A"), ("Shoes", "#6E1E2E")],
        "paint": [("Tops", capella_dress)],
        "extras": [capella_headband],
    },
}


def main() -> None:
    agent = sys.argv[1] if len(sys.argv) > 1 else ""
    if agent not in DESIGNS:
        raise SystemExit(f"usage: vrm_design.py <{'|'.join(DESIGNS)}>")
    design = DESIGNS[agent]
    source = VRM_DIR / "source" / f"{agent}.original.vrm"
    doc, binary = read_glb(source)
    views = [binary[v.get("byteOffset", 0): v.get("byteOffset", 0) + v["byteLength"]] for v in doc["bufferViews"]]

    def image_views(material: dict) -> list[int]:
        mtoon = material.get("extensions", {}).get("VRMC_materials_mtoon", {})
        out = []
        for slot in (material.get("pbrMetallicRoughness", {}).get("baseColorTexture"), mtoon.get("shadeMultiplyTexture")):
            if slot:
                view = doc["images"][doc["textures"][slot["index"]]["source"]]["bufferView"]
                if view not in out:
                    out.append(view)
        return out

    for material in list(doc["materials"]):
        name = material.get("name", "")
        painter = next((fn for key, fn in design.get("paint", []) if key in name), None)
        colour = next((c for key, c in design.get("palette", []) if key in name), None)
        for view in image_views(material):
            if painter:
                views[view] = painter(views[view])
            elif colour:
                views[view] = recolor(views[view], colour)
        if painter or colour:
            print(f"  {name.split(' ')[0]:<36} {'painted' if painter else '→ ' + colour}")

    for extra in design.get("extras", []):
        extra(doc, views)

    # Body skin is mostly under clothes: half resolution is invisible on stage and saves ~3 MB.
    def texture_indices(node) -> set[int]:
        if isinstance(node, dict):
            found = {node["index"]} if isinstance(node.get("index"), int) else set()
            return found.union(*(texture_indices(v) for v in node.values()))
        if isinstance(node, list):
            return set().union(*(texture_indices(v) for v in node))
        return set()

    halved = set()
    for material in doc["materials"]:
        if "Body_00_SKIN" in material.get("name", ""):
            for t in texture_indices(material):
                view = doc["images"][doc["textures"][t]["source"]]["bufferView"]
                if view in halved:
                    continue
                img = Image.open(io.BytesIO(views[view]))
                if img.width > 1024:
                    views[view] = save(img.resize((img.width // 2, img.height // 2), Image.LANCZOS))
                halved.add(view)

    # The export's 1024px thumbnail is never shown on stage: a 256px one saves ~1.5 MB.
    for image in doc.get("images", []):
        if image.get("name") == "Thumbnail":
            thumb = Image.open(io.BytesIO(views[image["bufferView"]])).convert("RGB")
            thumb.thumbnail((256, 256))
            views[image["bufferView"]] = save(thumb)
            image["mimeType"] = "image/png"
    doc["extensions"]["VRMC_vrm"]["meta"]["authors"] = ["nefarith"]

    target = VRM_DIR / f"{agent}.vrm"
    write_glb(target, doc, views)
    print(f"Wrote {target.relative_to(ROOT)} ({target.stat().st_size / 1024 / 1024:.1f} MB)")


if __name__ == "__main__":
    main()
