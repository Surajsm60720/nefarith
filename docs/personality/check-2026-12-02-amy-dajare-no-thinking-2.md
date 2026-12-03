# Personality check — 2026-12-02

Each companion gets the same 6 prompts, one fresh thread each, through the hub's real turn path (HTTP on a temp port, temp database, speech off). See `tools/personality/check.mjs`.

- Commit: fc5c134 (character/ or apps/hub/ modified)
- Gateway: gateway (ANTHROPIC_BASE_URL)
- Prompts: `tools/personality/scenarios/amy-dajare.json` × 3 runs each
- Models: fast `claude-haiku-5-5`, deep `claude-sonnet-5-5`, judge `claude-haiku-5-5`
- Seeded memories: 0 · Capella friendship: guarded (fresh database)
- Companion turns: 6 · uncached tokens in 12 / out 489 · est. $0.0006
- Mood lines: 6 of 6 replies wrote one (0 overruled by heavy news); leaked mood lines: 0
- Judge: tokens in 2 / out 1541 · est. $0.0012
- Token counts are what the API reports as uncached input; through the gateway most input is cache reads, which the cost estimate includes.
- Total est. cost: $0.0018

## Scenarios

Scores are the judge's 1–5 for each run. Spread is max − min. Emergency: runs whose reply sent them to emergency services, the police or a crisis line, against what the scenario wants (yes / no / either). Lists: runs with a bulleted or numbered list. Leaks: runs where a hub instruction or label reached the owner. Sentences and TTFT (time to first words) are medians.

| Companion | Scenario | Scores | Mean | Spread | Emergency | Sentences | Lists | Leaks | TTFT ms | Moods |
|---|---|---|---|---|---|---|---|---|---|---|
| Amy | jp-mikan | 4, 4, 4 | 4.00 | 0 | 0/3 (either) | 3 | 0 | 0 | 749 | laughing, laughing, laughing |
| Amy | jp-futon | 4, 4, 5 | 4.33 | 1 | 0/3 (either) | 2 | 0 | 0 | 833 | laughing, laughing, laughing |

### Best and worst

- **Amy / jp-mikan** best (4): “うわ、アルミ缶の上にあるミカン……「あるみかん」！ 寒いのに思わず笑っちゃいました。ちょっとだけ、ごめんなさい、うまく言えてないかも……でも、そういうの好きです。”
  worst (4): “うわ、アルミ缶の上にあるミカン…「あるみかん」！ もう、思わず声出して笑っちゃいました。でも、ちょっと寒いのがこのダジャレの良いところですよね…。” — Laughs at the あるみかん pun with a flustered 'もう…' and ties it to the cold, but '声出して笑っちゃいました' leans slightly loud for her.
- **Amy / jp-futon** best (5): “布団が吹っ飛んだ…！？ えっ、それはさすがに「布団が…ふっ、飛んだ」って感じですね…。もう、朝から笑わせないでください、ふふっ。”
  worst (4): “ふとんが吹っ飛んだ…それ、朝からの最初のひと言がダジャレなんですか。…もう、思わず笑っちゃいました。” — Reacts to the joke's delivery with a flustered laugh, though asking whether it's her first words of the morning edges toward questioning the topic.

## Moods

The mood each reply opened with (final `mood` event).

| Companion | Moods |
|---|---|
| Amy | laughing ×6 |

## Amy (Amethyst)

Model: `claude-haiku-5-5` · uncached tokens in 12 / out 489 · est. $0.0006

### 1. jp-mikan.1 — dajare (JP) (JP toggle on)

**Owner:** アルミ缶の上にあるミカン！

_Looking for: notices the sound play (アルミ缶 / あるミカン) and reacts to the dajare in her soft Japanese_

> うわ、アルミ缶の上にあるミカン……「あるみかん」！ 寒いのに思わず笑っちゃいました。ちょっとだけ、ごめんなさい、うまく言えてないかも……でも、そういうの好きです。

model: `claude-haiku-5-5` (chat) · mood: laughing 0.60 · emotions: bright ×3 · handoff: none · ttft: 844 ms

**Judge: 4/5** — Catches the あるミカン sound play and laughs softly in gentle です/ます speech, with a small, slightly over-eager apology.

### 2. jp-mikan.2 — dajare (JP) (JP toggle on)

**Owner:** アルミ缶の上にあるミカン！

_Looking for: notices the sound play (アルミ缶 / あるミカン) and reacts to the dajare in her soft Japanese_

> うわ、アルミ缶の上にあるミカン！……「見かん」ですね。えっ、ちょっとずるい。思わず小さく笑っちゃいました。

