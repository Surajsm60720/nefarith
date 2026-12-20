"""Does every companion keep her own pitch, sentence after sentence? Renders a fixed set of replies
per companion and language through the running voice server (the live streaming path the hub
uses) and measures each with the server's own check (services/voice/steady.py) against her
baseline and band as the server has them (POST /v1/voice/baseline): the whole reply's median
pitch, each phrase against her and against the rest of the reply (a sentence that drifts inside
a longer piece), and any 1 s stretch.

    tmp/kokoro/venv/bin/python -I tools/checks/voice-steady.py [--base http://127.0.0.1:8792]
        [--agents nef,yuri,capella,amethyst,sonora] [--langs en,ja] [--repeat 1]
        [--set replies|calibration] [--compare] [--probes] [--save DIR] [--json FILE]

--compare also renders each line unchecked ("steady": false: her first seed, sent as it
renders, as before the check) just before the checked one, and reports both: how often the
check repaired, and what it costs in first audio and in gaps mid-reply.
--probes builds three-sentence pieces from her checked takes, moves the middle sentence
(+4, +5, +7, +11, -4 semitones, and -6 at 40% level) and reports how many the check catches,
and how many unmoved pieces it flags.
--set calibration renders the lines her baseline is measured from instead (with --compare,
the unchecked takes are those very renders): how many of her own lines fall outside her band.

Every run also checks the piece layout: no reply is cut mid-phrase (render_guard.ramp_pieces); only a long
English first sentence may split, once, at a clause break.

Needs the voice server running (the Mac app's, or `tmp/kokoro/venv/bin/python services/voice/serve.py`;
never two at once). English renders first, then Japanese, so the server swaps its one speech model
once. A voice not measured yet is measured when the check asks for her baseline (a minute or two).
Exits 1 if any line is out of band, a companion drifts from her baseline, a probe is missed or a
layout splits a sentence; 2 if the server or a baseline is unavailable.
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
sys.path.insert(0, str(Path(__file__).resolve().parent))
from baselines import LINES  # noqa: E402
from models import launch_secret, reference_name, voices_dir  # noqa: E402
from pitch_probe import PROBES, moved, triples  # noqa: E402
from render_guard import IRODORI_PACE, QWEN_PACE, _sentence_cuts, clause_breaks, ramp_pieces, spoken_len  # noqa: E402
from steady import Band, judge  # noqa: E402

RATE = 24000
# A voice server the Mac app started wants its launch secret (services/voice/request_gate.py):
# NEF_VOICE_TOKEN, else the hub's copy in data/voice-token. None for a server started by hand.
VOICE_TOKEN = launch_secret("NEF_VOICE_TOKEN", "voice-token")
JSON_HEADERS = {"content-type": "application/json", **({"x-nef-voice-token": VOICE_TOKEN} if VOICE_TOKEN else {})}
# The server's piece layout for a streamed reply (serve.py PIECE_CHARS, FIRST_PIECE_CHARS[_JA]).
PIECE_CHARS, FIRST_CHARS = 140, {"en": 40, "ja": 60}
# serve.py FIRST_SPLIT_CHARS: an English first piece past this may split once at a clause break.
FIRST_SPLIT = {"en": 70, "ja": 0}

# Real replies (from the chat history), short and long, with the shapes that split oddly:
# a one-word line, an ellipsis, digits, a dash, a question, two sentences in one clip, and
# three-sentence replies whose later pieces hold several sentences (where one can drift alone).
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
        "Okay, that's on the list. I'll remind you at nine. Anything else before you go? I'm not going anywhere, so take your time.",
        "So the meeting moved to Thursday. That gives you two more days for the slides. Want me to block out tomorrow afternoon for them?",
        "Hmm. I don't think that's right. Let me check the calendar again. Yes, it's the twenty-second, not the twentieth.",
        "Right, here's the plan for tomorrow. You've got the dentist at ten, so leave by half past nine. After that it's the slides, which still need the budget page. I moved the gym to six, since lunch is with your sister. If anything slips, tell me and I'll shuffle the rest. Oh, and the parcel should come before noon.",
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
        "わかった、リストに入れておくね。九時になったら教えるよ。ほかに何かある？",
        "会議は木曜日になったんだって。スライドの準備、あと二日あるね。明日の午後、空けておこうか？",
        "うーん、それは違うと思う。もう一回カレンダーを見てみるね。うん、二十二日だよ。",
        "じゃあ、明日の予定ね。十時に歯医者さんだから、九時半には出てね。そのあとはスライド、予算のページがまだだよ。お昼はお姉さんとだから、ジムは六時にずらしておいた。何かずれたら教えて、残りを動かすから。あ、荷物はお昼前に届くはずだよ。",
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


class NoBaseline(Exception):
    pass


def baseline(base: str, design: dict, lang: str) -> tuple[float, Band]:
    """Her baseline and band as the server checks her pieces against them. Raises NoBaseline when the
    server can't give one: judging against a guess would pass or fail her for nothing."""
    query = urllib.parse.urlencode({"lang": lang})
    request = urllib.request.Request(f"{base}/v1/voice/baseline?{query}", data=json.dumps({"design": design}).encode(),
                                     headers=JSON_HEADERS)
    try:
        with urllib.request.urlopen(request, timeout=400) as res:
            data = json.loads(res.read())
    except urllib.error.HTTPError as exc:
        raise NoBaseline(f"{design['key']} {lang}: {exc.code} {exc.read().decode(errors='replace')[:200]}") from exc
    except (urllib.error.URLError, ValueError, OSError) as exc:
        raise NoBaseline(f"{design['key']} {lang}: {exc!r}") from exc
    hz = float(data.get("hz") or 0)
    if not data.get("steady", True) or hz <= 0:
        raise NoBaseline(f"{design['key']} {lang}: the server's pitch check is off (NEF_STEADY=0)")
    default = Band()
    band = Band(
        piece_st=float(data.get("band_st") or default.piece_st),
        phrase_st=float(data.get("phrase_st") or default.phrase_st),
        contrast_st=float(data.get("contrast_st") or default.contrast_st),
        window_st=float(data.get("window_st") or default.window_st),
    )
    return hz, band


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


