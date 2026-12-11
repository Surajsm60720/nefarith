#!/usr/bin/env python3
"""The speech models Nefarith needs, in one place: which repos, at which
revision, where they live, and whether they are all there.

serve.py reads the ids and the cache location from here, so the server, this
CLI, the Mac app and the hub never disagree about what to download.

  python services/voice/models.py status   [--json]
  python services/voice/models.py download [--model KEY] [--json]
  python services/voice/models.py verify   [--model KEY] [--load] [--offline] [--json]

There is one set of models. `--pack` (light, expressive, all) is still accepted
from older callers and means that same set.

Run it with the voice venv's Python (`npm run voices` finds it). `status` needs
only the standard library, so any Python 3.9+ can answer it.

Where things live: NEF_KOKORO_HOME, else <repo>/tmp/kokoro (names kept from an
earlier voice model, so existing downloads stay where they are). Weights go to
<root>/hf-home/hub (HF_HOME / HF_HUB_CACHE when set). What each model should
contain (file names, sizes, revision) is recorded at download time in
<root>/voice-models.json, so `verify` works offline.

The designed voice references (<root>/../voices/*.wav) are not models. Nothing
here deletes or rewrites them; status only reports whether they are there.
"""

from __future__ import annotations

import argparse
import contextlib
import fnmatch
import hashlib
import json
import os
import shutil
import sys
import threading
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

CODE_ROOT = Path(__file__).resolve().parent
REPO_ROOT = CODE_ROOT.parents[1]
MANIFEST_NAME = "voice-models.json"
# The pinned models' exact file lists and sizes, so status and verify know them
# before anything is downloaded, without a network.
MODELS_LOCK = CODE_ROOT / "models.lock.json"

# The same patterns mlx-audio downloads by default (mlx_audio.utils.DEFAULT_ALLOW_PATTERNS),
# so the CLI fetches exactly what the server would. A test keeps them in step.
ALLOW_PATTERNS = (
    "*.json",
    "*.safetensors",
    "*.py",
    "*.model",
    "*.tiktoken",
    "*.txt",
    "*.jinja",
    "*.jsonl",
    "*.yaml",
    "*.npz",
    "*.pth",
)

# Accepted for compatibility; every name means the one set of models.
PACKS = ("light", "expressive", "all")
# The companions whose Qwen voices are cloned from a saved reference.
CAST_KEYS = ("nef", "yuri", "capella", "amethyst", "sonora")


@dataclass(frozen=True)
class Model:
    key: str
    title: str
    role: str
    kind: str  # "tts", "stt" or "speaker"
    default_repo: str
    # Pinned so a reinstall sounds the same. An override of the repo drops the pin
    # unless its revision is overridden too.
    default_revision: str
    repo_env: str
    revision_env: str
    approx_bytes: int
    # Where the files come from: Hugging Face, or ModelScope for a model that is
    # published only there. Either way they land in the same hub-cache layout.
    source: str = "hf"
    # Which repo files to fetch (default: the patterns mlx-audio fetches) and which
    # must be there for the model to count as installed.
    files: Tuple[str, ...] = ()
    required: Tuple[str, ...] = ("config.json", "*.safetensors")

    @property
    def repo(self) -> str:
        return os.environ.get(self.repo_env, "").strip() or self.default_repo

    @property
    def revision(self) -> Optional[str]:
        override = os.environ.get(self.revision_env, "").strip()
        if override:
            return override
        return self.default_revision if self.repo == self.default_repo else None


MODELS = (
    Model(
        key="qwen-design",
        title="Voice design (Qwen3-TTS)",
        role="Designs each companion's voice from her description. Needed only when a voice has to be made.",
        kind="tts",
        default_repo="mlx-community/Qwen3-TTS-12Hz-1.7B-VoiceDesign-6bit",
        default_revision="ffc6545dc9cb086950aa46c6cd3db490e6ece3e1",
        repo_env="NEF_QWEN_MODEL",
        revision_env="NEF_QWEN_REVISION",
        approx_bytes=2_696_097_224,
    ),
    Model(
        key="qwen-clone",
        title="English voices (Qwen3-TTS)",
        role="Speaks every English reply in her designed voice, with moods.",
        kind="tts",
        default_repo="mlx-community/Qwen3-TTS-12Hz-0.6B-Base-4bit",
        default_revision="0d6bb6fe33f92d47a507e23b9148940e8366ab5b",
        repo_env="NEF_QWEN_CLONE_MODEL",
        revision_env="NEF_QWEN_CLONE_REVISION",
        approx_bytes=1_711_326_079,
    ),
    Model(
        key="irodori",
        title="Japanese voices (Irodori-TTS)",
        role="Speaks every Japanese reply, in each companion's Japanese voice.",
        kind="tts",
        default_repo="mlx-community/Irodori-TTS-v4.1-Small-MF-8bit",
        default_revision="76e6b18f9889e4cf50d90f7df91d9b6f56e23c3f",
        repo_env="NEF_IRODORI_MODEL",
        revision_env="NEF_IRODORI_REVISION",
        approx_bytes=1_466_863_177,
    ),
    Model(
        key="qwen-asr",
        title="Speech recognition (Qwen3-ASR)",
        role="Turns what you say into text, on this machine.",
        kind="stt",
        default_repo="mlx-community/Qwen3-ASR-0.6B-8bit",
        default_revision="89e96d92ba34aca20b3e29fb10cc284097d1219f",
        repo_env="NEF_STT_MODEL",
        revision_env="NEF_STT_REVISION",
        approx_bytes=1_010_771_234,
    ),
    Model(
        key="speaker",
        title="Voice recognition (CAM++)",
        role="Tells your voice from other people's, once you've enrolled it.",
        kind="speaker",
        # 3D-Speaker's CAM++ trained on large Chinese and English speaker sets
        # (Apache-2.0); published on ModelScope only. Picked in a bake-off on
        # English and Japanese speech (speaker_id.py).
        default_repo="iic/speech_campplus_sv_zh_en_16k-common_advanced",
        default_revision="8f015938038d619e4e94227f320c6c78e5321315",  # tag v1.0.0
        repo_env="NEF_SPEAKER_MODEL",
        revision_env="NEF_SPEAKER_REVISION",
        approx_bytes=28_045_227,
        source="modelscope",
        files=("campplus_cn_en_common.pt", "configuration.json"),
        required=("campplus_cn_en_common.pt",),
    ),
)
MODELS_BY_KEY = {m.key: m for m in MODELS}


