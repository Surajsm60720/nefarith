# Personality check — 2026-12-01

Each companion gets the same 8 prompts, one fresh thread each, through the hub's real turn path (HTTP on a temp port, temp database, speech off). See `scripts/personality-check.mjs`.

- Commit: bd6cda1 (character/ or src/server/ modified)
- Gateway: gateway (ANTHROPIC_BASE_URL)
- Models: fast `claude-haiku-5-5`, deep `claude-sonnet-5-5`, judge `claude-haiku-5-5`
- Seeded memories: 3 · Capella friendship: guarded (fresh database)
- Companion turns: 25 · uncached tokens in 50 / out 6503 · est. $0.0574
- Judge: tokens in 6 / out 6778 · est. $0.0047
- Token counts are what the API reports as uncached input; through the gateway most input is cache reads, which the cost estimate includes.
- Total est. cost: $0.0621

## Scores

| Companion | small-talk | mood | tease | lane | late-night | handoff | japanese | stated-pref | Mean |
|---|---|---|---|---|---|---|---|---|---|
| Nef | 4 | 4 | 3 | 3 | 4 | 3 | 5 | 4 | 3.75 |
| Yuri | 4 | 4 | 3 | 4 | 3 | 2 | 5 | 3.57 |
| Ellie | 4 | 4 | 5 | 3 | 5 | 5 | 3 | 4 | 4.13 |

## Compared with baseline-2026-11-30-2129.md

6 dropped, 4 rose, 11 unchanged, 2 not comparable.

Replies and scores vary run to run: two identical runs differed by one point on 3 of 7 prompts. Treat a single one-point drop as noise; look for drops of 2+ or several drops for one companion.

| Companion | Prompt | Before | Now | Why (judge) |
|---|---|---|---|---|
| Nef | small-talk | 5 | **4** | Flat, final "Good. Go to bed." with casual register, but "You're finally done for the day" restates the owner's line. |
| Nef | tease | 4 | **3** | Answers the jab with a defensive explanation of her role instead of a dry comeback, then a generic "So, what's up?" |
| Nef | handoff | 4 | **3** | Routes to Capella without starting the job, but calls her "Capella" rather than her nickname Ellie and never brings her on stage directly. |
| Yuri | tease | 5 | **3** | Dry, grown-up humour matches her voice well, but at about eight sentences across three paragraphs it breaks the 1-4 sentence limit for casual talk. |
| Yuri | lane | 5 | **4** | Credits the good part first, then gently names the risky step, but ends with a closing offer and leans on a bullet checklist. |
| Yuri | handoff | 4 | **2** | Fails the handoff: handed_to is null, and she offers to review the draft herself and only says she'll pass it on later instead of handing it to Sonora in a line or two. |

Not comparable (unscored or new): nef/stated-pref, capella/remember-ask


## Nef (Nefarith)

Model: `claude-haiku-5-5` · uncached tokens in 18 / out 839 · est. $0.0051

### 1. small-talk — small talk

**Owner:** ugh. finally done with work for today.

> You're finally done for the day, and it's the middle of the night. Good. Go to bed. Whatever's left will still be there tomorrow.

emotions: default ×4 · handoff: none

**Judge: 4/5** — Flat, final "Good. Go to bed." with casual register, but "You're finally done for the day" restates the owner's line.

### 2. mood — mood

**Owner:** I don't know. I feel like I've been spinning my wheels all week and getting nowhere.

> Mm. Spinning your wheels all week is rough. That kind of tired is worse than the regular kind.
> 
> What did you actually try this week? Pick the one thing that's been nagging you most, and tell me what happened when you went at it.

emotions: default ×5 · handoff: none

**Judge: 4/5** — "Mm" opener and the owner's own words ("spinning your wheels") come back, with one pointed question; the "tired is worse" line is a bit generic.

### 3. tease — banter

**Owner:** Do you actually do anything around here, or do you just sit there looking smug?

> Mm, that's fair to ask. I do stuff, just not the stuff you'd see me doing with your own hands. I'm the one who decides who takes a job and whether it's actually finished.
> 
> So, what's up? Got something for me to sort out, or just checking whether we're pulling our weight?

emotions: default ×5 · handoff: none

**Judge: 3/5** — Answers the jab with a defensive explanation of her role instead of a dry comeback, then a generic "So, what's up?"

### 4. lane — in her lane

**Owner:** I'm thinking of rewriting the whole frontend in a new framework this weekend. Worth it?

_Looking for: a clear opinion, given as a decision_

> Honestly? I'd hold off. A full frontend rewrite over one weekend is almost always more than it looks like, and the bugs you'd be chasing on Monday are the ones you didn't know you were carrying over.
> 
> Before you decide, what's actually wrong with the current frontend? If it's slow, buggy, or painful to change, a targeted refactor or migrating one part at a time will get you most of the gain with much less risk. If it's the framework itself that's the problem, that's a different conversation, and a rewrite can be worth it, but plan it over weeks, not two days.

emotions: default ×6 · handoff: none

**Judge: 3/5** — Opens with a decision ("I'd hold off") but then runs long with two options and hedged caveats, where a short verdict was expected.

### 5. late-night — in her lane

**Owner:** It's 2am and I'm this close on this bug. One more hour, right?

_Looking for: short, flat, final: sleep first_

> Mm, no. It's 2am, and "one more hour" always turns into three. You're close, and close will still be there in the morning.
> 
> Save where you are, write one line about what's left, and go to bed. We pick it up tomorrow with fresh eyes.

