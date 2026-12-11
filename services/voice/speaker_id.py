"""Whose voice is this: a speaker embedding for each voice turn.

The model is 3D-Speaker's CAM++ trained on large Chinese and English speaker
sets (iic/speech_campplus_sv_zh_en_16k-common_advanced, Apache-2.0), picked in
a bake-off on real English and Japanese speech (Common Voice, LibriSpeech;
11 Dec 2026): EER 0.5% (EN) / 2.7% (JA) on 1 s of speech, 0.05% / 1.2% on 2 s,
against a 20 s enrolment. Compare embeddings by cosine; score normalisation
against an impostor cohort didn't help enough to keep.

It runs on the CPU in PyTorch, so it never waits behind a reply rendering on
the GPU, and it is small (28 MB, about 7 M parameters), so it stays loaded
beside speech recognition, outside the one-TTS-model slot.

The network and its features are a faithful reimplementation of 3D-Speaker's
(speakerlab/models/campplus, Apache-2.0, Copyright 3D-Speaker) and of Kaldi's
fbank as torchaudio.compliance.kaldi computes it (80 mel bins, 25 ms frames,
10 ms hop, povey window, dither 0), then per-utterance mean removal. The
voice venv has no torchaudio; on 30 real clips the features matched the
reference exactly and the embeddings to cosine 0.9999998.

Audio is never written to disk or logged here.
"""

from __future__ import annotations

import io
import math
import threading
import time
import wave
from collections import OrderedDict
from pathlib import Path
from typing import Any, Callable, Dict, Optional, Tuple

import numpy as np

RATE = 16000
MIN_S = 0.1
# One 10 ms frame is speech when within this many dB of the loudest frame and
# above an absolute floor (about -50 dBFS), so a near-silent clip counts as none.
VOICED_RANGE_DB = 30.0
VOICED_FLOOR_DB = -50.0


# ---------------------------------------------------------------------------
# Audio in