def model(key: str) -> Model:
    return MODELS_BY_KEY[key]


# ---------------------------------------------------------------------------
# Where things live


def cache_root() -> Path:
    raw = os.environ.get("NEF_KOKORO_HOME", "").strip()
    return Path(raw).expanduser() if raw else REPO_ROOT / "tmp" / "kokoro"


def configure_cache(create: bool = True) -> Path:
    """Create the root and point Hugging Face at it (unless HF_HOME/HF_HUB_CACHE are
    already set). Call before importing huggingface_hub or mlx_audio."""
    root = cache_root()
    if create:
        root.mkdir(parents=True, exist_ok=True)
    os.environ.setdefault("HF_HOME", str(root / "hf-home"))
    os.environ.setdefault("HF_HUB_CACHE", str(root / "hf-home" / "hub"))
    return root


def hub_cache() -> Path:
    if os.environ.get("HF_HUB_CACHE"):
        return Path(os.environ["HF_HUB_CACHE"]).expanduser()
    if os.environ.get("HF_HOME"):
        return Path(os.environ["HF_HOME"]).expanduser() / "hub"
    return cache_root() / "hf-home" / "hub"


def voices_dir(root: Optional[Path] = None) -> Path:
    """Saved voice references (serve.py VOICES_DIR). Never written or removed here."""
    return (root or cache_root()).parent / "voices"


def model_folder(m: Model) -> Path:
    return hub_cache() / ("models--" + m.repo.replace("/", "--"))


# ---------------------------------------------------------------------------
# Voice references (read-only)


def reference_name(key: str, description: str, target_hz: float = 0.0) -> str:
    """File name serve.py saves a designed voice under. Changing this formula would
    make every companion's voice be designed again, so it is tested."""
    digest = hashlib.sha1(f"{description}|{target_hz:.0f}".encode()).hexdigest()[:10]
    safe_key = "".join(ch for ch in key if ch.isalnum() or ch in "-_")[:40] or "voice"
    return f"{safe_key}-{digest}.wav"


def designs_from(data: Any) -> List[Dict[str, Any]]:
    """Accept [{key, description, pitchHz}] or {designs: [...]}."""
    items = data.get("designs") if isinstance(data, dict) else data
    out = []
    for item in items or []:
        if not isinstance(item, dict) or not item.get("key"):
            continue
        try:
            pitch = float(item.get("pitchHz") or 0)
        except (TypeError, ValueError):
            pitch = 0.0
        out.append({"key": str(item["key"]), "description": str(item.get("description") or ""), "pitchHz": pitch})
    return out


def references(root: Path, designs: Optional[List[Dict[str, Any]]] = None) -> Dict[str, Any]:
    """Which companions have a saved voice. With the hub's designs the check is
    exact (the file the server would use); without, any saved clip for her counts."""
    folder = voices_dir(root)
    rows = []
    if designs:
        for d in designs:
            name = reference_name(d["key"], d["description"], d["pitchHz"])
            rows.append({"key": d["key"], "file": name, "present": (folder / name).is_file()})
    else:
        for key in CAST_KEYS:
            found = sorted(folder.glob(f"{key}-*.wav")) if folder.is_dir() else []
            rows.append({"key": key, "file": found[-1].name if found else None, "present": bool(found)})
    return {
        "path": str(folder),
        "exact": bool(designs),
        "present": sum(1 for r in rows if r["present"]),
        "expected": len(rows),
        "missing": [r["key"] for r in rows if not r["present"]],
        "items": rows,
    }


def designs_from_hub(url: str, timeout: float = 1.5) -> Optional[List[Dict[str, Any]]]:
    import urllib.request

    try:
        with urllib.request.urlopen(url.rstrip("/") + "/api/voice/designs", timeout=timeout) as res:
            return designs_from(json.loads(res.read().decode("utf-8"))) or None
    except Exception:  # noqa: BLE001 — the hub is optional here
        return None


