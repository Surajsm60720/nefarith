"""Blind listening test for mood deliveries.

  $PY -I scripts/voice-lab/page.py build          # writes tmp/voice-lab/page/ (clips + index.html)
  $PY -I scripts/voice-lab/page.py serve          # http://127.0.0.1:8798, saves answers to tmp/voice-lab/results/
  $PY -I scripts/voice-lab/page.py score FILE     # unblinds a results file against tmp/voice-lab/page-key.json

The page never sees which clip is which: clip names are random and the key
stays in tmp/voice-lab/page-key.json, outside the folder the page is served
from. Audio stays under tmp/ (gitignored).
"""

from __future__ import annotations

import argparse
import json
import random
import secrets
import sys
import time
from collections import defaultdict
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import lab  # noqa: E402

PAGE = lab.LAB / "page"
KEY = lab.LAB / "page-key.json"
RESULTS = lab.LAB / "results"

LABELS = {
    "happy": "happy", "laughing": "laughing / amused", "tsundere": "tsundere (annoyed but pleased)",
    "flustered": "flustered", "jealous": "jealous", "angry": "angry", "heartbroken": "heartbroken",
    "scared": "scared", "whisper": "whispering",
}
MOOD_LIST = list(LABELS)


def build(args) -> None:
    cast, sentences = lab.load_cast(), lab.load_sentences()
    var = lab.variants(cast)
    names = [n for n in var if n != "tuned_agents"]
    rng = random.Random(args.seed)
    agents = [a["id"] for a in cast["cast"]]
    by_id = {s["id"]: s for s in sentences}
    if PAGE.exists():
        for old in (PAGE / "a").glob("*.wav"):
            old.unlink()
    (PAGE / "a").mkdir(parents=True, exist_ok=True)
    key: dict = {"clips": {}, "trials": {}}

    def clip(agent: str, sid: str, take: int, delivery: dict | None) -> str:
        x = lab.read_wav(lab.RAW / "qwen" / agent / f"{sid}.t{take}.wav")
        if delivery:
            x = lab.shape(x, delivery["tempo"], delivery["pitch"], delivery["gain"])
        cid = secrets.token_hex(5)
        (PAGE / "a" / f"{cid}.wav").write_bytes(lab.wav_bytes(x))
        key["clips"][cid] = {"agent": agent, "sentence": sid, "take": take, "delivery": delivery}
        return cid

    trials: list[dict] = []
    # Lines that suit each mood, so the words don't fight the delivery.
    fits = {
        "happy": ["exclaim", "question", "jp_greet", "list"], "laughing": ["laugh", "exclaim", "names"],
        "tsundere": ["jp_tsun", "command", "short"], "flustered": ["question", "laugh", "jp_tsun"],
        "jealous": ["names", "question", "short"], "angry": ["command", "list", "numbers"],
        "heartbroken": ["soft", "long", "short"], "scared": ["question", "command", "jp_long"],
        "whisper": ["whisper", "soft", "long"],
    }
    # 1. Which one is the mood? Neutral and mood come from different takes, as in real use.
    pair_n = 0
    for mood in MOOD_LIST:
        for vi, name in enumerate(names):
            agent = "capella" if mood == "tsundere" else agents[(MOOD_LIST.index(mood) + vi) % len(agents)]
            sid = fits[mood][vi % len(fits[mood])]
            tn, tm = rng.sample(range(4), 2)
            d = lab.mood_delivery(var, name, mood, agent)
            ids = [("neutral", clip(agent, sid, tn, None)), ("mood", clip(agent, sid, tm, d))]
            rng.shuffle(ids)
            tid = f"p{pair_n}"
            pair_n += 1
            key["trials"][tid] = {"type": "pair", "mood": mood, "variant": name, "agent": agent, "sentence": sid,
                                  "order": [k for k, _ in ids]}
            trials.append({"id": tid, "type": "pair", "mood": LABELS[mood], "text": by_id[sid]["text"],
                           "clips": [c for _, c in ids]})
    # Controls: two neutral takes; there is no right answer.
    for i in range(6):
        agent, sid = agents[i % len(agents)], rng.choice(list(by_id))
        mood = MOOD_LIST[(i * 4) % len(MOOD_LIST)] if MOOD_LIST[(i * 4) % len(MOOD_LIST)] != "tsundere" else "happy"
        tn, tm = rng.sample(range(4), 2)
        tid = f"c{i}"
        key["trials"][tid] = {"type": "control", "mood": mood, "agent": agent, "sentence": sid}
        trials.append({"id": tid, "type": "pair", "mood": LABELS[mood], "text": by_id[sid]["text"],
                       "clips": [clip(agent, sid, tn, None), clip(agent, sid, tm, None)]})
    # 2. Rank the tables on one take, with a labelled neutral reference.
    for i, mood in enumerate(MOOD_LIST):
        agent = "capella" if mood == "tsundere" else agents[(i * 2) % len(agents)]
        sid = fits[mood][-1]
        take = rng.randrange(4)
        ids = [(n, clip(agent, sid, take, lab.mood_delivery(var, n, mood, agent))) for n in names]
        rng.shuffle(ids)
        tid = f"r{i}"
        key["trials"][tid] = {"type": "rank", "mood": mood, "agent": agent, "sentence": sid, "order": [k for k, _ in ids]}
        trials.append({"id": tid, "type": "rank", "mood": LABELS[mood], "text": by_id[sid]["text"],
                       "reference": clip(agent, sid, take, None), "clips": [c for _, c in ids]})
    # 3. Is one processed? Same take, raw vs a sweep point.
    points = [(0.8, 0), (0.88, 0), (1.15, 0), (1.25, 0), (1, -2), (1, -1), (1, 1), (1, 2), (1, 3), (1.12, 1.5)]
    for i, (t, p) in enumerate(points):
        agent, sid = agents[i % len(agents)], ["long", "names", "question", "numbers", "jp_long"][i % 5]
        take = rng.randrange(4)
        ids = [("raw", clip(agent, sid, take, None)), ("processed", clip(agent, sid, take, {"tempo": t, "pitch": p, "gain": 1.0}))]
        rng.shuffle(ids)
        tid = f"x{i}"
        key["trials"][tid] = {"type": "processed", "tempo": t, "pitch": p, "agent": agent, "sentence": sid,
                              "order": [k for k, _ in ids]}
        trials.append({"id": tid, "type": "processed", "text": by_id[sid]["text"], "clips": [c for _, c in ids]})

    pairs = [t for t in trials if t["type"] == "pair"]
    rng.shuffle(pairs)
    ordered = pairs + [t for t in trials if t["type"] == "rank"] + [t for t in trials if t["type"] == "processed"]
    build_id = secrets.token_hex(4)
    key["build"] = build_id
    KEY.write_text(json.dumps(key, indent=1, ensure_ascii=False))
    html = (HERE / "listen.html").read_text().replace("__TRIALS__", json.dumps({"build": build_id, "trials": ordered}, ensure_ascii=False))
    (PAGE / "index.html").write_text(html)
    print(f"{len(ordered)} trials, {len(key['clips'])} clips in {PAGE}")


