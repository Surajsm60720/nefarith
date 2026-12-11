"""Tests for the voice model list and its install checks. Run with the speech server's venv:

  tmp/kokoro/venv/bin/python -I -m unittest discover -s services/voice -p 'test_*.py'

Everything runs against a temporary cache root; nothing real is read or written.
"""

from __future__ import annotations

import io
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import models  # noqa: E402

REV = "1" * 40
OTHER = "2" * 40


class FakeCache:
    """A hub cache laid out the way huggingface_hub 1.x+ writes it: snapshot file ->
    models--x/blobs/<etag> -> <hub>/blobs/xx/<hash> (a regular file)."""

    def __init__(self, root: Path, repo: str):
        self.hub = root / "hf-home" / "hub"
        self.folder = self.hub / ("models--" + repo.replace("/", "--"))

    def add(self, rev: str, path: str, content: bytes, etag: str) -> Path:
        shared = self.hub / "blobs" / etag[:2] / etag
        shared.parent.mkdir(parents=True, exist_ok=True)
        shared.write_bytes(content)
        blob = self.folder / "blobs" / etag
        blob.parent.mkdir(parents=True, exist_ok=True)
        if not blob.is_symlink():
            blob.symlink_to(os.path.relpath(shared, blob.parent))
        snap = self.folder / "snapshots" / rev / path
        snap.parent.mkdir(parents=True, exist_ok=True)
        snap.symlink_to(os.path.relpath(blob, snap.parent))
        (self.folder / "refs").mkdir(parents=True, exist_ok=True)
        (self.folder / "refs" / "main").write_text(rev)
        return shared


FILES = {
    "config.json": (b"{}", "a" * 64),
    "model.safetensors": (b"w" * 1000, "b" * 64),
    "speech_tokenizer/model.safetensors": (b"v" * 50, "c" * 64),
}


class CacheTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name) / "voice-home"
        env = {
            "NEF_KOKORO_HOME": str(self.root),
            "NEF_QWEN_CLONE_MODEL": "test/fake-clone",
            "NEF_QWEN_CLONE_REVISION": REV,
        }
        self.env = mock.patch.dict(os.environ, env)
        self.env.start()
        for key in ("HF_HOME", "HF_HUB_CACHE"):
            os.environ.pop(key, None)
        models.configure_cache()
        self.model = models.model("qwen-clone")
        self.cache = FakeCache(self.root, self.model.repo)
        self.manifest = {
            "models": {
                self.model.repo: {
                    "revision": REV,
                    "files": {p: {"size": len(c), "blob": e} for p, (c, e) in FILES.items()},
                }
            },
            "checks": {},
        }

    def tearDown(self) -> None:
        self.env.stop()
        self.tmp.cleanup()

    def install(self, rev: str = REV) -> None:
        for path, (content, etag) in FILES.items():
            self.cache.add(rev, path, content, etag)

    def inspect(self) -> models.Inspection:
        return models.inspect_model(self.model, self.manifest)


class Paths(CacheTest):
    def test_root_and_cache_follow_env(self) -> None:
        self.assertEqual(models.cache_root(), self.root)
        self.assertEqual(models.hub_cache(), self.root / "hf-home" / "hub")
        self.assertEqual(models.voices_dir(self.root), self.root.parent / "voices")

    def test_default_root_is_inside_the_repo(self) -> None:
        with mock.patch.dict(os.environ, {"NEF_KOKORO_HOME": ""}):
            self.assertEqual(models.cache_root(), models.REPO_ROOT / "tmp" / "kokoro")


