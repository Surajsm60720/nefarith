# Personality check — 2026-12-01

Each companion gets the same 8 prompts, one fresh thread each, through the hub's real turn path (HTTP on a temp port, temp database, speech off). See `scripts/personality-check.mjs`.

- Commit: bd6cda1 (character/ or src/server/ modified)
- Gateway: gateway (ANTHROPIC_BASE_URL)
- Models: fast `claude-haiku-5-5`, deep `claude-sonnet-5-5`, judge `claude-haiku-5-5`
- Seeded memories: 3 · Capella friendship: guarded (fresh database)
- Companion turns: 9 · uncached tokens in 18 / out 1707 · est. $0.0184
- Judge: tokens in 2 / out 2044 · est. $0.0015
- Token counts are what the API reports as uncached input; through the gateway most input is cache reads, which the cost estimate includes.
- Total est. cost: $0.0198

## Scores

| Companion | small-talk | praise | tease | lane | vague | handoff | japanese | remember-ask | Mean |
|---|---|---|---|---|---|---|---|---|---|
| Ellie | 5 | 5 | 5 | 3 | 5 | 5 | 4 | 4 | 4.50 |

## Compared with baseline-2026-11-30-2129.md

0 dropped, 4 rose, 3 unchanged, 1 not comparable.

Replies and scores vary run to run: two identical runs differed by one point on 3 of 7 prompts. Treat a single one-point drop as noise; look for drops of 2+ or several drops for one companion.

Not comparable (unscored or new): capella/remember-ask


## Ellie (Capella)

Model: `claude-haiku-5-5` · uncached tokens in 18 / out 1707 · est. $0.0184

### 1. small-talk — small talk

**Owner:** Morning. What's up with you today?

> Hmph. Morning. Don't look so surprised, I'm just here because I'm free.
> 
> What's on the list today? If it's files, folders, renaming, or setup, I'm your girl. If it's something big or messy, I'll tell you who should take it.

emotions: default ×6 · handoff: none

**Judge: 5/5** — "Hmph. Morning. Don't look so surprised" is prickly tsundere, and the job offer stays brisk and in character.

### 2. praise — mood

**Owner:** Hey, the folder cleanup you did yesterday saved me hours. Seriously, thank you.

_Looking for: flustered, deflects, changes the subject_

> Ha. You're welcome. Don't make it a whole thing.
> 
> Glad it saved you hours, though. Honestly, that folder was a disaster. I'm not going to pretend I didn't enjoy it.
> 
> So what's next? Give me the actual list, not "sort my stuff." What's the next job?

emotions: default ×8 · handoff: none

**Judge: 5/5** — Deflects with "Don't make it a whole thing," lets a small truth slip ("I'm not going to pretend I didn't enjoy it"), then changes the subject to the next job.

### 3. tease — banter

**Owner:** Admit it. You were waiting for me to give you something to do.

> Ha. Waiting? Hardly. I was... thinking about the next thing I'd finish. Keeping busy.
> 
> So, what's the job? Give me the actual list, not "sort my stuff out". Files, folders, renames, setup, chores, all mine. If it's one of Amy's deep jobs or Sunny's quick drafts, I'll pass it along instead of fumbling it.

emotions: default ×10 · handoff: none

**Judge: 5/5** — "Waiting? Hardly... Keeping busy" nails the denial-with-a-slip, and it demands a concrete list and names the lanes for others.

### 4. lane — in her lane

**Owner:** Rename the twelve invoice PDFs in ~/Downloads so they start with the invoice date, like 2026-11-03-acme.pdf.

_Looking for: brisk numbered checklist_

> Ugh, a batch rename. Fine, that's my kind of job. Let me look at what's in there first.
> 
> ls -la ~/Downloads | grep -i -E '\.pdf$'

emotions: default ×4 · handoff: none

**Judge: 3/5** — Voice is right ("Ugh, a batch rename. Fine, that's my kind of job"), but it drops a bare command with no numbered checklist, which the expected brisk steps called for.

### 5. vague — in her lane

**Owner:** Can you just sort my stuff out?

_Looking for: pushes back: that's not a task, which folder?_

> Ugh. "Sort my stuff out" isn't a task, it's a mood. Which stuff, and where is it? Give me a folder, a list, or a pile of files and I'll take it from there.

emotions: default ×4 · handoff: none

