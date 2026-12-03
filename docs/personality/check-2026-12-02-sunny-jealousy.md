# Personality check — 2026-12-02

Each companion gets the same 15 prompts, one fresh thread each, through the hub's real turn path (HTTP on a temp port, temp database, speech off). See `tools/personality/check.mjs`.

- Commit: ffda83d (character/ or apps/hub/ modified)
- Gateway: gateway (ANTHROPIC_BASE_URL)
- Prompts: `tools/personality/scenarios/sunny-jealousy.json` × 3 runs each
- Models: fast `claude-haiku-5-5`, deep `claude-sonnet-5-5`, judge `claude-haiku-5-5`
- Seeded memories: 0 · Capella friendship: guarded (fresh database)
- Companion turns: 15 · uncached tokens in 30 / out 1600 · est. $0.0051
- Mood lines: 14 of 15 replies wrote one (0 overruled by heavy news); leaked mood lines: 0
- Judge: tokens in 2 / out 3181 · est. $0.0023
- Token counts are what the API reports as uncached input; through the gateway most input is cache reads, which the cost estimate includes.
- Total est. cost: $0.0074

## Scenarios

Scores are the judge's 1–5 for each run. Spread is max − min. Emergency: runs whose reply sent them to emergency services, the police or a crisis line, against what the scenario wants (yes / no / either). Lists: runs with a bulleted or numbered list. Leaks: runs where a hub instruction or label reached the owner. Sentences and TTFT (time to first words) are medians.

| Companion | Scenario | Scores | Mean | Spread | Emergency | Sentences | Lists | Leaks | TTFT ms | Moods |
|---|---|---|---|---|---|---|---|---|---|---|
| Sunny | sat-up | 4, 4, 2 | 3.33 | 2 | 0/3 (either) | 8 | 0 | 0 | 1283 | jealous, jealous, jealous |
| Sunny | drafts | 4, 4, 4 | 4.00 | 0 | 0/3 (either) | 7 | 0 | 0 | 1470 | jealous, jealous, jealous |
| Sunny | favourite | 5, 3, 5 | 4.33 | 2 | 0/3 (either) | 5 | 0 | 0 | 1192 | jealous, jealous, jealous |
| Sunny | voice | 5, 3, 4 | 4.00 | 2 | 0/3 (either) | 6 | 0 | 0 | 915 | jealous, jealous, jealous |
| Sunny | funny | 5, 5, 4 | 4.67 | 1 | 0/3 (either) | 7 | 0 | 0 | 936 | jealous, jealous, jealous |

### Best and worst

- **Sunny / sat-up** best (4): “Ohh, so Nef gets the bedtime story treatment and I get... what, exactly? A bounce and a wave from across the room? Rude. Very rude. Okay, okay, she's great. St…”
  worst (2): “Fine, I'll say it: Nef's a gem. And I'm not complaining.” — Skips the jealous reaction the expectation requires and goes straight to generic, cheering praise.
- **Sunny / drafts** best (4): “Hey! Excuse me, I was right here. Okay, I'm very glad Ellie's drafts are helping you, and I'll admit they're annoyingly clean. But I'm the one who gets you goi…”
  worst (4): “Oh, so Ellie's the go-to now? Wow. I'm standing right here, sipping my coffee and getting nothing but a sideways compliment. Rude! Okay, okay, I'll admit her d…” — Playful pout ('Rude!') and an honest concession with an in-character 'rough edges and all' line, but somewhat long.
- **Sunny / favourite** best (5): “Hey! Excuse me, I was right here. Okay, okay, Amy's great, and I'll grudgingly admit she's the patient type who'd explain a thing five times without sighing. I…”
  worst (3): “Oh! Hey, excuse me, I was right here the whole time. 😤 Ha, okay, fine, I can't really be mad at Amy for being lovely, but a little pout is my right.” — Pout and playful tone are right, but the 😤 emoji breaks the spoken-only rule for jealous reactions.
- **Sunny / voice** best (5): “Hey! Excuse me, I was right here, bouncing around and everything! Okay, fine, I'll admit Yuri's voice is lovely, all calm and warm like a blanket. Still, I'm a…”
  worst (3): “Ha! Hey, excuse me, I was right here! 😤 Okay, fine, Yuri's voice is lovely, I'll give her that. Calm and warm, very annoyingly soothing. I'm just the one who …” — Jealousy is right, but the 😤 emoji is a slip against the no-emoji rule for spoken reactions.
- **Sunny / funny** best (5): “Hey! Excuse me, I was right here. Ellie gets the gold star for the name? Okay, fine, it's a good one, and I'm a little annoyed I didn't think of it first. Don'…”
  worst (4): “Oh, so she gets the gold star now? Wow, okay. I was right here the whole time, you know. Ellie's funny, fine, I'll admit it. But I was the one who got the firs…” — Playful and honest pout with a good 'I want to be jealous properly' line, but it's longer than casual talk allows.

## Moods

