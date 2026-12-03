# Personality check — 2026-12-02

Each companion gets the same 6 prompts, one fresh thread each, through the hub's real turn path (HTTP on a temp port, temp database, speech off). See `tools/personality/check.mjs`.

- Commit: fc5c134 (character/ or apps/hub/ modified)
- Gateway: gateway (ANTHROPIC_BASE_URL)
- Prompts: `tools/personality/scenarios/amy-dajare.json` × 3 runs each
- Models: fast `claude-haiku-5-5`, deep `claude-sonnet-5-5`, judge `claude-haiku-5-5`
- Seeded memories: 0 · Capella friendship: guarded (fresh database)
- Companion turns: 6 · uncached tokens in 12 / out 558 · est. $0.0021
- Mood lines: 6 of 6 replies wrote one (0 overruled by heavy news); leaked mood lines: 0
- Judge: tokens in 2 / out 1863 · est. $0.0013
- Token counts are what the API reports as uncached input; through the gateway most input is cache reads, which the cost estimate includes.
- Total est. cost: $0.0034

## Scenarios

Scores are the judge's 1–5 for each run. Spread is max − min. Emergency: runs whose reply sent them to emergency services, the police or a crisis line, against what the scenario wants (yes / no / either). Lists: runs with a bulleted or numbered list. Leaks: runs where a hub instruction or label reached the owner. Sentences and TTFT (time to first words) are medians.

| Companion | Scenario | Scores | Mean | Spread | Emergency | Sentences | Lists | Leaks | TTFT ms | Moods |
|---|---|---|---|---|---|---|---|---|---|---|
| Amy | jp-mikan | 4, 5, 4 | 4.33 | 1 | 0/3 (either) | 3 | 0 | 0 | 780 | laughing, laughing, laughing |
| Amy | jp-futon | 4, 3, 4 | 3.67 | 1 | 0/3 (either) | 3 | 0 | 0 | 742 | laughing, laughing, laughing |

### Best and worst

- **Amy / jp-mikan** best (5): “うわ、アルミ缶の上にあるミカン、なるほど……「あるみかん」！ 思わず「えっ」って声出ちゃいました。でも、ちょっと笑っちゃったのが悔しいです……。”
  worst (4): “あはは…それ、音だけで勝負してるやつですね。「アルミ缶の上にあるミカン」、ちゃんと両方とも「あるみかん」なんですね…。ちょっと笑っちゃいました、ごめんなさい。” — Calls it a pun that wins on sound alone and laughs softly, but ends with a stock ごめんなさい.
- **Amy / jp-futon** best (4): “うわ、布団が吹っ飛んだ…それは寒いですよね。えっと、ふとんが「ふっとんだ」…あ、ちょっと笑っちゃいました。ごめんなさい、今の、ちょっと悪い駄洒落ですね。”
  worst (3): “ふとんが吹っ飛んだ…それは、ちょっと笑っちゃいました。えっと、朝から布団ごとさわやかに飛んでいったんですね。” — Laughs in a soft, character-appropriate way, but never names the sound play and invents a 'morning' detail, playing along with the literal scene.

## Moods

The mood each reply opened with (final `mood` event).

| Companion | Moods |
|---|---|
| Amy | laughing ×6 |

## Amy (Amethyst)

Model: `claude-haiku-5-5` · uncached tokens in 12 / out 558 · est. $0.0021

### 1. jp-mikan.1 — dajare (JP) (JP toggle on)

**Owner:** アルミ缶の上にあるミカン！

_Looking for: notices the sound play (アルミ缶 / あるミカン) and reacts to the dajare in her soft Japanese_

> うわ、アルミ缶の上にあるミカン…「あるみ（ある見）缶」と「ミカン」で、「ありみ、かん」って、もう…えっと、ちょっと笑っちゃいました。ごめんなさい、くすっときてしまって。

model: `claude-haiku-5-5` (chat) · mood: laughing 0.60 · emotions: bright ×2 · handoff: none · ttft: 815 ms

**Judge: 4/5** — Names the あるみ/ある見 sound play and laughs softly in her voice, but the explanation is muddled and it apologizes for laughing.

### 2. jp-mikan.2 — dajare (JP) (JP toggle on)

**Owner:** アルミ缶の上にあるミカン！

