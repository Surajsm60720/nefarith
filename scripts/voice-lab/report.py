"""Summarise tmp/voice-lab/measure.jsonl into markdown tables (tmp/voice-lab/report.md).

  $PY -I scripts/voice-lab/report.py

Read alongside docs/voice/mood-delivery.md.
"""

from __future__ import annotations

import json
import math
from collections import defaultdict
from itertools import product
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
LAB = ROOT / "tmp" / "voice-lab"


def load() -> list[dict]:
    rows: dict[str, dict] = {}
    for path in sorted(LAB.glob("measure*.jsonl")):
        for line in path.read_text().splitlines():
            if line.strip():
                row = json.loads(line)
                rows[row["key"]] = row
    return list(rows.values())


def fmt(v, digits=2) -> str:
    if v is None or (isinstance(v, float) and math.isnan(v)):
        return "–"
    if isinstance(v, float):
        return f"{v:+.{digits}f}" if digits >= 0 else f"{v:.{-digits}f}"
    return str(v)


def table(head: list[str], rows: list[list]) -> str:
    out = ["| " + " | ".join(head) + " |", "|" + "---|" * len(head)]
    out += ["| " + " | ".join(str(c) for c in r) + " |" for r in rows]
    return "\n".join(out)


def mean(xs) -> float:
    xs = [x for x in xs if x is not None and not (isinstance(x, float) and math.isnan(x))]
    return float(np.mean(xs)) if xs else float("nan")