def speak(base: str, text: str, lang: str, design: dict, checked: bool = True) -> tuple[np.ndarray, float, float, float]:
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


def speak_once(base: str, text: str, lang: str, design: dict, checked: bool = True) -> tuple[np.ndarray, float, float, float]:
    """Stream one reply; returns audio, seconds to first audio, seconds in all, and the silence a
    listener would sit through mid-reply (played from the first audio, at real time, waiting
    whenever the next audio hadn't arrived). Unchecked ("steady": false), the server sends her
    first seed as it renders, as before the check."""
    # "tally": false keeps the check's renders out of her live drift count (services/voice/voice_watch.py).
    payload = {"input": text, "lang_code": "j" if lang == "ja" else "en", "design": design, "tally": False}
    if not checked:
        payload["steady"] = False
    body = json.dumps(payload).encode()
    request = urllib.request.Request(f"{base}/v1/audio/stream", data=body, headers=JSON_HEADERS)
    started = time.perf_counter()
    first = 0.0
    parts: list[bytes] = []
    arrivals: list[tuple[float, int]] = []
    with urllib.request.urlopen(request, timeout=180) as res:
        while True:
            chunk = res.read1(65536) if hasattr(res, "read1") else res.read(65536)
            if not chunk:
                break
            now = time.perf_counter() - started
            if not first:
                first = now
            parts.append(chunk)
            arrivals.append((now, len(chunk) // 2))
    raw = b"".join(parts)
    audio = np.frombuffer(raw[: len(raw) // 2 * 2], "<i2").astype(np.float32) / 32768.0
    play, gaps = first, 0.0
    for at, samples in arrivals:
        if at > play:
            gaps += at - play
            play = at
        play += samples / RATE
    return audio, first, time.perf_counter() - started, gaps


def write_wav(path: Path, audio: np.ndarray) -> None:
    with wave.open(str(path), "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(RATE)
        handle.writeframes((np.clip(audio, -1, 1) * 32767).astype("<i2").tobytes())


def split_sentences(lines: dict[str, list[str]]) -> list[str]:
    """Replies the server would cut mid-phrase: a piece ending where no sentence does, for a
    sentence short enough (1.3 x a piece) to be one piece whole, unless it is the one split an
    English first piece may have, at a clause break (render_guard.clause_breaks)."""
    bad = []
    for lang, texts in lines.items():
        pace = IRODORI_PACE if lang == "ja" else QWEN_PACE
        for text in texts:
            text = " ".join(text.split())
            cuts = {0, len(text), *_sentence_cuts(text)}
            pieces = ramp_pieces(text, PIECE_CHARS, FIRST_CHARS[lang], pace=pace, first_split=FIRST_SPLIT[lang])
            at = 0
            for index, piece in enumerate(pieces[:-1]):
                at = text.index(piece, at) + len(piece)
                # Where a piece ends may sit before the space that starts the next sentence.
                if at in cuts or at + 1 in cuts or at - 1 in cuts:
                    continue
                start = max(c for c in cuts if c < at)
                end = min(c for c in cuts if c > at)
                sentence = text[start:end].strip()
                offset = text.index(sentence, start)
                clause = index == 0 and FIRST_SPLIT[lang] and any(
                    abs(offset + b - at) <= 1 for b in clause_breaks(sentence)
                )
                if spoken_len(sentence) <= PIECE_CHARS * 1.3 and not clause:
                    bad.append(f"{lang}: {' | '.join(pieces)}")
                    break
    # The review's example has no clause break: it must stay one piece.
    whole = "Okay, I'll add it as an all-day event on Wednesday the 16th of December."
    if ramp_pieces(whole, PIECE_CHARS, FIRST_CHARS["en"], pace=QWEN_PACE, first_split=FIRST_SPLIT["en"]) != [whole]:
        bad.append(f"en: {whole} (split with no clause break)")
    return bad


def median(values: list[float]) -> float:
    return float(np.median(values)) if values else 0.0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--base", default="http://127.0.0.1:8792")
    parser.add_argument("--agents", default="")
    parser.add_argument("--langs", default="en,ja")
    parser.add_argument("--repeat", type=int, default=1)
    parser.add_argument("--set", choices=("replies", "calibration"), default="replies")
    parser.add_argument("--save", default="")
    parser.add_argument("--json", default="")
    parser.add_argument("--compare", action="store_true", help="also render each line unchecked, just before, and report both")
    parser.add_argument("--probes", action="store_true", help="move one sentence of three of her takes and count what is caught")
    args = parser.parse_args()

    lines = {"en": list(LINES["en"]), "ja": list(LINES["j"])} if args.set == "calibration" else SENTENCES
    layout = split_sentences(SENTENCES)
    for bad in layout:
        print(f"SPLIT inside a sentence: {bad}")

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
    save = Path(args.save) if args.save else None
    if save:
        save.mkdir(parents=True, exist_ok=True)
    rows: list[dict] = []
    probe_rows: list[dict] = []
    for lang in [lang for lang in args.langs.split(",") if lang in lines]:
        for design in cast:
            try:
                hz0, band = baseline(args.base, design, lang)
            except NoBaseline as exc:
                print(f"no baseline from the server: {exc}", file=sys.stderr)
                return 2
            mine: list[dict] = []
            for index, text in enumerate(lines[lang]):
                for rep in range(args.repeat):
                    row: dict = {"agent": design["key"], "lang": lang, "line": index, "text": text, "baseline_hz": round(hz0, 1),
                                 "band": [band.piece_st, band.phrase_st, band.contrast_st, band.window_st]}
                    if args.compare:
                        # Back to back, so anything else on the server slows both alike.
                        audio, first, _, gaps = speak(args.base, text, lang, design, checked=False)
                        raw = judge(audio, RATE, hz0, band)
                        row.update(raw_ok=raw.ok, raw_reason=raw.reason, raw_hz=round(raw.hz, 1), raw_off_st=round(raw.off_st, 2),
                                   raw_first_s=round(first, 2), raw_gaps_s=round(gaps, 2))
                        if save:
                            write_wav(save / f"{design['key']}-{lang}-{index:02d}-{rep:02d}-raw{'' if raw.ok else '-OFF'}.wav", audio)
                    audio, first, total, gaps = speak(args.base, text, lang, design)
                    verdict = judge(audio, RATE, hz0, band)
                    row.update(ok=verdict.ok, reason=verdict.reason, hz=round(verdict.hz, 1), off_st=round(verdict.off_st, 2),
                               worst_hz=round(verdict.worst_hz, 1), worst_st=round(verdict.worst_st, 2),
                               first_s=round(first, 2), total_s=round(total, 2), gaps_s=round(gaps, 2), audio_s=round(audio.size / RATE, 2))
                    row["_audio"] = audio
                    mine.append(row)
                    unchecked = f" | unchecked {row['raw_reason'] or 'ok'}" if args.compare else ""
                    print(
                        f"{'ok ' if verdict.ok else 'OFF'} {design['key']:9s} {lang} #{index:<2d} {verdict.hz:5.0f} Hz ({verdict.off_st:+5.1f} st) "
                        f"worst {verdict.worst_hz:5.0f} ({verdict.worst_st:+5.1f}) {verdict.reason or 'ok':8s} base {hz0:4.0f} "
                        f"first {first:4.2f}s gaps {gaps:4.2f}s{unchecked}  {text[:40]}",
                        flush=True,
                    )
                    if save:
                        write_wav(save / f"{design['key']}-{lang}-{index:02d}-{rep:02d}{'' if verdict.ok else '-OFF'}.wav", audio)
            if args.probes:
                takes = [r["_audio"] for r in mine if r["ok"] and r["audio_s"] >= 1.8]
                for piece, start, length in triples(takes, RATE):
                    probe = {"agent": design["key"], "lang": lang, "plain_ok": judge(piece, RATE, hz0, band).ok}
                    for st, gain in PROBES:
                        probe[f"{st:+d}{'q' if gain < 1 else ''}"] = not judge(moved(piece, RATE, start, length, st, gain), RATE, hz0, band).ok
                    probe_rows.append(probe)
            for row in mine:
                row.pop("_audio")
            rows.extend(mine)

    print()
    failed = sum(not r["ok"] for r in rows)
    drifted = 0
    for lang in args.langs.split(","):
        for design in cast:
            mine = [r for r in rows if r["agent"] == design["key"] and r["lang"] == lang]
            if not mine:
                continue
            off = sum(not r["ok"] for r in mine)
            firsts = sorted(r["first_s"] for r in mine)
            centre = median([r["hz"] for r in mine if r["hz"]])
            hz0 = mine[0]["baseline_hz"]
            print(
                f"{design['key']:9s} {lang}: {off}/{len(mine)} out of band, baseline {hz0:.0f} Hz band ±{mine[0]['band'][0]:g}/±{mine[0]['band'][1]:g}, "
                f"this run's median {centre:.0f} Hz, reference clip {reference_hz(design, lang):.0f} Hz, "
                f"first audio median {median(firsts):.2f}s max {firsts[-1]:.2f}s, gaps {sum(r['gaps_s'] for r in mine):.1f}s in all"
            )
            if "raw_ok" in mine[0]:
                raw_firsts = sorted(r["raw_first_s"] for r in mine)
                print(
                    f"  unchecked: {sum(not r['raw_ok'] for r in mine)}/{len(mine)} out of band, first audio median {median(raw_firsts):.2f}s "
                    f"max {raw_firsts[-1]:.2f}s, gaps {sum(r['raw_gaps_s'] for r in mine):.1f}s "
                    f"(checked adds {median(firsts) - median(raw_firsts):+.2f}s at the median)"
                )
            # A baseline far from where she actually speaks would steer every piece wrong: say so.
            if hz0 and centre and abs(12 * np.log2(centre / hz0)) > 1.5:
                print(f"  WARNING: {design['key']} {lang} speaks {12 * np.log2(centre / hz0):+.1f} st from her baseline this run")
                drifted += 1
    for lang in args.langs.split(","):
        mine = [r for r in rows if r["lang"] == lang]
        if mine:
            line = f"{lang}: {sum(not r['ok'] for r in mine)}/{len(mine)} out of band, first audio median {median([r['first_s'] for r in mine]):.2f}s, gaps {sum(r['gaps_s'] for r in mine):.1f}s"
            if "raw_ok" in mine[0]:
                line += (f"; unchecked {sum(not r['raw_ok'] for r in mine)}/{len(mine)}, first audio median "
                         f"{median([r['raw_first_s'] for r in mine]):.2f}s, gaps {sum(r['raw_gaps_s'] for r in mine):.1f}s")
            print(line)
    missed = 0
    if probe_rows:
        print(f"\npartial-drift probes over {len(probe_rows)} three-sentence pieces of her own takes:")
        print(f"  unmoved pieces flagged: {sum(not p['plain_ok'] for p in probe_rows)}/{len(probe_rows)}")
        for st, gain in PROBES:
            name = f"{st:+d}{'q' if gain < 1 else ''}"
            caught = sum(p[name] for p in probe_rows)
            missed += len(probe_rows) - caught
            print(f"  middle sentence {st:+d} st{' at 40% level' if gain < 1 else ''}: caught {caught}/{len(probe_rows)}")
    print(f"\n{failed} of {len(rows)} lines out of band; {len(layout)} replies split inside a sentence")
    if args.json:
        Path(args.json).write_text(json.dumps({"rows": rows, "probes": probe_rows, "layout": layout}, ensure_ascii=False, indent=1))
    return 1 if failed or drifted or layout or missed else 0


if __name__ == "__main__":
    sys.exit(main())
