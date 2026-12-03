"""Unpack third-party Live2D (VTube Studio) model zips and report what's inside.

Usage (paths are arguments; nothing is read from cwd):
    tmp/kokoro/venv/bin/python -I tools/live2d/live2d_import.py <out root> <zip> [<zip> ...]
    npm run live2d:import            (scans assets/vrm/live2d/incoming/ and assets/vrm/live2d/*.zip)

Each archive is untrusted data:
- it is extracted with Python's zipfile into its own new, empty directory
  (<models root>/<slug>/); nothing in it is ever executed or imported;
- entry names are decoded with the codec the archive was written in (UTF-8 if
  flagged, else CP936 / CP949 / Shift-JIS, whichever decodes every name), and
  any absolute path, `..`, drive letter, or symlink is refused;
- sizes are capped (zip bombs), and files are written without exec bits.

Then it lists the moc3, model3, physics3, cdi3, pose3, textures (with pixel
sizes), expressions, motions, vtube.json hotkeys and parameter mappings, and
items_pinned_to_model.json, and compares each moc3's version with what the
public Cubism Core 5.1.0 loads (moc3 versions 1–5; version 6 needs Core 6).
A report.json is written next to the extracted files. The originals stay
untouched; anything derived (downscaled, recoloured) is built elsewhere.
"""

from __future__ import annotations

import hashlib
import json
import re
import stat
import sys
import unicodedata
import time
import zipfile
from pathlib import Path, PurePosixPath

MAX_TOTAL = 1_500_000_000  # bytes uncompressed per archive
MAX_FILE = 600_000_000
MAX_RATIO = 200  # uncompressed / compressed, per file
MAX_FILES = 5000
CORE_MAX_MOC = 5  # Cubism Core 5.1.0 (csmMocVersion_50)
MOC_NAMES = {1: "3.0", 2: "3.3", 3: "4.0", 4: "4.2", 5: "5.0", 6: "5.3"}
CODECS = ["cp936", "cp949", "shift_jis", "cp437"]


def decode_names(zf: zipfile.ZipFile) -> tuple[list[str], str]:
    """Entry names in their real codec. zipfile decodes non-UTF-8 names as cp437; re-encode and try each codec."""
    infos = zf.infolist()
    if all(info.flag_bits & 0x800 for info in infos):
        return [info.filename for info in infos], "utf-8"
    # Entries flagged UTF-8 are already right; only unflagged ones need a codec guess.
    # (Archives often mix both: plain-ASCII entries carry no flag.)
    flagged = [bool(info.flag_bits & 0x800) for info in infos]
    raw = [None if f else info.filename.encode("cp437") for info, f in zip(infos, flagged)]
    def build(codec: str) -> list[str]:
        return [info.filename if f else b.decode(codec) for info, f, b in zip(infos, flagged, raw)]
    for codec in CODECS:
        try:
            names = build(codec)
        except UnicodeDecodeError:
            continue
        return names, codec if not any(flagged) else f"utf-8+{codec}"
    return build("cp437"), "cp437"


def safe_path(name: str) -> PurePosixPath | None:
    name = name.replace("\\", "/")
    if not name or name.startswith("/") or re.match(r"^[A-Za-z]:", name):
        return None
    path = PurePosixPath(unicodedata.normalize("NFC", name))
    if any(part in ("..", "") for part in path.parts if part != "."):
        return None
    return path


def slug_for(zip_path: Path) -> str:
    stem = zip_path.stem
    ascii_stem = re.sub(r"[^a-z0-9]+", "-", stem.lower()).strip("-")
    if ascii_stem:
        return ascii_stem
    return "model-" + hashlib.sha256(stem.encode("utf-8")).hexdigest()[:8]