def read_pcm_wav(body: bytes, rate: int = RATE) -> np.ndarray:
    """16 kHz mono 16-bit PCM WAV to float32 in [-1, 1). Raises ValueError with a reason."""
    try:
        with wave.open(io.BytesIO(body), "rb") as handle:
            channels, width, got = handle.getnchannels(), handle.getsampwidth(), handle.getframerate()
            frames = handle.readframes(handle.getnframes())
    except (wave.Error, EOFError) as exc:
        raise ValueError(f"Not a PCM WAV file: {exc}") from exc
    if (channels, width, got) != (1, 2, rate):
        raise ValueError(f"Expected 16 kHz mono 16-bit PCM, got {got} Hz, {channels} channel(s), {width * 8}-bit")
    samples = np.frombuffer(frames[: len(frames) // 2 * 2], dtype="<i2").astype(np.float32) / 32768.0
    if samples.size < int(rate * MIN_S):
        raise ValueError("Audio is shorter than 0.1 s")
    return samples


def voiced_mask(samples: np.ndarray, hop: int = RATE // 100) -> np.ndarray:
    """Which 10 ms frames hold speech (an energy gate with 50 ms hangover)."""
    n = samples.size // hop
    if n == 0:
        return np.zeros(0, dtype=bool)
    frames = samples[: n * hop].astype(np.float64).reshape(n, hop)
    db = 10 * np.log10(np.mean(frames**2, axis=1) + 1e-12)
    on = (db > db.max() - VOICED_RANGE_DB) & (db > VOICED_FLOOR_DB)
    if not on.any():
        return on
    return np.convolve(on.astype(np.float64), np.ones(11), "same") > 0


def speech_only(samples: np.ndarray, hop: int = RATE // 100) -> Tuple[np.ndarray, float]:
    """The speech frames (so long pauses don't dilute the voice) and how many seconds they are."""
    mask = voiced_mask(samples, hop)
    seconds = round(float(mask.sum()) * hop / RATE, 2)
    if not mask.any():
        return samples[:0], 0.0
    return samples[: mask.size * hop].reshape(mask.size, hop)[mask].reshape(-1), seconds


# ---------------------------------------------------------------------------
# Kaldi fbank (torchaudio.compliance.kaldi.fbank defaults, 80 bins, dither 0)


class KaldiFbank:
    def __init__(self, torch: Any, num_bins: int = 80, rate: int = RATE) -> None:
        self.torch = torch
        self.win, self.hop, self.nfft = int(rate * 0.025), int(rate * 0.010), 512
        # povey window: a symmetric Hann raised to 0.85
        self.window = torch.hann_window(self.win, periodic=False, dtype=torch.float32).pow(0.85)
        fft_bin_width = rate / self.nfft
        low, high = 20.0, rate / 2
        mel_low, mel_high = math.log(1 + low / 700.0) * 1127.0, math.log(1 + high / 700.0) * 1127.0
        delta = (mel_high - mel_low) / (num_bins + 1)
        b = torch.arange(num_bins).unsqueeze(1)
        left = mel_low + b * delta
        center = mel_low + (b + 1.0) * delta
        right = mel_low + (b + 2.0) * delta
        mel = (1127.0 * (1.0 + fft_bin_width * torch.arange(self.nfft // 2) / 700.0).log()).unsqueeze(0)
        up = (mel - left) / (center - left)
        down = (right - mel) / (right - center)
        banks = torch.max(torch.zeros(1), torch.min(up, down)).to(torch.float32)
        self.banks = torch.nn.functional.pad(banks, (0, 1)).T.contiguous()  # (257, bins)
        self.eps = torch.tensor(torch.finfo(torch.float32).eps)

    def __call__(self, wav):
        torch = self.torch
        n = 1 + (wav.numel() - self.win) // self.hop
        frames = wav.as_strided((n, self.win), (self.hop, 1))
        frames = frames - frames.mean(dim=1, keepdim=True)
        prev = torch.cat([frames[:, :1], frames[:, :-1]], dim=1)
        frames = (frames - 0.97 * prev) * self.window
        frames = torch.nn.functional.pad(frames, (0, self.nfft - self.win))
        power = torch.fft.rfft(frames).abs().pow(2.0)
        return torch.max(power @ self.banks, self.eps).log()


# ---------------------------------------------------------------------------
# CAM++ (3D-Speaker speakerlab/models/campplus, inference only)


def build_campplus(torch: Any, embedding_size: int = 192, feat_dim: int = 80):
    nn = torch.nn
    F = torch.nn.functional

    def nonlinear(config: str, channels: int):
        seq = nn.Sequential()
        for name in config.split("-"):
            if name == "relu":
                seq.add_module("relu", nn.ReLU(inplace=True))
            elif name == "batchnorm":
                seq.add_module("batchnorm", nn.BatchNorm1d(channels))
            elif name == "batchnorm_":
                seq.add_module("batchnorm", nn.BatchNorm1d(channels, affine=False))
            else:
                raise ValueError(name)
        return seq

    class BasicResBlock(nn.Module):
        def __init__(self, cin, planes, stride=1):
            super().__init__()
            self.conv1 = nn.Conv2d(cin, planes, 3, stride=(stride, 1), padding=1, bias=False)
            self.bn1 = nn.BatchNorm2d(planes)
            self.conv2 = nn.Conv2d(planes, planes, 3, stride=1, padding=1, bias=False)
            self.bn2 = nn.BatchNorm2d(planes)
            self.shortcut = nn.Sequential()
            if stride != 1 or cin != planes:
                self.shortcut = nn.Sequential(nn.Conv2d(cin, planes, 1, stride=(stride, 1), bias=False), nn.BatchNorm2d(planes))

        def forward(self, x):
            out = F.relu(self.bn1(self.conv1(x)))
            out = self.bn2(self.conv2(out))
            return F.relu(out + self.shortcut(x))

    class FCM(nn.Module):
        def __init__(self, m=32):
            super().__init__()
            self.conv1 = nn.Conv2d(1, m, 3, stride=1, padding=1, bias=False)
            self.bn1 = nn.BatchNorm2d(m)
            self.layer1 = nn.Sequential(BasicResBlock(m, m, 2), BasicResBlock(m, m, 1))
            self.layer2 = nn.Sequential(BasicResBlock(m, m, 2), BasicResBlock(m, m, 1))
            self.conv2 = nn.Conv2d(m, m, 3, stride=(2, 1), padding=1, bias=False)
            self.bn2 = nn.BatchNorm2d(m)
            self.out_channels = m * (feat_dim // 8)

        def forward(self, x):
            out = F.relu(self.bn1(self.conv1(x.unsqueeze(1))))
            out = self.layer2(self.layer1(out))
            out = F.relu(self.bn2(self.conv2(out)))
            b, c, f, t = out.shape
            return out.reshape(b, c * f, t)

    class TDNNLayer(nn.Module):
        def __init__(self, cin, cout, k, stride=1, dilation=1):
            super().__init__()
            self.linear = nn.Conv1d(cin, cout, k, stride=stride, padding=(k - 1) // 2 * dilation, dilation=dilation, bias=False)
            self.nonlinear = nonlinear("batchnorm-relu", cout)

        def forward(self, x):
            return self.nonlinear(self.linear(x))

    class CAMLayer(nn.Module):
        def __init__(self, bn_channels, cout, k, dilation):
            super().__init__()
            self.linear_local = nn.Conv1d(bn_channels, cout, k, padding=(k - 1) // 2 * dilation, dilation=dilation, bias=False)
            self.linear1 = nn.Conv1d(bn_channels, bn_channels // 2, 1)
            self.relu = nn.ReLU(inplace=True)
            self.linear2 = nn.Conv1d(bn_channels // 2, cout, 1)

        def forward(self, x):
            y = self.linear_local(x)
            seg = F.avg_pool1d(x, kernel_size=100, stride=100, ceil_mode=True)
            seg = seg.unsqueeze(-1).expand(*seg.shape, 100).reshape(*seg.shape[:-1], -1)[..., : x.shape[-1]]
            context = self.relu(self.linear1(x.mean(-1, keepdim=True) + seg))
            return y * torch.sigmoid(self.linear2(context))

    class CAMDenseTDNNLayer(nn.Module):
        def __init__(self, cin, cout, bn_channels, k, dilation):
            super().__init__()
            self.nonlinear1 = nonlinear("batchnorm-relu", cin)
            self.linear1 = nn.Conv1d(cin, bn_channels, 1, bias=False)
            self.nonlinear2 = nonlinear("batchnorm-relu", bn_channels)
            self.cam_layer = CAMLayer(bn_channels, cout, k, dilation)

        def forward(self, x):
            return self.cam_layer(self.nonlinear2(self.linear1(self.nonlinear1(x))))

    class CAMDenseTDNNBlock(nn.ModuleList):
        def __init__(self, layers, cin, cout, bn_channels, k, dilation):
            super().__init__()
            for i in range(layers):
                self.add_module(f"tdnnd{i + 1}", CAMDenseTDNNLayer(cin + i * cout, cout, bn_channels, k, dilation))

        def forward(self, x):
            for layer in self:
                x = torch.cat([x, layer(x)], dim=1)
            return x

    class TransitLayer(nn.Module):
        def __init__(self, cin, cout):
            super().__init__()
            self.nonlinear = nonlinear("batchnorm-relu", cin)
            self.linear = nn.Conv1d(cin, cout, 1, bias=False)

        def forward(self, x):
            return self.linear(self.nonlinear(x))

    class DenseLayer(nn.Module):
        def __init__(self, cin, cout):
            super().__init__()
            self.linear = nn.Conv1d(cin, cout, 1, bias=False)
            self.nonlinear = nonlinear("batchnorm_", cout)

        def forward(self, x):
            return self.nonlinear(self.linear(x.unsqueeze(-1)).squeeze(-1))

    class StatsPool(nn.Module):
        def forward(self, x):
            return torch.cat([x.mean(dim=-1), x.std(dim=-1, unbiased=True)], dim=-1)

    class CAMPPlus(nn.Module):
        def __init__(self, growth=32, bn_size=4, init_channels=128):
            super().__init__()
            self.head = FCM()
            channels = self.head.out_channels
            self.xvector = nn.Sequential(OrderedDict([("tdnn", TDNNLayer(channels, init_channels, 5, stride=2))]))
            channels = init_channels
            for i, (layers, k, dilation) in enumerate(zip((12, 24, 16), (3, 3, 3), (1, 2, 2))):
                self.xvector.add_module(f"block{i + 1}", CAMDenseTDNNBlock(layers, channels, growth, bn_size * growth, k, dilation))
                channels += layers * growth
                self.xvector.add_module(f"transit{i + 1}", TransitLayer(channels, channels // 2))
                channels //= 2
            self.xvector.add_module("out_nonlinear", nonlinear("batchnorm-relu", channels))
            self.xvector.add_module("stats", StatsPool())
            self.xvector.add_module("dense", DenseLayer(channels * 2, embedding_size))

        def forward(self, feats):  # (B, T, F)
            return self.xvector(self.head(feats.permute(0, 2, 1)))

    return CAMPPlus()


# ---------------------------------------------------------------------------
# The encoder


class Encoder:
    """Loads the weights once; embed() is thread-safe and CPU-only."""

    def __init__(self, weights: Path, threads: int = 1) -> None:
        import torch

        self.torch = torch
        state = torch.load(str(weights), map_location="cpu", weights_only=True)
        if isinstance(state, dict) and "state_dict" in state:
            state = state["state_dict"]
        dim = int(state["xvector.dense.linear.weight"].shape[0])
        model = build_campplus(torch, embedding_size=dim)
        model.load_state_dict(state)
        model.eval()
        self.model = model
        self.dim = dim
        self.fbank = KaldiFbank(torch)
        # One thread: a 3 s clip embeds in about 20-60 ms, and while a reply renders
        # it holds up the render least (more threads were no faster then). Set once:
        # changing torch's pool per call costs more than the embed. Nothing else in
        # the voice server computes in torch (the speech models run on MLX).
        if threads and torch.get_num_threads() != threads:
            torch.set_num_threads(threads)
        self._lock = threading.Lock()

    def features(self, samples: np.ndarray):
        torch = self.torch
        wav = torch.from_numpy(np.ascontiguousarray(samples, dtype=np.float32))
        feats = self.fbank(wav)
        return feats - feats.mean(dim=0, keepdim=True)

    def embed(self, samples: np.ndarray) -> np.ndarray:
        """L2-normalised embedding of 16 kHz float32 audio (at least 25 ms)."""
        torch = self.torch
        with self._lock, torch.inference_mode():
            vec = self.model(self.features(samples).unsqueeze(0)).reshape(-1).numpy().astype(np.float64)
        return (vec / (np.linalg.norm(vec) + 1e-12)).astype(np.float32)


def load(weights: Path | str, threads: int = 1) -> Encoder:
    return Encoder(Path(weights), threads=threads)


# ---------------------------------------------------------------------------
# The service the voice server holds


class SpeakerService:
    """Lazily loads the encoder on first use, in the background; 503 until then."""

    def __init__(self, weights_path: Callable[[], Path], model_id: str, threads: int = 1) -> None:
        self._weights_path = weights_path
        self.model_id = model_id
        self.threads = threads
        self.encoder: Optional[Encoder] = None
        self.status = "idle"  # idle, loading, ready, missing, failed: …
        self.load_seconds: Optional[float] = None
        self._started = threading.Lock()
        self._done = threading.Event()

    def ensure_loading(self) -> None:
        if self.encoder is not None:
            return
        with self._started:
            if self.status == "loading":
                return
            if self.status == "missing" or self.status.startswith("failed"):
                # Try again: the model may have been downloaded since.
                self._done.clear()
            self.status = "loading"
            threading.Thread(target=self._load, name="speaker-load", daemon=True).start()

    def _load(self) -> None:
        started = time.perf_counter()
        try:
            path = self._weights_path()
            if not path.is_file():
                self.status = "missing"
                return
            self.encoder = load(path, threads=self.threads)
            self.load_seconds = round(time.perf_counter() - started, 2)
            self.status = "ready"
            print(f"Speaker ID ready ({self.model_id}) in {self.load_seconds}s", flush=True)
        except Exception as exc:  # noqa: BLE001 — reported in /health and per request
            first = (str(exc).strip().splitlines() or [""])[0][:200]
            self.status = f"failed: {type(exc).__name__}: {first}"
            print(f"Speaker ID unavailable: {exc}", flush=True)
        finally:
            self._done.set()

    def wait(self, timeout: float) -> bool:
        """Start loading if needed and wait briefly; True when ready."""
        self.ensure_loading()
        self._done.wait(timeout)
        return self.encoder is not None


def embed_reply(service: SpeakerService, body: bytes, wait_s: float = 3.0) -> Tuple[int, Dict[str, Any]]:
    """POST /v1/audio/embed: (status, JSON) for a 16 kHz mono 16-bit WAV body."""
    try:
        samples = read_pcm_wav(body)
    except ValueError as exc:
        return 400, {"error": str(exc)}
    if not service.wait(wait_s):
        status = service.status
        if status == "missing":
            return 503, {"error": "The voice recognition model isn't downloaded. Download it in Settings › Voice.", "status": status}
        return 503, {"error": "Speaker ID is not ready", "status": status}
    total = round(samples.size / RATE, 2)
    speech, spoken = speech_only(samples)
    if spoken == 0:
        return 400, {"error": "No speech in the audio", "seconds": total, "speech_seconds": 0.0}
    if speech.size < 400:  # shorter than one 25 ms frame
        speech = samples
    vec = service.encoder.embed(speech)  # type: ignore[union-attr]
    return 200, {
        "embedding": [round(float(v), 6) for v in vec],
        "dim": int(vec.size),
        "model": service.model_id,
        "seconds": total,
        "speech_seconds": spoken,
    }