class Handler(SimpleHTTPRequestHandler):
    port = 8798

    def __init__(self, *a, **kw):
        super().__init__(*a, directory=str(PAGE), **kw)

    def _same_origin(self) -> bool:
        """Only the page itself may save results: the Host must be this server
        (no DNS rebinding) and a browser's Origin, when sent, must match it."""
        allowed = {f"127.0.0.1:{self.port}", f"localhost:{self.port}"}
        if (self.headers.get("host") or "") not in allowed:
            return False
        origin = self.headers.get("origin")
        return origin is None or origin in {f"http://{host}" for host in allowed}

    def _reply(self, status: int, payload: dict) -> None:
        out = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(out)))
        self.end_headers()
        self.wfile.write(out)

    def do_POST(self) -> None:
        if self.path != "/results":
            self._reply(404, {"error": "Not found"})
            return
        if not self._same_origin():
            self._reply(403, {"error": "Results can only be saved from the listening page"})
            return
        try:
            n = int(self.headers.get("content-length") or "")
        except ValueError:
            n = -1
        if n <= 0 or n > 2_000_000:
            self.close_connection = True
            self._reply(400, {"error": "A JSON body under 2 MB with a Content-Length is required"})
            return
        try:
            body = json.loads(self.rfile.read(n))
        except (json.JSONDecodeError, UnicodeDecodeError):
            self._reply(400, {"error": "Body is not JSON"})
            return
        if not isinstance(body, dict) or not isinstance(body.get("answers"), dict):
            self._reply(400, {"error": "Expected {build, answers}"})
            return
        RESULTS.mkdir(parents=True, exist_ok=True)
        path = RESULTS / f"listen-{time.strftime('%Y%m%d-%H%M%S')}-{secrets.token_hex(3)}.json"
        path.write_text(json.dumps(body, indent=1, ensure_ascii=False))
        self._reply(200, {"saved": str(path)})


