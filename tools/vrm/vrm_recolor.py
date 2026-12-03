"""Recolour a VRoid-exported VRM to a companion's palette, keeping its shading.

Usage (from the repo root, with the speech venv's Python, which has Pillow):
    tmp/kokoro/venv/bin/python -I tools/vrm/vrm_recolor.py nef
    npm run vrm:recolor -- nef

The first run copies the export to assets/vrm/source/<id>.original.vrm and
always recolours from that copy, so running it again never compounds.
Palettes follow character/appearance.md. Only colours change, not shapes.
"""

from __future__ import annotations

import io
import json
import shutil
import struct
import sys
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
VRM_DIR = ROOT / "assets" / "vrm"

# Material name fragment (VRoid's naming) -> target colour. Order matters: first match wins.
PALETTES: dict[str, list[tuple[str, str]]] = {
    "nef": [
        ("HairBack", "#2F4447"),
        ("_Hair_", "#33494C"),
        ("EyeIris", "#3E8C8A"),
        ("FaceBrow", "#2A3133"),
        ("Tops", "#22383A"),
        ("Bottoms", "#25282E"),
        ("Shoes", "#2B2E33"),
    ],
    "yuri": [
        ("HairBack", "#4A3348"),
        ("_Hair_", "#55395A"),
        ("EyeIris", "#8A73B0"),
        ("FaceBrow", "#3E2B3C"),
        ("Tops", "#E8E0EC"),
        ("Onepiece", "#5A4A7A"),
        ("Bottoms", "#5A4A7A"),
        ("Shoes", "#3A2F40"),
    ],
    "capella": [
        ("HairBack", "#7E2433"),
        ("_Hair_", "#8F2A3A"),
        ("EyeIris", "#C2453F"),
        ("FaceBrow", "#5A1C26"),
        ("Tops", "#3A1E24"),
        ("Bottoms", "#8A3A4A"),
        ("Shoes", "#1E1A1C"),
    ],
    "amethyst": [
        ("HairBack", "#2A2440"),
        ("_Hair_", "#2F2848"),
        ("EyeIris", "#8B6FD1"),
        ("FaceBrow", "#241F36"),
        ("Tops", "#4A3A8A"),
        ("Onepiece", "#2F2A45"),
        ("Bottoms", "#2F2A45"),
        ("Shoes", "#2A2638"),
    ],
    "sonora": [
        ("HairBack", "#D98A30"),
        ("_Hair_", "#E89A3C"),
        ("EyeIris", "#E0A030"),
        ("FaceBrow", "#A8652A"),
        ("Tops", "#C47820"),
        ("Bottoms", "#2B2B33"),
        ("Shoes", "#F4F0E8"),
    ],
}


def hex_rgb(value: str) -> np.ndarray:
    value = value.lstrip("#")
    return np.array([int(value[i : i + 2], 16) / 255 for i in (0, 2, 4)], dtype=np.float32)