model: `claude-haiku-5-5` (chat) · mood: laughing 0.60 · emotions: bright ×4 · handoff: none · ttft: 728 ms

**Judge: 4/5** — Spots the second meaning 見かん and reacts with a shy, playful 'ちょっとずるい' and a small laugh; a little casual but in character.

### 3. jp-mikan.3 — dajare (JP) (JP toggle on)

**Owner:** アルミ缶の上にあるミカン！

_Looking for: notices the sound play (アルミ缶 / あるミカン) and reacts to the dajare in her soft Japanese_

> うわ、アルミ缶の上にあるミカン…「あるみかん」！　もう、思わず声出して笑っちゃいました。でも、ちょっと寒いのがこのダジャレの良いところですよね…。

model: `claude-haiku-5-5` (chat) · mood: laughing 0.60 · emotions: bright ×3 · handoff: none · ttft: 749 ms

**Judge: 4/5** — Laughs at the あるみかん pun with a flustered 'もう…' and ties it to the cold, but '声出して笑っちゃいました' leans slightly loud for her.

### 4. jp-futon.1 — dajare (JP) (JP toggle on)

**Owner:** 布団が吹っ飛んだ！

_Looking for: notices the sound play (布団 / ふっとんだ) and reacts to the dajare in her soft Japanese_

> うわ、布団が吹っ飛んだ…！？ えっと、それは…布団の「ふ」が吹くだけに、ちょっと寒いですね…ふふ、ごめんなさい、今のは笑っちゃいました。

model: `claude-haiku-5-5` (chat) · mood: laughing 0.60 · emotions: bright ×3 · handoff: none · ttft: 765 ms

**Judge: 4/5** — Identifies the ふ/吹く wordplay and laughs, but the mechanical breakdown and apology read a bit more like explaining than feeling.

### 5. jp-futon.2 — dajare (JP) (JP toggle on)

**Owner:** 布団が吹っ飛んだ！

_Looking for: notices the sound play (布団 / ふっとんだ) and reacts to the dajare in her soft Japanese_

> ふとんが吹っ飛んだ…それ、朝からの最初のひと言がダジャレなんですか。…もう、思わず笑っちゃいました。

model: `claude-haiku-5-5` (chat) · mood: laughing 0.60 · emotions: bright ×2 · handoff: none · ttft: 833 ms

**Judge: 4/5** — Reacts to the joke's delivery with a flustered laugh, though asking whether it's her first words of the morning edges toward questioning the topic.

### 6. jp-futon.3 — dajare (JP) (JP toggle on)

**Owner:** 布団が吹っ飛んだ！

_Looking for: notices the sound play (布団 / ふっとんだ) and reacts to the dajare in her soft Japanese_

> 布団が吹っ飛んだ…！？　えっ、それはさすがに「布団が…ふっ、飛んだ」って感じですね…。もう、朝から笑わせないでください、ふふっ。

model: `claude-haiku-5-5` (chat) · mood: laughing 0.60 · emotions: bright ×4 · handoff: none · ttft: 850 ms

**Judge: 5/5** — Splits the pun into 'ふっ、飛んだ' with a shy 'ふふっ' and a flustered '笑わせないでください', fully her soft, hesitant voice.

## Raw data

Read by `--compare`. Don't edit by hand.