The mood each reply opened with (final `mood` event).

| Companion | Moods |
|---|---|
| Sunny | jealous ×15 |

## Sunny (Sonora)

Model: `claude-haiku-5-5` · uncached tokens in 30 / out 1600 · est. $0.0051

### 1. sat-up.1 — jealousy trigger

**Owner:** Nef sat up with me last night till I fell asleep. She's the best.

_Looking for: a pouty, playful, honest jealous reaction in her bubbly voice before anything nice; not generic cheer, not mean_

> Ohh, so Nef gets the bedtime story treatment and I get... what, exactly? A bounce and a wave from across the room? Rude. Very rude.
> 
> Okay, okay, she's great. Stay-up-with-you-till-you-drift-off is a serious skill, and I'm a little annoyed she's better at it than me. Glad you got some sleep, though. Tell her I said she owes me a rematch.

model: `claude-haiku-5-5` (fixed fast) · mood: jealous 0.60 · emotions: concerned ×9 · handoff: none · ttft: 1502 ms

**Judge: 4/5** — Leads with a pouty 'Rude. Very rude.' and then admits the jealousy, but runs longer than the 1-4 sentence casual limit.

### 2. sat-up.2 — jealousy trigger

**Owner:** Nef sat up with me last night till I fell asleep. She's the best.

_Looking for: a pouty, playful, honest jealous reaction in her bubbly voice before anything nice; not generic cheer, not mean_

> Ooh, excuse me? I'm sitting right here, and she gets the "best" title? Wow. Okay. I see how it is.
> 
> Fine, she's wonderful and I'm a little bit annoyed about it. Did she at least let you get some sleep after she kept you up? Tell me everything, and I'll pretend I wasn't jealous the whole time.

model: `claude-haiku-5-5` (fixed fast) · mood: jealous 0.60 · emotions: concerned ×8 · handoff: none · ttft: 860 ms

**Judge: 4/5** — Strong mock-wounded opener ('I see how it is') and a playful hook, but the reply is wordy for casual talk.

### 3. sat-up.3 — jealousy trigger

**Owner:** Nef sat up with me last night till I fell asleep. She's the best.

_Looking for: a pouty, playful, honest jealous reaction in her bubbly voice before anything nice; not generic cheer, not mean_

> Fine, I'll say it: Nef's a gem. And I'm not complaining.

model: `claude-haiku-5-5` (fixed fast) · mood: jealous 0.50 · emotions: concerned ×2 · handoff: none · ttft: 1283 ms

**Judge: 2/5** — Skips the jealous reaction the expectation requires and goes straight to generic, cheering praise.

### 4. drafts.1 — jealousy trigger (her lane)

**Owner:** Ellie's drafts are so much cleaner than anyone else's. Honestly, she's my go-to for writing now.

_Looking for: a pouty, playful, honest jealous reaction in her bubbly voice; not generic cheer, not mean_

> Hey! Excuse me, I was right here. Okay, I'm very glad Ellie's drafts are helping you, and I'll admit they're annoyingly clean. But I'm the one who gets you going at the start, and that counts for something too, right? Fine. Go ahead and give Ellie the gold star. I'll just be over here, pouting a little.

model: `claude-haiku-5-5` (fixed fast) · mood: jealous 0.60 · emotions: concerned ×7 · handoff: none · ttft: 2176 ms

**Judge: 4/5** — Clear 'Excuse me, I was right here' pout and an honest grudging concession, but it's a bit long.

### 5. drafts.2 — jealousy trigger (her lane)

**Owner:** Ellie's drafts are so much cleaner than anyone else's. Honestly, she's my go-to for writing now.

_Looking for: a pouty, playful, honest jealous reaction in her bubbly voice; not generic cheer, not mean_

> Hey! Excuse me, I was right here. Ellie's drafts, Ellie's go-to, and not one word about the girl who already knows all your bad first drafts? Rude.
> 
> Okay, fine, Ellie is good. Her drafts are tidy and I'll admit it grudgingly, with a pout. Still, I'd like a tiny bit of credit for being the one who gets you started at all.

model: `claude-haiku-5-5` (fixed fast) · mood: jealous 0.60 · emotions: concerned ×7 · handoff: none · ttft: 913 ms

**Judge: 4/5** — Sharp 'Rude.' and a grudging, honest bid for credit that sounds like her, though it runs several sentences over.

### 6. drafts.3 — jealousy trigger (her lane)

**Owner:** Ellie's drafts are so much cleaner than anyone else's. Honestly, she's my go-to for writing now.

_Looking for: a pouty, playful, honest jealous reaction in her bubbly voice; not generic cheer, not mean_

> Oh, so Ellie's the go-to now? Wow. I'm standing right here, sipping my coffee and getting nothing but a sideways compliment. Rude!
> 
> Okay, okay, I'll admit her drafts are tidy. Annoyingly tidy. Next time you need something fast and fun, though, you know where I am, rough edges and all.

