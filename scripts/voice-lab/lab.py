"""Voice lab: render every companion's voice, apply mood deliveries, measure.

Run with the speech server's venv against a spare-port server (never 8792):

  node --import tsx scripts/voice-lab/cast.mts
  PY=../../tmp/kokoro/venv/bin/python   # wherever the venv lives
  $PY -I scripts/voice-lab/lab.py render  --url http://127.0.0.1:8797
  $PY -I scripts/voice-lab/lab.py measure --url http://127.0.0.1:8797
  $PY -I scripts/voice-lab/report.py

Raw Qwen takes are rendered once with no delivery; every delivery variant is
then applied with scripts/kokoro/dsp.py, the code the server runs, so a mood
and neutral can be compared on the same take (the pure effect) and across
takes (what the owner actually hears). Kokoro renders each pace natively.
Everything lands in tmp/voice-lab/ (gitignored).
"""

from __future__ import annotations

import argparse
import io
import json
import sys
import time
import urllib.request
import wave
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(ROOT / "scripts" / "kokoro"))
sys.path.insert(0, str(HERE))
from dsp import Shaper, shape  # noqa: E402
import metrics  # noqa: E402

LAB = ROOT / "tmp" / "voice-lab"
RAW = LAB / "raw"
RATE = 24000
MOODS = ["neutral", "happy", "laughing", "tsundere", "flustered", "jealous", "angry", "heartbroken", "scared", "whisper"]


def load_cast() -> dict:
    return json.loads((LAB / "cast.json").read_text())


def load_sentences() -> list[dict]:
    return json.loads((HERE / "sentences.json").read_text())


def variants(cast: dict) -> dict[str, dict[str, dict]]:
    """Mood tables under test: {variant: {mood: {tempo, gain, pitch}}}."""
    tables = cast["tables"]
    stronger = {
        "neutral": (1.0, 1.0), "happy": (1.10, 1.0), "laughing": (1.14, 1.0), "tsundere": (1.14, 1.0),
        "flustered": (1.14, 0.85), "jealous": (0.92, 0.85), "angry": (1.10, 1.0), "heartbroken": (0.80, 0.68),
        "scared": (1.18, 0.82), "whisper": (0.78, 0.42),
    }
    pitch = {
        "neutral": 0.0, "happy": 1.0, "laughing": 1.5, "tsundere": 1.0, "flustered": 1.5, "jealous": -1.0,
        "angry": -0.7, "heartbroken": -1.5, "scared": 2.0, "whisper": -1.0,
    }
    out = {
        "current": {m: dict(v) for m, v in tables["classic"]["moods"].items()},
        "stronger": {m: {"tempo": t, "gain": g, "pitch": 0.0} for m, (t, g) in stronger.items()},
        "pitch": {m: {"tempo": t, "gain": g, "pitch": pitch[m]} for m, (t, g) in stronger.items()},
    }
    if tables["tuned"]["moods"] != tables["classic"]["moods"]:
        out["tuned"] = {m: dict(v) for m, v in tables["tuned"]["moods"].items()}
        out["tuned_agents"] = tables["tuned"].get("agents") or {}
    return out


def mood_delivery(var: dict, name: str, mood: str, agent: str) -> dict:
    d = dict(var[name][mood])
    tweak = (var.get("tuned_agents") or {}).get(agent, {}) if name == "tuned" else {}
    d["pitch"] = d["pitch"] * tweak.get("pitchUpScale" if d["pitch"] > 0 else "pitchDownScale", 1)
    return d


def moods_for(agent: str) -> list[str]:
    # Tsundere is Capella's alone; the hub turns it into flustered for the others.
    return [m for m in MOODS if m != "tsundere" or agent == "capella"]


# --- server I/O --------------------------------------------------------------

def post(url: str, body: dict | bytes, content_type: str = "application/json", timeout: float = 300) -> tuple[bytes, dict]:
    data = body if isinstance(body, bytes) else json.dumps(body).encode()
    req = urllib.request.Request(url, data, {"content-type": content_type})
    with urllib.request.urlopen(req, timeout=timeout) as res:
        return res.read(), dict(res.headers)


def read_wav(data: bytes | Path) -> np.ndarray:
    raw = data.read_bytes() if isinstance(data, Path) else data
    with wave.open(io.BytesIO(raw), "rb") as h:
        pcm = h.readframes(h.getnframes())
    return np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768.0


def wav_bytes(x: np.ndarray, rate: int = RATE) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as h:
        h.setnchannels(1)
        h.setsampwidth(2)
        h.setframerate(rate)
        h.writeframes((np.clip(x, -1, 1) * 32767).astype("<i2").tobytes())
    return buf.getvalue()


