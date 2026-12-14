"""Does every companion keep her own pitch, sentence after sentence? Renders a fixed set of
reply sentences per companion and language through the running voice server (the live
streaming path the hub uses) and measures each one against her baseline with the server's
own check (services/voice/steady.py): the whole sentence's median pitch, and every 1 s
stretch of it, so a sentence that goes off only partway is caught too.

    tmp/kokoro/venv/bin/python -I tools/checks/voice-steady.py [--base http://127.0.0.1:8792]
        [--agents nef,yuri,capella,amethyst,sonora] [--langs en,ja] [--repeat 1] [--save DIR] [--json FILE] [--compare]

--compare also renders each sentence unchecked ("steady": false: the server's first take, sent as
it renders, as before the check) just before the checked one, and reports both: how often the
check had to repair, and what it adds to first audio.

Needs the voice server running (the Mac app's, or `tmp/kokoro/venv/bin/python services/voice/serve.py`;
never two at once). English renders first, then Japanese, so the server swaps its one speech model once.
Prints one line per sentence and a summary; exits 1 if any sentence is out of band.

Baselines: her English voice and a cloned Japanese voice are her reference clips' median pitch;
a caption Japanese voice is its `pitchHz` when it has one, else the baseline the server measured
(GET /v1/voice/baseline), else the median of this run's sentences for her.
"""

from __future__ import annotations

import argparse
import http.client
import json
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import wave
from pathlib import Path

import numpy as np

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "services" / "voice"))
from models import reference_name, voices_dir  # noqa: E402
from steady import Band, judge  # noqa: E402

RATE = 24000

# Real replies (from the chat history), short and long, with the shapes that split oddly:
# a one-word line, an ellipsis, digits, a dash, a question, two sentences in one clip.
SENTENCES = {
    "en": [
        "Hey. You're up late, or early, depending on how you count it.",
        "What's on your mind?",
        "Done. It's waiting for LifeOS, which adds it the next time the app opens on your phone.",
        "Okay, I'll add it as an all-day event on Wednesday the 16th of December.",
        "Mm.",
        "Fair enough, I'll keep the lists short from here.",
        "Is something wrong, or did you just want to check in?",
        "It's 14:45, and you've still got 3 things on the list.",
        "Wait… you said Gen Impact, so I'll confirm: is that Genshin Impact?",
        "Got it, one-off, no reminder.",
        "Ah, so you're on your phone and calling me from there. Fair enough, it's a slow way to talk.",
        "Hmph. Fine — I'll do it, but only because you asked nicely.",
    ],
    "ja": [
        "ご飯食べたんだ、よかった。",
        "ちゃんと食べてえらいね。",
        "……え、いきなり何それ。",
        "ん、まあ……ありがとう。わたしも、そう思ってるよ。",
        "ただ、からかわないでよね。",
        "はいはい、わたしのためにご飯を食べたってこと？",
        "それなら、ちゃんとお嬢様扱いしてもらおうかな。",
        "ごめん、何のことか分からなかった。",
        "誰かの名前か、何かの呼び方？ 教えてくれる？",
        "今日は十二月十四日、午後二時四十五分だよ。",
        "うん。",
        "大丈夫、一緒にゆっくり考えよう。無理しなくていいからね。",
    ],
}


def designs() -> list[dict]:
    """Each companion's voice design, exactly as the hub sends it (apps/hub/delivery.ts designFor)."""
    script = (
        'import { loadAgents, AGENT_IDS } from "./apps/hub/agents.ts";'
        'import { designFor } from "./apps/hub/delivery.ts";'
        "const a = loadAgents(process.cwd());"
        "console.log(JSON.stringify(AGENT_IDS.map((id) => designFor(a.get(id)!))));"
    )
    out = subprocess.run(["npx", "tsx", "--eval", script], cwd=REPO, capture_output=True, text=True, check=True)
    return json.loads(out.stdout.strip().splitlines()[-1])


def wav_f0(path: Path) -> float:
    from steady import f0_track

    with wave.open(str(path), "rb") as handle:
        rate = handle.getframerate()
        audio = np.frombuffer(handle.readframes(handle.getnframes()), "<i2").astype(np.float32) / 32768.0
    track = f0_track(audio, rate)
    voiced = track[track > 0]
    return float(np.median(voiced)) if voiced.size else 0.0


def server_baseline(base: str, design: dict, lang: str) -> float:
    """The baseline the server checks her pieces against (measured once per voice; 0 on an older server)."""
    query = urllib.parse.urlencode({"lang": lang})
    request = urllib.request.Request(f"{base}/v1/voice/baseline?{query}", data=json.dumps({"design": design}).encode(),
                                     headers={"content-type": "application/json"})
    try:
        with urllib.request.urlopen(request, timeout=180) as res:
            return float(json.loads(res.read()).get("hz") or 0)
    except (urllib.error.URLError, ValueError, OSError):
        return 0.0