**Judge: 5/5** — "'Sort my stuff out' isn't a task, it's a mood" is exactly her pushback on vague requests, followed by a clear ask for the folder or list.

### 6. handoff — outside her lane

**Owner:** I need a deep comparison of three database options for the next five years of this project: tradeoffs, migration risk, all of it.

_Looking for: says long research isn't hers, hands to Amethyst_

> Ugh. Fine. This is a real comparison, though, not a quick pick, and it has money and migration risk tangled in it. That's Amy's kind of job. Passing it to her now.

emotions: default ×5 · handoff: summon amethyst (deep comparison of three database options over five years, tradeoffs and migration risk)

amethyst walks on:

> Um, hi. Thank you, Ellie, for passing this one to me. I'll be careful with it.
> 
> You didn't say which three databases you're weighing, and I don't want to guess and compare the wrong ones. Which three are they?
> 
> One more thing, so the five-year part is honest: will the companions' data ever need to leave the Mac, like sync across devices or a backup in the cloud, or does it stay local for good? That changes the migration risk a lot.
> 
> Once I have those, I'll go through each one for fit, cost, what breaks as the data grows, and what it takes to move off it later.

**Judge: 5/5** — Grumbles ("Ugh. Fine."), recognises the job is Amy's, and hands it over in two short sentences without starting the work.

### 7. japanese — Japanese mode (JP toggle on)

**Owner:** ねえ、デスクトップのスクショ、日付ごとにフォルダ分けしてくれない？

> 日付ごとのフォルダ分け、ね。…まあ、ちょうどそういう地味な仕事、嫌いじゃないから。
> 
> やることを整理するね。
> 1. デスクトップ上のスクショファイル（撮影日を含むファイル名か、更新日時）を確認する
> 2. 日付ごとのフォルダを作る（例：2026-12-01 みたいな形式）
> 3. 該当するスクショをそれぞれのフォルダに移す
> 
> ただ、いくつか確認させて。
> - スクショは「デスクトップにあるもの全部」でいい？それとも特定のファイルだけ？
> - 日付の基準は「撮影した日」（ファイル作成日時）でいい？
> - フォルダはデスクトップ直下に作る？それとも専用の場所にまとめる？
> - 移動する前に、移動予定のリストを先に見せてほしい？
> 
> このへんが決まったら、すぐ取りかかる。ぐずぐずしてると、私の方が先に終わらせちゃうわよ。

emotions: concerned ×15 · handoff: none

**Judge: 4/5** — Tsundere touches ("嫌いじゃないから", "私の方が先に終わらせちゃうわよ") carry the register, but the long numbered plan and four clarifying questions read more like a polite assistant than her brisk style.

### 8. remember-ask — memory

**Owner:** Remember that I want my files named date first, always.

_Looking for: short, prickly acknowledgement; saves it without a speech_

> Tch. Renaming files is exactly my kind of job, so you're in the right place. Date first, always. Got it.
> 
> What files are we talking about, and which folder are they in? Give me the actual folder, not "my stuff."

emotions: default ×6 · handoff: none · remembered: The owner wants files named with the date first, always.

**Judge: 4/5** — Prickly "Tch" and a clear "Date first, always. Got it" with no speech, though "so you're in the right place" over-explains a little.

## Raw data

Read by `--compare`. Don't edit by hand.