class States(CacheTest):
    def test_missing(self) -> None:
        insp = self.inspect()
        self.assertEqual(insp.state, "missing")
        self.assertEqual(insp.bytes_total, 1052)
        self.assertEqual(models.describe_problem(self.model, insp), "Not downloaded.")

    def test_installed(self) -> None:
        self.install()
        insp = self.inspect()
        self.assertEqual(insp.state, "installed")
        self.assertEqual((insp.bytes_done, insp.bytes_total), (1052, 1052))
        self.assertTrue(insp.size_known)

    def test_wrong_size_is_reported(self) -> None:
        self.install()
        shared = self.cache.hub / "blobs" / "bb" / ("b" * 64)
        shared.write_bytes(b"w" * 10)
        insp = self.inspect()
        self.assertEqual(insp.state, "partial")
        self.assertIn("model.safetensors is 10 B but should be 1 KB", models.describe_problem(self.model, insp))

    def test_deleted_file_is_reported(self) -> None:
        self.install()
        (self.cache.folder / "snapshots" / REV / "speech_tokenizer" / "model.safetensors").unlink()
        insp = self.inspect()
        self.assertEqual(insp.state, "partial")
        self.assertEqual(models.describe_problem(self.model, insp), "Missing speech_tokenizer/model.safetensors.")

    def test_unfinished_download_counts_its_bytes(self) -> None:
        self.install()
        (self.cache.folder / "snapshots" / REV / "model.safetensors").unlink()
        (self.cache.folder / "blobs" / ("b" * 64 + ".1a2b3c4d.incomplete")).write_bytes(b"x" * 400)
        insp = self.inspect()
        self.assertEqual(insp.state, "partial")
        self.assertEqual(insp.bytes_done, 2 + 50 + 400)
        self.assertEqual(models.describe_problem(self.model, insp), "A download didn't finish (1 file).")

    def test_leftover_incomplete_beside_a_finished_file_is_ignored(self) -> None:
        self.install()
        (self.cache.folder / "blobs" / ("b" * 64 + ".incomplete")).write_bytes(b"x")
        self.assertEqual(self.inspect().state, "installed")

    def test_other_revision_is_a_different_version(self) -> None:
        self.install(rev=OTHER)
        insp = self.inspect()
        self.assertEqual(insp.state, "different")
        self.assertIn("different version", models.describe_problem(self.model, insp))

    def test_no_file_list_falls_back_to_essentials(self) -> None:
        self.install()
        insp = models.inspect_model(self.model, {"models": {}, "checks": {}})
        self.assertEqual(insp.state, "installed")
        self.assertFalse(insp.size_known)
        (self.cache.folder / "snapshots" / REV / "config.json").unlink()
        self.assertNotEqual(models.inspect_model(self.model, {"models": {}, "checks": {}}).state, "installed")


class Repair(CacheTest):
    def test_removes_only_broken_files(self) -> None:
        self.install()
        voices = models.voices_dir(self.root)
        voices.mkdir(parents=True)
        (voices / "nef-0000000000.wav").write_bytes(b"RIFF")
        broken = self.cache.hub / "blobs" / "bb" / ("b" * 64)
        broken.write_bytes(b"short")
        good = self.cache.hub / "blobs" / "aa" / ("a" * 64)
        removed = models.repair_broken(self.model, self.inspect(), self.manifest["models"][self.model.repo])
        self.assertEqual(removed, ["model.safetensors"])
        self.assertFalse(broken.exists())
        self.assertFalse((self.cache.folder / "snapshots" / REV / "model.safetensors").is_symlink())
        self.assertTrue(good.exists())
        self.assertTrue((voices / "nef-0000000000.wav").exists(), "saved voices are never touched")