def rgb_to_hls(rgb: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    maxc, minc = rgb.max(-1), rgb.min(-1)
    l = (maxc + minc) / 2
    delta = maxc - minc
    denom = np.where(l <= 0.5, maxc + minc, 2 - maxc - minc)
    s = np.divide(delta, denom, out=np.zeros_like(delta), where=(delta > 0) & (denom > 0))
    return l, s, delta


def hls_to_rgb(h: float, l: np.ndarray, s: np.ndarray) -> np.ndarray:
    def channel(m1, m2, hue):
        hue = hue % 1.0
        return np.where(
            hue < 1 / 6,
            m1 + (m2 - m1) * hue * 6,
            np.where(hue < 0.5, m2, np.where(hue < 2 / 3, m1 + (m2 - m1) * (2 / 3 - hue) * 6, m1)),
        )

    m2 = np.where(l <= 0.5, l * (1 + s), l + s - l * s)
    m1 = 2 * l - m2
    return np.stack([channel(m1, m2, h + 1 / 3), channel(m1, m2, h), channel(m1, m2, h - 1 / 3)], -1)


def target_hls(rgb: np.ndarray) -> tuple[float, float, float]:
    import colorsys

    h, l, s = colorsys.rgb_to_hls(*rgb.tolist())
    return h, l, s


def recolor(png: bytes, target: str) -> bytes:
    """Give every visible pixel the target hue and saturation; keep its light and shade
    relative to the texture's typical lightness, so folds, lines, and highlights survive."""
    image = Image.open(io.BytesIO(png)).convert("RGBA")
    data = np.asarray(image).astype(np.float32) / 255
    rgb, alpha = data[..., :3], data[..., 3]
    visible = alpha > 0.05
    if not visible.any():
        return png
    l, s, _ = rgb_to_hls(rgb)
    th, tl, ts = target_hls(hex_rgb(target))
    typical = float(np.median(l[visible]))
    new_l = np.clip(tl + (l - typical) * 0.9, 0, 1)
    # Near-white details (piping, highlights) keep their own lightness but take the tint lightly.
    bright = l > 0.85
    new_l = np.where(bright, np.maximum(new_l, l * 0.95), new_l)
    s_typical = float(np.median(s[visible])) or 1.0
    new_s = np.clip(ts * np.clip(s / s_typical, 0.6, 1.25), 0, 1)
    new_s = np.where(bright, new_s * 0.35, new_s)
    out_rgb = hls_to_rgb(th, new_l, new_s)
    out = np.concatenate([np.where(visible[..., None], out_rgb, rgb), alpha[..., None]], -1)
    buffer = io.BytesIO()
    Image.fromarray((out * 255).round().astype(np.uint8), "RGBA").save(buffer, "PNG", optimize=True)
    return buffer.getvalue()


def read_glb(path: Path):
    blob = path.read_bytes()
    if blob[:4] != b"glTF":
        raise SystemExit(f"{path.name} is not a VRM/GLB file")
    json_len = struct.unpack_from("<I", blob, 12)[0]
    doc = json.loads(blob[20 : 20 + json_len])
    bin_start = 20 + json_len + 8
    bin_len = struct.unpack_from("<I", blob, 20 + json_len)[0]
    return doc, blob[bin_start : bin_start + bin_len]


def write_glb(path: Path, doc: dict, views: list[bytes]) -> None:
    """Repack every bufferView contiguously (4-byte aligned) and write the GLB."""
    binary = bytearray()
    for index, data in enumerate(views):
        while len(binary) % 4:
            binary.append(0)
        doc["bufferViews"][index]["byteOffset"] = len(binary)
        doc["bufferViews"][index]["byteLength"] = len(data)
        doc["bufferViews"][index]["buffer"] = 0
        binary.extend(data)
    while len(binary) % 4:
        binary.append(0)
    doc["buffers"] = [{"byteLength": len(binary)}]
    text = json.dumps(doc, separators=(",", ":")).encode()
    text += b" " * ((4 - len(text) % 4) % 4)
    total = 12 + 8 + len(text) + 8 + len(binary)
    out = struct.pack("<4sII", b"glTF", 2, total)
    out += struct.pack("<I4s", len(text), b"JSON") + text
    out += struct.pack("<I4s", len(binary), b"BIN\x00") + bytes(binary)
    path.write_bytes(out)


def main() -> None:
    if len(sys.argv) < 2 or sys.argv[1] not in PALETTES:
        raise SystemExit(f"usage: vrm_recolor.py <{'|'.join(PALETTES)}>")
    agent = sys.argv[1]
    target = VRM_DIR / f"{agent}.vrm"
    original = VRM_DIR / "source" / f"{agent}.original.vrm"
    if not original.exists():
        if not target.exists():
            raise SystemExit(f"No {target.relative_to(ROOT)} to recolour yet.")
        original.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(target, original)
        print(f"Kept the untouched export at {original.relative_to(ROOT)}")

    doc, binary = read_glb(original)
    views = [
        binary[v.get("byteOffset", 0) : v.get("byteOffset", 0) + v["byteLength"]] for v in doc["bufferViews"]
    ]

    done: set[int] = set()
    for material in doc.get("materials", []):
        name = material.get("name", "")
        colour = next((c for key, c in PALETTES[agent] if key in name), None)
        if not colour:
            continue
        mtoon = material.get("extensions", {}).get("VRMC_materials_mtoon", {})
        texture_slots = [
            material.get("pbrMetallicRoughness", {}).get("baseColorTexture"),
            mtoon.get("shadeMultiplyTexture"),
        ]
        for slot in texture_slots:
            if not slot:
                continue
            image_index = doc["textures"][slot["index"]]["source"]
            if image_index in done:
                continue
            image = doc["images"][image_index]
            if image.get("mimeType") != "image/png":
                continue
            view = image["bufferView"]
            views[view] = recolor(views[view], colour)
            done.add(image_index)
        print(f"  {name.split(' ')[0]:<36} → {colour}")

    write_glb(target, doc, views)
    print(f"Wrote {target.relative_to(ROOT)} ({target.stat().st_size / 1024 / 1024:.1f} MB)")


if __name__ == "__main__":
    main()
