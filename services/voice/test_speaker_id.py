"""Tests for speaker ID (/v1/audio/embed). Run with the speech server's venv:

  tmp/kokoro/venv/bin/python -I -m unittest discover -s services/voice -p 'test_*.py'

Synthetic audio only: no human voice clips. The tests that run the real model
skip when it isn't downloaded (models.py download --model speaker).
"""

from __future__ import annotations

import io
import sys
import tempfile
import unittest
import wave
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import speaker_id  # noqa: E402

RATE = speaker_id.RATE


def wav(samples: np.ndarray, rate: int = RATE, channels: int = 1, width: int = 2) -> bytes:
    pcm = (np.clip(samples, -1, 1) * 32767).astype("<i2")
    if channels == 2:
        pcm = np.repeat(pcm, 2)
    buf = io.BytesIO()
    with wave.open(buf, "wb") as handle:
        handle.setnchannels(channels)
        handle.setsampwidth(width)
        handle.setframerate(rate)
        handle.writeframes(pcm.tobytes() if width == 2 else pcm.astype("<i4").tobytes())
    return buf.getvalue()


def voice_like(seconds: float, f0: float = 160.0, seed: int = 0, pause: float = 0.0) -> np.ndarray:
    """A gliding harmonic tone with syllable-like bursts, optionally after a pause."""
    rng = np.random.default_rng(seed)
    t = np.arange(int(RATE * seconds)) / RATE
    glide = f0 * (1 + 0.08 * np.sin(2 * np.pi * 1.3 * t))
    phase = 2 * np.pi * np.cumsum(glide) / RATE
    x = sum(np.sin(k * phase) / k for k in range(1, 12))
    env = np.convolve((np.sin(2 * np.pi * 3 * t) > -0.3).astype(np.float64), np.hanning(320) / 160, "same")
    x = x * env + 0.003 * rng.standard_normal(t.size)
    x = (0.4 * x / np.abs(x).max()).astype(np.float32)
    return np.concatenate([np.zeros(int(RATE * pause), np.float32), x])


class FakeEncoder:
    dim = 4

    def __init__(self) -> None:
        self.seen: list[int] = []

    def embed(self, samples: np.ndarray) -> np.ndarray:
        self.seen.append(samples.size)
        v = np.array([1.0, 2.0, 2.0, 0.0], np.float32)
        return v / np.linalg.norm(v)


def service(encoder=None, path: Path | None = None) -> speaker_id.SpeakerService:
    svc = speaker_id.SpeakerService(lambda: path or Path("/nonexistent/speaker.pt"), "test/speaker")
    if encoder is not None:
        svc.encoder, svc.status = encoder, "ready"
    return svc