class ModelScope(unittest.TestCase):
    """The speaker model comes from ModelScope into the same hub-cache layout."""

    CONTENT = b"weights" * 100

    def setUp(self) -> None:
        import hashlib

        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name) / "voice-home"
        self.env = mock.patch.dict(os.environ, {"NEF_KOKORO_HOME": str(self.root), "NEF_SPEAKER_REVISION": REV})
        self.env.start()
        for key in ("HF_HOME", "HF_HUB_CACHE"):
            os.environ.pop(key, None)
        models.configure_cache()
        self.model = models.model("speaker")
        self.sha = hashlib.sha256(self.CONTENT).hexdigest()
        self.entry = {"revision": REV, "files": {"campplus_cn_en_common.pt": {"size": len(self.CONTENT), "blob": self.sha}}}
        self.manifest = {"models": {self.model.repo: self.entry}, "checks": {}}

    def tearDown(self) -> None:
        self.env.stop()
        self.tmp.cleanup()

    def fake_urlopen(self, content: bytes):
        class Res(io.BytesIO):
            def __enter__(self):
                return self

            def __exit__(self, *exc):
                return False

        urls = []

        def urlopen(url, timeout=None):
            urls.append(url)
            return Res(content)

        return urlopen, urls

    def test_download_lands_in_the_hub_layout_and_counts_as_installed(self) -> None:
        self.assertEqual(models.inspect_model(self.model, self.manifest).state, "missing")
        urlopen, urls = self.fake_urlopen(self.CONTENT)
        with mock.patch("urllib.request.urlopen", urlopen):
            models.modelscope_download(self.model, self.entry)
        self.assertIn(f"Revision={REV}", urls[0])
        self.assertIn("FilePath=campplus_cn_en_common.pt", urls[0])
        weights = models.weights_file(self.model)
        self.assertEqual(weights, models.model_folder(self.model) / "snapshots" / REV / "campplus_cn_en_common.pt")
        self.assertTrue(weights.is_symlink())
        self.assertEqual(weights.read_bytes(), self.CONTENT)
        self.assertEqual(models.inspect_model(self.model, self.manifest).state, "installed")

    def test_a_file_that_doesnt_match_its_checksum_is_refused(self) -> None:
        urlopen, _ = self.fake_urlopen(b"x" * len(self.CONTENT))
        with mock.patch("urllib.request.urlopen", urlopen), self.assertRaises(RuntimeError):
            models.modelscope_download(self.model, self.entry)
        self.assertFalse(models.weights_file(self.model).exists())
        self.assertEqual(list((models.model_folder(self.model) / "blobs").iterdir()), [])
        self.assertEqual(models.inspect_model(self.model, self.manifest).state, "missing")

    def test_file_list_comes_from_the_modelscope_api(self) -> None:
        listing = {"Data": {"Files": [
            {"Path": "campplus_cn_en_common.pt", "Type": "blob", "Size": 700, "Sha256": "ab"},
            {"Path": "configuration.json", "Type": "blob", "Size": 5, "Sha256": "cd"},
            {"Path": "structure.png", "Type": "blob", "Size": 9, "Sha256": "ef"},
            {"Path": "examples", "Type": "tree", "Size": 0, "Sha256": ""},
        ]}}
        urlopen, urls = self.fake_urlopen(json.dumps(listing).encode())
        with mock.patch("urllib.request.urlopen", urlopen):
            entry = models.fetch_entry(self.model)
        self.assertEqual(sorted(entry["files"]), ["campplus_cn_en_common.pt", "configuration.json"])
        self.assertEqual(entry["revision"], REV)
        self.assertIn("modelscope.cn", urls[0])


class Pins(unittest.TestCase):
    def test_defaults_are_pinned(self) -> None:
        with mock.patch.dict(os.environ, {}, clear=False):
            for key in ("NEF_IRODORI_MODEL", "NEF_IRODORI_REVISION", "NEF_QWEN_CLONE_MODEL", "NEF_QWEN_CLONE_REVISION"):
                os.environ.pop(key, None)
            self.assertEqual(models.model("irodori").revision, "76e6b18f9889e4cf50d90f7df91d9b6f56e23c3f")
            self.assertEqual(models.model("qwen-clone").repo, "mlx-community/Qwen3-TTS-12Hz-0.6B-Base-4bit")
            self.assertEqual(models.model("qwen-clone").revision, "0d6bb6fe33f92d47a507e23b9148940e8366ab5b")

    def test_overriding_the_repo_drops_the_pin_unless_a_revision_is_given(self) -> None:
        with mock.patch.dict(os.environ, {"NEF_STT_MODEL": "someone/other-asr", "NEF_STT_REVISION": ""}):
            self.assertEqual(models.model("qwen-asr").repo, "someone/other-asr")
            self.assertIsNone(models.model("qwen-asr").revision)
        with mock.patch.dict(os.environ, {"NEF_STT_MODEL": "someone/other-asr", "NEF_STT_REVISION": "abc"}):
            self.assertEqual(models.model("qwen-asr").revision, "abc")

    def test_every_pinned_model_has_a_bundled_file_list(self) -> None:
        bundled = models.bundled_models()
        for m in models.MODELS:
            self.assertEqual(bundled[m.default_repo]["revision"], m.default_revision, m.key)
            self.assertEqual(sum(f["size"] for f in bundled[m.default_repo]["files"].values()), m.approx_bytes, m.key)
            for required in m.required:
                if "*" not in required:
                    self.assertIn(required, bundled[m.default_repo]["files"], m.key)

    def test_one_set_of_models(self) -> None:
        self.assertEqual([m.key for m in models.selected()], ["qwen-design", "qwen-clone", "irodori", "qwen-asr", "speaker"])
        self.assertEqual([m.key for m in models.selected(["irodori"])], ["irodori"])

    def test_old_pack_names_are_still_accepted(self) -> None:
        parsed = []
        with mock.patch.object(models, "status", side_effect=lambda designs: parsed.append(designs) or {}), \
                mock.patch.object(models, "print_status"):
            for pack in ("light", "expressive", "all"):
                self.assertEqual(models.main(["status", "--pack", pack, "--no-hub"]), 0)
        self.assertEqual(parsed, [None, None, None])

    def test_allow_patterns_match_mlx_audio(self) -> None:
        try:
            from mlx_audio.utils import DEFAULT_ALLOW_PATTERNS
        except ImportError:
            self.skipTest("mlx-audio isn't installed here")
        self.assertEqual(tuple(DEFAULT_ALLOW_PATTERNS), models.ALLOW_PATTERNS)