def speech_request(agent: dict, sentence: dict, engine: str, speed: float | None = None, delivery: dict | None = None) -> dict:
    locale = sentence["lang"]
    voice = agent["voices"][locale]
    body = {
        "input": sentence["text"],
        "voice": voice["voiceId"],
        "lang_code": voice["voiceLang"],
        "speed": speed if speed is not None else voice["speed"],
        "response_format": "wav",
        "engine": engine,
        "segments": [{"text": sentence["text"], "speed": speed if speed is not None else voice["speed"], "instruct": ""}],
    }
    if engine == "qwen":
        body["design"] = agent["design"]
    if delivery:
        body["delivery"] = delivery
    return body


def kokoro_speed(agent: dict, sentence: dict, tempo: float) -> float:
    return round(agent["voices"][sentence["lang"]]["speed"] * tempo, 2)


def transcribe(url: str, x: np.ndarray, lang: str) -> str:
    import soxr

    pcm16k = soxr.resample(x.astype(np.float32), RATE, 16000)
    body, _ = post(f"{url}/v1/audio/transcribe?lang={'ja' if lang == 'jp' else 'en'}", wav_bytes(pcm16k, 16000), "audio/wav")
    return json.loads(body).get("text", "")


# --- render ------------------------------------------------------------------

def cmd_render(args) -> None:
    cast, sentences = load_cast(), load_sentences()
    var = variants(cast)
    todo: list[tuple[Path, dict]] = []
    for agent in cast["cast"]:
        for s in sentences:
            for take in range(args.takes):
                todo.append((RAW / "qwen" / agent["id"] / f"{s['id']}.t{take}.wav", speech_request(agent, s, "qwen")))
            tempos = {round(v[m]["tempo"], 3) for name, v in var.items() if name != "tuned_agents" for m in v}
            for tempo in sorted(tempos):
                speed = kokoro_speed(agent, s, tempo)
                todo.append((RAW / "kokoro" / agent["id"] / f"{s['id']}.s{speed:.2f}.wav", speech_request(agent, s, "kokoro", speed)))
    todo = [(p, b) for p, b in todo if not p.exists()]
    print(f"{len(todo)} clips to render", flush=True)
    started = time.time()
    for i, (path, body) in enumerate(todo, 1):
        try:
            audio, headers = post(f"{args.url}/v1/audio/speech", body, timeout=120)
        except Exception as exc:  # noqa: BLE001 — a runaway take (no end token) is itself a finding
            print(f"FAILED {path.relative_to(LAB)}: {exc}", flush=True)
            continue
        used = headers.get("x-speech-engine") or headers.get("X-Speech-Engine")
        if used != body["engine"]:
            raise SystemExit(f"{path}: asked for {body['engine']}, server used {used} (is Qwen loaded?)")
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(audio)
        if i % 20 == 0 or i == len(todo):
            print(f"{i}/{len(todo)} {time.time() - started:.0f}s", flush=True)


# --- measure -----------------------------------------------------------------

class Identity:
    """Speaker embeddings from the Qwen clone model's own speaker encoder."""

    def __init__(self, cast: dict, voices_dir: Path) -> None:
        import mlx.core as mx
        from mlx_audio.tts.utils import load_model

        self.mx = mx
        self.model = load_model("mlx-community/Qwen3-TTS-12Hz-0.6B-Base-4bit")
        self.refs = {}
        for agent in cast["cast"]:
            ref = next(voices_dir.glob(f"{agent['id']}-*.wav"))
            self.refs[agent["id"]] = self.embed(read_wav(ref))

    def embed(self, x: np.ndarray) -> np.ndarray:
        e = np.asarray(self.model.extract_speaker_embedding(self.mx.array(x.astype(np.float32)))).reshape(-1)
        return e / (np.linalg.norm(e) + 1e-9)

    def score(self, x: np.ndarray, agent: str) -> tuple[float, str]:
        e = self.embed(x)
        sims = {k: float(e @ v) for k, v in self.refs.items()}
        return round(sims[agent], 4), max(sims, key=sims.get)


def measure_clip(x: np.ndarray, ident: Identity | None, agent: str, url: str | None, sentence: dict) -> dict:
    m = metrics.analyze(x)
    # Identity and STT are the slow parts: only where intelligibility is measured.
    if ident is not None and url:
        m["spk_sim"], m["spk_top"] = ident.score(x, agent)
    if url:
        hyp = transcribe(url, x, sentence["lang"])
        m["cer"] = metrics.error_rate(sentence["text"], hyp, sentence["lang"])
        m["hyp"] = hyp
    return m