def serve(args) -> None:
    if args.port == 8792:
        raise SystemExit("8792 is the speech server's port.")
    Handler.port = args.port
    print(f"Listening test on http://127.0.0.1:{args.port}  (answers save to {RESULTS})")
    ThreadingHTTPServer(("127.0.0.1", args.port), Handler).serve_forever()


def score(args) -> None:
    key = json.loads(KEY.read_text())
    res = json.loads(Path(args.file).read_text())
    if res.get("build") != key.get("build"):
        print("warning: results are from a different build of the page", file=sys.stderr)
    pair = defaultdict(lambda: [0, 0, 0, 0])  # right, wrong, can't tell, flagged processed
    control = [0, 0]
    ranks = defaultdict(lambda: defaultdict(list))
    processed = []
    for tid, ans in res.get("answers", {}).items():
        t = key["trials"].get(tid)
        if not t:
            continue
        if t["type"] == "pair":
            row = pair[(t["variant"], t["mood"])]
            pick = ans.get("pick")
            if pick in (0, 1):
                row[0 if t["order"][pick] == "mood" else 1] += 1
            else:
                row[2] += 1
            flag = ans.get("processed")
            if flag in (0, 1) and t["order"][flag] == "mood" or flag == "both":
                row[3] += 1
        elif t["type"] == "control":
            control[0 if ans.get("pick") in (0, 1) else 1] += 1
        elif t["type"] == "rank":
            for i, name in enumerate(t["order"]):
                r = (ans.get("ratings") or {}).get(str(i)) or {}
                for k in ("mood", "natural"):
                    if r.get(k):
                        ranks[name][k].append(r[k])
        elif t["type"] == "processed":
            pick = ans.get("pick")
            heard = "–" if pick is None else ("neither" if pick == "neither" else t["order"][pick])
            processed.append((t["tempo"], t["pitch"], heard))
    print("Which one is the mood (right/wrong/can't tell, flagged processed):")
    for (v, m), (r, w, c, f) in sorted(pair.items()):
        print(f"  {v:9} {m:12} {r}/{w}/{c}  processed:{f}")
    print(f"Controls (no mood present): picked one {control[0]}, said can't tell {control[1]}")
    print("Ratings (1–5), mean:")
    for name, d in ranks.items():
        print(f"  {name:9} mood {sum(d['mood']) / max(1, len(d['mood'])):.2f}  natural {sum(d['natural']) / max(1, len(d['natural'])):.2f}")
    print("Processed? (tempo, pitch → which one the listener flagged):")
    for t, p, heard in processed:
        print(f"  tempo {t} pitch {p:+}: {heard}")


def main() -> None:
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    b = sub.add_parser("build")
    b.add_argument("--seed", type=int, default=5)
    s = sub.add_parser("serve")
    s.add_argument("--port", type=int, default=8798)
    sc = sub.add_parser("score")
    sc.add_argument("file")
    args = ap.parse_args()
    {"build": build, "serve": serve, "score": score}[args.cmd](args)


if __name__ == "__main__":
    main()