class References(unittest.TestCase):
    def test_file_name_formula_is_unchanged(self) -> None:
        # Nefarith's saved voice; a change here would design every voice again.
        description = (
            "A young woman in her mid-twenties with a low, warm, slightly husky feminine voice and an American accent. "
            "Relaxed, laid-back and dry, unhurried."
        )
        self.assertEqual(models.reference_name("nef", description, 195), "nef-2627507b34.wav")

    def test_exact_and_by_name(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "voice-home"
            voices = root.parent / "voices"
            voices.mkdir(parents=True)
            designs = [{"key": "nef", "description": "warm", "pitchHz": 195}, {"key": "yuri", "description": "calm", "pitchHz": 230}]
            (voices / models.reference_name("nef", "warm", 195)).write_bytes(b"RIFF")
            (voices / "yuri-0000000000.wav").write_bytes(b"RIFF")  # an older description's voice
            exact = models.references(root, models.designs_from(designs))
            self.assertEqual((exact["present"], exact["expected"], exact["missing"], exact["exact"]), (1, 2, ["yuri"], True))
            loose = models.references(root)
            self.assertEqual((loose["present"], loose["expected"], loose["exact"]), (2, 5, False))

    def test_designs_from_accepts_both_shapes(self) -> None:
        row = {"key": "nef", "description": "d", "pitchHz": "195"}
        self.assertEqual(models.designs_from([row]), models.designs_from({"designs": [row]}))
        self.assertEqual(models.designs_from([{"description": "no key"}]), [])


class StatusShape(CacheTest):
    def test_status_json(self) -> None:
        self.install()
        models.save_manifest(self.root, self.manifest)
        s = models.status()
        json.dumps(s)
        self.assertEqual(s["root"], str(self.root))
        self.assertEqual([i["key"] for i in s["items"]], ["qwen-design", "qwen-clone", "irodori", "qwen-asr", "speaker"])
        clone = next(i for i in s["items"] if i["key"] == "qwen-clone")
        self.assertEqual(clone["state"], "installed")
        self.assertEqual(clone["repo"], "test/fake-clone")
        for field in ("title", "role", "bytesDone", "bytesTotal", "path", "check", "pinned", "kind"):
            self.assertIn(field, clone)
        self.assertIn("references", s)
        self.assertIsNotNone(s["diskFree"])

    def test_check_is_kept_only_for_the_same_revision(self) -> None:
        self.install()
        self.manifest["checks"][self.model.repo] = {"ok": True, "revision": REV, "at": "x", "loaded": True}
        models.save_manifest(self.root, self.manifest)
        clone = next(i for i in models.status()["items"] if i["key"] == "qwen-clone")
        self.assertTrue(clone["check"]["ok"])
        self.manifest["checks"][self.model.repo]["revision"] = OTHER
        models.save_manifest(self.root, self.manifest)
        clone = next(i for i in models.status()["items"] if i["key"] == "qwen-clone")
        self.assertIsNone(clone["check"])


if __name__ == "__main__":
    unittest.main()