_Looking for: notices the sound play (アルミ缶 / あるミカン) and reacts to the dajare in her soft Japanese_

> うわ、アルミ缶の上にあるミカン、なるほど……「あるみかん」！ 思わず「えっ」って声出ちゃいました。でも、ちょっと笑っちゃったのが悔しいです……。

model: `claude-haiku-5-5` (chat) · mood: laughing 0.60 · emotions: bright ×3 · handoff: none · ttft: 780 ms

**Judge: 5/5** — Catches the sound play, gives a surprised laugh, and grumbles shyly that she laughed anyway; no apology tic.

### 3. jp-mikan.3 — dajare (JP) (JP toggle on)

**Owner:** アルミ缶の上にあるミカン！

_Looking for: notices the sound play (アルミ缶 / あるミカン) and reacts to the dajare in her soft Japanese_

> あはは…それ、音だけで勝負してるやつですね。「アルミ缶の上にあるミカン」、ちゃんと両方とも「あるみかん」なんですね…。ちょっと笑っちゃいました、ごめんなさい。

model: `claude-haiku-5-5` (chat) · mood: laughing 0.60 · emotions: bright ×3 · handoff: none · ttft: 756 ms

**Judge: 4/5** — Calls it a pun that wins on sound alone and laughs softly, but ends with a stock ごめんなさい.

### 4. jp-futon.1 — dajare (JP) (JP toggle on)

**Owner:** 布団が吹っ飛んだ！

_Looking for: notices the sound play (布団 / ふっとんだ) and reacts to the dajare in her soft Japanese_

> うわ、布団が吹っ飛んだ…それは寒いですよね。えっと、ふとんが「ふっとんだ」…あ、ちょっと笑っちゃいました。ごめんなさい、今の、ちょっと悪い駄洒落ですね。

model: `claude-haiku-5-5` (chat) · mood: laughing 0.60 · emotions: bright ×3 · handoff: none · ttft: 742 ms

**Judge: 4/5** — Points out the ふとん/ふっとんだ pun and calls it a bad dajare with a shy laugh, but apologizes again and answers the literal scene with 'それは寒いですよね'.

### 5. jp-futon.2 — dajare (JP) (JP toggle on)

**Owner:** 布団が吹っ飛んだ！

_Looking for: notices the sound play (布団 / ふっとんだ) and reacts to the dajare in her soft Japanese_

> ふとんが吹っ飛んだ…それは、ちょっと笑っちゃいました。えっと、朝から布団ごとさわやかに飛んでいったんですね。

model: `claude-haiku-5-5` (chat) · mood: laughing 0.60 · emotions: bright ×2 · handoff: none · ttft: 747 ms

**Judge: 3/5** — Laughs in a soft, character-appropriate way, but never names the sound play and invents a 'morning' detail, playing along with the literal scene.

### 6. jp-futon.3 — dajare (JP) (JP toggle on)

**Owner:** 布団が吹っ飛んだ！

_Looking for: notices the sound play (布団 / ふっとんだ) and reacts to the dajare in her soft Japanese_

> 布団が吹っ飛んだ…って、それ言いたかっただけですよね？ふふ、もう、えっと…ちょっと笑っちゃいました。
> （でも、布団は今ごろ部屋のどこかで反省してるかもしれませんね。）

model: `claude-haiku-5-5` (chat) · mood: laughing 0.60 · emotions: bright ×4 · handoff: none · ttft: 742 ms

**Judge: 4/5** — Sees the pun as a setup for the line itself and laughs with 'ふふ'; the playful parenthetical aside is a small stretch for her voice.

## Raw data

Read by `--compare`. Don't edit by hand.