def reference_hz(design: dict, lang: str) -> float:
    """Her reference clip's median pitch (for the report; replies often sit above a calm reference)."""
    folder = voices_dir()
    if lang == "en":
        path = folder / reference_name(design["key"], design["description"], float(design.get("pitchHz") or 0))
    else:
        ja = design.get("ja") or {}
        if ja.get("mode") != "clone":
            return float(ja.get("pitchHz") or 0)
        path = folder / reference_name(f"{design['key']}-ja", str(ja.get("caption") or "").strip(), float(ja.get("pitchHz") or 0))
    return wav_f0(path) if path.is_file() else 0.0


def baseline(base: str, design: dict, lang: str) -> tuple[float, str]:
    """Her baseline pitch and where it came from: the server's, else this run's median (filled in later)."""
    hz = server_baseline(base, design, lang)
    return (hz, "server") if hz else (0.0, "run")


def speak(base: str, text: str, lang: str, design: dict, checked: bool = True) -> tuple[np.ndarray, float, float]:
    """speak_once, again after a dropped stream (the app restarting its voice server, say)."""
    for attempt in range(3):
        try:
            return speak_once(base, text, lang, design, checked)
        except (http.client.HTTPException, urllib.error.URLError, OSError) as exc:
            if attempt == 2:
                raise
            print(f"  stream dropped ({exc!r}); waiting for the server and trying again", file=sys.stderr, flush=True)
            for _ in range(120):
                time.sleep(1)
                try:
                    with urllib.request.urlopen(f"{base}/health", timeout=3) as res:
                        if json.loads(res.read()).get("ok"):
                            break
                except (urllib.error.URLError, OSError, ValueError):
                    pass
    raise AssertionError("unreachable")