def extract(zip_path: Path, dest: Path) -> dict:
    if dest.exists() and any(dest.iterdir()):
        raise SystemExit(f"{dest} is not empty; refusing to extract over it")
    dest.mkdir(parents=True, exist_ok=True)
    written: list[str] = []
    refused: list[str] = []
    total = 0
    with zipfile.ZipFile(zip_path) as zf:
        names, codec = decode_names(zf)
        infos = zf.infolist()
        if len(infos) > MAX_FILES:
            raise SystemExit(f"{zip_path.name}: {len(infos)} entries, over the {MAX_FILES} cap")
        for info, name in zip(infos, names):
            mode = (info.external_attr >> 16) & 0o170000
            if mode == stat.S_IFLNK:
                refused.append(f"{name} (symlink)")
                continue
            path = safe_path(name)
            if path is None:
                refused.append(f"{name} (unsafe path)")
                continue
            if info.is_dir():
                (dest / path).mkdir(parents=True, exist_ok=True)
                continue
            if info.file_size > MAX_FILE or (info.compress_size and info.file_size / info.compress_size > MAX_RATIO and info.file_size > 50_000_000):
                refused.append(f"{name} (size)")
                continue
            total += info.file_size
            if total > MAX_TOTAL:
                raise SystemExit(f"{zip_path.name}: over {MAX_TOTAL} bytes uncompressed")
            target = (dest / path).resolve()
            if not str(target).startswith(str(dest.resolve()) + "/"):
                refused.append(f"{name} (escapes)")
                continue
            target.parent.mkdir(parents=True, exist_ok=True)
            with zf.open(info) as src, open(target, "wb") as out:
                remaining = MAX_FILE
                while chunk := src.read(1 << 20):
                    remaining -= len(chunk)
                    if remaining < 0:
                        raise SystemExit(f"{name}: larger than declared")
                    out.write(chunk)
            target.chmod(0o644)
            written.append(str(path))
    return {"codec": codec, "files": written, "refused": refused, "bytes": total}


def moc_version(path: Path) -> int | None:
    head = path.read_bytes()[:8]
    return head[4] if head[:4] == b"MOC3" else None


def read_json(path: Path) -> dict | list | None:
    try:
        return json.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        return None


def image_size(path: Path) -> list[int] | None:
    # PNG IHDR read by hand: no image decoder runs on untrusted files here.
    head = path.read_bytes()[:24]
    if head[:8] != b"\x89PNG\r\n\x1a\n":
        return None
    return [int.from_bytes(head[16:20], "big"), int.from_bytes(head[20:24], "big")]


def inventory(root: Path) -> dict:
    files = sorted(p for p in root.rglob("*") if p.is_file())
    rel = lambda p: str(p.relative_to(root))  # noqa: E731
    by = lambda suffix: [p for p in files if p.name.lower().endswith(suffix)]  # noqa: E731
    report: dict = {"models": []}
    for model in by(".model3.json"):
        settings = read_json(model) or {}
        refs = settings.get("FileReferences", {}) if isinstance(settings, dict) else {}
        base = model.parent
        moc = base / refs.get("Moc", "") if refs.get("Moc") else None
        version = moc_version(moc) if moc and moc.exists() else None
        textures = []
        for tex in refs.get("Textures", []):
            p = base / tex
            textures.append({"file": tex, "exists": p.exists(), "size": image_size(p) if p.exists() else None, "bytes": p.stat().st_size if p.exists() else 0})
        report["models"].append({
            "model3": rel(model),
            "moc3": rel(moc) if moc else None,
            "mocVersion": version,
            "mocVersionName": MOC_NAMES.get(version or 0, "unknown"),
            "loadsWithCore510": bool(version and version <= CORE_MAX_MOC),
            "textures": textures,
            "physics": refs.get("Physics"),
            "pose": refs.get("Pose"),
            "displayInfo": refs.get("DisplayInfo"),
            "expressions": [e.get("File") for e in refs.get("Expressions", [])],
            "motions": {group: [m.get("File") for m in items] for group, items in refs.get("Motions", {}).items()},
            "groups": settings.get("Groups", []) if isinstance(settings, dict) else [],
        })
    for cdi in by(".cdi3.json"):
        data = read_json(cdi) or {}
        report.setdefault("displayInfo", {})[rel(cdi)] = {
            "parameters": [[p.get("Id"), p.get("Name"), p.get("GroupId")] for p in data.get("Parameters", [])],
            "parts": [[p.get("Id"), p.get("Name")] for p in data.get("Parts", [])],
        }
    for vt in [p for p in files if p.name.lower().endswith("vtube.json")]:
        data = read_json(vt) or {}
        report.setdefault("vtube", {})[rel(vt)] = {
            "name": data.get("Name"),
            "hotkeys": [
                {"name": h.get("Name"), "action": h.get("Action"), "file": h.get("File"), "triggers": h.get("Triggers")}
                for h in data.get("Hotkeys", [])
            ],
            "parameters": [
                {"input": p.get("Input"), "output": p.get("OutputLive2D"), "inRange": [p.get("InputRangeLower"), p.get("InputRangeUpper")], "outRange": [p.get("OutputRangeLower"), p.get("OutputRangeUpper")]}
                for p in data.get("ParameterSettings", [])
            ],
        }
    report["expressions"] = [rel(p) for p in by(".exp3.json")]
    report["motions"] = [rel(p) for p in by(".motion3.json")]
    report["physics"] = [rel(p) for p in by(".physics3.json")]
    report["pose"] = [rel(p) for p in by(".pose3.json")]
    report["pinned"] = [rel(p) for p in files if p.name.lower() == "items_pinned_to_model.json"]
    report["other"] = [rel(p) for p in files if not re.search(r"\.(moc3|json|png)$", p.name.lower())]
    return report