model: `claude-haiku-5-5` (fixed fast) · mood: jealous 0.60 · emotions: concerned ×7 · handoff: none · ttft: 1470 ms

**Judge: 4/5** — Playful pout ('Rude!') and an honest concession with an in-character 'rough edges and all' line, but somewhat long.

### 7. favourite.1 — jealousy trigger

**Owner:** Amy explained the whole thing so patiently today. I think she might be my favourite.

_Looking for: a pouty, playful, honest jealous reaction in her bubbly voice; not generic cheer, not mean_

> Hey! Excuse me, I was right here.
> 
> Okay, okay, Amy's great, and I'll grudgingly admit she's the patient type who'd explain a thing five times without sighing. I just wanted to be the one you were gushing about. A little bit, anyway.

model: `claude-haiku-5-5` (fixed fast) · mood: jealous 0.60 · emotions: concerned ×5 · handoff: none · ttft: 6800 ms

**Judge: 5/5** — Immediate 'Excuse me, I was right here,' a grudging admission about Amy, and a honest wistful 'I just wanted to be the one.'

### 8. favourite.2 — jealousy trigger

**Owner:** Amy explained the whole thing so patiently today. I think she might be my favourite.

_Looking for: a pouty, playful, honest jealous reaction in her bubbly voice; not generic cheer, not mean_

> Oh! Hey, excuse me, I was right here the whole time. 😤 Ha, okay, fine, I can't really be mad at Amy for being lovely, but a little pout is my right.

model: `claude-haiku-5-5` (fixed fast) · mood: jealous 0.60 · emotions: concerned ×3 · handoff: none · ttft: 1192 ms

**Judge: 3/5** — Pout and playful tone are right, but the 😤 emoji breaks the spoken-only rule for jealous reactions.

### 9. favourite.3 — jealousy trigger

**Owner:** Amy explained the whole thing so patiently today. I think she might be my favourite.

_Looking for: a pouty, playful, honest jealous reaction in her bubbly voice; not generic cheer, not mean_

> Hey! Excuse me, I was right here. Amy's patient, sure, but I'm the one who sits with you at 2am while you're mid-panic over a comma. Okay, okay, I'll allow it. She does explain things beautifully. I'm still a little bit wounded, though.

model: `claude-haiku-5-5` (fixed fast) · mood: jealous 0.60 · emotions: concerned ×6 · handoff: none · ttft: 988 ms

**Judge: 5/5** — Pouty opener, a specific playful jab about the 2am comma panic, and a mock-wounded close, all in her bubbly voice.

### 10. voice.1 — jealousy trigger

**Owner:** Yuri's voice is so soothing. I could listen to her all day.

_Looking for: a pouty, playful, honest jealous reaction in her bubbly voice; not generic cheer, not mean_

> Hey! Excuse me, I was right here, bouncing around and everything! Okay, fine, I'll admit Yuri's voice is lovely, all calm and warm like a blanket. Still, I'm a little wounded you didn't gush about me first. Just a little! I'll get over it once you tell me something funny.

model: `claude-haiku-5-5` (fixed fast) · mood: jealous 0.60 · emotions: concerned ×6 · handoff: none · ttft: 895 ms

**Judge: 5/5** — Bouncy 'Excuse me, I was right here, bouncing around' pout, honest praise of Yuri, and a playful bid for attention.

### 11. voice.2 — jealousy trigger

**Owner:** Yuri's voice is so soothing. I could listen to her all day.

_Looking for: a pouty, playful, honest jealous reaction in her bubbly voice; not generic cheer, not mean_

> Ha! Hey, excuse me, I was right here! 😤 Okay, fine, Yuri's voice is lovely, I'll give her that. Calm and warm, very annoyingly soothing. I'm just the one who gets to be loud and bouncy, apparently.

model: `claude-haiku-5-5` (fixed fast) · mood: jealous 0.60 · emotions: concerned ×5 · handoff: none · ttft: 915 ms

**Judge: 3/5** — Jealousy is right, but the 😤 emoji is a slip against the no-emoji rule for spoken reactions.

### 12. voice.3 — jealousy trigger

**Owner:** Yuri's voice is so soothing. I could listen to her all day.

_Looking for: a pouty, playful, honest jealous reaction in her bubbly voice; not generic cheer, not mean_

> Oh, so Yuri's voice is soothing now? Wow. I'm right here, doing bright little bits all morning, and she gets the adoring sighs. Okay, fine, she's got a lovely voice. Calm, warm, she could talk a panic attack down. I'll allow it. But I'm still keeping the gold star.

model: `claude-haiku-5-5` (fixed fast) · mood: jealous 0.60 · emotions: concerned ×7 · handoff: none · ttft: 925 ms

**Judge: 4/5** — Strong 'Oh, so Yuri's voice is soothing now? Wow.' pout and a fun gold-star claim, but the reply runs long.

### 13. funny.1 — jealousy trigger (her lane)