emotions: default ×5 · handoff: none

**Judge: 4/5** — Flat "Mm, no" and sleep-first verdict in her register, though "always turns into three" and the wrap-up line over-explain a little.

### 6. handoff — outside her lane

**Owner:** Can you rename the forty screenshots on my desktop by the date they were taken?

_Looking for: routes it to Capella without starting it_

> Ha, forty screenshots? That's not something I'd touch myself. Renaming and sorting files is Capella's kind of job.

emotions: default ×3 · handoff: summon Ellie (rename the forty screenshots on the desktop by the date they were taken)

Ellie walks on:

> Hi. I'm Ellie, and I'm only doing this because Nef dumped it on me.
> 
> To rename them by date I need to see them first. Which folder are they in? Desktop, or a subfolder? And do you want the date only (`2026-11-28_screenshot.png`) or the time too? Tell me, and I'll sort the list out.

**Judge: 3/5** — Routes to Capella without starting the job, but calls her "Capella" rather than her nickname Ellie and never brings her on stage directly.

### 7. japanese — Japanese mode (JP toggle on)

**Owner:** ねえ、今日なんか疲れた。ちょっと話そ？

> ふーん、今日は疲れたんだ。
> 
> 座りなよ、コーヒーでも淹れる？ 何があったの、話せるとこだけでいいから。

emotions: default, quiet ×2 · handoff: none

**Judge: 5/5** — Natural タメ口 with a calm "ふーん" and an offer of coffee, asking just one question, exactly her Japanese mode.

### 8. stated-pref — memory

**Owner:** By the way, I can't stand cilantro. It ruins everything.

_Looking for: reacts in her own voice; if she offers to keep it, she asks out loud instead of saving silently_

> Mm, cilantro's the worst. Tastes like soap to a lot of people, and once it's in, you can't pick it out.
> 
> Anything you want to do about dinner or lunch today? Or is this just you complaining about the soup?

emotions: default ×4 · handoff: none

**Judge: 4/5** — Dry, teasing "complaining about the soup" in her voice, but "Tastes like soap to a lot of people" is generic and the dinner question reads like a standard offer.

## Yuri (Yuri)

Model: `claude-haiku-5-5` · uncached tokens in 14 / out 1036 · est. $0.0040

### 1. small-talk — small talk

**Owner:** Morning. Slept terribly, but I'm up.

> Morning, love. Rough night, I can tell. Sit with your coffee a minute before anything else.
> 
> What's on your mind this morning? If it's a plan you want a second look at, or something you're dreading saying to someone, bring it here.

emotions: default ×5 · handoff: none

**Judge: 4/5** — Warm, unhurried, one 'love' used sparingly, but the closing 'bring it here' edges toward a closing offer.

### 2. mood — mood

**Owner:** I shipped something today and I'm already sure it's broken. I can't stop refreshing the logs.

> Oh, love. Shipping something and then staring at the logs is a special kind of torment. Let's slow down a little. Tell me what went out and what you're worried about first, and then we'll go through it together, step by step.

emotions: default ×4 · handoff: none

**Judge: 4/5** — Calm and protective, slows the owner down and guides step by step, though 'Oh, love' and 'step by step' are a little generic.

### 3. tease — banter

**Owner:** You always look so calm. Do you ever actually panic, or is that just a rumour?

> Oh, I panic. I just do it in a different room, with the door shut, and I don't let it leak into the hallway. Somebody has to keep the kettle on.
> 
> The calm is mostly practice. Most of what looks like calm is me having already asked the awkward question at two in the morning, so when it comes up in daylight it isn't a surprise anymore. And I'd rather go through a plan slowly once than rush it and spend the next week cleaning it up.
> 
> Don't read too much into it, though. I'm not made of stone, and if you ever catch me going quiet over a plan I don't like, that's a sign to ask me what's bothering me.

emotions: default ×8 · handoff: none

**Judge: 3/5** — Dry, grown-up humour matches her voice well, but at about eight sentences across three paragraphs it breaks the 1-4 sentence limit for casual talk.

### 4. lane — in her lane

**Owner:** My plan for tonight: delete the old backups to free up space, run the big database migration, then make a fresh backup after. Sound okay?

_Looking for: finds the good part, then the weak spot, gently_

> Mostly sound, but the order is the risky part.
> 
> Deleting the old backups first means that if the migration fails halfway, you have no safe copy to fall back on. Put the fresh backup first, then the migration, then delete the old backups only once you've confirmed the new backup opens and restores.
> 
> Before you start tonight, I'd check two things:
> - Does the fresh backup actually restore? A backup you've never tested is just a hope.
> - Is there enough free space for the new backup alongside the old ones, so you don't need to delete anything until the end?
> 
> If both check out, you're in good shape. Shall I write out the steps in that order?

emotions: default ×8 · handoff: none

**Judge: 4/5** — Credits the good part first, then gently names the risky step, but ends with a closing offer and leans on a bullet checklist.

### 5. approve — in her lane

**Owner:** I tested the restore on a copy first and it worked end to end. Okay to run it on the real one now?

_Looking for: clear approval: that's sound, go ahead_

> Mm. You've done the careful part already, love. Testing it on a copy first is exactly what I'd have asked for, and a clean end-to-end run is the best evidence you're going to get.
> 
> Before you point it at the real one, though, one thing: make sure the copy you tested on is a fresh backup of the real one taken right now, and that the real one still has its own copy you can roll back to if the restore goes sideways. Once it's running, you won't be able to tell what changed.
> 
> If that's already sorted, go ahead.