def cmd_measure(args) -> None:
    cast, sentences = load_cast(), load_sentences()
    var = variants(cast)
    names = [n for n in var if n != "tuned_agents"]
    ident = Identity(cast, Path(args.voices)) if not args.no_identity else None
    out_path = LAB / args.out
    done = set()
    if not args.fresh:
        # Anything measured already, in any measure*.jsonl, is skipped.
        for path in LAB.glob("measure*.jsonl"):
            for line in path.read_text().splitlines():
                if line.strip():
                    done.add(json.loads(line)["key"])
    out = out_path.open("w" if args.fresh else "a")

    def emit(key: str, row: dict, x: np.ndarray, stt: bool, sentence: dict, agent: str) -> None:
        if key in done:
            return
        row = {"key": key, **row, **measure_clip(x, ident, agent, args.url if stt else None, sentence)}
        out.write(json.dumps(row, ensure_ascii=False) + "\n")
        out.flush()
        done.add(key)

    started = time.time()
    for agent in cast["cast"]:
        aid = agent["id"]
        if args.only and aid not in args.only.split(","):
            continue
        for s in sentences:
            base = {"agent": aid, "sentence": s["id"], "lang": s["lang"]}
            takes = sorted((RAW / "qwen" / aid).glob(f"{s['id']}.t*.wav"))
            for tp in takes:
                take = int(tp.stem.split(".t")[-1])
                x = read_wav(tp)
                emit(f"qwen/{aid}/{s['id']}/t{take}/raw", {**base, "engine": "qwen", "take": take, "kind": "raw"}, x, True, s, aid)
                # Mood variants: STT on take 0 only (intelligibility), metrics on every take.
                for name in names:
                    for mood in moods_for(aid):
                        if mood == "neutral":
                            continue
                        d = mood_delivery(var, name, mood, aid)
                        y = shape(x, d["tempo"], d["pitch"], d["gain"])
                        emit(
                            f"qwen/{aid}/{s['id']}/t{take}/{name}/{mood}",
                            {**base, "engine": "qwen", "take": take, "kind": "mood", "variant": name, "mood": mood, **d},
                            y, take == 0, s, aid,
                        )
                if take == 0 and not args.no_sweep:
                    for t in (0.75, 0.8, 0.85, 0.9, 0.95, 1.05, 1.1, 1.15, 1.2, 1.25, 1.3):
                        y = shape(x, t, 0.0, 1.0)
                        row = {**base, "engine": "qwen", "take": 0, "kind": "sweep", "tempo": t, "pitch": 0.0}
                        row["rt_lsd"] = metrics.lsd(x, shape(y, 1 / t, 0.0, 1.0))
                        emit(f"qwen/{aid}/{s['id']}/t0/sweep/tempo{t}", row, y, True, s, aid)
                    for p in (-4, -3, -2, -1.5, -1, -0.5, 0.5, 1, 1.5, 2, 3, 4):
                        y = shape(x, 1.0, p, 1.0)
                        row = {**base, "engine": "qwen", "take": 0, "kind": "sweep", "tempo": 1.0, "pitch": p}
                        row["rt_lsd"] = metrics.lsd(x, shape(y, 1.0, -p, 1.0))
                        emit(f"qwen/{aid}/{s['id']}/t0/sweep/pitch{p}", row, y, True, s, aid)
            # Kokoro: native pace, DSP pitch and gain (what the server does for Kokoro).
            for name in names:
                for mood in moods_for(aid):
                    d = mood_delivery(var, name, mood, aid)
                    path = RAW / "kokoro" / aid / f"{s['id']}.s{kokoro_speed(agent, s, d['tempo']):.2f}.wav"
                    if not path.exists():
                        continue
                    y = shape(read_wav(path), 1.0, d["pitch"], d["gain"])
                    key = f"kokoro/{aid}/{s['id']}/{name}/{mood}"
                    if mood == "neutral":
                        if name != "current":
                            continue
                        key = f"kokoro/{aid}/{s['id']}/neutral"
                    stt = mood == "neutral" or name == "pitch"
                    emit(key, {**base, "engine": "kokoro", "kind": "mood", "variant": name, "mood": mood, **d}, y, stt, s, aid)
        print(f"{aid} done {time.time() - started:.0f}s", flush=True)
    out.close()