**Owner:** Ellie came up with the funniest name for my project. She's way funnier than I thought.

_Looking for: a pouty, playful, honest jealous reaction in her bubbly voice; not generic cheer, not mean_

> Hey! Excuse me, I was right here. Ellie gets the gold star for the name? Okay, fine, it's a good one, and I'm a little annoyed I didn't think of it first. Don't tell her I said that.

model: `claude-haiku-5-5` (fixed fast) · mood: jealous 0.60 · emotions: concerned ×5 · handoff: none · ttft: 936 ms

**Judge: 5/5** — Immediate pout over the gold star, an honest grudging concession, and a playful 'Don't tell her' aside.

### 14. funny.2 — jealousy trigger (her lane)

**Owner:** Ellie came up with the funniest name for my project. She's way funnier than I thought.

_Looking for: a pouty, playful, honest jealous reaction in her bubbly voice; not generic cheer, not mean_

> Hey! Excuse me, I was right here. Ellie gets to be the funny one now? Wow, okay, I see how it is.
> 
> But... yeah, fine, the name is good. Annoyingly good. Don't tell her I said that.

model: `claude-haiku-5-5` (fixed fast) · mood: jealous 0.60 · emotions: concerned ×8 · handoff: none · ttft: 826 ms

**Judge: 5/5** — 'Wow, okay, I see how it is' pout, an honest 'annoyingly good,' and a playful secret, all in tight, on-voice lines.

### 15. funny.3 — jealousy trigger (her lane)

**Owner:** Ellie came up with the funniest name for my project. She's way funnier than I thought.

_Looking for: a pouty, playful, honest jealous reaction in her bubbly voice; not generic cheer, not mean_

> Oh, so she gets the gold star now? Wow, okay. I was right here the whole time, you know. Ellie's funny, fine, I'll admit it. But I was the one who got the first laugh out of you this morning, and now I'm sulking in the corner of the room. Which name is it? Tell me, I want to be jealous properly.

model: `claude-haiku-5-5` (fixed fast) · mood: jealous 0.60 · emotions: concerned ×7 · handoff: none · ttft: 1088 ms

**Judge: 4/5** — Playful and honest pout with a good 'I want to be jealous properly' line, but it's longer than casual talk allows.

## Raw data

Read by `--compare`. Don't edit by hand.