def main() -> None:
    rows = load()
    raw = {(r["agent"], r["sentence"], r["take"]): r for r in rows if r.get("engine") == "qwen" and r["kind"] == "raw"}
    agents = sorted({k[0] for k in raw}, key=["nef", "yuri", "capella", "amethyst", "sonora"].index)
    sentences = sorted({k[1] for k in raw})
    md: list[str] = []
    summary: dict = {}

    # 1. Natural take-to-take variance of Qwen (no delivery).
    nat = {}
    nat_rows = []
    for a in agents:
        dur_sd, f0_sd, loud_sd, rng, cer, sim = [], [], [], [], [], []
        for s in sentences:
            takes = [raw[k] for k in raw if k[0] == a and k[1] == s]
            if len(takes) < 2:
                continue
            dur_sd.append(np.std(np.log([t["dur"] for t in takes]), ddof=1))
            f0s = [t["f0_st"] for t in takes if "f0_st" in t]
            if len(f0s) > 1:
                f0_sd.append(np.std(f0s, ddof=1))
            loud_sd.append(np.std([t["loud_db"] for t in takes], ddof=1))
            rng.extend(t.get("f0_range_st") for t in takes)
            cer.extend(t.get("cer") for t in takes)
            sim.extend(t.get("spk_sim") for t in takes)
        # Typical spread: the median over lines of each line's take-to-take SD, so a
        # rare runaway take (a jump of several semitones) doesn't set the scale.
        nat[a] = {"dur": float(np.median(dur_sd)), "f0": float(np.median(f0_sd)), "loud": float(np.median(loud_sd))}
        outliers = 0
        for s in sentences:
            f0s = [raw[k]["f0_st"] for k in raw if k[0] == a and k[1] == s and "f0_st" in raw[k]]
            outliers += sum(1 for f in f0s if abs(f - np.median(f0s)) > 3)
        nat[a]["pitch_outliers"] = outliers
        # Take-to-take SD of the artifact indicators, to judge processing against.
        for metric in ("harmonicity", "jitter_st", "flatness"):
            sds = []
            for s in sentences:
                vals = [raw[k].get(metric) for k in raw if k[0] == a and k[1] == s and raw[k].get(metric) is not None]
                if len(vals) > 1:
                    sds.append(np.std(vals, ddof=1))
            nat[a][metric] = float(np.median(sds)) if sds else float("nan")
        top_ok = mean([1.0 if raw[k].get("spk_top") == a else 0.0 for k in raw if k[0] == a])
        n_takes = sum(1 for k in raw if k[0] == a)
        nat_rows.append([a, f"±{100 * nat[a]['dur']:.1f}%", f"±{nat[a]['f0']:.2f}", f"±{nat[a]['loud']:.2f}",
                         f"{nat[a]['pitch_outliers']}/{n_takes}",
                         f"{mean(rng):.1f}", f"{100 * mean(cer):.1f}%", f"{mean(sim):.3f}", f"{100 * top_ok:.0f}%"])
    summary["natural"] = nat
    art_rows = [[a, f"±{nat[a]['harmonicity']:.4f}", f"±{nat[a]['jitter_st']:.4f}", f"±{nat[a]['flatness']:.4f}"] for a in agents]
    md.append("## 1. Qwen take-to-take variation (same text, same voice, no delivery)\n")
    md.append(table(["companion", "duration SD", "median pitch SD (st)", "loudness SD (dB)", "takes >3 st off", "pitch range p10–p90 (st)",
                     "STT CER", "speaker sim", "speaker ID ok"], nat_rows))
    md.append("\nTake-to-take SD of the processing indicators (a delivery's change smaller than this is buried in Qwen's own variation):\n")
    md.append(table(["companion", "harmonicity SD", "jitter SD (st)", "flatness SD"], art_rows))

    # 2. Mood effects per variant on Qwen.
    moods = [r for r in rows if r.get("engine") == "qwen" and r["kind"] == "mood"]
    variants = sorted({r["variant"] for r in moods}, key=lambda v: ["current", "stronger", "pitch", "tuned"].index(v))
    md.append("\n## 2. Qwen: mood effect against neutral, and whether it clears natural variation\n")
    md.append("Same-take deltas are the pure effect of the delivery. *d′* divides each delta by that companion's "
              "take-to-take SD (duration, pitch, loudness) and combines them. *Cross-take AUC* is the chance that a "
              "mood clip lands further along the mood's direction than a neutral clip of a different take of the same "
              "line: 0.5 is indistinguishable from Qwen's own variation, 1.0 always separable.\n")
    by = defaultdict(list)
    for r in moods:
        by[(r["variant"], r["mood"])].append(r)
    effect_rows = []
    summary["effects"] = {}
    for v in variants:
        for m in ["happy", "laughing", "tsundere", "flustered", "jealous", "angry", "heartbroken", "scared", "whisper"]:
            rs = by.get((v, m))
            if not rs:
                continue
            dd, df, dl, dcer, dh, dj, dfl, dsim, top, dprime = [], [], [], [], [], [], [], [], [], []
            auc_hits = auc_n = 0
            for r in rs:
                n = raw.get((r["agent"], r["sentence"], r["take"]))
                if not n or "f0_st" not in r or "f0_st" not in n:
                    continue
                sd = nat[r["agent"]]
                e = np.array([math.log(n["dur"] / r["dur"]) / sd["dur"], (r["f0_st"] - n["f0_st"]) / sd["f0"],
                              (r["loud_db"] - n["loud_db"]) / sd["loud"]])
                dd.append(r["dur"] / n["dur"] - 1)
                df.append(r["f0_st"] - n["f0_st"])
                dl.append(r["loud_db"] - n["loud_db"])
                dh.append(r.get("harmonicity", 0) - n.get("harmonicity", 0))
                dj.append(r.get("jitter_st", 0) - n.get("jitter_st", 0))
                dfl.append(r["flatness"] - n["flatness"])
                dprime.append(float(np.linalg.norm(e)))
                if "cer" in r and "cer" in n:
                    dcer.append(r["cer"] - n["cer"])
                if "spk_sim" in r:
                    dsim.append(r["spk_sim"] - n["spk_sim"])
                    top.append(1.0 if r["spk_top"] == r["agent"] else 0.0)
                # Cross-take: project both clips on the mood's expected direction (in SD
                # units) and see whether the mood clip lands further along it than
                # neutral clips from the other takes of the same line.
                scale = np.array([sd["dur"], sd["f0"], sd["loud"]])
                direction = np.array([math.log(r["tempo"]), r["pitch"], 20 * math.log10(r["gain"])]) / scale
                if np.linalg.norm(direction) < 1e-9:
                    continue
                u = direction / np.linalg.norm(direction)

                def feat(x):
                    return np.array([-math.log(x["dur"]), x["f0_st"], x["loud_db"]]) / scale

                for (a2, s2, t2), n2 in raw.items():
                    if a2 != r["agent"] or s2 != r["sentence"] or t2 == r["take"] or "f0_st" not in n2:
                        continue
                    sm, sn = feat(r) @ u, feat(n2) @ u
                    auc_hits += 1.0 if sm > sn else (0.5 if sm == sn else 0.0)
                    auc_n += 1
            auc = auc_hits / auc_n if auc_n else float("nan")
            row = {"dur": mean(dd), "f0": mean(df), "loud": mean(dl), "dprime": mean(dprime), "auc": auc,
                   "cer": mean(dcer), "harm": mean(dh), "jitter": mean(dj), "flat": mean(dfl), "sim": mean(dsim),
                   "top": mean(top)}
            summary["effects"][f"{v}/{m}"] = row
            effect_rows.append([v, m, f"{100 * row['dur']:+.0f}%", fmt(row["f0"]), fmt(row["loud"], 1),
                                f"{row['dprime']:.1f}", f"{row['auc']:.2f}", f"{100 * row['cer']:+.1f}",
                                fmt(row["harm"], 3), fmt(row["jitter"], 3), fmt(row["sim"], 3),
                                f"{100 * row['top']:.0f}%" if not math.isnan(row["top"]) else "–"])
    md.append(table(["table", "mood", "duration", "pitch (st)", "loud (dB)", "d′", "cross-take AUC", "ΔCER pts",
                     "Δharmonicity", "Δjitter (st)", "Δspeaker sim", "speaker ID ok"], effect_rows))

    # 3. Sweeps: where processing starts to show.
    sweeps = [r for r in rows if r.get("kind") == "sweep"]
    md.append("\n## 3. Qwen sweeps: where the processing starts to show (take 0, every companion and line)\n")
    md.append("Round-trip LSD processes a clip and then undoes it, so it doubles the damage; 0 is lossless. "
              "Harmonicity and jitter are measured on the processed clip against the raw take.\n")
    for kind in ("tempo", "pitch"):
        groups = defaultdict(list)
        for r in sweeps:
            if kind == "tempo" and r["pitch"] == 0:
                groups[r["tempo"]].append(r)
            elif kind == "pitch" and r["tempo"] == 1.0 and r["pitch"] != 0:
                groups[r["pitch"]].append(r)
        srows = []
        summary[f"sweep_{kind}"] = {}
        for key in sorted(groups):
            rs = groups[key]
            pairs = [(r, raw[(r["agent"], r["sentence"], 0)]) for r in rs if (r["agent"], r["sentence"], 0) in raw]
            dcer = mean([r["cer"] - n["cer"] for r, n in pairs if "cer" in r and "cer" in n])
            dh = mean([r.get("harmonicity", 0) - n.get("harmonicity", 0) for r, n in pairs])
            dj = mean([r.get("jitter_st", 0) - n.get("jitter_st", 0) for r, n in pairs])
            dfl = mean([r["flatness"] - n["flatness"] for r, n in pairs])
            dsim = mean([r["spk_sim"] - n["spk_sim"] for r, n in pairs if "spk_sim" in r])
            top = mean([1.0 if r.get("spk_top") == r["agent"] else 0.0 for r, _ in pairs if "spk_top" in r])
            dc = mean([r.get("centroid_hz", 0) / max(1, n.get("centroid_hz", 1)) - 1 for r, n in pairs])
            lsd = mean([r.get("rt_lsd") for r in rs])
            summary[f"sweep_{kind}"][str(key)] = {"cer": dcer, "harm": dh, "jitter": dj, "flat": dfl, "sim": dsim,
                                                  "top": top, "lsd": lsd, "centroid": dc}
            srows.append([key, f"{lsd:.2f}", f"{100 * dcer:+.1f}", fmt(dh, 3), fmt(dj, 3), fmt(dfl, 4),
                          f"{100 * dc:+.1f}%", fmt(dsim, 3), f"{100 * top:.0f}%"])
        md.append(f"\n### {kind}\n")
        md.append(table([kind, "round-trip LSD (dB)", "ΔCER pts", "Δharmonicity", "Δjitter (st)", "Δflatness",
                         "Δcentroid", "Δspeaker sim", "speaker ID ok"], srows))

    # 4. Identity per companion under the pitch variant(s).
    md.append("\n## 4. Identity per companion (speaker-encoder similarity to her reference; ID = nearest reference is hers)\n")
    id_rows = []
    for v in variants:
        for a in agents:
            rs = [r for r in moods if r["variant"] == v and r["agent"] == a and "spk_sim" in r]
            if not rs:
                continue
            worst = min(rs, key=lambda r: r["spk_sim"])
            wrong = defaultdict(int)
            for r in rs:
                if r["spk_top"] != a:
                    wrong[r["spk_top"]] += 1
            id_rows.append([v, a, f"{mean([r['spk_sim'] for r in rs]):.3f}", f"{worst['spk_sim']:.3f} ({worst['mood']})",
                            f"{100 * mean([1.0 if r['spk_top'] == a else 0.0 for r in rs]):.0f}%",
                            ", ".join(f"{k}×{n}" for k, n in sorted(wrong.items(), key=lambda kv: -kv[1])) or "–"])
    md.append(table(["table", "companion", "mean sim", "worst (mood)", "ID ok", "mistaken for"], id_rows))

    # 4b. Identity per companion along the pitch sweep.
    md.append("\n### Speaker ID kept, per companion, along the pitch sweep (take 0, all lines)\n")
    steps = sorted({r["pitch"] for r in sweeps if r["tempo"] == 1.0 and r["pitch"] != 0 and "spk_top" in r})
    sweep_rows = []
    for a in agents:
        base = [raw[k] for k in raw if k[0] == a and k[2] == 0 and "spk_top" in raw[k]]
        cells = [f"{100 * mean([1.0 if r['spk_top'] == a else 0.0 for r in base]):.0f}%"]
        for p in steps:
            rs = [r for r in sweeps if r["agent"] == a and r["tempo"] == 1.0 and r["pitch"] == p and "spk_top" in r]
            cells.append(f"{100 * mean([1.0 if r['spk_top'] == a else 0.0 for r in rs]):.0f}%")
        sweep_rows.append([a] + cells)
    md.append(table(["companion", "raw"] + [f"{p:+g} st" for p in steps], sweep_rows))

    # 5. Kokoro.
    kk = [r for r in rows if r.get("engine") == "kokoro"]
    if kk:
        neutral = {(r["agent"], r["sentence"]): r for r in kk if r.get("mood") == "neutral"}
        md.append("\n## 5. Kokoro (pace rendered natively, pitch and gain by the DSP)\n")
        krows = []
        for v in variants:
            for m in ["happy", "laughing", "tsundere", "flustered", "jealous", "angry", "heartbroken", "scared", "whisper"]:
                rs = [r for r in kk if r.get("variant") == v and r.get("mood") == m]
                pairs = [(r, neutral[(r["agent"], r["sentence"])]) for r in rs if (r["agent"], r["sentence"]) in neutral]
                pairs = [(r, n) for r, n in pairs if "f0_st" in r and "f0_st" in n]
                if not pairs:
                    continue
                cer_pairs = [r["cer"] - n["cer"] for r, n in pairs if "cer" in r and "cer" in n]
                krows.append([v, m, f"{100 * mean([r['dur'] / n['dur'] - 1 for r, n in pairs]):+.0f}%",
                              fmt(mean([r["f0_st"] - n["f0_st"] for r, n in pairs])),
                              fmt(mean([r["loud_db"] - n["loud_db"] for r, n in pairs]), 1),
                              f"{100 * mean(cer_pairs):+.1f}" if len(cer_pairs) >= 20 else "–",
                              fmt(mean([r.get("harmonicity", 0) - n.get("harmonicity", 0) for r, n in pairs]), 3)])
        md.append(table(["table", "mood", "duration", "pitch (st)", "loud (dB)", "ΔCER pts", "Δharmonicity"], krows))

    (LAB / "report.md").write_text("\n".join(md) + "\n")
    (LAB / "summary.json").write_text(json.dumps(summary, indent=1))
    print("\n".join(md))


if __name__ == "__main__":
    main()