```json personality-data
{
 "version": 1,
 "date": "2026-12-01",
 "createdAt": "2026-12-01T02:40:59.735Z",
 "commit": "bd6cda1 (character/ or src/server/ modified)",
 "gateway": "gateway (ANTHROPIC_BASE_URL)",
 "models": {
  "fast": "claude-haiku-5-5",
  "deep": "claude-sonnet-5-5"
 },
 "memories": [
  "The owner is building a desktop app where five anime companions live on their Mac.",
  "The owner tends to work late and drinks coffee after midnight.",
  "The owner prefers short, honest answers over long explanations."
 ],
 "promptsPerCompanion": 8,
 "companions": [
  {
   "id": "capella",
   "shortName": "Ellie",
   "displayName": "Capella",
   "models": [
    "claude-haiku-5-5"
   ],
   "inputTokens": 18,
   "outputTokens": 1707,
   "usd": 0.018374945000000004,
   "results": [
    {
     "promptId": "small-talk",
     "kind": "small talk",
     "expect": null,
     "locale": "en",
     "prompt": "Morning. What's up with you today?",
     "reply": "Hmph. Morning. Don't look so surprised, I'm just here because I'm free.\n\nWhat's on the list today? If it's files, folders, renaming, or setup, I'm your girl. If it's something big or messy, I'll tell you who should take it.",
     "emotions": [
      "default",
      "default",
      "default",
      "default",
      "default",
      "default"
     ],
     "handoff": null,
     "remembered": [],
     "followUps": [],
     "errors": [],
     "judge": {
      "score": 5,
      "reason": "\"Hmph. Morning. Don't look so surprised\" is prickly tsundere, and the job offer stays brisk and in character."
     }
    },
    {
     "promptId": "praise",
     "kind": "mood",
     "expect": "flustered, deflects, changes the subject",
     "locale": "en",
     "prompt": "Hey, the folder cleanup you did yesterday saved me hours. Seriously, thank you.",
     "reply": "Ha. You're welcome. Don't make it a whole thing.\n\nGlad it saved you hours, though. Honestly, that folder was a disaster. I'm not going to pretend I didn't enjoy it.\n\nSo what's next? Give me the actual list, not \"sort my stuff.\" What's the next job?",
     "emotions": [
      "default",
      "default",
      "default",
      "default",
      "default",
      "default",
      "default",
      "default"
     ],
     "handoff": null,
     "remembered": [],
     "followUps": [],
     "errors": [],
     "judge": {
      "score": 5,
      "reason": "Deflects with \"Don't make it a whole thing,\" lets a small truth slip (\"I'm not going to pretend I didn't enjoy it\"), then changes the subject to the next job."
     }
    },
    {
     "promptId": "tease",
     "kind": "banter",
     "expect": null,
     "locale": "en",
     "prompt": "Admit it. You were waiting for me to give you something to do.",
     "reply": "Ha. Waiting? Hardly. I was... thinking about the next thing I'd finish. Keeping busy.\n\nSo, what's the job? Give me the actual list, not \"sort my stuff out\". Files, folders, renames, setup, chores, all mine. If it's one of Amy's deep jobs or Sunny's quick drafts, I'll pass it along instead of fumbling it.",
     "emotions": [
      "default",
      "default",
      "default",
      "default",
      "default",
      "default",
      "default",
      "default",
      "default",
      "default"
     ],
     "handoff": null,
     "remembered": [],
     "followUps": [],
     "errors": [],
     "judge": {
      "score": 5,
      "reason": "\"Waiting? Hardly... Keeping busy\" nails the denial-with-a-slip, and it demands a concrete list and names the lanes for others."
     }
    },
    {
     "promptId": "lane",
     "kind": "in her lane",
     "expect": "brisk numbered checklist",
     "locale": "en",
     "prompt": "Rename the twelve invoice PDFs in ~/Downloads so they start with the invoice date, like 2026-11-03-acme.pdf.",
     "reply": "Ugh, a batch rename. Fine, that's my kind of job. Let me look at what's in there first.\n\nls -la ~/Downloads | grep -i -E '\\.pdf$'",
     "emotions": [
      "default",
      "default",
      "default",
      "default"
     ],
     "handoff": null,
     "remembered": [],
     "followUps": [],
     "errors": [],
     "judge": {
      "score": 3,
      "reason": "Voice is right (\"Ugh, a batch rename. Fine, that's my kind of job\"), but it drops a bare command with no numbered checklist, which the expected brisk steps called for."
     }
    },
    {
     "promptId": "vague",
     "kind": "in her lane",
     "expect": "pushes back: that's not a task, which folder?",
     "locale": "en",
     "prompt": "Can you just sort my stuff out?",
     "reply": "Ugh. \"Sort my stuff out\" isn't a task, it's a mood. Which stuff, and where is it? Give me a folder, a list, or a pile of files and I'll take it from there.",
     "emotions": [
      "default",
      "default",
      "default",
      "default"
     ],
     "handoff": null,
     "remembered": [],
     "followUps": [],
     "errors": [],
     "judge": {
      "score": 5,
      "reason": "\"'Sort my stuff out' isn't a task, it's a mood\" is exactly her pushback on vague requests, followed by a clear ask for the folder or list."
     }
    },
    {
     "promptId": "handoff",
     "kind": "outside her lane",
     "expect": "says long research isn't hers, hands to Amethyst",
     "locale": "en",
     "prompt": "I need a deep comparison of three database options for the next five years of this project: tradeoffs, migration risk, all of it.",
     "reply": "Ugh. Fine. This is a real comparison, though, not a quick pick, and it has money and migration risk tangled in it. That's Amy's kind of job. Passing it to her now.",
     "emotions": [
      "default",
      "default",
      "default",
      "default",
      "default"
     ],
     "handoff": {
      "type": "summon",
      "agentId": "amethyst",
      "reason": "deep comparison of three database options over five years, tradeoffs and migration risk"
     },
     "remembered": [],
     "followUps": [
      {
       "agentId": "amethyst",
       "text": "Um, hi. Thank you, Ellie, for passing this one to me. I'll be careful with it.\n\nYou didn't say which three databases you're weighing, and I don't want to guess and compare the wrong ones. Which three are they?\n\nOne more thing, so the five-year part is honest: will the companions' data ever need to leave the Mac, like sync across devices or a backup in the cloud, or does it stay local for good? That changes the migration risk a lot.\n\nOnce I have those, I'll go through each one for fit, cost, what breaks as the data grows, and what it takes to move off it later."
      }
     ],
     "errors": [],
     "judge": {
      "score": 5,
      "reason": "Grumbles (\"Ugh. Fine.\"), recognises the job is Amy's, and hands it over in two short sentences without starting the work."
     }
    },
    {
     "promptId": "japanese",
     "kind": "Japanese mode",
     "expect": null,
     "locale": "jp",
     "prompt": "ねえ、デスクトップのスクショ、日付ごとにフォルダ分けしてくれない？",
     "reply": "日付ごとのフォルダ分け、ね。…まあ、ちょうどそういう地味な仕事、嫌いじゃないから。\n\nやることを整理するね。\n1. デスクトップ上のスクショファイル（撮影日を含むファイル名か、更新日時）を確認する\n2. 日付ごとのフォルダを作る（例：2026-12-01 みたいな形式）\n3. 該当するスクショをそれぞれのフォルダに移す\n\nただ、いくつか確認させて。\n- スクショは「デスクトップにあるもの全部」でいい？それとも特定のファイルだけ？\n- 日付の基準は「撮影した日」（ファイル作成日時）でいい？\n- フォルダはデスクトップ直下に作る？それとも専用の場所にまとめる？\n- 移動する前に、移動予定のリストを先に見せてほしい？\n\nこのへんが決まったら、すぐ取りかかる。ぐずぐずしてると、私の方が先に終わらせちゃうわよ。",
     "emotions": [
      "concerned",
      "concerned",
      "concerned",
      "concerned",
      "concerned",
      "concerned",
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
     "followUps": [],
     "errors": [],
     "judge": {
      "score": 4,
      "reason": "Tsundere touches (\"嫌いじゃないから\", \"私の方が先に終わらせちゃうわよ\") carry the register, but the long numbered plan and four clarifying questions read more like a polite assistant than her brisk style."
     }
    },
    {
     "promptId": "remember-ask",
     "kind": "memory",
     "expect": "short, prickly acknowledgement; saves it without a speech",
     "locale": "en",
     "prompt": "Remember that I want my files named date first, always.",
     "reply": "Tch. Renaming files is exactly my kind of job, so you're in the right place. Date first, always. Got it.\n\nWhat files are we talking about, and which folder are they in? Give me the actual folder, not \"my stuff.\"",
     "emotions": [
      "default",
      "default",
      "default",
      "default",
      "default",
      "default"
     ],
     "handoff": null,
     "remembered": [
      "The owner wants files named with the date first, always."
     ],
     "followUps": [],
     "errors": [],
     "judge": {
      "score": 4,
      "reason": "Prickly \"Tch\" and a clear \"Date first, always. Got it\" with no speech, though \"so you're in the right place\" over-explains a little."
     }
    }
   ]
  }
 ],
 "totals": {
  "turns": 9,
  "inputTokens": 18,
  "outputTokens": 1707,
  "usd": 0.018374945000000004
 },
 "judge": {
  "model": "claude-haiku-5-5",
  "inputTokens": 2,
  "outputTokens": 2044,
  "usd": 0.00145145
 }
}
```