class Audio(unittest.TestCase):
    def test_reads_16k_mono_pcm(self) -> None:
        x = speaker_id.read_pcm_wav(wav(voice_like(0.5)))
        self.assertEqual(x.dtype, np.float32)
        self.assertEqual(x.size, RATE // 2)

    def test_refuses_other_formats(self) -> None:
        for body, words in ((b"not a wav", "Not a PCM WAV"), (wav(voice_like(0.5), rate=48000), "Expected 16 kHz"),
                            (wav(voice_like(0.5), channels=2), "Expected 16 kHz"), (wav(voice_like(0.05)), "shorter than 0.1 s")):
            with self.assertRaises(ValueError) as ctx:
                speaker_id.read_pcm_wav(body)
            self.assertIn(words, str(ctx.exception))

    def test_speech_seconds_leave_out_silence(self) -> None:
        speech, seconds = speaker_id.speech_only(voice_like(2.0, pause=1.0))
        self.assertGreater(seconds, 1.6)
        self.assertLess(seconds, 2.2)
        self.assertEqual(speech.size, int(round(seconds * RATE)))
        self.assertEqual(speaker_id.speech_only(np.zeros(RATE, np.float32))[1], 0.0)
        # A faint hiss is not speech either.
        hiss = (1e-4 * np.random.default_rng(1).standard_normal(RATE)).astype(np.float32)
        self.assertEqual(speaker_id.speech_only(hiss)[1], 0.0)


class Reply(unittest.TestCase):
    def test_shape(self) -> None:
        enc = FakeEncoder()
        status, body = speaker_id.embed_reply(service(enc), wav(voice_like(1.5, pause=0.5)))
        self.assertEqual(status, 200)
        self.assertEqual(set(body), {"embedding", "dim", "model", "seconds", "speech_seconds"})
        self.assertEqual(body["dim"], len(body["embedding"]))
        self.assertAlmostEqual(float(np.linalg.norm(body["embedding"])), 1.0, places=5)
        self.assertEqual(body["model"], "test/speaker")
        self.assertEqual(body["seconds"], 2.0)
        self.assertLess(body["speech_seconds"], body["seconds"])
        # Only the speech reaches the model.
        self.assertEqual(enc.seen, [int(round(body["speech_seconds"] * RATE))])

    def test_bad_audio_is_400(self) -> None:
        status, body = speaker_id.embed_reply(service(FakeEncoder()), b"RIFF....junk")
        self.assertEqual(status, 400)
        self.assertIn("error", body)

    def test_silence_is_400(self) -> None:
        status, body = speaker_id.embed_reply(service(FakeEncoder()), wav(np.zeros(RATE, np.float32)))
        self.assertEqual((status, body["speech_seconds"]), (400, 0.0))

    def test_bad_audio_is_refused_before_loading(self) -> None:
        svc = service()
        status, _ = speaker_id.embed_reply(svc, b"junk", wait_s=0)
        self.assertEqual((status, svc.status), (400, "idle"))

    def test_missing_model_is_503(self) -> None:
        svc = service()
        status, body = speaker_id.embed_reply(svc, wav(voice_like(1.0)), wait_s=2)
        self.assertEqual((status, body["status"]), (503, "missing"))
        self.assertIn("isn't downloaded", body["error"])

    def test_loading_is_503(self) -> None:
        svc = service()
        svc.status = "loading"  # a load already under way
        status, body = speaker_id.embed_reply(svc, wav(voice_like(1.0)), wait_s=0)
        self.assertEqual((status, body["status"]), (503, "loading"))

    def test_a_broken_file_is_reported(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "speaker.pt"
            path.write_bytes(b"not a checkpoint")
            svc = service(path=path)
            status, body = speaker_id.embed_reply(svc, wav(voice_like(1.0)), wait_s=10)
            self.assertEqual(status, 503)
            self.assertTrue(body["status"].startswith("failed"), body["status"])


def real_weights() -> Path | None:
    try:
        import models

        models.configure_cache(create=False)
        path = models.weights_file(models.model("speaker"))
        return path if path.is_file() else None
    except Exception:  # noqa: BLE001
        return None


@unittest.skipIf(real_weights() is None, "the speaker model isn't downloaded")
class RealModel(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.encoder = speaker_id.load(real_weights())  # type: ignore[arg-type]

    def test_embedding(self) -> None:
        a = self.encoder.embed(voice_like(2.0, f0=150, seed=1))
        b = self.encoder.embed(voice_like(2.0, f0=150, seed=2))
        c = self.encoder.embed(voice_like(2.0, f0=260, seed=3))
        self.assertEqual(a.shape, (192,))
        self.assertAlmostEqual(float(np.linalg.norm(a)), 1.0, places=5)
        # Not a voice test (synthetic tones), just a sanity check that it isn't constant.
        self.assertGreater(float(a @ b), float(a @ c))

    def test_features_match_kaldi_shape(self) -> None:
        feats = self.encoder.features(voice_like(1.0))
        self.assertEqual(tuple(feats.shape), (98, 80))  # 1 + (16000 - 400) // 160 frames
        self.assertLess(abs(float(feats.mean())), 1e-4)

    def test_reply_through_the_real_model(self) -> None:
        svc = service(self.encoder)
        status, body = speaker_id.embed_reply(svc, wav(voice_like(3.0)))
        self.assertEqual((status, body["dim"]), (200, 192))


if __name__ == "__main__":
    unittest.main()