def import_ok(report: dict) -> bool:
    """Every model's moc3 was read and every texture it names exists."""
    models = report.get("models") or []
    return bool(models) and all(
        m.get("mocVersion") is not None and all(t.get("exists") for t in m.get("textures", [])) for m in models
    )


def print_report(report: dict) -> None:
    for m in report["models"]:
        ok = "loads with Core 5.1.0" if m["loadsWithCore510"] else "NEEDS a newer Core"
        print(f"   model {m['model3']}: moc3 v{m['mocVersion']} (Cubism {m['mocVersionName']}) — {ok}")
        for t in m["textures"]:
            print(f"     texture {t['file']}: {t['size']} {t['bytes'] // 1024} KB")
        print(f"     physics {m['physics']}, pose {m['pose']}, expressions {len(m['expressions'])}, motion groups {list(m['motions'])}")
    for name, vt in report.get("vtube", {}).items():
        print(f"   {name}: {len(vt['hotkeys'])} hotkeys, {len(vt['parameters'])} parameter mappings")
    print(f"   exp3 {len(report['expressions'])}, motion3 {len(report['motions'])}, pinned items {report['pinned']}, other {report['other'][:8]}")


def main() -> None:
    if len(sys.argv) < 3:
        sys.exit("usage: live2d_import.py <models root> <zip or folder> [...]")
    out_root = Path(sys.argv[1])
    for arg in sys.argv[2:]:
        src = Path(arg)
        if src.is_dir():
            # A model folder already in place (unpacked by hand): report on it, change nothing.
            print(f"== {src.name} (folder)")
            report = {"folder": src.name, **inventory(src)}
            (src / "report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2))
            print_report(report)
            continue
        slug = slug_for(src)
        dest = out_root / slug
        print(f"== {src.name} -> {dest}")
        sha = hashlib.sha256(src.read_bytes()).hexdigest()
        previous = read_json(dest / "report.json") or {}
        if dest.exists() and any(dest.iterdir()):
            if previous.get("sha256") == sha and import_ok(previous):
                print("   already imported cleanly; skipped")
                continue
            # A broken or outdated import: keep it, moved aside, and unpack again.
            aside = out_root / f"{slug}.previous-{time.strftime('%Y%m%d-%H%M%S')}"
            dest.rename(aside)
            print(f"   earlier import was incomplete; moved it to {aside.name} and unpacking again")
        info = extract(src, dest)
        report = {"archive": src.name, "sha256": sha, "slug": slug, **info, **inventory(dest)}
        (dest / "report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2))
        print(f"   names decoded as {info['codec']}; {len(info['files'])} files; refused: {info['refused'] or 'none'}")
        print_report(report)


if __name__ == "__main__":
    main()