def speak_once(base: str, text: str, lang: str, design: dict, checked: bool = True) -> tuple[np.ndarray, float, float]:
    """Stream one sentence; returns audio, seconds to first audio, seconds in all. Unchecked
    ("steady": false), the server sends its first take with no pitch check, as before the check."""
    payload = {"input": text, "lang_code": "j" if lang == "ja" else "en", "design": design}
    if not checked:
        payload["steady"] = False
    body = json.dumps(payload).encode()
    request = urllib.request.Request(f"{base}/v1/audio/stream", data=body, headers={"content-type": "application/json"})
    started = time.perf_counter()
    first = 0.0
    parts: list[bytes] = []
    with urllib.request.urlopen(request, timeout=180) as res:
        while True:
            chunk = res.read1(65536) if hasattr(res, "read1") else res.read(65536)
            if not chunk:
                break
            if not first:
                first = time.perf_counter() - started
            parts.append(chunk)
    raw = b"".join(parts)
    audio = np.frombuffer(raw[: len(raw) // 2 * 2], "<i2").astype(np.float32) / 32768.0
    return audio, first, time.perf_counter() - started


def write_wav(path: Path, audio: np.ndarray) -> None:
    with wave.open(str(path), "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(RATE)
        handle.writeframes((np.clip(audio, -1, 1) * 32767).astype("<i2").tobytes())


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--base", default="http://127.0.0.1:8792")
    parser.add_argument("--agents", default="")
    parser.add_argument("--langs", default="en,ja")
    parser.add_argument("--repeat", type=int, default=1)
    parser.add_argument("--save", default="")
    parser.add_argument("--json", default="")
    parser.add_argument("--compare", action="store_true", help="also render each sentence unchecked, just before, and report both")
    args = parser.parse_args()

    try:
        with urllib.request.urlopen(f"{args.base}/health", timeout=3) as res:
            health = json.loads(res.read())
    except (urllib.error.URLError, OSError) as exc:
        print(f"voice server not reachable at {args.base}: {exc}", file=sys.stderr)
        return 2
    if not health.get("ok"):
        print(f"voice server not ready: {health}", file=sys.stderr)
        return 2

    wanted = {a for a in args.agents.split(",") if a}
    cast = [d for d in designs() if not wanted or d["key"] in wanted]
    band = Band()
    save = Path(args.save) if args.save else None
    if save:
        save.mkdir(parents=True, exist_ok=True)
    rows: list[dict] = []
    failed = 0
    for lang in [lang for lang in args.langs.split(",") if lang in SENTENCES]:
        for design in cast:
            hz0, source = baseline(args.base, design, lang)
            takes: list[tuple[str, int, np.ndarray, float, float]] = []
            raw_takes: list[tuple[np.ndarray, float]] = []
            for index, text in enumerate(SENTENCES[lang]):
                for rep in range(args.repeat):
                    if args.compare:
                        # Back to back, so anything else on the server slows both alike.
                        audio, first, _ = speak(args.base, text, lang, design, checked=False)
                        raw_takes.append((audio, first))
                    audio, first, total = speak(args.base, text, lang, design)
                    takes.append((text, index, audio, first, total))
            if not hz0:
                # No baseline anywhere: the median of her own sentences this run.
                medians = [judge(a, RATE, 0).hz for _, _, a, _, _ in takes]
                medians = [m for m in medians if m]
                hz0 = float(np.median(medians)) if medians else 0.0
            for rep_index, (text, index, audio, first, total) in enumerate(takes):
                verdict = judge(audio, RATE, hz0, band)
                failed += 0 if verdict.ok else 1
                row = {
                    "agent": design["key"], "lang": lang, "sentence": index, "text": text,
                    "baseline_hz": round(hz0, 1), "baseline_from": source, "hz": round(verdict.hz, 1),
                    "off_st": round(verdict.off_st, 2), "worst_hz": round(verdict.worst_hz, 1),
                    "worst_st": round(verdict.worst_st, 2), "ok": verdict.ok, "reason": verdict.reason,
                    "first_s": round(first, 2), "total_s": round(total, 2), "audio_s": round(audio.size / RATE, 2),
                }
                if raw_takes:
                    raw_audio, raw_first = raw_takes[rep_index]
                    raw = judge(raw_audio, RATE, hz0, band)
                    row.update(raw_ok=raw.ok, raw_hz=round(raw.hz, 1), raw_off_st=round(raw.off_st, 2), raw_first_s=round(raw_first, 2))
                    if save:
                        write_wav(save / f"{design['key']}-{lang}-{index:02d}-{rep_index:03d}-raw{'' if raw.ok else '-OFF'}.wav", raw_audio)
                rows.append(row)
                mark = "ok " if verdict.ok else "OFF"
                print(
                    f"{mark} {design['key']:9s} {lang} #{index:<2d} {verdict.hz:5.0f} Hz ({verdict.off_st:+5.1f} st) "
                    f"worst {verdict.worst_hz:5.0f} ({verdict.worst_st:+5.1f}) base {hz0:4.0f} [{source}] "
                    f"first {first:4.2f}s total {total:5.2f}s  {text[:40]}",
                    flush=True,
                )
                if save:
                    write_wav(save / f"{design['key']}-{lang}-{index:02d}-{rep_index:03d}{'' if verdict.ok else '-OFF'}.wav", audio)

    print()
    drifted = 0
    for lang in args.langs.split(","):
        for design in cast:
            mine = [r for r in rows if r["agent"] == design["key"] and r["lang"] == lang]
            if not mine:
                continue
            off = sum(not r["ok"] for r in mine)
            firsts = sorted(r["first_s"] for r in mine)
            centre = float(np.median([r["hz"] for r in mine if r["hz"]] or [0]))
            hz0 = mine[0]["baseline_hz"]
            ref = reference_hz(design, lang)
            print(
                f"{design['key']:9s} {lang}: {off}/{len(mine)} out of band, baseline {hz0:.0f} Hz [{mine[0]['baseline_from']}], "
                f"this run's median {centre:.0f} Hz, reference clip {ref:.0f} Hz, "
                f"first audio median {firsts[len(firsts) // 2]:.2f}s max {firsts[-1]:.2f}s"
            )
            if "raw_ok" in mine[0]:
                raw_off = sum(not r["raw_ok"] for r in mine)
                raw_firsts = sorted(r["raw_first_s"] for r in mine)
                print(
                    f"  unchecked: {raw_off}/{len(mine)} out of band, first audio median {raw_firsts[len(raw_firsts) // 2]:.2f}s "
                    f"max {raw_firsts[-1]:.2f}s (checked adds {firsts[len(firsts) // 2] - raw_firsts[len(raw_firsts) // 2]:+.2f}s at the median)"
                )
            # A baseline far from where she actually speaks would steer every piece wrong: say so.
            if hz0 and centre and abs(12 * np.log2(centre / hz0)) > 1.5:
                print(f"  WARNING: {design['key']} {lang} speaks {12 * np.log2(centre / hz0):+.1f} st from her baseline this run")
                drifted += 1
    if rows and "raw_ok" in rows[0]:
        print(f"\nunchecked: {sum(not r['raw_ok'] for r in rows)} of {len(rows)} sentences out of band")
    print(f"\n{failed} of {len(rows)} sentences out of band (piece ±{band.piece_st:g} st, any {band.window_s:g} s ±{band.window_st:g} st)")
    if args.json:
        Path(args.json).write_text(json.dumps(rows, ensure_ascii=False, indent=1))
    return 1 if failed or drifted else 0


if __name__ == "__main__":
    sys.exit(main())