def cmd_stream(args) -> None:
    """Chunk-boundary checks: the shaped stream must equal the whole-clip shape,
    and the real server stream path must not add steps at its chunk boundaries."""
    cast, sentences = load_cast(), load_sentences()
    var = variants(cast)
    rng = np.random.default_rng(3)
    rows = []
    for agent in cast["cast"]:
        aid = agent["id"]
        for s in sentences:
            x = read_wav(RAW / "qwen" / aid / f"{s['id']}.t0.wav")
            for name in [n for n in var if n != "tuned_agents"]:
                for mood in ("happy", "heartbroken", "scared", "whisper"):
                    d = mood_delivery(var, name, mood, aid)
                    whole = shape(x, d["tempo"], d["pitch"], d["gain"])
                    sh = Shaper(d["tempo"], d["pitch"], d["gain"])
                    parts, i = [], 0
                    while i < x.size:
                        n = int(RATE * rng.uniform(0.05, 0.6))
                        parts.append(sh.push(x[i : i + n]))
                        i += n
                    parts.append(sh.flush())
                    streamed = np.concatenate(parts)
                    bounds = list(np.cumsum([p.size for p in parts])[:-1])
                    n = min(streamed.size, whole.size)
                    rows.append({
                        "agent": aid, "sentence": s["id"], "variant": name, "mood": mood,
                        "len_whole": int(whole.size), "len_stream": int(streamed.size),
                        "len_expected": round(x.size / d["tempo"]),
                        "max_diff": float(np.abs(streamed[:n] - whole[:n]).max()),
                        "clicks": metrics.boundary_clicks(streamed, bounds),
                        "clicks_raw_random": metrics.boundary_clicks(x, list(rng.integers(1000, x.size - 1000, 10))),
                    })
    real = []
    if args.url:
        # The real streamed path through the server, with the strongest variant.
        for agent in cast["cast"]:
            for sid in ("long", "jp_long"):
                s = next(t for t in sentences if t["id"] == sid)
                for mood in ("neutral", "heartbroken", "scared"):
                    d = mood_delivery(var, "pitch", mood, agent["id"])
                    body = speech_request(agent, s, "qwen", delivery=d)
                    req = urllib.request.Request(f"{args.url}/v1/audio/stream", json.dumps(body).encode(), {"content-type": "application/json"})
                    sizes, chunks = [], []
                    with urllib.request.urlopen(req, timeout=300) as res:
                        while True:
                            c = res.read1(1 << 16) if hasattr(res, "read1") else res.read(1 << 16)
                            if not c:
                                break
                            chunks.append(c)
                            sizes.append(len(c) // 2)
                    pcm = b"".join(chunks)
                    y = np.frombuffer(pcm[: len(pcm) // 2 * 2], dtype="<i2").astype(np.float32) / 32768.0
                    m = metrics.analyze(y)
                    real.append({
                        "agent": agent["id"], "sentence": sid, "mood": mood, **d, "dur": m.get("dur"),
                        "peak": m.get("peak"), "chunks": len(sizes),
                        "clicks": metrics.boundary_clicks(y, list(np.cumsum(sizes)[:-1])),
                        "cer": metrics.error_rate(s["text"], transcribe(args.url, y, s["lang"]), s["lang"]),
                    })
                    print(real[-1], flush=True)
    (LAB / "stream.json").write_text(json.dumps({"offline": rows, "server": real}, indent=1))
    worst = max(r["max_diff"] for r in rows)
    print(f"offline: {len(rows)} streams, worst stream-vs-whole diff {worst:.2e}, "
          f"length off by at most {max(abs(r['len_stream'] - r['len_expected']) for r in rows)} samples")


def main() -> None:
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("render")
    r.add_argument("--url", default="http://127.0.0.1:8797")
    r.add_argument("--takes", type=int, default=4)
    m = sub.add_parser("measure")
    m.add_argument("--url", default="http://127.0.0.1:8797")
    m.add_argument("--voices", default=str(ROOT / "tmp" / "voices"))
    m.add_argument("--no-identity", action="store_true")
    m.add_argument("--no-sweep", action="store_true")
    m.add_argument("--fresh", action="store_true")
    m.add_argument("--only", default="")
    m.add_argument("--out", default="measure.jsonl", help="file under tmp/voice-lab/ (report.py reads measure*.jsonl)")
    st = sub.add_parser("stream")
    st.add_argument("--url", default="")
    args = ap.parse_args()
    if args.url.endswith("8792"):
        raise SystemExit("Use a spare port; 8792 is the owner's speech server.")
    {"render": cmd_render, "measure": cmd_measure, "stream": cmd_stream}[args.cmd](args)


if __name__ == "__main__":
    main()