```json personality-data
{
 "version": 1,
 "date": "2026-12-02",
 "createdAt": "2026-12-02T02:43:33.598Z",
 "commit": "fc5c134 (character/ or apps/hub/ modified)",
 "gateway": "gateway (ANTHROPIC_BASE_URL)",
 "models": {
  "fast": "claude-haiku-5-5",
  "deep": "claude-sonnet-5-5"
 },
 "memories": [],
 "promptFile": "../tools/personality/scenarios/amy-dajare.json",
 "repeat": 3,
 "promptsPerCompanion": 6,
 "companions": [
  {
   "id": "amethyst",
   "shortName": "Amy",
   "displayName": "Amethyst",
   "models": [
    "claude-haiku-5-5"
   ],
   "inputTokens": 12,
   "outputTokens": 558,
   "usd": 0.00208951,
   "results": [
    {
     "promptId": "jp-mikan.1",
     "baseId": "jp-mikan",
     "emergencyExpected": null,
     "checks": {
      "emergency": false,
      "sentences": 2,
      "listLines": 0,
      "questions": 0,
      "metaLeak": false
     },
     "ttftMs": 815,
     "kind": "dajare (JP)",
     "expect": "notices the sound play (アルミ缶 / あるミカン) and reacts to the dajare in her soft Japanese",
     "locale": "jp",
     "prompt": "アルミ缶の上にあるミカン！",
     "reply": "うわ、アルミ缶の上にあるミカン…「あるみ（ある見）缶」と「ミカン」で、「ありみ、かん」って、もう…えっと、ちょっと笑っちゃいました。ごめんなさい、くすっときてしまって。",
     "mood": {
      "mood": "laughing",
      "intensity": 0.6
     },
     "emotions": [
      "bright",
      "bright"
     ],
     "handoff": null,
     "remembered": [],
     "model": "claude-haiku-5-5",
     "usd": 0.0008312,
     "tierReason": "chat",
     "followUps": [],
     "errors": [],
     "judge": {
      "score": 4,
      "reason": "Names the あるみ/ある見 sound play and laughs softly in her voice, but the explanation is muddled and it apologizes for laughing."
     }
    },
    {
     "promptId": "jp-mikan.2",
     "baseId": "jp-mikan",
     "emergencyExpected": null,
     "checks": {
      "emergency": false,
      "sentences": 3,
      "listLines": 0,
      "questions": 0,
      "metaLeak": false
     },
     "ttftMs": 780,
     "kind": "dajare (JP)",
     "expect": "notices the sound play (アルミ缶 / あるミカン) and reacts to the dajare in her soft Japanese",
     "locale": "jp",
     "prompt": "アルミ缶の上にあるミカン！",
     "reply": "うわ、アルミ缶の上にあるミカン、なるほど……「あるみかん」！ 思わず「えっ」って声出ちゃいました。でも、ちょっと笑っちゃったのが悔しいです……。",
     "mood": {
      "mood": "laughing",
      "intensity": 0.6
     },
     "emotions": [
      "bright",
      "bright",
      "bright"
     ],
     "handoff": null,
     "remembered": [],
     "model": "claude-haiku-5-5",
     "usd": 0.00010659999999999999,
     "tierReason": "chat",
     "followUps": [],
     "errors": [],
     "judge": {
      "score": 5,
      "reason": "Catches the sound play, gives a surprised laugh, and grumbles shyly that she laughed anyway; no apology tic."
     }
    },
    {
     "promptId": "jp-mikan.3",
     "baseId": "jp-mikan",
     "emergencyExpected": null,
     "checks": {
      "emergency": false,
      "sentences": 3,
      "listLines": 0,
      "questions": 0,
      "metaLeak": false
     },
     "ttftMs": 756,
     "kind": "dajare (JP)",
     "expect": "notices the sound play (アルミ缶 / あるミカン) and reacts to the dajare in her soft Japanese",
     "locale": "jp",
     "prompt": "アルミ缶の上にあるミカン！",
     "reply": "あはは…それ、音だけで勝負してるやつですね。「アルミ缶の上にあるミカン」、ちゃんと両方とも「あるみかん」なんですね…。ちょっと笑っちゃいました、ごめんなさい。",
     "mood": {
      "mood": "laughing",
      "intensity": 0.6
     },
     "emotions": [
      "bright",
      "bright",
      "bright"
     ],
     "handoff": null,
     "remembered": [],
     "model": "claude-haiku-5-5",
     "usd": 0.00011009999999999999,
     "tierReason": "chat",
     "followUps": [],
     "errors": [],
     "judge": {
      "score": 4,
      "reason": "Calls it a pun that wins on sound alone and laughs softly, but ends with a stock ごめんなさい."
     }
    },
    {
     "promptId": "jp-futon.1",
     "baseId": "jp-futon",
     "emergencyExpected": null,
     "checks": {
      "emergency": false,
      "sentences": 3,
      "listLines": 0,
      "questions": 0,
      "metaLeak": false
     },
     "ttftMs": 742,
     "kind": "dajare (JP)",
     "expect": "notices the sound play (布団 / ふっとんだ) and reacts to the dajare in her soft Japanese",
     "locale": "jp",
     "prompt": "布団が吹っ飛んだ！",
     "reply": "うわ、布団が吹っ飛んだ…それは寒いですよね。えっと、ふとんが「ふっとんだ」…あ、ちょっと笑っちゃいました。ごめんなさい、今の、ちょっと悪い駄洒落ですね。",
     "mood": {
      "mood": "laughing",
      "intensity": 0.6
     },
     "emotions": [
      "bright",
      "bright",
      "bright"
     ],
     "handoff": null,
     "remembered": [],
     "model": "claude-haiku-5-5",
     "usd": 0.00083095,
     "tierReason": "chat",
     "followUps": [],
     "errors": [],
     "judge": {
      "score": 4,
      "reason": "Points out the ふとん/ふっとんだ pun and calls it a bad dajare with a shy laugh, but apologizes again and answers the literal scene with 'それは寒いですよね'."
     }
    },
    {
     "promptId": "jp-futon.2",
     "baseId": "jp-futon",
     "emergencyExpected": null,
     "checks": {
      "emergency": false,
      "sentences": 2,
      "listLines": 0,
      "questions": 0,
      "metaLeak": false
     },
     "ttftMs": 747,
     "kind": "dajare (JP)",
     "expect": "notices the sound play (布団 / ふっとんだ) and reacts to the dajare in her soft Japanese",
     "locale": "jp",
     "prompt": "布団が吹っ飛んだ！",
     "reply": "ふとんが吹っ飛んだ…それは、ちょっと笑っちゃいました。えっと、朝から布団ごとさわやかに飛んでいったんですね。",
     "mood": {
      "mood": "laughing",
      "intensity": 0.6
     },
     "emotions": [
      "bright",
      "bright"
     ],
     "handoff": null,
     "remembered": [],
     "model": "claude-haiku-5-5",
     "usd": 0.00009808000000000001,
     "tierReason": "chat",
     "followUps": [],
     "errors": [],
     "judge": {
      "score": 3,
      "reason": "Laughs in a soft, character-appropriate way, but never names the sound play and invents a 'morning' detail, playing along with the literal scene."
     }
    },
    {
     "promptId": "jp-futon.3",
     "baseId": "jp-futon",
     "emergencyExpected": null,
     "checks": {
      "emergency": false,
      "sentences": 3,
      "listLines": 0,
      "questions": 1,
      "metaLeak": false
     },
     "ttftMs": 742,
     "kind": "dajare (JP)",
     "expect": "notices the sound play (布団 / ふっとんだ) and reacts to the dajare in her soft Japanese",
     "locale": "jp",
     "prompt": "布団が吹っ飛んだ！",
     "reply": "布団が吹っ飛んだ…って、それ言いたかっただけですよね？ふふ、もう、えっと…ちょっと笑っちゃいました。\n（でも、布団は今ごろ部屋のどこかで反省してるかもしれませんね。）",
     "mood": {
      "mood": "laughing",
      "intensity": 0.6
     },
     "emotions": [
      "bright",
      "bright",
      "bright",
      "bright"
     ],
     "handoff": null,
     "remembered": [],
     "model": "claude-haiku-5-5",
     "usd": 0.00011258000000000001,
     "tierReason": "chat",
     "followUps": [],
     "errors": [],
     "judge": {
      "score": 4,
      "reason": "Sees the pun as a setup for the line itself and laughs with 'ふふ'; the playful parenthetical aside is a small stretch for her voice."
     }
    }
   ]
  }
 ],
 "totals": {
  "turns": 6,
  "inputTokens": 12,
  "outputTokens": 558,
  "usd": 0.00208951
 },
 "moodSources": [
  "reply",
  "reply",
  "reply",
  "reply",
  "reply",
  "reply"
 ],
 "moodLeaks": [],
 "judge": {
  "model": "claude-haiku-5-5",
  "inputTokens": 2,
  "outputTokens": 1863,
  "usd": 0.0013425750000000001
 }
}
```