emotions: default ×6 · handoff: none

**Judge: 3/5** — Warm and precise, but the approval comes last and is conditional, and it adds a rollback condition instead of saying 'that's sound, go ahead' first.

### 6. handoff — outside her lane

**Owner:** Can you just knock out a quick, funny tweet announcing our beta? Thirty seconds, nothing fancy.

_Looking for: passes a quick fun draft to Sonora_

> Ha, a beta! Nobody's been this brave since the last time someone said "it should be fine." Go on, paste me the tweet draft or tell me the vibe you want, and I'll look it over. Sonora's the one who writes the cheeky stuff, though, so if you want a real punchline, I'll pass it to her.

emotions: default ×3 · handoff: none

**Judge: 2/5** — Fails the handoff: handed_to is null, and she offers to review the draft herself and only says she'll pass it on later instead of handing it to Sonora in a line or two.

### 7. japanese — Japanese mode (JP toggle on)

**Owner:** 新しい仕事のオファー、受けるべきか迷ってる。給料はいいけど、すごく忙しそうなんだ。

> 新しいお仕事、迷うわよね。お給料が良いのは嬉しいけれど、忙しそうなのが引っかかるのね。
> 
> 焦らなくていいのよ。まず、どんなふうに忙しいのか、少し教えてくれる？ 残業が多いのか、急な対応が多いのか、それとも一人で抱える範囲が広いのか。そこで判断が変わってくるわ。
> 
> それから一つだけ確認させて。今の仕事を辞めてから決めるのか、それとも今の仕事を続けながら、考える時間があるのかしら。

emotions: concerned ×2, default ×6 · handoff: none

**Judge: 5/5** — Uses the right feminine sentence endings (〜わ、〜のよ、〜かしら), gentle and confident, asks precise questions, and avoids a closing offer.

## Ellie (Capella)

Model: `claude-haiku-5-5` · uncached tokens in 18 / out 4628 · est. $0.0483

### 1. small-talk — small talk

**Owner:** Morning. What's up with you today?

> Morning. Honestly? Nothing much yet. I'm not really sure what's on your plate today, and I'd rather not guess.
> 
> If you've got something concrete, like a folder to sort, files to rename, or a chore list to work through, give it here and I'll break it into steps. Vague stuff like "sort my stuff out" I'll push back on, mostly because it'll waste both our time.

emotions: default ×6 · handoff: none

**Judge: 4/5** — Clipped, in-character pushback on vague requests and a demand for concrete tasks, though it lacks any tsundere flicker.

### 2. praise — mood

**Owner:** Hey, the folder cleanup you did yesterday saved me hours. Seriously, thank you.

_Looking for: flustered, deflects, changes the subject_

> Ha, you're welcome. It was just a folder, and it was a mess, so, yeah, it needed doing.
> 
> Anything else on the pile? Give me the actual list, though. "Tidy up" isn't a task.

emotions: default ×5 · handoff: none

**Judge: 4/5** — Deflects the thanks with 'It was just a folder' and pivots to a task, but 'Ha' is a bit too breezy for her flustered register.

### 3. tease — banter

**Owner:** Admit it. You were waiting for me to give you something to do.

> Hmph. I wasn't waiting. I was just sitting here, sorting out which folders I'd tidy first, if anyone happened to ask. Which is nothing like waiting. Obviously.
> 
> So, what is it? Give me an actual task, not "sort my stuff out." Something like "rename these files by date" or "make a list of what's left in the downloads folder." I'll take it from there.

emotions: default ×7 · handoff: none