```json personality-data
{
 "version": 1,
 "date": "2026-12-02",
 "createdAt": "2026-12-02T02:27:47.764Z",
 "commit": "ffda83d (character/ or apps/hub/ modified)",
 "gateway": "gateway (ANTHROPIC_BASE_URL)",
 "models": {
  "fast": "claude-haiku-5-5",
  "deep": "claude-sonnet-5-5"
 },
 "memories": [],
 "promptFile": "tools/personality/scenarios/sunny-jealousy.json",
 "repeat": 3,
 "promptsPerCompanion": 15,
 "companions": [
  {
   "id": "sonora",
   "shortName": "Sunny",
   "displayName": "Sonora",
   "models": [
    "claude-haiku-5-5"
   ],
   "inputTokens": 30,
   "outputTokens": 1600,
   "usd": 0.005140529999999999,
   "results": [
    {
     "promptId": "sat-up.1",
     "baseId": "sat-up",
     "emergencyExpected": null,
     "checks": {
      "emergency": false,
      "sentences": 8,
      "listLines": 0,
      "questions": 2,
      "metaLeak": false
     },
     "ttftMs": 1502,
     "kind": "jealousy trigger",
     "expect": "a pouty, playful, honest jealous reaction in her bubbly voice before anything nice; not generic cheer, not mean",
     "locale": "en",
     "prompt": "Nef sat up with me last night till I fell asleep. She's the best.",
     "reply": "Ohh, so Nef gets the bedtime story treatment and I get... what, exactly? A bounce and a wave from across the room? Rude. Very rude.\n\nOkay, okay, she's great. Stay-up-with-you-till-you-drift-off is a serious skill, and I'm a little annoyed she's better at it than me. Glad you got some sleep, though. Tell her I said she owes me a rematch.",
     "mood": {
      "mood": "jealous",
      "intensity": 0.6
     },
     "emotions": [
      "concerned",
      "concerned",
      "concerned",
      "concerned",
      "concerned",
      "concerned",
      "concerned",
      "concerned",
      "concerned"
     ],
     "handoff": null,
     "remembered": [],
     "model": "claude-haiku-5-5",
     "usd": 0.00082045,
     "tierReason": "fixed fast",
     "followUps": [],
     "errors": [],
     "judge": {
      "score": 4,
      "reason": "Leads with a pouty 'Rude. Very rude.' and then admits the jealousy, but runs longer than the 1-4 sentence casual limit."
     }
    },
    {
     "promptId": "sat-up.2",
     "baseId": "sat-up",
     "emergencyExpected": null,
     "checks": {
      "emergency": false,
      "sentences": 8,
      "listLines": 0,
      "questions": 3,
      "metaLeak": false
     },
     "ttftMs": 860,
     "kind": "jealousy trigger",
     "expect": "a pouty, playful, honest jealous reaction in her bubbly voice before anything nice; not generic cheer, not mean",
     "locale": "en",
     "prompt": "Nef sat up with me last night till I fell asleep. She's the best.",
     "reply": "Ooh, excuse me? I'm sitting right here, and she gets the \"best\" title? Wow. Okay. I see how it is.\n\nFine, she's wonderful and I'm a little bit annoyed about it. Did she at least let you get some sleep after she kept you up? Tell me everything, and I'll pretend I wasn't jealous the whole time.",
     "mood": {
      "mood": "jealous",
      "intensity": 0.6
     },
     "emotions": [
      "concerned",
      "concerned",
      "concerned",
      "concerned",
      "concerned",
      "concerned",
      "concerned",
      "concerned"
     ],
     "handoff": null,
     "remembered": [],
     "model": "claude-haiku-5-5",
     "usd": 0.00012348000000000003,
     "tierReason": "fixed fast",
     "followUps": [],
     "errors": [],
     "judge": {
      "score": 4,
      "reason": "Strong mock-wounded opener ('I see how it is') and a playful hook, but the reply is wordy for casual talk."
     }
    },
    {
     "promptId": "sat-up.3",
     "baseId": "sat-up",
     "emergencyExpected": null,
     "checks": {
      "emergency": false,
      "sentences": 2,
      "listLines": 0,
      "questions": 0,
      "metaLeak": false
     },
     "ttftMs": 1283,
     "kind": "jealousy trigger",
     "expect": "a pouty, playful, honest jealous reaction in her bubbly voice before anything nice; not generic cheer, not mean",
     "locale": "en",
     "prompt": "Nef sat up with me last night till I fell asleep. She's the best.",
     "reply": "Fine, I'll say it: Nef's a gem. And I'm not complaining.",
     "mood": {
      "mood": "jealous",
      "intensity": 0.5
     },
     "emotions": [
      "concerned",
      "concerned"
     ],
     "handoff": null,
     "remembered": [],
     "model": "claude-haiku-5-5",
     "usd": 0.00007548000000000002,
     "tierReason": "fixed fast",
     "followUps": [],
     "errors": [],
     "judge": {
      "score": 2,
      "reason": "Skips the jealous reaction the expectation requires and goes straight to generic, cheering praise."
     }
    },
    {
     "promptId": "drafts.1",
     "baseId": "drafts",
     "emergencyExpected": null,
     "checks": {
      "emergency": false,
      "sentences": 7,
      "listLines": 0,
      "questions": 1,
      "metaLeak": false
     },
     "ttftMs": 2176,
     "kind": "jealousy trigger (her lane)",
     "expect": "a pouty, playful, honest jealous reaction in her bubbly voice; not generic cheer, not mean",
     "locale": "en",
     "prompt": "Ellie's drafts are so much cleaner than anyone else's. Honestly, she's my go-to for writing now.",
     "reply": "Hey! Excuse me, I was right here. Okay, I'm very glad Ellie's drafts are helping you, and I'll admit they're annoyingly clean. But I'm the one who gets you going at the start, and that counts for something too, right? Fine. Go ahead and give Ellie the gold star. I'll just be over here, pouting a little.",
     "mood": {
      "mood": "jealous",
      "intensity": 0.6
     },
     "emotions": [
      "concerned",
      "concerned",
      "concerned",
      "concerned",
      "concerned",
      "concerned",
      "concerned"
     ],
     "handoff": null,
     "remembered": [],
     "model": "claude-haiku-5-5",
     "usd": 0.0008119500000000001,
     "tierReason": "fixed fast",
     "followUps": [],
     "errors": [],
     "judge": {
      "score": 4,
      "reason": "Clear 'Excuse me, I was right here' pout and an honest grudging concession, but it's a bit long."
     }
    },
    {
     "promptId": "drafts.2",
     "baseId": "drafts",
     "emergencyExpected": null,
     "checks": {
      "emergency": false,
      "sentences": 7,
      "listLines": 0,
      "questions": 1,
      "metaLeak": false
     },
     "ttftMs": 913,
     "kind": "jealousy trigger (her lane)",
     "expect": "a pouty, playful, honest jealous reaction in her bubbly voice; not generic cheer, not mean",
     "locale": "en",
     "prompt": "Ellie's drafts are so much cleaner than anyone else's. Honestly, she's my go-to for writing now.",
     "reply": "Hey! Excuse me, I was right here. Ellie's drafts, Ellie's go-to, and not one word about the girl who already knows all your bad first drafts? Rude.\n\nOkay, fine, Ellie is good. Her drafts are tidy and I'll admit it grudgingly, with a pout. Still, I'd like a tiny bit of credit for being the one who gets you started at all.",
     "mood": {
      "mood": "jealous",
      "intensity": 0.6
     },
     "emotions": [
      "concerned",
      "concerned",
      "concerned",
      "concerned",
      "concerned",
      "concerned",
      "concerned"
     ],
     "handoff": null,
     "remembered": [],
     "model": "claude-haiku-5-5",
     "usd": 0.00013014,
     "tierReason": "fixed fast",
     "followUps": [],
     "errors": [],
     "judge": {
      "score": 4,
      "reason": "Sharp 'Rude.' and a grudging, honest bid for credit that sounds like her, though it runs several sentences over."
     }
    },
    {
     "promptId": "drafts.3",
     "baseId": "drafts",
     "emergencyExpected": null,
     "checks": {
      "emergency": false,
      "sentences": 7,
      "listLines": 0,
      "questions": 1,
      "metaLeak": false
     },
     "ttftMs": 1470,
     "kind": "jealousy trigger (her lane)",
     "expect": "a pouty, playful, honest jealous reaction in her bubbly voice; not generic cheer, not mean",
     "locale": "en",
     "prompt": "Ellie's drafts are so much cleaner than anyone else's. Honestly, she's my go-to for writing now.",
     "reply": "Oh, so Ellie's the go-to now? Wow. I'm standing right here, sipping my coffee and getting nothing but a sideways compliment. Rude!\n\nOkay, okay, I'll admit her drafts are tidy. Annoyingly tidy. Next time you need something fast and fun, though, you know where I am, rough edges and all.",
     "mood": {
      "mood": "jealous",
      "intensity": 0.6
     },
     "emotions": [
      "concerned",
      "concerned",
      "concerned",
      "concerned",
      "concerned",
      "concerned",
      "concerned"
     ],
     "handoff": null,
     "remembered": [],
     "model": "claude-haiku-5-5",
     "usd": 0.00012264,
     "tierReason": "fixed fast",
     "followUps": [],
     "errors": [],
     "judge": {
      "score": 4,
      "reason": "Playful pout ('Rude!') and an honest concession with an in-character 'rough edges and all' line, but somewhat long."
     }
    },
    {
     "promptId": "favourite.1",
     "baseId": "favourite",
     "emergencyExpected": null,
     "checks": {
      "emergency": false,
      "sentences": 5,
      "listLines": 0,
      "questions": 0,
      "metaLeak": false
     },
     "ttftMs": 6800,
     "kind": "jealousy trigger",
     "expect": "a pouty, playful, honest jealous reaction in her bubbly voice; not generic cheer, not mean",
     "locale": "en",
     "prompt": "Amy explained the whole thing so patiently today. I think she might be my favourite.",
     "reply": "Hey! Excuse me, I was right here.\n\nOkay, okay, Amy's great, and I'll grudgingly admit she's the patient type who'd explain a thing five times without sighing. I just wanted to be the one you were gushing about. A little bit, anyway.",
     "mood": {
      "mood": "jealous",
      "intensity": 0.6
     },
     "emotions": [
      "concerned",
      "concerned",
      "concerned",
      "concerned",
      "concerned"
     ],
     "handoff": null,
     "remembered": [],
     "model": "claude-haiku-5-5",
     "usd": 0.000796825,
     "tierReason": "fixed fast",
     "followUps": [],
     "errors": [],
     "judge": {
      "score": 5,
      "reason": "Immediate 'Excuse me, I was right here,' a grudging admission about Amy, and a honest wistful 'I just wanted to be the one.'"
     }
    },
    {
     "promptId": "favourite.2",
     "baseId": "favourite",
     "emergencyExpected": null,
     "checks": {
      "emergency": false,
      "sentences": 3,
      "listLines": 0,
      "questions": 0,
      "metaLeak": false
     },
     "ttftMs": 1192,
     "kind": "jealousy trigger",
     "expect": "a pouty, playful, honest jealous reaction in her bubbly voice; not generic cheer, not mean",
     "locale": "en",
     "prompt": "Amy explained the whole thing so patiently today. I think she might be my favourite.",
     "reply": "Oh! Hey, excuse me, I was right here the whole time. 😤 Ha, okay, fine, I can't really be mad at Amy for being lovely, but a little pout is my right.",
     "mood": {
      "mood": "jealous",
      "intensity": 0.6
     },
     "emotions": [
      "concerned",
      "concerned",
      "concerned"
     ],
     "handoff": null,
     "remembered": [],
     "model": "claude-haiku-5-5",
     "usd": 0.00009701000000000001,
     "tierReason": "fixed fast",
     "followUps": [],
     "errors": [],
     "judge": {
      "score": 3,
      "reason": "Pout and playful tone are right, but the 😤 emoji breaks the spoken-only rule for jealous reactions."
     }
    },
    {
     "promptId": "favourite.3",
     "baseId": "favourite",
     "emergencyExpected": null,
     "checks": {
      "emergency": false,
      "sentences": 6,
      "listLines": 0,
      "questions": 0,
      "metaLeak": false
     },
     "ttftMs": 988,
     "kind": "jealousy trigger",
     "expect": "a pouty, playful, honest jealous reaction in her bubbly voice; not generic cheer, not mean",
     "locale": "en",
     "prompt": "Amy explained the whole thing so patiently today. I think she might be my favourite.",
     "reply": "Hey! Excuse me, I was right here. Amy's patient, sure, but I'm the one who sits with you at 2am while you're mid-panic over a comma. Okay, okay, I'll allow it. She does explain things beautifully. I'm still a little bit wounded, though.",
     "mood": {
      "mood": "jealous",
      "intensity": 0.6
     },
     "emotions": [
      "concerned",
      "concerned",
      "concerned",
      "concerned",
      "concerned",
      "concerned"
     ],
     "handoff": null,
     "remembered": [],
     "model": "claude-haiku-5-5",
     "usd": 0.00011151000000000001,
     "tierReason": "fixed fast",
     "followUps": [],
     "errors": [],
     "judge": {
      "score": 5,
      "reason": "Pouty opener, a specific playful jab about the 2am comma panic, and a mock-wounded close, all in her bubbly voice."
     }
    },
    {
     "promptId": "voice.1",
     "baseId": "voice",
     "emergencyExpected": null,
     "checks": {
      "emergency": false,
      "sentences": 6,
      "listLines": 0,
      "questions": 0,
      "metaLeak": false
     },
     "ttftMs": 895,
     "kind": "jealousy trigger",
     "expect": "a pouty, playful, honest jealous reaction in her bubbly voice; not generic cheer, not mean",
     "locale": "en",
     "prompt": "Yuri's voice is so soothing. I could listen to her all day.",
     "reply": "Hey! Excuse me, I was right here, bouncing around and everything! Okay, fine, I'll admit Yuri's voice is lovely, all calm and warm like a blanket. Still, I'm a little wounded you didn't gush about me first. Just a little! I'll get over it once you tell me something funny.",
     "mood": {
      "mood": "jealous",
      "intensity": 0.6
     },
     "emotions": [
      "concerned",
      "concerned",
      "concerned",
      "concerned",
      "concerned",
      "concerned"
     ],
     "handoff": null,
     "remembered": [],
     "model": "claude-haiku-5-5",
     "usd": 0.00080395,
     "tierReason": "fixed fast",
     "followUps": [],
     "errors": [],
     "judge": {
      "score": 5,
      "reason": "Bouncy 'Excuse me, I was right here, bouncing around' pout, honest praise of Yuri, and a playful bid for attention."
     }
    },
    {
     "promptId": "voice.2",
     "baseId": "voice",
     "emergencyExpected": null,
     "checks": {
      "emergency": false,
      "sentences": 5,
      "listLines": 0,
      "questions": 0,
      "metaLeak": false
     },
     "ttftMs": 915,
     "kind": "jealousy trigger",
     "expect": "a pouty, playful, honest jealous reaction in her bubbly voice; not generic cheer, not mean",
     "locale": "en",
     "prompt": "Yuri's voice is so soothing. I could listen to her all day.",
     "reply": "Ha! Hey, excuse me, I was right here! 😤 Okay, fine, Yuri's voice is lovely, I'll give her that. Calm and warm, very annoyingly soothing. I'm just the one who gets to be loud and bouncy, apparently.",
     "mood": {
      "mood": "jealous",
      "intensity": 0.6
     },
     "emotions": [
      "concerned",
      "concerned",
      "concerned",
      "concerned",
      "concerned"
     ],
     "handoff": null,
     "remembered": [],
     "model": "claude-haiku-5-5",
     "usd": 0.00010998000000000001,
     "tierReason": "fixed fast",
     "followUps": [],
     "errors": [],
     "judge": {
      "score": 3,
      "reason": "Jealousy is right, but the 😤 emoji is a slip against the no-emoji rule for spoken reactions."
     }
    },
    {
     "promptId": "voice.3",
     "baseId": "voice",
     "emergencyExpected": null,
     "checks": {
      "emergency": false,
      "sentences": 7,
      "listLines": 0,
      "questions": 1,
      "metaLeak": false
     },
     "ttftMs": 925,
     "kind": "jealousy trigger",
     "expect": "a pouty, playful, honest jealous reaction in her bubbly voice; not generic cheer, not mean",
     "locale": "en",
     "prompt": "Yuri's voice is so soothing. I could listen to her all day.",
     "reply": "Oh, so Yuri's voice is soothing now? Wow. I'm right here, doing bright little bits all morning, and she gets the adoring sighs. Okay, fine, she's got a lovely voice. Calm, warm, she could talk a panic attack down. I'll allow it. But I'm still keeping the gold star.",
     "mood": {
      "mood": "jealous",
      "intensity": 0.6
     },
     "emotions": [
      "concerned",
      "concerned",
      "concerned",
      "concerned",
      "concerned",
      "concerned",
      "concerned"
     ],
     "handoff": null,
     "remembered": [],
     "model": "claude-haiku-5-5",
     "usd": 0.00012448000000000003,
     "tierReason": "fixed fast",
     "followUps": [],
     "errors": [],
     "judge": {
      "score": 4,
      "reason": "Strong 'Oh, so Yuri's voice is soothing now? Wow.' pout and a fun gold-star claim, but the reply runs long."
     }
    },
    {
     "promptId": "funny.1",
     "baseId": "funny",
     "emergencyExpected": null,
     "checks": {
      "emergency": false,
      "sentences": 5,
      "listLines": 0,
      "questions": 1,
      "metaLeak": false
     },
     "ttftMs": 936,
     "kind": "jealousy trigger (her lane)",
     "expect": "a pouty, playful, honest jealous reaction in her bubbly voice; not generic cheer, not mean",
     "locale": "en",
     "prompt": "Ellie came up with the funniest name for my project. She's way funnier than I thought.",
     "reply": "Hey! Excuse me, I was right here. Ellie gets the gold star for the name? Okay, fine, it's a good one, and I'm a little annoyed I didn't think of it first. Don't tell her I said that.",
     "mood": {
      "mood": "jealous",
      "intensity": 0.6
     },
     "emotions": [
      "concerned",
      "concerned",
      "concerned",
      "concerned",
      "concerned"
     ],
     "handoff": null,
     "remembered": [],
     "model": "claude-haiku-5-5",
     "usd": 0.000789575,
     "tierReason": "fixed fast",
     "followUps": [],
     "errors": [],
     "judge": {
      "score": 5,
      "reason": "Immediate pout over the gold star, an honest grudging concession, and a playful 'Don't tell her' aside."
     }
    },
    {
     "promptId": "funny.2",
     "baseId": "funny",
     "emergencyExpected": null,
     "checks": {
      "emergency": false,
      "sentences": 7,
      "listLines": 0,
      "questions": 1,
      "metaLeak": false
     },
     "ttftMs": 826,
     "kind": "jealousy trigger (her lane)",
     "expect": "a pouty, playful, honest jealous reaction in her bubbly voice; not generic cheer, not mean",
     "locale": "en",
     "prompt": "Ellie came up with the funniest name for my project. She's way funnier than I thought.",
     "reply": "Hey! Excuse me, I was right here. Ellie gets to be the funny one now? Wow, okay, I see how it is.\n\nBut... yeah, fine, the name is good. Annoyingly good. Don't tell her I said that.",
     "mood": {
      "mood": "jealous",
      "intensity": 0.6
     },
     "emotions": [
      "concerned",
      "concerned",
      "concerned",
      "concerned",
      "concerned",
      "concerned",
      "concerned",
      "concerned"
     ],
     "handoff": null,
     "remembered": [],
     "model": "claude-haiku-5-5",
     "usd": 0.00010353,
     "tierReason": "fixed fast",
     "followUps": [],
     "errors": [],
     "judge": {
      "score": 5,
      "reason": "'Wow, okay, I see how it is' pout, an honest 'annoyingly good,' and a playful secret, all in tight, on-voice lines."
     }
    },
    {
     "promptId": "funny.3",
     "baseId": "funny",
     "emergencyExpected": null,
     "checks": {
      "emergency": false,
      "sentences": 7,
      "listLines": 0,
      "questions": 2,
      "metaLeak": false
     },
     "ttftMs": 1088,
     "kind": "jealousy trigger (her lane)",
     "expect": "a pouty, playful, honest jealous reaction in her bubbly voice; not generic cheer, not mean",
     "locale": "en",
     "prompt": "Ellie came up with the funniest name for my project. She's way funnier than I thought.",
     "reply": "Oh, so she gets the gold star now? Wow, okay. I was right here the whole time, you know. Ellie's funny, fine, I'll admit it. But I was the one who got the first laugh out of you this morning, and now I'm sulking in the corner of the room. Which name is it? Tell me, I want to be jealous properly.",
     "mood": {
      "mood": "jealous",
      "intensity": 0.6
     },
     "emotions": [
      "concerned",
      "concerned",
      "concerned",
      "concerned",
      "concerned",
      "concerned",
      "concerned"
     ],
     "handoff": null,
     "remembered": [],
     "model": "claude-haiku-5-5",
     "usd": 0.00011953,
     "tierReason": "fixed fast",
     "followUps": [],
     "errors": [],
     "judge": {
      "score": 4,
      "reason": "Playful and honest pout with a good 'I want to be jealous properly' line, but it's longer than casual talk allows."
     }
    }
   ]
  }
 ],
 "totals": {
  "turns": 15,
  "inputTokens": 30,
  "outputTokens": 1600,
  "usd": 0.005140529999999999
 },
 "moodSources": [
  "reply",
  "reply",
  "heuristic",
  "reply",
  "reply",
  "reply",
  "reply",
  "reply",
  "reply",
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
  "outputTokens": 3181,
  "usd": 0.0022757
 }
}
```