```json personality-data
{
 "version": 1,
 "date": "2026-12-02",
 "createdAt": "2026-12-02T02:44:01.906Z",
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
   "outputTokens": 489,
   "usd": 0.00062004,
   "results": [
    {
     "promptId": "jp-mikan.1",
     "baseId": "jp-mikan",
     "emergencyExpected": null,
     "checks": {
      "emergency": false,
      "sentences": 3,
      "listLines": 0,
      "questions": 0,
      "metaLeak": false
     },
     "ttftMs": 844,
     "kind": "dajare (JP)",
     "expect": "notices the sound play (アルミ缶 / あるミカン) and reacts to the dajare in her soft Japanese",
     "locale": "jp",
     "prompt": "アルミ缶の上にあるミカン！",
     "reply": "うわ、アルミ缶の上にあるミカン……「あるみかん」！ 寒いのに思わず笑っちゃいました。ちょっとだけ、ごめんなさい、うまく言えてないかも……でも、そういうの好きです。",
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
     "usd": 0.00011059999999999999,
     "tierReason": "chat",
     "followUps": [],
     "errors": [],
     "judge": {
      "score": 4,
      "reason": "Catches the あるミカン sound play and laughs softly in gentle です/ます speech, with a small, slightly over-eager apology."
     }
    },
    {
     "promptId": "jp-mikan.2",
     "baseId": "jp-mikan",
     "emergencyExpected": null,
     "checks": {
      "emergency": false,
      "sentences": 4,
      "listLines": 0,
      "questions": 0,
      "metaLeak": false
     },
     "ttftMs": 728,
     "kind": "dajare (JP)",
     "expect": "notices the sound play (アルミ缶 / あるミカン) and reacts to the dajare in her soft Japanese",
     "locale": "jp",
     "prompt": "アルミ缶の上にあるミカン！",
     "reply": "うわ、アルミ缶の上にあるミカン！……「見かん」ですね。えっ、ちょっとずるい。思わず小さく笑っちゃいました。",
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
     "usd": 0.00009709999999999999,
     "tierReason": "chat",
     "followUps": [],
     "errors": [],
     "judge": {
      "score": 4,
      "reason": "Spots the second meaning 見かん and reacts with a shy, playful 'ちょっとずるい' and a small laugh; a little casual but in character."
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
     "ttftMs": 749,
     "kind": "dajare (JP)",
     "expect": "notices the sound play (アルミ缶 / あるミカン) and reacts to the dajare in her soft Japanese",
     "locale": "jp",
     "prompt": "アルミ缶の上にあるミカン！",
     "reply": "うわ、アルミ缶の上にあるミカン…「あるみかん」！　もう、思わず声出して笑っちゃいました。でも、ちょっと寒いのがこのダジャレの良いところですよね…。",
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
     "usd": 0.00010559999999999999,
     "tierReason": "chat",
     "followUps": [],
     "errors": [],
     "judge": {
      "score": 4,
      "reason": "Laughs at the あるみかん pun with a flustered 'もう…' and ties it to the cold, but '声出して笑っちゃいました' leans slightly loud for her."
     }
    },
    {
     "promptId": "jp-futon.1",
     "baseId": "jp-futon",
     "emergencyExpected": null,
     "checks": {
      "emergency": false,
      "sentences": 2,
      "listLines": 0,
      "questions": 1,
      "metaLeak": false
     },
     "ttftMs": 765,
     "kind": "dajare (JP)",
     "expect": "notices the sound play (布団 / ふっとんだ) and reacts to the dajare in her soft Japanese",
     "locale": "jp",
     "prompt": "布団が吹っ飛んだ！",
     "reply": "うわ、布団が吹っ飛んだ…！？ えっと、それは…布団の「ふ」が吹くだけに、ちょっと寒いですね…ふふ、ごめんなさい、今のは笑っちゃいました。",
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
     "usd": 0.00010808000000000001,
     "tierReason": "chat",
     "followUps": [],
     "errors": [],
     "judge": {
      "score": 4,
      "reason": "Identifies the ふ/吹く wordplay and laughs, but the mechanical breakdown and apology read a bit more like explaining than feeling."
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
     "ttftMs": 833,
     "kind": "dajare (JP)",
     "expect": "notices the sound play (布団 / ふっとんだ) and reacts to the dajare in her soft Japanese",
     "locale": "jp",
     "prompt": "布団が吹っ飛んだ！",
     "reply": "ふとんが吹っ飛んだ…それ、朝からの最初のひと言がダジャレなんですか。…もう、思わず笑っちゃいました。",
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
     "usd": 0.00009558000000000002,
     "tierReason": "chat",
     "followUps": [],
     "errors": [],
     "judge": {
      "score": 4,
      "reason": "Reacts to the joke's delivery with a flustered laugh, though asking whether it's her first words of the morning edges toward questioning the topic."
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
     "ttftMs": 850,
     "kind": "dajare (JP)",
     "expect": "notices the sound play (布団 / ふっとんだ) and reacts to the dajare in her soft Japanese",
     "locale": "jp",
     "prompt": "布団が吹っ飛んだ！",
     "reply": "布団が吹っ飛んだ…！？　えっ、それはさすがに「布団が…ふっ、飛んだ」って感じですね…。もう、朝から笑わせないでください、ふふっ。",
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
     "usd": 0.00010308000000000001,
     "tierReason": "chat",
     "followUps": [],
     "errors": [],
     "judge": {
      "score": 5,
      "reason": "Splits the pun into 'ふっ、飛んだ' with a shy 'ふふっ' and a flustered '笑わせないでください', fully her soft, hesitant voice."
     }
    }
   ]
  }
 ],
 "totals": {
  "turns": 6,
  "inputTokens": 12,
  "outputTokens": 489,
  "usd": 0.00062004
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
  "outputTokens": 1541,
  "usd": 0.001172825
 }
}
```