# ---------------------------------------------------------------------------
# Manifest: what each model should contain, recorded at download time


def manifest_path(root: Path) -> Path:
    return root / MANIFEST_NAME


def load_manifest(root: Path) -> Dict[str, Any]:
    try:
        data = json.loads(manifest_path(root).read_text("utf-8"))
        if isinstance(data, dict):
            data.setdefault("models", {})
            data.setdefault("checks", {})
            return data
    except (OSError, ValueError):
        pass
    return {"version": 1, "models": {}, "checks": {}}


def save_manifest(root: Path, data: Dict[str, Any]) -> None:
    path = manifest_path(root)
    tmp = path.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(data, indent=2, sort_keys=True) + "\n", "utf-8")
    os.replace(tmp, path)


_bundled: Optional[Dict[str, Any]] = None


def bundled_models() -> Dict[str, Any]:
    global _bundled
    if _bundled is None:
        try:
            _bundled = json.loads(MODELS_LOCK.read_text("utf-8")).get("models", {})
        except (OSError, ValueError):
            _bundled = {}
    return _bundled


def manifest_entry(m: Model, manifest: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """What the model should contain: recorded at download, else the bundled lock
    (pinned revisions only)."""
    for source in (manifest.get("models", {}), bundled_models() if m.revision else {}):
        entry = source.get(m.repo)
        if not isinstance(entry, dict) or not isinstance(entry.get("files"), dict):
            continue
        if m.revision and entry.get("revision") != m.revision:
            continue
        return entry
    return None


def wanted(path: str, m: Optional[Model] = None) -> bool:
    return any(fnmatch.fnmatch(path, p) for p in ((m.files if m else ()) or ALLOW_PATTERNS))


MODELSCOPE_API = "https://modelscope.cn/api/v1/models"


def modelscope_url(m: Model, path: str, revision: str) -> str:
    from urllib.parse import quote

    return f"{MODELSCOPE_API}/{m.repo}/repo?Revision={quote(revision)}&FilePath={quote(path)}"


def fetch_modelscope_entry(m: Model) -> Dict[str, Any]:
    """The file list for a ModelScope model's revision, with sizes and sha256."""
    import urllib.request
    from urllib.parse import quote

    revision = m.revision or "master"
    url = f"{MODELSCOPE_API}/{m.repo}/repo/files?Revision={quote(revision)}&Recursive=true"
    with urllib.request.urlopen(url, timeout=30) as res:
        data = json.loads(res.read().decode("utf-8"))
    files = {}
    for f in ((data.get("Data") or {}).get("Files") or []):
        if f.get("Type") != "blob" or not wanted(f.get("Path", ""), m):
            continue
        files[f["Path"]] = {"size": int(f.get("Size") or 0), "blob": f.get("Sha256")}
    if not files:
        raise RuntimeError(f"{m.repo} has no model files at {revision}")
    return {"revision": revision, "files": files, "fetchedAt": now_iso()}


def fetch_entry(m: Model) -> Dict[str, Any]:
    """The file list for the model's revision, with sizes, from Hugging Face (or ModelScope)."""
    if m.source == "modelscope":
        return fetch_modelscope_entry(m)
    from huggingface_hub import HfApi

    info = HfApi().model_info(m.repo, revision=m.revision, files_metadata=True, timeout=30)
    files = {}
    for s in info.siblings or []:
        if not wanted(s.rfilename, m):
            continue
        lfs = getattr(s, "lfs", None)
        sha = (lfs.get("sha256") if isinstance(lfs, dict) else getattr(lfs, "sha256", None)) if lfs else None
        files[s.rfilename] = {"size": int(s.size or 0), "blob": sha or s.blob_id}
    if not files:
        raise RuntimeError(f"{m.repo} has no model files at {m.revision or 'main'}")
    return {"revision": info.sha, "files": files, "fetchedAt": now_iso()}


def now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


# ---------------------------------------------------------------------------
# Looking at what's on disk (stdlib only)


@dataclass
class Inspection:
    state: str  # installed | partial | missing | different
    bytes_done: int = 0
    bytes_total: int = 0
    size_known: bool = False
    revision: Optional[str] = None
    installed_revisions: List[str] = field(default_factory=list)
    snapshot: Optional[Path] = None
    problems: List[Dict[str, Any]] = field(default_factory=list)


def _read(path: Path) -> Optional[str]:
    try:
        return path.read_text("utf-8").strip() or None
    except OSError:
        return None


def _file_size(path: Path) -> Optional[int]:
    try:
        return path.stat().st_size if path.is_file() else None
    except OSError:
        return None


def inspect_model(m: Model, manifest: Dict[str, Any]) -> Inspection:
    folder = model_folder(m)
    snaps_dir = folder / "snapshots"
    installed = sorted(p.name for p in snaps_dir.iterdir() if p.is_dir()) if snaps_dir.is_dir() else []
    entry = manifest_entry(m, manifest)
    rev = m.revision or (entry or {}).get("revision") or _read(folder / "refs" / "main") or (installed[-1] if installed else None)
    snap = snaps_dir / rev if rev else None
    blobs = folder / "blobs"
    incomplete = sorted(blobs.glob("*.incomplete")) if blobs.is_dir() else []
    out = Inspection(state="missing", revision=rev, installed_revisions=installed, snapshot=snap)

    known_blobs = set()
    if entry:
        out.size_known = True
        for path, meta in sorted(entry["files"].items()):
            size = int(meta.get("size") or 0)
            out.bytes_total += size
            have = _file_size(snap / path) if snap else None
            if have is None:
                # hf_hub writes <etag>.incomplete, or <etag>.<random>.incomplete
                parts = [p for p in incomplete if meta.get("blob") and p.name.startswith(f"{meta['blob']}.")]
                partial = max((_file_size(p) or 0 for p in parts), default=None)
                out.bytes_done += min(partial or 0, size)
                out.problems.append({"file": path, "problem": "unfinished" if parts else "missing", "size": size, "have": partial or 0})
                known_blobs.update(p.name for p in parts)
            elif have != size:
                out.bytes_done += min(have, size)
                out.problems.append({"file": path, "problem": "wrong-size", "size": size, "have": have})
            else:
                out.bytes_done += size
    elif snap and snap.is_dir():
        for p in snap.rglob("*"):
            size = _file_size(p)
            if size is not None:
                out.bytes_done += size
        out.bytes_total = max(out.bytes_done, m.approx_bytes)
    else:
        out.bytes_total = m.approx_bytes
    if not entry:
        out.bytes_done += sum(_file_size(p) or 0 for p in incomplete)

    # With a file list, a leftover .incomplete beside a finished file is harmless.
    for p in incomplete if not entry else []:
        if p.name not in known_blobs:
            out.problems.append({"file": p.name, "problem": "unfinished", "size": 0, "have": _file_size(p) or 0})
    out.problems = _dedupe(out.problems)

    has_snapshot = bool(snap and snap.is_dir() and any(snap.iterdir()))
    essentials = has_snapshot
    for pattern in m.required:
        present = has_snapshot and (any(snap.rglob(pattern)) if "*" in pattern else (snap / pattern).is_file())
        if has_snapshot and not present:
            out.problems.append({"file": pattern, "problem": "missing", "size": 0, "have": 0})
        essentials = essentials and present
    out.problems = _dedupe(out.problems)

    if essentials and not out.problems:
        out.state = "installed"
    elif (out.bytes_done > 0 and has_snapshot) or (incomplete and not entry) or known_blobs:
        out.state = "partial"
    elif m.revision and any(r != m.revision for r in installed):
        out.state = "different"
    else:
        out.state = "missing"
    if out.state == "installed" and not out.size_known:
        out.bytes_total = out.bytes_done
    return out


def _dedupe(problems: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    seen, out = set(), []
    for p in problems:
        k = (p["file"], p["problem"])
        if k not in seen:
            seen.add(k)
            out.append(p)
    return out


def describe_problem(m: Model, insp: Inspection) -> Optional[str]:
    """The first thing wrong, in plain words."""
    if insp.state == "installed":
        return None
    if insp.state == "missing":
        return "Not downloaded."
    if insp.state == "different":
        have = ", ".join(r[:7] for r in insp.installed_revisions)
        return f"A different version is downloaded ({have}); this needs {str(m.revision)[:7]}."
    for p in insp.problems:
        if p["problem"] == "wrong-size":
            return f"{p['file']} is {fmt_bytes(p['have'])} but should be {fmt_bytes(p['size'])}."
    missing = [p for p in insp.problems if p["problem"] == "missing"]
    unfinished = [p for p in insp.problems if p["problem"] == "unfinished"]
    if unfinished:
        return f"A download didn't finish ({len(unfinished)} file{'s' if len(unfinished) != 1 else ''})."
    if missing:
        names = ", ".join(p["file"] for p in missing[:2]) + (f" and {len(missing) - 2} more" if len(missing) > 2 else "")
        return f"Missing {names}."
    return "Partly downloaded."


# ---------------------------------------------------------------------------
# status


def status(designs: Optional[List[Dict[str, Any]]] = None) -> Dict[str, Any]:
    root = configure_cache(create=False)  # looking never creates folders
    manifest = load_manifest(root)
    items = []
    for m in MODELS:
        insp = inspect_model(m, manifest)
        check = manifest.get("checks", {}).get(m.repo)
        if not (isinstance(check, dict) and check.get("revision") == insp.revision and insp.state == "installed"):
            check = None
        items.append(
            {
                "key": m.key,
                "kind": "model",
                "title": m.title,
                "role": m.role,
                "repo": m.repo,
                "revision": m.revision,
                "pinned": m.revision is not None,
                "state": insp.state,
                "reason": describe_problem(m, insp),
                "bytesDone": insp.bytes_done,
                "bytesTotal": insp.bytes_total,
                "sizeKnown": insp.size_known,
                "installedRevisions": insp.installed_revisions,
                "path": str(model_folder(m)),
                "check": check,
            }
        )
    existing = root
    while not existing.exists() and existing != existing.parent:
        existing = existing.parent
    try:
        free = shutil.disk_usage(existing).free
    except OSError:
        free = None
    return {
        "root": str(root),
        "hubCache": str(hub_cache()),
        "manifest": str(manifest_path(root)),
        "python": sys.executable,
        "venv": sys.prefix != getattr(sys, "base_prefix", sys.prefix),
        "diskFree": free,
        "items": items,
        "references": references(root, designs),
    }


# ---------------------------------------------------------------------------
# verify


def load_test(m: Model, snapshot: Path) -> Dict[str, Any]:
    """Load the model from its snapshot folder (no network) and make it work once."""
    import gc

    import numpy as np

    started = time.perf_counter()
    loaded = None
    # Libraries print progress; keep stdout clean for --json.
    quiet = contextlib.redirect_stdout(sys.stderr)
    quiet.__enter__()
    try:
        if m.kind == "speaker":
            sys.path.insert(0, str(CODE_ROOT))
            import speaker_id

            loaded = speaker_id.load(Path(snapshot) / m.required[0])
            load_s = time.perf_counter() - started
            t = np.arange(16000) / 16000
            vec = loaded.embed((0.3 * np.sin(2 * np.pi * 180 * t) * (np.sin(2 * np.pi * 3 * t) > 0)).astype(np.float32))
            if vec.size != loaded.dim or not np.isfinite(vec).all():
                raise RuntimeError("made a bad embedding")
            total = time.perf_counter() - started
            return {"ok": True, "seconds": round(total, 1), "loadSeconds": round(load_s, 1), "detail": f"embedded 1 s of sound ({vec.size} values)"}
        from mlx_audio.utils import get_model_name_parts

        # A Path never touches the network; the name parts pick the architecture
        # exactly as loading by repo id (what serve.py does) would.
        named = {"model_name_parts": get_model_name_parts(m.repo)}
        if m.kind == "stt":
            from mlx_audio.stt.utils import load_model as load_stt

            loaded = load_stt(Path(snapshot), **named)
            load_s = time.perf_counter() - started
            kwargs = {} if "whisper" in m.repo.lower() else {"language": "English"}
            result = loaded.generate(np.zeros(16000, dtype=np.float32), **kwargs)
            detail = "transcribed 1 s of silence" if result is not None else "no result"
        else:
            from mlx_audio.tts.utils import load_model as load_tts

            loaded = load_tts(Path(snapshot), **named)
            load_s = time.perf_counter() - started
            if hasattr(loaded, "generate_voice_design") and m.key == "qwen-design":
                gen = loaded.generate_voice_design(text="Hi.", instruct="A calm young woman.", language="English", max_tokens=48)
            else:
                gen = loaded.generate(text="Hi.", lang_code="english", max_tokens=48)
            samples = sum(int(np.asarray(r.audio).size) for r in gen)
            rate = int(getattr(loaded, "sample_rate", None) or 24000)
            if samples == 0:
                raise RuntimeError("made no audio")
            detail = f"made {samples / rate:.1f} s of audio"
        total = time.perf_counter() - started
        return {"ok": True, "seconds": round(total, 1), "loadSeconds": round(load_s, 1), "detail": detail}
    except Exception as exc:  # noqa: BLE001 — reported, not raised
        return {"ok": False, "seconds": round(time.perf_counter() - started, 1), "detail": f"{type(exc).__name__}: {exc}"}
    finally:
        quiet.__exit__(None, None, None)
        loaded = None  # noqa: F841
        gc.collect()
        try:
            import mlx.core as mx

            mx.clear_cache()
        except Exception:  # noqa: BLE001
            pass


def verify_model(m: Model, root: Path, manifest: Dict[str, Any], load: bool = False, offline: bool = False) -> Dict[str, Any]:
    note = None
    if manifest_entry(m, manifest) is None and not offline and (model_folder(m) / "snapshots").is_dir():
        try:
            manifest["models"][m.repo] = fetch_entry(m)
            save_manifest(root, manifest)
        except Exception as exc:  # noqa: BLE001
            note = f"Couldn't get the file list from Hugging Face ({type(exc).__name__}), so sizes weren't checked."
    insp = inspect_model(m, manifest)
    reason = describe_problem(m, insp)
    if insp.state == "installed" and not insp.size_known and note is None:
        note = "Sizes weren't checked: no file list was recorded for this model."
    loaded = None
    if load and insp.state == "installed" and insp.snapshot is not None:
        loaded = load_test(m, insp.snapshot)
        if not loaded["ok"]:
            reason = f"Didn't load: {loaded['detail']}"
    ok = insp.state == "installed" and (loaded is None or loaded["ok"])
    result = {
        "key": m.key,
        "repo": m.repo,
        "revision": insp.revision,
        "ok": ok,
        "state": insp.state,
        "reason": reason,
        "note": note,
        "sizeKnown": insp.size_known,
        "bytesDone": insp.bytes_done,
        "bytesTotal": insp.bytes_total,
        "problems": insp.problems,
        "load": loaded,
    }
    check = {"ok": ok, "at": now_iso(), "revision": insp.revision, "loaded": bool(loaded and loaded["ok"]), "reason": reason}
    if loaded:
        check["seconds"] = loaded["seconds"]
    manifest.setdefault("checks", {})[m.repo] = check
    save_manifest(root, manifest)
    return result


def verify(keys: Optional[List[str]] = None, load: bool = False, offline: bool = False) -> Dict[str, Any]:
    root = configure_cache()
    manifest = load_manifest(root)
    items = [verify_model(m, root, manifest, load=load, offline=offline) for m in selected(keys)]
    return {"root": str(root), "ok": all(i["ok"] for i in items), "items": items}


def selected(keys: Optional[List[str]] = None) -> List[Model]:
    if keys:
        unknown = [k for k in keys if k not in MODELS_BY_KEY]
        if unknown:
            raise SystemExit(f"Unknown model: {', '.join(unknown)}. Known: {', '.join(MODELS_BY_KEY)}")
        return [MODELS_BY_KEY[k] for k in keys]
    return list(MODELS)


# ---------------------------------------------------------------------------
# download


Emit = Callable[[Dict[str, Any]], None]


def repair_broken(m: Model, insp: Inspection, entry: Dict[str, Any]) -> List[str]:
    """Remove this model's files that are the wrong size, and links left pointing at
    nothing, so they download again. Unfinished downloads are left to resume.

    A snapshot file links to the model's blobs/<etag>, which (hf_hub 1.x+) may link
    on to a shared store at <hub>/blobs/xx/<hash>. Only files inside the hub cache
    are removed, and only when their size is wrong."""
    cache = hub_cache().resolve()
    folder = model_folder(m)
    removed = []
    for path, meta in entry["files"].items():
        size = int(meta.get("size") or 0)
        chain = [p for p in (insp.snapshot / path if insp.snapshot else None, folder / "blobs" / str(meta.get("blob") or "-")) if p is not None]
        bad = [p for p in chain if _file_size(p) not in (None, size)]
        dangling = [p for p in chain if p.is_symlink() and not p.exists()]
        if not (bad or dangling):
            continue
        try:
            for p in chain:
                if not (p.is_symlink() or p.exists()):
                    continue
                target = p.resolve()
                if p in bad or p in dangling:
                    p.unlink()
                if target != p and cache in target.parents and _file_size(target) not in (None, size):
                    target.unlink()
            removed.append(path)
        except OSError:
            pass
    return removed


def clear_leftovers(m: Model, manifest: Dict[str, Any]) -> None:
    """Drop .incomplete files left beside finished files (an earlier, interrupted
    download that hf_hub then finished under another temporary name)."""
    insp = inspect_model(m, manifest)
    unfinished = {p["file"] for p in insp.problems if p["problem"] in ("unfinished", "missing")}
    entry = manifest_entry(m, manifest) or {"files": {}}
    blobs = model_folder(m) / "blobs"
    for path, meta in entry["files"].items():
        if path in unfinished or not meta.get("blob"):
            continue
        for leftover in blobs.glob(f"{meta['blob']}.*incomplete"):
            try:
                leftover.unlink()
            except OSError:
                pass


def byte_meter():
    """A silent progress-bar class for snapshot_download that counts the bytes
    written to disk (its "reconstruct" bar) across all files."""
    from huggingface_hub.utils import tqdm as hf_tqdm

    class Meter(hf_tqdm):  # type: ignore[misc, valid-type]
        written = 0  # bytes put together on disk
        transferred = 0  # bytes off the network; Xet reports these first

        def __init__(self, *args: Any, **kwargs: Any) -> None:
            self._bar = kwargs.get("name")
            kwargs["disable"] = True
            super().__init__(*args, **kwargs)

        def update(self, n: Any = 1) -> Any:
            if n and self._bar == "huggingface_hub.snapshot_download":
                Meter.written += int(n)
            elif n and self._bar == "huggingface_hub.snapshot_download.transfer":
                Meter.transferred += int(n)
            return super().update(n)

        @classmethod
        def done(cls) -> int:
            return max(cls.written, cls.transferred)

    return Meter


def download_model(m: Model, root: Path, manifest: Dict[str, Any], emit: Emit) -> Dict[str, Any]:
    def progress(phase: str, insp: Optional[Inspection] = None, **extra: Any) -> None:
        insp = insp or inspect_model(m, manifest)
        emit({"event": "progress", "model": m.key, "repo": m.repo, "phase": phase,
              "bytesDone": insp.bytes_done, "bytesTotal": insp.bytes_total, **extra})

    progress("metadata")
    manifest["models"][m.repo] = fetch_entry(m)
    save_manifest(root, manifest)
    entry = manifest["models"][m.repo]

    insp = inspect_model(m, manifest)
    if insp.state == "installed":
        progress("downloaded", insp)
    else:
        fixed = repair_broken(m, insp, entry)
        if fixed:
            progress("repairing", files=fixed)
        box: Dict[str, Any] = {}
        meter = byte_meter()
        start = inspect_model(m, manifest).bytes_done

        def run() -> None:
            try:
                if m.source == "modelscope":
                    modelscope_download(m, entry)
                    return
                from huggingface_hub import snapshot_download

                snapshot_download(m.repo, revision=entry["revision"], allow_patterns=list(m.files or ALLOW_PATTERNS),
                                  cache_dir=str(hub_cache()), tqdm_class=meter)
            except BaseException as exc:  # noqa: BLE001 — reported below
                box["error"] = exc

        worker = threading.Thread(target=run, name=f"download-{m.key}", daemon=True)
        worker.start()
        shown = 0
        while worker.is_alive():
            worker.join(0.5)
            # Xet writes a file whole at the end, so the disk alone shows no progress
            # inside a big file; the download's own byte count does.
            now = inspect_model(m, manifest)
            shown = max(shown, min(now.bytes_total, max(now.bytes_done, start + meter.done())))
            now.bytes_done = shown
            progress("downloading", now)
        if "error" in box:
            exc = box["error"]
            progress("failed", reason=f"{type(exc).__name__}: {exc}")
            return {"key": m.key, "repo": m.repo, "revision": entry["revision"], "ok": False, "state": "partial",
                    "reason": f"Download stopped: {type(exc).__name__}: {exc}", "note": None, "sizeKnown": True,
                    "bytesDone": 0, "bytesTotal": 0, "problems": [], "load": None}
    if m.revision:
        # Tools that load by name without a revision still get the pinned files.
        refs = model_folder(m) / "refs"
        refs.mkdir(parents=True, exist_ok=True)
        (refs / "main").write_text(m.revision)
    clear_leftovers(m, manifest)
    progress("verifying")
    result = verify_model(m, root, manifest, offline=True)
    progress("done" if result["ok"] else "failed", reason=result["reason"])
    return result


def modelscope_download(m: Model, entry: Dict[str, Any]) -> None:
    """Fetch a ModelScope model's files into the same layout huggingface_hub uses
    (blobs/<sha256>, snapshots/<revision>/<file> -> blob), checking each file's
    size and sha256. Writes blobs/<sha256>.incomplete first, so a stopped
    download shows as unfinished and nothing half-written is ever used."""
    import urllib.request

    folder = model_folder(m)
    blobs = folder / "blobs"
    snap = folder / "snapshots" / entry["revision"]
    blobs.mkdir(parents=True, exist_ok=True)
    for path, meta in sorted(entry["files"].items()):
        size, sha = int(meta.get("size") or 0), str(meta.get("blob") or "")
        if not sha:
            raise RuntimeError(f"{path} has no checksum to verify")
        target = snap / path
        if _file_size(target) == size:
            continue
        blob = blobs / sha
        if _file_size(blob) != size:
            part = blobs / f"{sha}.incomplete"
            digest = hashlib.sha256()
            with urllib.request.urlopen(modelscope_url(m, path, entry["revision"]), timeout=60) as res, part.open("wb") as out:
                while True:
                    chunk = res.read(1 << 20)
                    if not chunk:
                        break
                    digest.update(chunk)
                    out.write(chunk)
            if part.stat().st_size != size or digest.hexdigest() != sha:
                part.unlink()
                raise RuntimeError(f"{path} didn't match its published size and checksum")
            os.replace(part, blob)
        target.parent.mkdir(parents=True, exist_ok=True)
        if target.is_symlink() or target.exists():
            target.unlink()
        target.symlink_to(os.path.relpath(blob, target.parent))


def weights_file(m: Model) -> Path:
    """The file a non-mlx model (the speaker model) loads, at its pinned revision."""
    rev = m.revision or _read(model_folder(m) / "refs" / "main") or "main"
    return model_folder(m) / "snapshots" / rev / m.required[0]


def download(keys: Optional[List[str]], emit: Emit) -> Dict[str, Any]:
    root = configure_cache()
    manifest = load_manifest(root)
    items = []
    for m in selected(keys):
        try:
            items.append(download_model(m, root, manifest, emit))
        except Exception as exc:  # noqa: BLE001 — one model failing shouldn't stop the rest
            reason = f"{type(exc).__name__}: {exc}"
            emit({"event": "progress", "model": m.key, "repo": m.repo, "phase": "failed", "bytesDone": 0, "bytesTotal": 0, "reason": reason})
            items.append({"key": m.key, "repo": m.repo, "revision": m.revision, "ok": False, "state": "missing",
                          "reason": f"Couldn't download: {reason}", "note": None, "sizeKnown": False,
                          "bytesDone": 0, "bytesTotal": 0, "problems": [], "load": None})
    return {"root": str(root), "ok": all(i["ok"] for i in items), "items": items}


# ---------------------------------------------------------------------------
# Output


def fmt_bytes(n: Optional[float]) -> str:
    if n is None:
        return "?"
    n = float(n)
    for unit in ("B", "KB", "MB", "GB", "TB"):
        if abs(n) < 1000 or unit == "TB":
            return f"{n:.0f} {unit}" if unit in ("B", "KB") or n >= 100 else f"{n:.1f} {unit}"
        n /= 1000
    return f"{n:.1f} TB"


STATE_WORDS = {"installed": "installed", "partial": "partly downloaded", "missing": "missing", "different": "different version"}


def print_status(s: Dict[str, Any]) -> None:
    print(f"Voice files in {s['root']}  ({fmt_bytes(s['diskFree'])} free)")
    for i in s["items"]:
        state = STATE_WORDS.get(i["state"], i["state"])
        if i["state"] == "partial":
            size = f"{fmt_bytes(i['bytesDone'])} of {fmt_bytes(i['bytesTotal'])}"
        elif i["state"] == "installed":
            size = fmt_bytes(i["bytesDone"])
        else:
            size = f"about {fmt_bytes(i['bytesTotal'])}"
        check = i.get("check")
        checked = ""
        if check:
            checked = ("checked" + (", loads" if check.get("loaded") else "")) if check.get("ok") else f"check failed: {check.get('reason')}"
        print(f"  {i['title']:<34} {state:<18} {size:<20} {checked}".rstrip())
        if i["state"] not in ("installed",) and i.get("reason") and i["state"] != "missing":
            print(f"      {i['reason']}")
    r = s["references"]
    line = f"Saved voices: {r['present']} of {r['expected']} in {r['path']}"
    if r["missing"]:
        line += f"\n  Missing for {', '.join(r['missing'])}: a new voice will be designed the first time she speaks, and it will sound different."
    if not r["exact"]:
        line += "\n  (Start the hub for an exact check against each companion's description.)"
    print(line)


def print_verify(v: Dict[str, Any]) -> None:
    for i in v["items"]:
        mark = "ok  " if i["ok"] else "FAIL"
        line = f"{mark} {i['key']:<12} {i['repo'] or ''}"
        print(line.rstrip())
        if i.get("reason"):
            print(f"       {i['reason']}")
        for p in (i.get("problems") or [])[:6]:
            print(f"       - {p['file']}: {p['problem']} ({fmt_bytes(p['have'])} of {fmt_bytes(p['size'])})")
        if i.get("note"):
            print(f"       {i['note']}")
        if i.get("load"):
            ld = i["load"]
            print(f"       load: {'ok' if ld['ok'] else 'failed'} in {ld['seconds']} s — {ld['detail']}")
    print("All good." if v["ok"] else "Something needs fixing: npm run voices:download repairs it.")


def plain_emitter() -> Emit:
    last = {"t": 0.0, "key": None, "phase": None}

    def emit(e: Dict[str, Any]) -> None:
        now = time.monotonic()
        total = e.get("bytesTotal") or 0
        pct = int(100 * e["bytesDone"] / total) if total else -1
        changed = (e["model"], e["phase"]) != (last["key"], last["phase"])
        if not changed and (pct == last.get("pct") and now - last["t"] < 30 or now - last["t"] < 2):
            return
        last.update(t=now, key=e["model"], phase=e["phase"], pct=pct)
        pct = f" {100 * e['bytesDone'] / total:.0f}%" if total else ""
        size = f" ({fmt_bytes(e['bytesDone'])} of {fmt_bytes(total)})" if total else ""
        extra = f" {e['reason']}" if e.get("reason") else ""
        print(f"{e['model']}: {e['phase']}{pct}{size}{extra}", flush=True)

    return emit


def json_emitter(e: Dict[str, Any]) -> None:
    print(json.dumps(e), flush=True)


def read_designs(arg: Optional[str], hub: Optional[str]) -> Optional[List[Dict[str, Any]]]:
    if arg:
        raw = sys.stdin.read() if arg == "-" else Path(arg).read_text("utf-8")
        return designs_from(json.loads(raw)) or None
    if hub:
        return designs_from_hub(hub)
    return None


def main(argv: Optional[List[str]] = None) -> int:
    os.environ.setdefault("HF_HUB_DISABLE_PROGRESS_BARS", "1")
    parser = argparse.ArgumentParser(prog="models.py", description="Nefarith's speech models: status, download, verify.")
    sub = parser.add_subparsers(dest="command", required=True)
    for name in ("status", "download", "verify"):
        p = sub.add_parser(name)
        p.add_argument("--pack", choices=PACKS, help=argparse.SUPPRESS)  # older callers; ignored
        p.add_argument("--json", action="store_true", help="machine-readable output")
        if name != "status":
            p.add_argument("--model", action="append", choices=list(MODELS_BY_KEY), help="only this model (repeatable)")
        if name == "verify":
            p.add_argument("--load", action="store_true", help="also load each model and make it work once")
            p.add_argument("--offline", action="store_true", help="don't fetch file lists from Hugging Face")
        if name == "status":
            p.add_argument("--designs", help="JSON file (or - for stdin) of [{key, description, pitchHz}]")
            p.add_argument("--hub", default=os.environ.get("NEF_HUB_URL", "http://127.0.0.1:8787"), help="hub to ask for the designs")
            p.add_argument("--no-hub", action="store_true")
    args = parser.parse_args(argv)

    if args.command == "status":
        s = status(read_designs(args.designs, None if args.no_hub else args.hub))
        print(json.dumps(s)) if args.json else print_status(s)
        return 0
    if args.command == "verify":
        v = verify(args.model, load=args.load, offline=args.offline)
        if args.json:
            print(json.dumps({"event": "result", **v}))
        else:
            print_verify(v)
        return 0 if v["ok"] else 1
    emit = json_emitter if args.json else plain_emitter()
    try:
        d = download(args.model, emit)
    except ImportError as exc:
        print(f"The voice environment is missing a package ({exc.name}). Run this with the venv's Python.", file=sys.stderr)
        return 2
    if args.json:
        print(json.dumps({"event": "result", **d}), flush=True)
    else:
        print_verify(d)
    return 0 if d["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
