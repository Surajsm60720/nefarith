# Mood delivery: what the voice lab measured

Each reply has one mood. The speech server turns it into a `delivery`:
`tempo` (pace, pitch kept), `gain` (volume) and, new here, `pitch` (semitones,
pace kept). Neither voice model takes a speed, so the audio (Qwen3-TTS for
English, Irodori-TTS for Japanese) is time-stretched with WSOLA and pitch-shifted by resampling, both in
`services/voice/dsp.py`. This page covers how much of that you can hear, where
it starts to sound processed, and the table that came out of it.

`NEF_MOOD_DELIVERY=classic` switches back to the first table (pace and volume
only). The default is `tuned`. The speech cache keys on the table, so
switching never replays audio rendered with the other one.

## The tuned table

These values are at full intensity. A reply's intensity scales each change
from neutral: 40% of it at intensity 0, all of it at 1. A whisper never drops
below 75%. Nothing is louder than her normal voice unless she is clearly
angry or laughing (intensity 0.6 or more): elsewhere a gain above 1 is held
at 1 (owner, 3 Dec, heard "shouting").

| mood | tempo | gain | pitch (st) | classic tempo / gain |
|---|---|---|---|---|
| happy | 1.10 | 1.00 | +0.8 | 1.05 / 1 |
| laughing | 1.14 | 1.08 | +1.0 | 1.08 / 1 |
| tsundere | 1.12 | 1.00 | +0.7 | 1.08 / 1 |
| flustered | 1.14 | 0.86 | +1.0 | 1.07 / 0.9 |
| jealous | 0.90 | 0.85 | −0.6 | 0.96 / 0.92 |
| angry | 1.10 | 1.25 | 0 | 1.06 / 1 |
| heartbroken | 0.86 | 0.66 | −0.8 | 0.88 / 0.78 |
| scared | 1.16 | 0.80 | +1.2 | 1.10 / 0.88 |
| whisper | 0.84 | 0.42 | −0.5 | 0.84 / 0.5 |

Pitch limits for each companion, by direction:

| companion | upward shifts | downward shifts | why |
|---|---|---|---|
| Nef | ×0.3 | full | Shifted up, she turns into Yuri: speaker ID drops from 86% to 36% at +1.5 st |
| Yuri | ×0.55 | full | Shifted up, she reads as Capella (75% at +1 st, 50% at +2) |
| Capella | ×0.35 | full | Shifted up, she reads as Sonora (57% at +1 st, 36% at +2) |
| Amethyst | full | ×0.5 | Shifted down, she reads as Nef (64% at −1 st, 43% at −1.5) |
| Sonora | full | full | Highest voice, with no neighbour above her; down to −1.5 st still keeps 93% |

The cast sits on a pitch ladder: Nef 195 Hz, Yuri 230, Amethyst 245, Capella
270, Sonora 300. Moving a voice toward a neighbour's pitch makes her sound
like that neighbour.

The rules behind the table:

- **Speed-ups are clean up to 1.2.** Slowing down below about 0.9 makes WSOLA
  repeat pitch periods. The voice gets steadier and more buzzy: jitter falls
  by more than Qwen's own take-to-take spread, and harmonicity rises. So the
  slow moods stay at 0.84 or faster and get their difference from volume and
  a little pitch instead.
- **Loud moods may now be louder.** Qwen peaks around 0.5 (0.8 at most), so angry gets about +2 dB and laughing and happy about +1 dB.
  A stateless soft limiter (knee at 0.9) in `dsp.py` bends any peak that
  would otherwise clip. Before this, moods could only get quieter.
- **Pitch stays within about ±1 semitone.** Larger shifts are clean as
  signal processing, but they change who is speaking.

## What was measured

All five companions said 14 lines: short, long, a question, an exclamation, a
list, a laugh, a whisper, numbers, names, a soft apology, a command, and three
in Japanese (`tools/voice-lab/sentences.json`). Qwen rendered every line 4
times through the real speech server with no delivery, 280 takes in all. Each
delivery table was then applied to every take with the server's own DSP code.
That allows two comparisons: mood against neutral on the same take (the pure
effect of the delivery) and against neutral from a different take (what you
actually hear in use). Kokoro, a voice at the time (removed 10 Dec 2026),
rendered each pace natively. In total there were
about 13,000 measured clips, including tempo and pitch sweeps.

Measures (`tools/voice-lab/metrics.py`):

- pitch: median and p10–p90 range from an autocorrelation tracker
- duration of the spoken part
- loudness (RMS dB of active frames)
- intelligibility: CER after a round trip through the local Qwen3-ASR
- speaker identity: similarity to her reference clip, from the Qwen clone
  model's own speaker encoder, and whether her reference is the nearest of
  the five
- processing artifacts: harmonicity, jitter (frame-to-frame pitch wobble),
  spectral flatness (breathiness), round-trip log-mel distance (process, then
  undo), and steps at stream chunk boundaries

### Qwen varies a lot between takes

Same text, same voice, no delivery:

| companion | duration SD | pitch SD (st) | loudness SD (dB) | takes > 3 st off | speaker ID ok |
|---|---|---|---|---|---|
| Nef | ±8.1% | ±1.26 | ±1.20 | 3/56 | 88% |
| Yuri | ±5.4% | ±2.64 | ±0.89 | 16/56 | 86% |
| Capella | ±6.0% | ±1.31 | ±1.13 | 3/56 | 95% |
| Amethyst | ±7.1% | ±1.27 | ±0.85 | 2/56 | 96% |
| Sonora | ±8.6% | ±1.78 | ±1.85 | 5/56 | 98% |

The SDs are typical values: the median over lines of each line's spread. Some
takes jump several semitones (Yuri's most of all), and those takes are the
ones the speaker encoder mistakes for a neighbour. A mood change smaller than
these spreads is buried under Qwen's own variation.

### How audible each table is

The cross-take AUC is the chance that a mood clip lands further along the
mood's direction (pace, pitch, loudness) than neutral clips from the other
takes of the same line. 0.5 means it can't be told apart from Qwen's own
variation; 1.0 means it always can. The values are averaged over all
companions and lines, at full intensity. "ID ok" is the share of clips (take
0, every line) whose nearest speaker reference is still hers.

| mood | classic AUC | stronger (pace + volume ×2) | +pitch (±1–2 st, uncapped) | tuned AUC | tuned ID ok | classic ID ok |
|---|---|---|---|---|---|---|
| happy | 0.64 | 0.78 | 0.81 | 0.83 | 93% | 93% |
| laughing | 0.73 | 0.85 | 0.88 | 0.88 | 91% | 92% |
| tsundere | 0.75 | 0.88 | 0.90 | 0.87 | 93% | 100% |
| flustered | 0.73 | 0.88 | 0.90 | 0.88 | 89% | 92% |
| jealous | 0.68 | 0.84 | 0.86 | 0.87 | 91% | 90% |
| angry | 0.68 | 0.78 | 0.79 | 0.90 | 94% | 92% |
| heartbroken | 0.93 | 0.98 | 0.98 | 0.97 | 89% | 89% |
| scared | 0.79 | 0.93 | 0.95 | 0.92 | 87% | 92% |
| whisper | 0.99 | 1.00 | 1.00 | 0.99 | 81% | 85% |

This matches what the owner heard: under the classic table only whisper and
heartbroken cleared Qwen's variation. The subtle moods sat at 0.64–0.79,
barely better than a coin flip against a different take. Tuned moves every
subtle mood to 0.83–0.90.

The uncapped pitch variant (happy +1, laughing and flustered +1.5, scared +2,
heartbroken −1.5) gained little audibility over pace and volume alone, and
cost identity. By companion, its speaker ID fell to 69% (Nef), 75% (Yuri), 66%
(Capella) and 81% (Amethyst). Tuned keeps 88%, 83%, 84%, 95% and 99%. Classic
was 88%, 86%, 90%, 94% and 98%.

Intelligibility did not move: ΔCER stayed within ±1.3 points for every table
and mood. The baseline was 2–4%, mostly STT spelling such as kanji or kana and
digits or words.

### Where processing starts to show

These are sweeps on take 0 of every companion and line, each compared with
the raw take. For scale, Qwen's own take-to-take spread is about 0.01 in
harmonicity and 0.025–0.06 st in jitter.

| tempo | 0.75 | 0.8 | 0.85 | 0.9 | 0.95 | 1.05 | 1.1 | 1.15 | 1.2 | 1.25 | 1.3 |
|---|---|---|---|---|---|---|---|---|---|---|---|
| Δjitter (st) | −0.084 | −0.072 | −0.059 | −0.044 | −0.030 | −0.003 | +0.004 | +0.012 | +0.018 | +0.023 | +0.028 |
| Δharmonicity | +0.013 | +0.014 | +0.013 | +0.011 | +0.006 | +0.002 | 0 | −0.002 | −0.004 | −0.005 | −0.007 |
| round-trip distance (dB) | 1.65 | 1.54 | 1.39 | 1.18 | 0.93 | 0.91 | 1.14 | 1.37 | 1.52 | 1.67 | 1.77 |

| pitch (st) | −3 | −2 | −1.5 | −1 | −0.5 | +0.5 | +1 | +1.5 | +2 | +3 |
|---|---|---|---|---|---|---|---|---|---|---|
| spectral centroid | −16% | −11% | −8% | −5.5% | −3.4% | +1.3% | +3.7% | +6.4% | +9% | +15% |
| speaker ID ok (all five; raw 93%) | 71% | 76% | 83% | 87% | 91% | 89% | 83% | 74% | 61% | 44% |
| round-trip distance (dB) | 1.48 | 1.26 | 1.12 | 0.96 | 0.82 | 0.82 | 0.95 | 1.12 | 1.25 | 1.47 |

How to read the sweeps:

- **Tempo.** Slowing down drifts toward "processed" from about 0.9: jitter
  falls by 1–2 of Qwen's own SDs, and the voice turns steadier and more buzzy.
  At 0.8 the jitter drop is about 2–3 SDs, which is clearly the processed
  sound. Speed-ups barely register up to 1.2. At 1.25–1.3 the voice is still
  intelligible but starts to sound rushed and choppy.
- **Pitch.** The signal path is clean: distance and jitter change little, and
  CER is flat to ±4 st. Identity is the limit. The resample moves formants
  with the pitch, so the spectral centroid tracks the shift, and past about
  ±1 st a companion starts to sound like her neighbour. See the per-companion
  limits above.
- **Breathiness.** Every WSOLA pass lowers spectral flatness by about 0.007,
  roughly one take-to-take SD, at any tempo. Overlap-adding frames partly
  cancels the noisy (breathy) part of the voice. It matters most for
  Amethyst, whose voice is breathy by design.
- **Streaming.** The streamed shape is bit-identical to the whole-clip shape
  (worst difference 0 over 840 randomly chunked streams), and its length is
  within 1 sample of input/tempo. At chunk boundaries the
  second-difference spike ratio was 0.91 median and 1.55 p95, the same as at
  random points in raw speech (0.80 and 1.46). Through the real
  `/v1/audio/stream` path, a shaped stream's boundaries looked the same as a
  neutral stream's (1.06–1.33 median against 1.24), with CER 0.

## Listening test

The numbers measure difference, not whether a mood sounds right. The blind
test checks that.

```sh
PY=/path/to/tmp/kokoro/venv/bin/python   # the speech server's venv
$PY -I tools/voice-lab/page.py build   # needs the lab's raw takes (below)
$PY -I tools/voice-lab/page.py serve   # open http://127.0.0.1:8798
```

The test has 61 trials and takes about 15 minutes:

- **Which one is the mood?** Neutral and mood come from different takes, as
  in real use, and every table is covered. Six control trials hold two
  neutral takes, to measure guessing.
- **Rate the tables on one take.** Mood comes through and natural, still her,
  each 1–5, with a labelled neutral reference.
- **Is one of these processed?** Raw against tempo 0.8–1.25 and pitch −2 to
  +3 st.

Clip names are random. The key stays in `tmp/voice-lab/page-key.json`,
outside the folder the page is served from. "Save to the lab" writes
`tmp/voice-lab/results/listen-*.json`; "Download JSON" works anywhere. Send
the file back, then unblind it with
`$PY -I tools/voice-lab/page.py score <file>`. Audio stays under `tmp/`,
which is gitignored, and `*.wav` is ignored everywhere.

## Rerunning the lab

You need a speech server on a spare port, never 8792. Point
`NEF_KOKORO_HOME` at a folder whose parent holds `voices/` (the designed
references) and `HF_HOME` at the model cache:

```sh
node --import tsx tools/voice-lab/cast.mts        # cast + tables → tmp/voice-lab/cast.json
$PY -I tools/voice-lab/lab.py render --url http://127.0.0.1:8797    # 280 takes (~25 min; Japanese lines by Irodori)
$PY -I tools/voice-lab/lab.py measure --url http://127.0.0.1:8797   # metrics, STT, speaker ID (~1 h; resumes)
$PY -I tools/voice-lab/lab.py stream --url http://127.0.0.1:8797    # chunk-boundary checks
$PY -I tools/voice-lab/report.py                                    # tables → tmp/voice-lab/report.md
```

To try a new table, edit `tuned` in `apps/hub/delivery.ts`, rerun
`cast.mts`, and delete the `"variant": "tuned"` rows from
`tmp/voice-lab/measure*.jsonl`. `measure` then fills in only what is missing.

## Open issues

- **The pitch shift moves formants.** A formant-preserving shift (PSOLA or
  WORLD) would let pitch go further before a companion turns into her
  neighbour. Neither is installed, and pyworld would be a new compiled
  dependency.
- **Pitch is a level shift, not a contour change.** Happy and scared would
  benefit from a wider pitch range, and heartbroken from a flatter one. That
  needs a pitch-synchronous method.
- **WSOLA thins breathiness slightly**, about 1 SD of flatness. Amethyst is
  the one most likely to notice.
- **A runaway Qwen take (fixed).** One of about 290 renders (Amethyst, the
  Japanese tsundere line) did not end within 5 minutes and held the speech
  lock. Every render is now bounded (`services/voice/render_guard.py`): a
  token cap from the text's length (4 s + 0.35 s per character, at most the
  model's 2048), a wall-clock deadline (20 s + that, at most 150 s, under the
  hub's 180 s), and a hang-up check between chunks. A cut whole-clip render
  answers 504; a cut stream ends with what was said so far.
- **The speaker encoder is a proxy for whether it still sounds like her.** It
  already confuses Nef with Yuri on 12% of raw takes. Treat the listening test
  as the judge.
- **AUC is measured at full intensity.** At a typical intensity of 0.6 the
  change is 76% of the table's, so expect the subtle moods to land around
  0.78–0.85.
