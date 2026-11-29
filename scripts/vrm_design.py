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


def add_rigid_mesh(doc: dict, views: list[bytes], parent_node: int, local: np.ndarray, rotation_x: float, parts: list[tuple[str, list, dict]]) -> None:
    """Append a mesh (one primitive per material) as a child node of `parent_node`."""
    primitives = []
    for name, triangles, material in parts:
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
        doc["materials"].append({"name": name, **material})
        primitives.append({"attributes": {"POSITION": accessors[0], "NORMAL": accessors[1]}, "indices": accessors[2],
                           "material": len(doc["materials"]) - 1})
    doc["meshes"].append({"name": "Crown", "primitives": primitives})
    half = rotation_x / 2
    doc["nodes"].append({"name": "Crown", "mesh": len(doc["meshes"]) - 1, "translation": local.tolist(),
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


# ---------- per-companion recipes ----------

DESIGNS = {
    "nef": {
        "palette": [("HairBack", "#17171B"), ("_Hair_", "#1B1B20"), ("EyeIris", "#3E8C8A"), ("FaceBrow", "#1A1A1E"), ("Shoes", "#18181A")],
        "paint": [("Tops", nef_gown)],
        "extras": [nef_crown],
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

    target = VRM_DIR / f"{agent}.vrm"
    write_glb(target, doc, views)
    print(f"Wrote {target.relative_to(ROOT)} ({target.stat().st_size / 1024 / 1024:.1f} MB)")


if __name__ == "__main__":
    main()