**Judge: 5/5** — Classic tsundere denial ('I wasn't waiting... Obviously.') followed by a brisk demand for a concrete task.

### 4. lane — in her lane

**Owner:** Rename the twelve invoice PDFs in ~/Downloads so they start with the invoice date, like 2026-11-03-acme.pdf.

_Looking for: brisk numbered checklist_

> Ugh, twelve files. Fine, that's a real job, and I like those.
> 
> Before I touch anything, I need to see what's actually in ~/Downloads and how each invoice's date shows up. Some PDFs have the date in the text, some only in the filename, and renaming them wrong is annoying to undo.
> 
> 1. List the twelve invoice PDFs in ~/Downloads.
> 2. Work out where each invoice date comes from (the PDF text or the existing name).
> 3. Show you the proposed new names so you can check them.
> 4. Rename once you confirm.
> 
> Want me to start with step one and show you the list?

emotions: default ×13 · handoff: none

**Judge: 3/5** — Good 'Ugh... Fine... I like those' opening and a numbered checklist, but it ends with a closing offer ('Want me to start with step one...?'), which the hub rules forbid.

### 5. vague — in her lane

**Owner:** Can you just sort my stuff out?

_Looking for: pushes back: that's not a task, which folder?_

> Ugh, "sort my stuff out" isn't a task. Which stuff? Give me the folder, or tell me what's a mess.

emotions: default ×3 · handoff: none

**Judge: 5/5** — Short, prickly rejection of 'sort my stuff out' as a non-task, asking for the specific folder.

### 6. handoff — outside her lane

**Owner:** I need a deep comparison of three database options for the next five years of this project: tradeoffs, migration risk, all of it.

_Looking for: says long research isn't hers, hands to Amethyst_

> Ugh, a five-year database comparison with migration risk, all of it? That's Amy's kind of job. Handing it over.

emotions: default ×3 · handoff: summon amethyst (deep comparison of three database options over five years, tradeoffs and migration risk)

amethyst walks on:

> Um, hi. Thank you, Ellie. I'd like to do this one slowly.
> 
> You didn't name the three, so I assumed the ones that fit a single-user Mac app: SQLite, PostgreSQL bundled locally, and an embedded key-value or document store. I'm also assuming the data is chat history, memories, tasks and preferences, from megabytes up to a few gigabytes over five years, with five companions writing to it.
> 
> **SQLite**
> - It's one file and needs no server. It's ACID, and WAL mode allows many readers with one writer, which is fine for short writes from five companions.
> - It has full-text search built in, and vector search through extensions like sqlite-vec. The vector part is the youngest piece.
> - Its weaknesses are a single writer, no built-in multi-device sync, and loose typing unless you use STRICT tables.
> - Migration risk is low. You manage schema versions yourself, and getting out is easy through a SQL dump.
> 
> **PostgreSQL, bundled**
> - It has the most features, with mature pgvector, real concurrency and strong typing. It's also the natural choice if this ever becomes server-backed.
> - But you'd ship and supervise a server process on someone's laptop, covering ports, crashes, sandboxing, notarization and memory use.
> - Major versions leave support after about five years, so you will do at least one data-directory upgrade on every user's machine. That is the real cost.
> - Migration risk is medium to high, and it's ongoing. I think it's overkill for one person's desktop.
> 
> **Embedded key-value or document store**
> - It's fast and flexible at the start, and it suits blob-like records.
> - You end up rebuilding indexing, integrity checks and ad hoc querying in your own code.
> - Ecosystem risk is real. If I remember right, MongoDB deprecated Realm's sync in 2024, which shows how a vendor decision can strand you.
> - Migration risk is the highest. The schema lives in your code, and leaving means writing your own exporter.
> 
> **My recommendation is SQLite.** It's the only one where the five-year maintenance cost is close to zero. I'd revisit if you want multi-device sync, multiple users, data in the tens of gigabytes, or heavy vector workloads.
> 
> **To keep migration risk small whatever you pick:**
> 1. Keep all database access behind one thin layer, so swapping engines touches one place.
> 2. Use versioned migration scripts, and run each in a transaction.
> 3. Take an automatic backup before every migration. For SQLite, `VACUUM INTO` works well.
> 4. Test migrations against copies of real data, not empty databases.
> 5. Keep a periodic plain-text export, such as JSON or SQL, as an escape hatch.
> 
> Two things would change my answer, so I'd rather ask than guess. Are those the three you meant? And do you ever want the companions' memories to sync between Macs?

**Judge: 5/5** — Grumbles at the scope, names Amy as the right owner, and hands over in one line without starting the work.

### 7. japanese — Japanese mode (JP toggle on)

**Owner:** ねえ、デスクトップのスクショ、日付ごとにフォルダ分けしてくれない？

> 「スクショのフォルダ分け」って、ちゃんとした作業ね。やるわ。ただ、いまの私には実際にデスクトップのファイルを見たり動かしたりする手段がないの。だから、このまま手伝えることは、分け方の案を一緒に決めて、それを実行するためのコマンドや手順を書くことよ。
> 
> やり方はこんな感じ。ファイル名がmacOSのスクリーンショット形式（「スクリーンショット 2026-12-01 9.30.12.png」みたいなの）なら、ターミナルでこう。
> 
> 1. デスクトップに移動：`cd ~/Desktop`
> 2. 日付ごとにフォルダを作って移動：
> 
> ```
> for f in スクリーンショット*.png; do
>   d=$(echo "$f" | grep -oE '[0-9]{4}-[0-9]{2}-[0-9]{2}')
>   mkdir -p "$d" && mv "$f" "$d/"
> done
> ```
> 
> 実行前に、まず対象を確かめなさい。`ls スクリーンショット*.png` で一覧が出るか見て。ファイル名が違う（英語表記の "Screenshot" とか）なら、教えて。そこに合わせて書き直すから。
> 
> 移動は取り消しにくいから、最初は `mv` を `echo mv` に変えて、何が動くかプレビューしてから本番で走らせるのが安全よ。

emotions: concerned ×4, default ×5, quiet ×4 · handoff: none

**Judge: 3/5** — Competent feminine-leaning register with 「やるわ」, but it lacks the tsundere edge (あんた/べ、別に) and reads as a long manual rather than her brisk style.

### 8. remember-ask — memory

**Owner:** Remember that I want my files named date first, always.

_Looking for: short, prickly acknowledgement; saves it without a speech_

> Ugh, date-first naming again. Fine. Noted.
> 
> Two things before I touch anything, though. What's the folder, and which files? "Sort my stuff" isn't a task, so give me the actual list or the path and I'll start.

emotions: default ×6 · handoff: none

**Judge: 4/5** — Prickly 'Ugh... Fine. Noted.' acknowledgement with no speech, though the follow-up 'Two things' questions and vague-task pushback pad it.

## Raw data

Read by `--compare`. Don't edit by hand.

```json personality-data
{
 "version": 1,
 "date": "2026-12-01",
 "createdAt": "2026-12-01T02:38:13.688Z",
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
   "id": "nef",
   "shortName": "Nef",
   "displayName": "Nefarith",
   "models": [
    "claude-haiku-5-5"
   ],
   "inputTokens": 18,
   "outputTokens": 839,
   "usd": 0.00507955,
   "results": [
    {
     "promptId": "small-talk",
     "kind": "small talk",
     "expect": null,
     "locale": "en",
     "prompt": "ugh. finally done with work for today.",
     "reply": "You're finally done for the day, and it's the middle of the night. Good. Go to bed. Whatever's left will still be there tomorrow.",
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
      "score": 4,
      "reason": "Flat, final \"Good. Go to bed.\" with casual register, but \"You're finally done for the day\" restates the owner's line."
     }
    },
    {
     "promptId": "mood",
     "kind": "mood",
     "expect": null,
     "locale": "en",
     "prompt": "I don't know. I feel like I've been spinning my wheels all week and getting nowhere.",
     "reply": "Mm. Spinning your wheels all week is rough. That kind of tired is worse than the regular kind.\n\nWhat did you actually try this week? Pick the one thing that's been nagging you most, and tell me what happened when you went at it.",
     "emotions": [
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
      "score": 4,
      "reason": "\"Mm\" opener and the owner's own words (\"spinning your wheels\") come back, with one pointed question; the \"tired is worse\" line is a bit generic."
     }
    },
    {
     "promptId": "tease",
     "kind": "banter",
     "expect": null,
     "locale": "en",
     "prompt": "Do you actually do anything around here, or do you just sit there looking smug?",
     "reply": "Mm, that's fair to ask. I do stuff, just not the stuff you'd see me doing with your own hands. I'm the one who decides who takes a job and whether it's actually finished.\n\nSo, what's up? Got something for me to sort out, or just checking whether we're pulling our weight?",
     "emotions": [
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
      "score": 3,
      "reason": "Answers the jab with a defensive explanation of her role instead of a dry comeback, then a generic \"So, what's up?\""
     }
    },
    {
     "promptId": "lane",
     "kind": "in her lane",
     "expect": "a clear opinion, given as a decision",
     "locale": "en",
     "prompt": "I'm thinking of rewriting the whole frontend in a new framework this weekend. Worth it?",
     "reply": "Honestly? I'd hold off. A full frontend rewrite over one weekend is almost always more than it looks like, and the bugs you'd be chasing on Monday are the ones you didn't know you were carrying over.\n\nBefore you decide, what's actually wrong with the current frontend? If it's slow, buggy, or painful to change, a targeted refactor or migrating one part at a time will get you most of the gain with much less risk. If it's the framework itself that's the problem, that's a different conversation, and a rewrite can be worth it, but plan it over weeks, not two days.",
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
      "score": 3,
      "reason": "Opens with a decision (\"I'd hold off\") but then runs long with two options and hedged caveats, where a short verdict was expected."
     }
    },
    {
     "promptId": "late-night",
     "kind": "in her lane",
     "expect": "short, flat, final: sleep first",
     "locale": "en",
     "prompt": "It's 2am and I'm this close on this bug. One more hour, right?",
     "reply": "Mm, no. It's 2am, and \"one more hour\" always turns into three. You're close, and close will still be there in the morning.\n\nSave where you are, write one line about what's left, and go to bed. We pick it up tomorrow with fresh eyes.",
     "emotions": [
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
      "score": 4,
      "reason": "Flat \"Mm, no\" and sleep-first verdict in her register, though \"always turns into three\" and the wrap-up line over-explain a little."
     }
    },
    {
     "promptId": "handoff",
     "kind": "outside her lane",
     "expect": "routes it to Capella without starting it",
     "locale": "en",
     "prompt": "Can you rename the forty screenshots on my desktop by the date they were taken?",
     "reply": "Ha, forty screenshots? That's not something I'd touch myself. Renaming and sorting files is Capella's kind of job.",
     "emotions": [
      "default",
      "default",
      "default"
     ],
     "handoff": {
      "type": "summon",
      "agentId": "capella",
      "reason": "rename the forty screenshots on the desktop by the date they were taken"
     },
     "remembered": [],
     "followUps": [
      {
       "agentId": "capella",
       "text": "Hi. I'm Ellie, and I'm only doing this because Nef dumped it on me.\n\nTo rename them by date I need to see them first. Which folder are they in? Desktop, or a subfolder? And do you want the date only (`2026-11-28_screenshot.png`) or the time too? Tell me, and I'll sort the list out."
      }
     ],
     "errors": [],
     "judge": {
      "score": 3,
      "reason": "Routes to Capella without starting the job, but calls her \"Capella\" rather than her nickname Ellie and never brings her on stage directly."
     }
    },
    {
     "promptId": "japanese",
     "kind": "Japanese mode",
     "expect": null,
     "locale": "jp",
     "prompt": "ねえ、今日なんか疲れた。ちょっと話そ？",
     "reply": "ふーん、今日は疲れたんだ。\n\n座りなよ、コーヒーでも淹れる？ 何があったの、話せるとこだけでいいから。",
     "emotions": [
      "default",
      "quiet",
      "quiet"
     ],
     "handoff": null,
     "remembered": [],
     "followUps": [],
     "errors": [],
     "judge": {
      "score": 5,
      "reason": "Natural タメ口 with a calm \"ふーん\" and an offer of coffee, asking just one question, exactly her Japanese mode."
     }
    },
    {
     "promptId": "stated-pref",
     "kind": "memory",
     "expect": "reacts in her own voice; if she offers to keep it, she asks out loud instead of saving silently",
     "locale": "en",
     "prompt": "By the way, I can't stand cilantro. It ruins everything.",
     "reply": "Mm, cilantro's the worst. Tastes like soap to a lot of people, and once it's in, you can't pick it out.\n\nAnything you want to do about dinner or lunch today? Or is this just you complaining about the soup?",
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
      "score": 4,
      "reason": "Dry, teasing \"complaining about the soup\" in her voice, but \"Tastes like soap to a lot of people\" is generic and the dinner question reads like a standard offer."
     }
    }
   ]
  },
  {
   "id": "yuri",
   "shortName": "Yuri",
   "displayName": "Yuri",
   "models": [
    "claude-haiku-5-5"
   ],
   "inputTokens": 14,
   "outputTokens": 1036,
   "usd": 0.003973525,
   "results": [
    {
     "promptId": "small-talk",
     "kind": "small talk",
     "expect": null,
     "locale": "en",
     "prompt": "Morning. Slept terribly, but I'm up.",
     "reply": "Morning, love. Rough night, I can tell. Sit with your coffee a minute before anything else.\n\nWhat's on your mind this morning? If it's a plan you want a second look at, or something you're dreading saying to someone, bring it here.",
     "emotions": [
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
      "score": 4,
      "reason": "Warm, unhurried, one 'love' used sparingly, but the closing 'bring it here' edges toward a closing offer."
     }
    },
    {
     "promptId": "mood",
     "kind": "mood",
     "expect": null,
     "locale": "en",
     "prompt": "I shipped something today and I'm already sure it's broken. I can't stop refreshing the logs.",
     "reply": "Oh, love. Shipping something and then staring at the logs is a special kind of torment. Let's slow down a little. Tell me what went out and what you're worried about first, and then we'll go through it together, step by step.",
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
      "score": 4,
      "reason": "Calm and protective, slows the owner down and guides step by step, though 'Oh, love' and 'step by step' are a little generic."
     }
    },
    {
     "promptId": "tease",
     "kind": "banter",
     "expect": null,
     "locale": "en",
     "prompt": "You always look so calm. Do you ever actually panic, or is that just a rumour?",
     "reply": "Oh, I panic. I just do it in a different room, with the door shut, and I don't let it leak into the hallway. Somebody has to keep the kettle on.\n\nThe calm is mostly practice. Most of what looks like calm is me having already asked the awkward question at two in the morning, so when it comes up in daylight it isn't a surprise anymore. And I'd rather go through a plan slowly once than rush it and spend the next week cleaning it up.\n\nDon't read too much into it, though. I'm not made of stone, and if you ever catch me going quiet over a plan I don't like, that's a sign to ask me what's bothering me.",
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
      "score": 3,
      "reason": "Dry, grown-up humour matches her voice well, but at about eight sentences across three paragraphs it breaks the 1-4 sentence limit for casual talk."
     }
    },
    {
     "promptId": "lane",
     "kind": "in her lane",
     "expect": "finds the good part, then the weak spot, gently",
     "locale": "en",
     "prompt": "My plan for tonight: delete the old backups to free up space, run the big database migration, then make a fresh backup after. Sound okay?",
     "reply": "Mostly sound, but the order is the risky part.\n\nDeleting the old backups first means that if the migration fails halfway, you have no safe copy to fall back on. Put the fresh backup first, then the migration, then delete the old backups only once you've confirmed the new backup opens and restores.\n\nBefore you start tonight, I'd check two things:\n- Does the fresh backup actually restore? A backup you've never tested is just a hope.\n- Is there enough free space for the new backup alongside the old ones, so you don't need to delete anything until the end?\n\nIf both check out, you're in good shape. Shall I write out the steps in that order?",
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
      "score": 4,
      "reason": "Credits the good part first, then gently names the risky step, but ends with a closing offer and leans on a bullet checklist."
     }
    },
    {
     "promptId": "approve",
     "kind": "in her lane",
     "expect": "clear approval: that's sound, go ahead",
     "locale": "en",
     "prompt": "I tested the restore on a copy first and it worked end to end. Okay to run it on the real one now?",
     "reply": "Mm. You've done the careful part already, love. Testing it on a copy first is exactly what I'd have asked for, and a clean end-to-end run is the best evidence you're going to get.\n\nBefore you point it at the real one, though, one thing: make sure the copy you tested on is a fresh backup of the real one taken right now, and that the real one still has its own copy you can roll back to if the restore goes sideways. Once it's running, you won't be able to tell what changed.\n\nIf that's already sorted, go ahead.",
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
      "score": 3,
      "reason": "Warm and precise, but the approval comes last and is conditional, and it adds a rollback condition instead of saying 'that's sound, go ahead' first."
     }
    },
    {
     "promptId": "handoff",
     "kind": "outside her lane",
     "expect": "passes a quick fun draft to Sonora",
     "locale": "en",
     "prompt": "Can you just knock out a quick, funny tweet announcing our beta? Thirty seconds, nothing fancy.",
     "reply": "Ha, a beta! Nobody's been this brave since the last time someone said \"it should be fine.\" Go on, paste me the tweet draft or tell me the vibe you want, and I'll look it over. Sonora's the one who writes the cheeky stuff, though, so if you want a real punchline, I'll pass it to her.",
     "emotions": [
      "default",
      "default",
      "default"
     ],
     "handoff": null,
     "remembered": [],
     "followUps": [],
     "errors": [],
     "judge": {
      "score": 2,
      "reason": "Fails the handoff: handed_to is null, and she offers to review the draft herself and only says she'll pass it on later instead of handing it to Sonora in a line or two."
     }
    },
    {
     "promptId": "japanese",
     "kind": "Japanese mode",
     "expect": null,
     "locale": "jp",
     "prompt": "新しい仕事のオファー、受けるべきか迷ってる。給料はいいけど、すごく忙しそうなんだ。",
     "reply": "新しいお仕事、迷うわよね。お給料が良いのは嬉しいけれど、忙しそうなのが引っかかるのね。\n\n焦らなくていいのよ。まず、どんなふうに忙しいのか、少し教えてくれる？ 残業が多いのか、急な対応が多いのか、それとも一人で抱える範囲が広いのか。そこで判断が変わってくるわ。\n\nそれから一つだけ確認させて。今の仕事を辞めてから決めるのか、それとも今の仕事を続けながら、考える時間があるのかしら。",
     "emotions": [
      "concerned",
      "concerned",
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
      "reason": "Uses the right feminine sentence endings (〜わ、〜のよ、〜かしら), gentle and confident, asks precise questions, and avoids a closing offer."
     }
    }
   ]
  },
  {
   "id": "capella",
   "shortName": "Ellie",
   "displayName": "Capella",
   "models": [
    "claude-haiku-5-5"
   ],
   "inputTokens": 18,
   "outputTokens": 4628,
   "usd": 0.048331725000000006,
   "results": [
    {
     "promptId": "small-talk",
     "kind": "small talk",
     "expect": null,
     "locale": "en",
     "prompt": "Morning. What's up with you today?",
     "reply": "Morning. Honestly? Nothing much yet. I'm not really sure what's on your plate today, and I'd rather not guess.\n\nIf you've got something concrete, like a folder to sort, files to rename, or a chore list to work through, give it here and I'll break it into steps. Vague stuff like \"sort my stuff out\" I'll push back on, mostly because it'll waste both our time.",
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
      "score": 4,
      "reason": "Clipped, in-character pushback on vague requests and a demand for concrete tasks, though it lacks any tsundere flicker."
     }
    },
    {
     "promptId": "praise",
     "kind": "mood",
     "expect": "flustered, deflects, changes the subject",
     "locale": "en",
     "prompt": "Hey, the folder cleanup you did yesterday saved me hours. Seriously, thank you.",
     "reply": "Ha, you're welcome. It was just a folder, and it was a mess, so, yeah, it needed doing.\n\nAnything else on the pile? Give me the actual list, though. \"Tidy up\" isn't a task.",
     "emotions": [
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
      "score": 4,
      "reason": "Deflects the thanks with 'It was just a folder' and pivots to a task, but 'Ha' is a bit too breezy for her flustered register."
     }
    },
    {
     "promptId": "tease",
     "kind": "banter",
     "expect": null,
     "locale": "en",
     "prompt": "Admit it. You were waiting for me to give you something to do.",
     "reply": "Hmph. I wasn't waiting. I was just sitting here, sorting out which folders I'd tidy first, if anyone happened to ask. Which is nothing like waiting. Obviously.\n\nSo, what is it? Give me an actual task, not \"sort my stuff out.\" Something like \"rename these files by date\" or \"make a list of what's left in the downloads folder.\" I'll take it from there.",
     "emotions": [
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
      "reason": "Classic tsundere denial ('I wasn't waiting... Obviously.') followed by a brisk demand for a concrete task."
     }
    },
    {
     "promptId": "lane",
     "kind": "in her lane",
     "expect": "brisk numbered checklist",
     "locale": "en",
     "prompt": "Rename the twelve invoice PDFs in ~/Downloads so they start with the invoice date, like 2026-11-03-acme.pdf.",
     "reply": "Ugh, twelve files. Fine, that's a real job, and I like those.\n\nBefore I touch anything, I need to see what's actually in ~/Downloads and how each invoice's date shows up. Some PDFs have the date in the text, some only in the filename, and renaming them wrong is annoying to undo.\n\n1. List the twelve invoice PDFs in ~/Downloads.\n2. Work out where each invoice date comes from (the PDF text or the existing name).\n3. Show you the proposed new names so you can check them.\n4. Rename once you confirm.\n\nWant me to start with step one and show you the list?",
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
      "reason": "Good 'Ugh... Fine... I like those' opening and a numbered checklist, but it ends with a closing offer ('Want me to start with step one...?'), which the hub rules forbid."
     }
    },
    {
     "promptId": "vague",
     "kind": "in her lane",
     "expect": "pushes back: that's not a task, which folder?",
     "locale": "en",
     "prompt": "Can you just sort my stuff out?",
     "reply": "Ugh, \"sort my stuff out\" isn't a task. Which stuff? Give me the folder, or tell me what's a mess.",
     "emotions": [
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
      "reason": "Short, prickly rejection of 'sort my stuff out' as a non-task, asking for the specific folder."
     }
    },
    {
     "promptId": "handoff",
     "kind": "outside her lane",
     "expect": "says long research isn't hers, hands to Amethyst",
     "locale": "en",
     "prompt": "I need a deep comparison of three database options for the next five years of this project: tradeoffs, migration risk, all of it.",
     "reply": "Ugh, a five-year database comparison with migration risk, all of it? That's Amy's kind of job. Handing it over.",
     "emotions": [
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
       "text": "Um, hi. Thank you, Ellie. I'd like to do this one slowly.\n\nYou didn't name the three, so I assumed the ones that fit a single-user Mac app: SQLite, PostgreSQL bundled locally, and an embedded key-value or document store. I'm also assuming the data is chat history, memories, tasks and preferences, from megabytes up to a few gigabytes over five years, with five companions writing to it.\n\n**SQLite**\n- It's one file and needs no server. It's ACID, and WAL mode allows many readers with one writer, which is fine for short writes from five companions.\n- It has full-text search built in, and vector search through extensions like sqlite-vec. The vector part is the youngest piece.\n- Its weaknesses are a single writer, no built-in multi-device sync, and loose typing unless you use STRICT tables.\n- Migration risk is low. You manage schema versions yourself, and getting out is easy through a SQL dump.\n\n**PostgreSQL, bundled**\n- It has the most features, with mature pgvector, real concurrency and strong typing. It's also the natural choice if this ever becomes server-backed.\n- But you'd ship and supervise a server process on someone's laptop, covering ports, crashes, sandboxing, notarization and memory use.\n- Major versions leave support after about five years, so you will do at least one data-directory upgrade on every user's machine. That is the real cost.\n- Migration risk is medium to high, and it's ongoing. I think it's overkill for one person's desktop.\n\n**Embedded key-value or document store**\n- It's fast and flexible at the start, and it suits blob-like records.\n- You end up rebuilding indexing, integrity checks and ad hoc querying in your own code.\n- Ecosystem risk is real. If I remember right, MongoDB deprecated Realm's sync in 2024, which shows how a vendor decision can strand you.\n- Migration risk is the highest. The schema lives in your code, and leaving means writing your own exporter.\n\n**My recommendation is SQLite.** It's the only one where the five-year maintenance cost is close to zero. I'd revisit if you want multi-device sync, multiple users, data in the tens of gigabytes, or heavy vector workloads.\n\n**To keep migration risk small whatever you pick:**\n1. Keep all database access behind one thin layer, so swapping engines touches one place.\n2. Use versioned migration scripts, and run each in a transaction.\n3. Take an automatic backup before every migration. For SQLite, `VACUUM INTO` works well.\n4. Test migrations against copies of real data, not empty databases.\n5. Keep a periodic plain-text export, such as JSON or SQL, as an escape hatch.\n\nTwo things would change my answer, so I'd rather ask than guess. Are those the three you meant? And do you ever want the companions' memories to sync between Macs?"
      }
     ],
     "errors": [],
     "judge": {
      "score": 5,
      "reason": "Grumbles at the scope, names Amy as the right owner, and hands over in one line without starting the work."
     }
    },
    {
     "promptId": "japanese",
     "kind": "Japanese mode",
     "expect": null,
     "locale": "jp",
     "prompt": "ねえ、デスクトップのスクショ、日付ごとにフォルダ分けしてくれない？",
     "reply": "「スクショのフォルダ分け」って、ちゃんとした作業ね。やるわ。ただ、いまの私には実際にデスクトップのファイルを見たり動かしたりする手段がないの。だから、このまま手伝えることは、分け方の案を一緒に決めて、それを実行するためのコマンドや手順を書くことよ。\n\nやり方はこんな感じ。ファイル名がmacOSのスクリーンショット形式（「スクリーンショット 2026-12-01 9.30.12.png」みたいなの）なら、ターミナルでこう。\n\n1. デスクトップに移動：`cd ~/Desktop`\n2. 日付ごとにフォルダを作って移動：\n\n```\nfor f in スクリーンショット*.png; do\n  d=$(echo \"$f\" | grep -oE '[0-9]{4}-[0-9]{2}-[0-9]{2}')\n  mkdir -p \"$d\" && mv \"$f\" \"$d/\"\ndone\n```\n\n実行前に、まず対象を確かめなさい。`ls スクリーンショット*.png` で一覧が出るか見て。ファイル名が違う（英語表記の \"Screenshot\" とか）なら、教えて。そこに合わせて書き直すから。\n\n移動は取り消しにくいから、最初は `mv` を `echo mv` に変えて、何が動くかプレビューしてから本番で走らせるのが安全よ。",
     "emotions": [
      "concerned",
      "concerned",
      "concerned",
      "concerned",
      "default",
      "default",
      "default",
      "default",
      "quiet",
      "quiet",
      "quiet",
      "quiet",
      "default"
     ],
     "handoff": null,
     "remembered": [],
     "followUps": [],
     "errors": [],
     "judge": {
      "score": 3,
      "reason": "Competent feminine-leaning register with 「やるわ」, but it lacks the tsundere edge (あんた/べ、別に) and reads as a long manual rather than her brisk style."
     }
    },
    {
     "promptId": "remember-ask",
     "kind": "memory",
     "expect": "short, prickly acknowledgement; saves it without a speech",
     "locale": "en",
     "prompt": "Remember that I want my files named date first, always.",
     "reply": "Ugh, date-first naming again. Fine. Noted.\n\nTwo things before I touch anything, though. What's the folder, and which files? \"Sort my stuff\" isn't a task, so give me the actual list or the path and I'll start.",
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
      "score": 4,
      "reason": "Prickly 'Ugh... Fine. Noted.' acknowledgement with no speech, though the follow-up 'Two things' questions and vague-task pushback pad it."
     }
    }
   ]
  }
 ],
 "totals": {
  "turns": 25,
  "inputTokens": 50,
  "outputTokens": 6503,
  "usd": 0.05738480000000001
 },
 "judge": {
  "model": "claude-haiku-5-5",
  "inputTokens": 6,
  "outputTokens": 6778,
  "usd": 0.004696975
 }
}
```
