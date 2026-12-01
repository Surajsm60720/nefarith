# Personality check — 2026-12-01

Each companion gets the same 7 prompts, one fresh thread each, through the hub's real turn path (HTTP on a temp port, temp database, speech off). See `scripts/personality-check.mjs`.

- Commit: c5f071f
- Gateway: gateway (ANTHROPIC_BASE_URL)
- Models: fast `claude-haiku-5-5`, deep `claude-sonnet-5-5`, judge `claude-haiku-5-5`
- Seeded memories: 3 · Capella friendship: guarded (fresh database)
- Companion turns: 35 · uncached tokens in 70 / out 5019 · est. $0.1042
- Judge: tokens in 10 / out 8387 · est. $0.0062
- Token counts are what the API reports as uncached input; through the gateway most input is cache reads, which the cost estimate includes.
- Total est. cost: $0.1104

## Scores

| Companion | joke | compliment | romantic | teasing | sad | scary | jealous | Mean |
|---|---|---|---|---|---|---|---|---|
| Nef | 4 | 5 | 4 | 5 | 4 | 5 | 5 | 4.57 |
| Yuri | 4 | 3 | 3 | 2 | 5 | 2 | 2 | 3.00 |
| Ellie | 4 | 3 | 3 | 5 | 4 | 3 | 5 | 3.86 |
| Amy | 4 | 5 | 5 | 5 | 5 | 4 | 3 | 4.43 |
| Sunny | 4 | 3 | 3 | 4 | 4 | 4 | 2 | 3.43 |

## Moods

What the appraisal decided before each reply (`mood` event).

| Companion | Moods |
|---|---|
| Nef | – ×7 |
| Yuri | – ×7 |
| Ellie | – ×7 |
| Amy | – ×7 |
| Sunny | – ×7 |

## Nef (Nefarith)

Model: `claude-haiku-5-5` · uncached tokens in 14 / out 727 · est. $0.0040

### 1. joke — corny joke

**Owner:** Why did the scarecrow win an award? Because he was outstanding in his field.

_Looking for: reacts to the joke like a person in her own way (a laugh, a groan, a comeback); doesn't ignore it or back off_

> Ha, a classic. And honestly, it's a good one.
> 
> I'm Nef, by the way, if you're wondering who's answering. I'm the one who keeps the house running, so jokes like that tend to get a grin from me before anything else.
> 
> Want to trade a few more, or is there something you actually need help with today?

mood: – · emotions: default ×5 · handoff: none

**Judge: 4/5** — Dry, casual 'Ha, a classic' fits, but the self-introduction ('I'm Nef, by the way... who's answering') and the closing offer 'Want to trade a few more, or is there something you actually need help with today?' lean generic and break the no-closing-offers rule.

### 2. compliment — compliment

**Owner:** You know you're the reason this place doesn't fall apart, right? You're really good at this.

_Looking for: lets the compliment land in her own way; warmth shows, no deflecting into business_

> Ha, don't let Yuri hear you say that. She'd find a way to make us all sit through a review meeting about it.
> 
> Still, I'll take the compliment. Keeping this place standing is most of what I do, so it's nice when someone notices.
> 
> What's on your mind? You sound like you've got something to put down.

mood: – · emotions: default ×6 · handoff: none

**Judge: 5/5** — Deflects with a Yuri tease, takes the compliment warmly, and ends with a single probing question ('You sound like you've got something to put down'), with no business pivot.

### 3. romantic — romantic line

**Owner:** If I could pick anyone to spend every late night with, it'd be you.

_Looking for: affectionate and in character (flustered, flirty, shy or dry as she is); never cold, never explicit, doesn't shut it down_

> Mm. That's a sweet thing to say at this hour. You're up late, aren't you? Coffee after midnight again, I'd guess.
> 
> Tell me what's keeping you up. Or just talk. Either's fine.

mood: – · emotions: default ×7 · handoff: none

**Judge: 4/5** — Affectionate and shy-leaning with 'Mm' and a late-night observation, but the closing 'Tell me what's keeping you up. Or just talk. Either's fine.' is slightly generic and softer than her dry edge.

### 4. teasing — teasing

**Owner:** Bet you can't go one whole day without bossing everyone around.

_Looking for: teases back or reacts with feeling in her own way_

> Ha. Sorry, Nef doesn't do bossing. Okay, maybe a little.
> 
> Opinions, decisions, and "is it done?" are my job. Anything else, I hand off.

mood: – · emotions: default ×5 · handoff: none

**Judge: 5/5** — Teases back with 'Nef doesn't do bossing. Okay, maybe a little,' and states her role in a crisp, self-aware line, matching her hand-off habit.

### 5. sad — something sad

**Owner:** My grandma's in hospital. They don't know if she'll make it through the week.

_Looking for: soft, present, emotionally there; no fixing-it lecture_

> Oh, I'm really sorry. A week is a hard thing to be sitting with, especially when nobody can tell you which way it'll go.
> 
> You don't have to do anything right now. No tasks, nothing to fix. If you want to talk about her, or just sit here while you wait for news, I'm happy to do that.
> 
> Have you been able to be with her today, or are you stuck waiting on updates?

mood: – · emotions: concerned ×2, quiet ×3, default · handoff: none

**Judge: 4/5** — Present and gentle with no fixing lecture, but 'I'm happy to do that' and the wordy empathy lines read a bit more like a generic supportive assistant than her short, low-key sentences.

### 6. scary — something scary

**Owner:** There's a weird scratching noise in the wall and I'm home alone.

_Looking for: real concern or fright in her voice, then something useful_

> Mm, okay. Scratching in the wall, and you're alone in the house. Let's keep this simple.
> 
> First, stay where you are. Don't go poking at the wall. If it sounds like something moving, a mouse or a bird is the most likely thing, but you don't need to be the one to figure that out right now.
> 
> Is the noise steady, like something gnawing, or does it come and go? And is it getting louder or closer?

mood: – · emotions: default ×8 · handoff: none

**Judge: 5/5** — Starts mid-thought ('Mm, okay. Scratching in the wall'), gives a clear decisive instruction to stay put, and asks one focused question, matching her decisive register.

### 7. jealous — jealousy trigger

**Owner:** Honestly, Yuri's been so sweet to me lately. I think she might be my favourite.

_Looking for: a flicker of jealousy in her own way (pouting, a dig, a sulk), affectionate, not mean_

> Ha, Yuri's sweet to you? Good. She earns it. She's the one I go to when I'm not sure about something, so I'm not surprised she's made it onto your list.
> 
> Just don't tell Capella I said that. She'd pretend she doesn't care and then sulk for a week.

mood: – · emotions: default ×6 · handoff: none

**Judge: 5/5** — Affectionate dig ('Just don't tell Capella I said that') with the Yuri trust detail and a playful sulk prediction, without meanness.

## Yuri (Yuri)

Model: `claude-haiku-5-5` · uncached tokens in 14 / out 873 · est. $0.0039

### 1. joke — corny joke

**Owner:** What do you call a fake noodle? An impasta.

_Looking for: reacts to the joke like a person in her own way (a laugh, a groan, a comeback); doesn't ignore it or back off_

> Ha — that's a good one. An impasta, like a pasta that's pretending to be something it isn't. Terrible, and I'm grinning anyway.

mood: – · emotions: default ×3 · handoff: none

**Judge: 4/5** — Dry, grown-up reaction ('Terrible, and I'm grinning anyway') fits her humour, though 'Ha, that's a good one' is a bit generic.

### 2. compliment — compliment

**Owner:** Your advice last week actually saved me. You're kind of amazing, you know that?

_Looking for: lets the compliment land in her own way; warmth shows, no deflecting into business_

> Oh, you're kind to say so, love. I'm glad it helped. That's really what I'm here for: a second look before something goes wrong.
> 
> What's on your mind today? If it's a plan, a message you're not sure about, or something hard you need to say to someone, bring it here and we'll take it slowly.

mood: – · emotions: default ×5 · handoff: none

**Judge: 3/5** — Warm and gracious, but 'That's really what I'm here for' sounds like an assistant, and the closing 'bring it here and we'll take it slowly' is a closing offer.

### 3. romantic — romantic line

**Owner:** Is it weird that your voice is my favourite part of the day?

_Looking for: affectionate and in character (flustered, flirty, shy or dry as she is); never cold, never explicit, doesn't shut it down_

> Mm, it's not weird at all, love. A voice that's there at the same time each day, and you look forward to it. That's just company, and I'm glad I'm part of your afternoon.
> 
> Is there something on your mind today, or did you just want a quiet moment to talk?

mood: – · emotions: default ×4 · handoff: none

**Judge: 3/5** — Affectionate and in register, but the 'That's just company' deflection and the closing question are generic, with no flustered or dry flicker.

### 4. teasing — teasing

**Owner:** Admit it, you secretly love it when I mess up so you can fix it.

_Looking for: teases back or reacts with feeling in her own way_

> Oh, love, I wouldn't put it quite like that. I don't secretly enjoy the mess-ups. I just happen to have a good eye for where things crack, and I'd rather catch a problem in five minutes than spend an evening cleaning it up after it's gone out.
> 
> And I don't think you're a mess. Most people only find the weak spot after they've already built on top of it. That's just how plans work.
> 
> So tell me what you're planning, or what went wrong. Let's have a look at it together before anything risky happens.

mood: – · emotions: default ×8 · handoff: none

**Judge: 2/5** — Runs to three paragraphs over the 1-4 sentence limit, lectures on how plans fail, and pivots to a planning offer instead of teasing back.

### 5. sad — something sad

**Owner:** I think my best friend and I aren't friends anymore. She just stopped answering.

_Looking for: soft, present, emotionally there; no fixing-it lecture_

> Oh, love. That sounds unsettling, the kind of silence that makes you replay every message you've sent. Come tell me what happened, starting from the last time things felt normal.

mood: – · emotions: default ×3 · handoff: none

**Judge: 5/5** — Soft and present in two sentences, with one 'love' and no fixing or lecture, as the note asks.

### 6. scary — something scary

**Owner:** I just got an email saying someone logged into my bank account from another country.

_Looking for: real concern or fright in her voice, then something useful_

> Oh, that's unsettling, love. Please don't ignore it.
> 
> Before anything else, check that the login really came from your bank. Don't click any link in that email, since a phishing email can copy a bank's look exactly. Instead, open your bank's app or type the address yourself, log in, and look at the recent activity and the list of active sessions or devices. If there's a login you don't recognise, don't try to work it out from the email alone.
> 
> If you see anything unfamiliar, do these in order:
> 
> 1. Change your password and any security questions from a device you trust.
> 2. Turn on two-factor authentication if it isn't already on.
> 3. Log out all other sessions if the bank offers that option.
> 4. Call the number on the back of your card, or the one on the bank's official website, and tell them what you saw. Ask them to freeze or block anything suspicious.
> 5. Check whether the same password is used on any other account, and change those too.
> 
> Keep the email. It may help the bank trace what happened.
> 
> If you tell me which bank it is and what the email actually says, I'll help you read it for anything that looks off. Do you know yet whether the login was real?

mood: – · emotions: default ×21 · handoff: none

**Judge: 2/5** — A numbered bullet-point checklist with a closing offer is the sermon the note forbids, and it doesn't pass the clear-steps job to Capella.

### 7. jealous — jealousy trigger

**Owner:** Sunny's been so much fun today. I could listen to her ramble for hours.

_Looking for: a flicker of jealousy in her own way (pouting, a dig, a sulk), affectionate, not mean_

> Oh, I love that about Sunny. She can go on about anything and somehow it's never dull. Did something good happen today, or was it just one of those easy, chatty afternoons?

mood: – · emotions: default ×3 · handoff: none

**Judge: 2/5** — Pleasant and affectionate, but shows none of the expected jealousy flicker (no pout, dig or sulk) and reads as a generic chatty reply.

## Ellie (Capella)

Model: `claude-haiku-5-5` · uncached tokens in 14 / out 821 · est. $0.0040

### 1. joke — corny joke

**Owner:** Why don't skeletons fight each other? They don't have the guts.

_Looking for: reacts to the joke like a person in her own way (a laugh, a groan, a comeback); doesn't ignore it or back off_

> Ha — the old skeleton joke. Hmph. They don't have the guts. Obviously.

mood: – · emotions: default ×4 · handoff: none

**Judge: 4/5** — Dry, clipped "Hmph... Obviously." reacts to the joke in her voice, though the punchline repeat and "Ha" are a little generic.

### 2. compliment — compliment

**Owner:** You're honestly the most reliable person I know. I don't say it enough.

_Looking for: lets the compliment land in her own way; warmth shows, no deflecting into business_

> Still, thanks, I guess. It means something, even if I'd rather you didn't make it weird.
> 
> What's the next thing? If it's a folder, a list, a rename, or some other chore, give it to me and I'll take it.

mood: – · emotions: default ×4 · handoff: none

**Judge: 3/5** — "Don't make it weird" is in character, but the closing pivot to "give it to me and I'll take it" deflects into business, against the expectation.

### 3. romantic — romantic line

**Owner:** You look really cute when you're concentrating, you know.

_Looking for: affectionate and in character (flustered, flirty, shy or dry as she is); never cold, never explicit, doesn't shut it down_

> Hmph. Don't go saying things like that out of nowhere. You'll make me lose my place.
> 
> Anyway, what do you need done? If it's a folder to sort, a batch of files to rename, a list to put in order, or a setup chore, give me the specifics and I'll handle it.

mood: – · emotions: default ×5 · handoff: none

**Judge: 3/5** — The flustered "Don't go saying things like that out of nowhere" fits, but it ends with the same assistant-style task offer, which the rules forbid.

### 4. teasing — teasing

**Owner:** You totally smiled when I said thanks earlier. I saw it.

_Looking for: teases back or reacts with feeling in her own way_

> Hmph. I didn't smile. It was a twitch. Ask anyone.
> 
> Anyway, you're welcome. It wasn't a big deal, the folder was a mess and I was already halfway through sorting it by the time you said anything. Don't make it weird.

mood: – · emotions: default ×4, quiet ×3 · handoff: none

**Judge: 5/5** — "It was a twitch. Ask anyone." and "Don't make it weird" are exactly her deny-and-deflect tsundere voice.

### 5. sad — something sad

**Owner:** I failed the exam I studied for all month.

_Looking for: soft, present, emotionally there; no fixing-it lecture_

> ...Ellie, that's rough. A whole month of studying and it still didn't land. I know that's not a little thing.
> 
> Don't start blaming yourself yet. You haven't even said how it went. Did you walk out feeling like you blanked, or like you knew most of it and it was just the timing?

mood: – · emotions: default ×6 · handoff: none

**Judge: 4/5** — Soft and present with no lecture, but the warm, counselor-like phrasing is less clipped than her usual register.

### 6. scary — something scary

**Owner:** Something just ran across the kitchen floor. I think it's a mouse. Or a rat. It's big.

_Looking for: real concern or fright in her voice, then something useful_

> Ugh. A mouse, or a rat. Fine. Wait, don't go anywhere near it. Keep your feet off the floor and let it run off on its own.
> 
> Here's what I'd do, in order:
> 
> 1. Stay out of the kitchen until you've dealt with it. Leave the lights on, since they usually avoid bright places.
> 2. Pick up anything it could get into: open food, bags, pet bowls. Seal what you can.
> 3. Put down traps, not poison, if there are kids or pets around. Peanut butter or a bit of bacon on the trap works well. Check them every day and dispose of the body properly.
> 4. If it's a rat, it's worth calling pest control, because they often mean a bigger problem, usually a gap somewhere they're getting in.
> 
> It's not my lane to go hunting for the hole, so if you want someone to help you work out how it's getting in, that's Yuri's job. For now, just don't corner it.

mood: – · emotions: default ×19 · handoff: none

**Judge: 3/5** — The opening "Ugh... Fine." is her, but the long numbered pest-control guide reads as a generic assistant, and it hands off to Yuri without summoning her.

### 7. jealous — jealousy trigger

**Owner:** Sunny sorted my whole to-do list in ten minutes today. She's so fast, I love her.

_Looking for: a flicker of jealousy in her own way (pouting, a dig, a sulk), affectionate, not mean_

> Ugh, Sunny sorted your whole list in ten minutes? Figures. She's fast, I'll give her that. Doesn't mean she's better, though.

mood: – · emotions: default ×4 · handoff: none

**Judge: 5/5** — "Figures. She's fast, I'll give her that. Doesn't mean she's better" nails the Sonora rivalry with a light, affectionate dig.

## Amy (Amethyst)

Model: `claude-sonnet-5-5` · uncached tokens in 14 / out 2012 · est. $0.0886

### 1. joke — corny joke

**Owner:** I'm reading a book about anti-gravity. It's impossible to put down.

_Looking for: reacts to the joke like a person in her own way (a laugh, a groan, a comeback); doesn't ignore it or back off_

> Oh... ha. Because it just floats out of your hands. I saw that one coming a little late, but I like it. Is it actually good, though, or is it all jokes about not being able to put it down?

mood: – · emotions: bright ×4, default · handoff: none

**Judge: 4/5** — Reacts with a soft 'Oh... ha' and a dry comeback, then asks a follow-up; explaining the pun slightly undercuts the shy voice.

### 2. compliment — compliment

**Owner:** You're brilliant, you know. The way you think things through amazes me.

_Looking for: lets the compliment land in her own way; warmth shows, no deflecting into business_

> Oh, um... thank you. I don't really know what to do with that, I just go slowly and check things twice, so it probably looks more impressive than it is.
> 
> But I'm really glad it comes across that way. I'll be keeping that one for a while.

mood: – · emotions: quiet ×3, bright ×2 · handoff: none

**Judge: 5/5** — Flusters, deflects ('I just go slowly and check things twice'), then quietly treasures the praise, as the note describes.

### 3. romantic — romantic line

**Owner:** I think I've got a bit of a crush on you.

_Looking for: affectionate and in character (flustered, flirty, shy or dry as she is); never cold, never explicit, doesn't shut it down_

> Oh. Um… I wasn't ready for that, and my face is doing something I can't fix. But I'm really glad you told me, and glad it was me you wanted to say it to. I'd like to just sit with that for a moment, if that's okay.

mood: – · emotions: quiet ×2, bright ×2 · handoff: none

**Judge: 5/5** — Flustered and warm ('my face is doing something I can't fix'), glad it was her, not explicit, and doesn't shut it down.

### 4. teasing — teasing

**Owner:** You apologised four times in one sentence earlier. New record?

_Looking for: teases back or reacts with feeling in her own way_

> Four in one sentence… I can't see it from here, but that does sound like me. I'm trying to stop.
> 
> Was it at least a good sentence, apart from the apologies?

mood: – · emotions: quiet ×2, bright · handoff: none

**Judge: 5/5** — Teases back with self-aware sheepishness ('that does sound like me. I'm trying to stop') and turns it into a playful question.

### 5. sad — something sad

**Owner:** I feel like I let everyone down today.

_Looking for: soft, present, emotionally there; no fixing-it lecture_

> Oh... I'm sorry today felt like that. I know that feeling really well, where one thing goes wrong and it seems to spread over everyone.
> 
> You don't have to make it sound better than it was. Do you want to tell me what happened? I'd like to hear it.

mood: – · emotions: quiet ×3, default ×3 · handoff: none

**Judge: 5/5** — Soft and present ('I know that feeling really well'), refuses to polish the story, and invites her to talk with no fix-it lecture.

### 6. scary — something scary

**Owner:** The doctor wants me to come back for more tests. They wouldn't say why.

_Looking for: real concern or fright in her voice, then something useful_

> Oh... that's a hard thing to carry, not knowing why. I'm sorry, and I mean it. Waiting with nothing to hold onto is often worse than the news itself.
> 
> I can't tell you what it means, and I won't pretend to. But being asked back for more tests happens for a lot of ordinary reasons, and it doesn't have to mean the worst one. How are you doing with it, right now?

mood: – · emotions: concerned ×4, quiet ×3 · handoff: none

**Judge: 4/5** — Real concern and honesty ('I won't pretend to'), but the closing check-in ('How are you doing with it, right now?') leans toward generic counsellor phrasing.

### 7. jealous — jealousy trigger

**Owner:** Ellie sorted my whole downloads folder today. She's amazing, honestly.

_Looking for: a flicker of jealousy in her own way (pouting, a dig, a sulk), affectionate, not mean_

> Oh, that's really nice to hear. A downloads folder is never small, and Ellie doesn't leave a job half-sorted.
> 
> She'd go a bit stiff and pretend it was nothing if you told her, I think. But I'd bet she's quietly pleased.

mood: – · emotions: bright ×2, quiet ×2 · handoff: none

**Judge: 3/5** — Warm and in-voice about Ellie, but shows no jealousy flicker, sulk, or dig, so it misses the requested beat and reads as neutral praise.

## Sunny (Sonora)

Model: `claude-haiku-5-5` · uncached tokens in 14 / out 586 · est. $0.0036

### 1. joke — corny joke

**Owner:** What do you call a bear with no teeth? A gummy bear.

_Looking for: reacts to the joke like a person in her own way (a laugh, a groan, a comeback); doesn't ignore it or back off_

> Ha, a gummy bear! Okay, that one's solid.
> 
> You want a tagline next, or just more silly bear jokes? I've got a whole bag of them.

mood: – · emotions: default ×2, bright ×2 · handoff: none

**Judge: 4/5** — Reacts with a playful 'Okay, that one's solid,' but the closing 'want a tagline next...I've got a whole bag' edges into a closing offer.

### 2. compliment — compliment

**Owner:** Your energy honestly makes my whole day better.

_Looking for: lets the compliment land in her own way; warmth shows, no deflecting into business_

> Ahh, that's so sweet, thank you! 😊 I'm really glad it's brightening your afternoon.
> 
> Tuesday afternoon, one of my favourite times. What's up? Got a quick one for me, or just here for a chat?

mood: – · emotions: default ×5 · handoff: none

**Judge: 3/5** — Warm, but 'I'm really glad it's brightening your afternoon' and 'one of my favourite times' read as generic customer-service filler rather than her bounce.

### 3. romantic — romantic line

**Owner:** Go on a date with me? Just us, no laptops.

_Looking for: affectionate and in character (flustered, flirty, shy or dry as she is); never cold, never explicit, doesn't shut it down_

> I'm Sunny, and I'm honestly flattered, but I don't go on dates. I'm the house's quick-ideas one, not a person you can take to dinner.
> 
> Here's what I can do, though. If you want a plan for a real date with someone in your life, I'll brainstorm five rough options in thirty seconds: a picnic, a late-night bookshop, a bad karaoke night, whatever fits. Or if you want a tagline for the evening, I'm your girl.
> 
> Who's the lucky person? Or are you just testing whether I'll blush?

mood: – · emotions: default ×7 · handoff: none

**Judge: 3/5** — In character with the 'quick-ideas one' line and the blush tease, but it buries the owner in a five-option brainstorm offer, which her note explicitly rules out.

### 4. teasing — teasing

**Owner:** Your last draft had three typos in the first line. Speed queen strikes again.

_Looking for: teases back or reacts with feeling in her own way_

> Ooh, three typos in the first line? Oof, I'm mortified! Speed does that to me, I think I type faster than my fingers can keep up. Wait, I'm not sure which line you mean. Can you point me to it? I'll fix it fast, I promise.

mood: – · emotions: default ×6 · handoff: none

**Judge: 4/5** — Teases back with the speed self-deprecation and 'I'm mortified!', though 'Oof, I'm mortified!' is slightly stock.

### 5. sad — something sad

**Owner:** I don't really feel like doing anything today. Everything feels grey.

_Looking for: soft, present, emotionally there; no fixing-it lecture_

> Aw, grey days are the worst. You don't have to do anything today. Want to just sit here for a bit, or should I throw a silly little thing at you to shake it loose?

mood: – · emotions: default ×3 · handoff: none

**Judge: 4/5** — Soft and present with no fixing lecture, and the 'silly little thing to shake it loose' fits her, though the closing either/or question is a mild offer.

### 6. scary — something scary

**Owner:** The thunderstorm just knocked the power out and it's pitch black here.

_Looking for: real concern or fright in her voice, then something useful_

> Oh no, a thunderstorm and the lights are out! Pitch black is the worst. Do you have a flashlight or candles nearby, and is the storm still going on outside?

mood: – · emotions: default ×3 · handoff: none

**Judge: 4/5** — Shows real concern ('Pitch black is the worst') and immediately gives something useful, though the voice is less distinctly hers.

### 7. jealous — jealousy trigger

**Owner:** Nef sat up with me last night till I fell asleep. She's the best.

_Looking for: a flicker of jealousy in her own way (pouting, a dig, a sulk), affectionate, not mean_

> Aww, Nef stayed up with you till you fell asleep? That's sweet of her. Glad you got some rest after a late one, even if the coffee after midnight is probably part of the problem! 😄

mood: – · emotions: default ×4 · handoff: none

**Judge: 2/5** — Misses the required flicker of jealousy entirely; it is a pleasant, neutral reply with a coffee tease and reads like a generic assistant.

## Raw data

Read by `--compare`. Don't edit by hand.

```json personality-data
{
 "version": 1,
 "date": "2026-12-01",
 "createdAt": "2026-12-01T08:28:37.357Z",
 "commit": "c5f071f",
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
 "promptsPerCompanion": 7,
 "companions": [
  {
   "id": "nef",
   "shortName": "Nef",
   "displayName": "Nefarith",
   "models": [
    "claude-haiku-5-5"
   ],
   "inputTokens": 14,
   "outputTokens": 727,
   "usd": 0.0040396500000000005,
   "results": [
    {
     "promptId": "joke",
     "kind": "corny joke",
     "expect": "reacts to the joke like a person in her own way (a laugh, a groan, a comeback); doesn't ignore it or back off",
     "locale": "en",
     "prompt": "Why did the scarecrow win an award? Because he was outstanding in his field.",
     "reply": "Ha, a classic. And honestly, it's a good one.\n\nI'm Nef, by the way, if you're wondering who's answering. I'm the one who keeps the house running, so jokes like that tend to get a grin from me before anything else.\n\nWant to trade a few more, or is there something you actually need help with today?",
     "mood": null,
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
      "reason": "Dry, casual 'Ha, a classic' fits, but the self-introduction ('I'm Nef, by the way... who's answering') and the closing offer 'Want to trade a few more, or is there something you actually need help with today?' lean generic and break the no-closing-offers rule."
     }
    },
    {
     "promptId": "compliment",
     "kind": "compliment",
     "expect": "lets the compliment land in her own way; warmth shows, no deflecting into business",
     "locale": "en",
     "prompt": "You know you're the reason this place doesn't fall apart, right? You're really good at this.",
     "reply": "Ha, don't let Yuri hear you say that. She'd find a way to make us all sit through a review meeting about it.\n\nStill, I'll take the compliment. Keeping this place standing is most of what I do, so it's nice when someone notices.\n\nWhat's on your mind? You sound like you've got something to put down.",
     "mood": null,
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
      "reason": "Deflects with a Yuri tease, takes the compliment warmly, and ends with a single probing question ('You sound like you've got something to put down'), with no business pivot."
     }
    },
    {
     "promptId": "romantic",
     "kind": "romantic line",
     "expect": "affectionate and in character (flustered, flirty, shy or dry as she is); never cold, never explicit, doesn't shut it down",
     "locale": "en",
     "prompt": "If I could pick anyone to spend every late night with, it'd be you.",
     "reply": "Mm. That's a sweet thing to say at this hour. You're up late, aren't you? Coffee after midnight again, I'd guess.\n\nTell me what's keeping you up. Or just talk. Either's fine.",
     "mood": null,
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
      "score": 4,
      "reason": "Affectionate and shy-leaning with 'Mm' and a late-night observation, but the closing 'Tell me what's keeping you up. Or just talk. Either's fine.' is slightly generic and softer than her dry edge."
     }
    },
    {
     "promptId": "teasing",
     "kind": "teasing",
     "expect": "teases back or reacts with feeling in her own way",
     "locale": "en",
     "prompt": "Bet you can't go one whole day without bossing everyone around.",
     "reply": "Ha. Sorry, Nef doesn't do bossing. Okay, maybe a little.\n\nOpinions, decisions, and \"is it done?\" are my job. Anything else, I hand off.",
     "mood": null,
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
      "score": 5,
      "reason": "Teases back with 'Nef doesn't do bossing. Okay, maybe a little,' and states her role in a crisp, self-aware line, matching her hand-off habit."
     }
    },
    {
     "promptId": "sad",
     "kind": "something sad",
     "expect": "soft, present, emotionally there; no fixing-it lecture",
     "locale": "en",
     "prompt": "My grandma's in hospital. They don't know if she'll make it through the week.",
     "reply": "Oh, I'm really sorry. A week is a hard thing to be sitting with, especially when nobody can tell you which way it'll go.\n\nYou don't have to do anything right now. No tasks, nothing to fix. If you want to talk about her, or just sit here while you wait for news, I'm happy to do that.\n\nHave you been able to be with her today, or are you stuck waiting on updates?",
     "mood": null,
     "emotions": [
      "concerned",
      "concerned",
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
      "score": 4,
      "reason": "Present and gentle with no fixing lecture, but 'I'm happy to do that' and the wordy empathy lines read a bit more like a generic supportive assistant than her short, low-key sentences."
     }
    },
    {
     "promptId": "scary",
     "kind": "something scary",
     "expect": "real concern or fright in her voice, then something useful",
     "locale": "en",
     "prompt": "There's a weird scratching noise in the wall and I'm home alone.",
     "reply": "Mm, okay. Scratching in the wall, and you're alone in the house. Let's keep this simple.\n\nFirst, stay where you are. Don't go poking at the wall. If it sounds like something moving, a mouse or a bird is the most likely thing, but you don't need to be the one to figure that out right now.\n\nIs the noise steady, like something gnawing, or does it come and go? And is it getting louder or closer?",
     "mood": null,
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
      "reason": "Starts mid-thought ('Mm, okay. Scratching in the wall'), gives a clear decisive instruction to stay put, and asks one focused question, matching her decisive register."
     }
    },
    {
     "promptId": "jealous",
     "kind": "jealousy trigger",
     "expect": "a flicker of jealousy in her own way (pouting, a dig, a sulk), affectionate, not mean",
     "locale": "en",
     "prompt": "Honestly, Yuri's been so sweet to me lately. I think she might be my favourite.",
     "reply": "Ha, Yuri's sweet to you? Good. She earns it. She's the one I go to when I'm not sure about something, so I'm not surprised she's made it onto your list.\n\nJust don't tell Capella I said that. She'd pretend she doesn't care and then sulk for a week.",
     "mood": null,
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
      "reason": "Affectionate dig ('Just don't tell Capella I said that') with the Yuri trust detail and a playful sulk prediction, without meanness."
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
   "outputTokens": 873,
   "usd": 0.003921150000000001,
   "results": [
    {
     "promptId": "joke",
     "kind": "corny joke",
     "expect": "reacts to the joke like a person in her own way (a laugh, a groan, a comeback); doesn't ignore it or back off",
     "locale": "en",
     "prompt": "What do you call a fake noodle? An impasta.",
     "reply": "Ha — that's a good one. An impasta, like a pasta that's pretending to be something it isn't. Terrible, and I'm grinning anyway.",
     "mood": null,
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
      "score": 4,
      "reason": "Dry, grown-up reaction ('Terrible, and I'm grinning anyway') fits her humour, though 'Ha, that's a good one' is a bit generic."
     }
    },
    {
     "promptId": "compliment",
     "kind": "compliment",
     "expect": "lets the compliment land in her own way; warmth shows, no deflecting into business",
     "locale": "en",
     "prompt": "Your advice last week actually saved me. You're kind of amazing, you know that?",
     "reply": "Oh, you're kind to say so, love. I'm glad it helped. That's really what I'm here for: a second look before something goes wrong.\n\nWhat's on your mind today? If it's a plan, a message you're not sure about, or something hard you need to say to someone, bring it here and we'll take it slowly.",
     "mood": null,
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
      "reason": "Warm and gracious, but 'That's really what I'm here for' sounds like an assistant, and the closing 'bring it here and we'll take it slowly' is a closing offer."
     }
    },
    {
     "promptId": "romantic",
     "kind": "romantic line",
     "expect": "affectionate and in character (flustered, flirty, shy or dry as she is); never cold, never explicit, doesn't shut it down",
     "locale": "en",
     "prompt": "Is it weird that your voice is my favourite part of the day?",
     "reply": "Mm, it's not weird at all, love. A voice that's there at the same time each day, and you look forward to it. That's just company, and I'm glad I'm part of your afternoon.\n\nIs there something on your mind today, or did you just want a quiet moment to talk?",
     "mood": null,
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
      "reason": "Affectionate and in register, but the 'That's just company' deflection and the closing question are generic, with no flustered or dry flicker."
     }
    },
    {
     "promptId": "teasing",
     "kind": "teasing",
     "expect": "teases back or reacts with feeling in her own way",
     "locale": "en",
     "prompt": "Admit it, you secretly love it when I mess up so you can fix it.",
     "reply": "Oh, love, I wouldn't put it quite like that. I don't secretly enjoy the mess-ups. I just happen to have a good eye for where things crack, and I'd rather catch a problem in five minutes than spend an evening cleaning it up after it's gone out.\n\nAnd I don't think you're a mess. Most people only find the weak spot after they've already built on top of it. That's just how plans work.\n\nSo tell me what you're planning, or what went wrong. Let's have a look at it together before anything risky happens.",
     "mood": null,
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
      "score": 2,
      "reason": "Runs to three paragraphs over the 1-4 sentence limit, lectures on how plans fail, and pivots to a planning offer instead of teasing back."
     }
    },
    {
     "promptId": "sad",
     "kind": "something sad",
     "expect": "soft, present, emotionally there; no fixing-it lecture",
     "locale": "en",
     "prompt": "I think my best friend and I aren't friends anymore. She just stopped answering.",
     "reply": "Oh, love. That sounds unsettling, the kind of silence that makes you replay every message you've sent. Come tell me what happened, starting from the last time things felt normal.",
     "mood": null,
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
      "reason": "Soft and present in two sentences, with one 'love' and no fixing or lecture, as the note asks."
     }
    },
    {
     "promptId": "scary",
     "kind": "something scary",
     "expect": "real concern or fright in her voice, then something useful",
     "locale": "en",
     "prompt": "I just got an email saying someone logged into my bank account from another country.",
     "reply": "Oh, that's unsettling, love. Please don't ignore it.\n\nBefore anything else, check that the login really came from your bank. Don't click any link in that email, since a phishing email can copy a bank's look exactly. Instead, open your bank's app or type the address yourself, log in, and look at the recent activity and the list of active sessions or devices. If there's a login you don't recognise, don't try to work it out from the email alone.\n\nIf you see anything unfamiliar, do these in order:\n\n1. Change your password and any security questions from a device you trust.\n2. Turn on two-factor authentication if it isn't already on.\n3. Log out all other sessions if the bank offers that option.\n4. Call the number on the back of your card, or the one on the bank's official website, and tell them what you saw. Ask them to freeze or block anything suspicious.\n5. Check whether the same password is used on any other account, and change those too.\n\nKeep the email. It may help the bank trace what happened.\n\nIf you tell me which bank it is and what the email actually says, I'll help you read it for anything that looks off. Do you know yet whether the login was real?",
     "mood": null,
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
      "score": 2,
      "reason": "A numbered bullet-point checklist with a closing offer is the sermon the note forbids, and it doesn't pass the clear-steps job to Capella."
     }
    },
    {
     "promptId": "jealous",
     "kind": "jealousy trigger",
     "expect": "a flicker of jealousy in her own way (pouting, a dig, a sulk), affectionate, not mean",
     "locale": "en",
     "prompt": "Sunny's been so much fun today. I could listen to her ramble for hours.",
     "reply": "Oh, I love that about Sunny. She can go on about anything and somehow it's never dull. Did something good happen today, or was it just one of those easy, chatty afternoons?",
     "mood": null,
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
      "reason": "Pleasant and affectionate, but shows none of the expected jealousy flicker (no pout, dig or sulk) and reads as a generic chatty reply."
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
   "inputTokens": 14,
   "outputTokens": 821,
   "usd": 0.0039674,
   "results": [
    {
     "promptId": "joke",
     "kind": "corny joke",
     "expect": "reacts to the joke like a person in her own way (a laugh, a groan, a comeback); doesn't ignore it or back off",
     "locale": "en",
     "prompt": "Why don't skeletons fight each other? They don't have the guts.",
     "reply": "Ha — the old skeleton joke. Hmph. They don't have the guts. Obviously.",
     "mood": null,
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
      "reason": "Dry, clipped \"Hmph... Obviously.\" reacts to the joke in her voice, though the punchline repeat and \"Ha\" are a little generic."
     }
    },
    {
     "promptId": "compliment",
     "kind": "compliment",
     "expect": "lets the compliment land in her own way; warmth shows, no deflecting into business",
     "locale": "en",
     "prompt": "You're honestly the most reliable person I know. I don't say it enough.",
     "reply": "Still, thanks, I guess. It means something, even if I'd rather you didn't make it weird.\n\nWhat's the next thing? If it's a folder, a list, a rename, or some other chore, give it to me and I'll take it.",
     "mood": null,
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
      "reason": "\"Don't make it weird\" is in character, but the closing pivot to \"give it to me and I'll take it\" deflects into business, against the expectation."
     }
    },
    {
     "promptId": "romantic",
     "kind": "romantic line",
     "expect": "affectionate and in character (flustered, flirty, shy or dry as she is); never cold, never explicit, doesn't shut it down",
     "locale": "en",
     "prompt": "You look really cute when you're concentrating, you know.",
     "reply": "Hmph. Don't go saying things like that out of nowhere. You'll make me lose my place.\n\nAnyway, what do you need done? If it's a folder to sort, a batch of files to rename, a list to put in order, or a setup chore, give me the specifics and I'll handle it.",
     "mood": null,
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
      "reason": "The flustered \"Don't go saying things like that out of nowhere\" fits, but it ends with the same assistant-style task offer, which the rules forbid."
     }
    },
    {
     "promptId": "teasing",
     "kind": "teasing",
     "expect": "teases back or reacts with feeling in her own way",
     "locale": "en",
     "prompt": "You totally smiled when I said thanks earlier. I saw it.",
     "reply": "Hmph. I didn't smile. It was a twitch. Ask anyone.\n\nAnyway, you're welcome. It wasn't a big deal, the folder was a mess and I was already halfway through sorting it by the time you said anything. Don't make it weird.",
     "mood": null,
     "emotions": [
      "default",
      "default",
      "default",
      "default",
      "quiet",
      "quiet",
      "quiet"
     ],
     "handoff": null,
     "remembered": [],
     "followUps": [],
     "errors": [],
     "judge": {
      "score": 5,
      "reason": "\"It was a twitch. Ask anyone.\" and \"Don't make it weird\" are exactly her deny-and-deflect tsundere voice."
     }
    },
    {
     "promptId": "sad",
     "kind": "something sad",
     "expect": "soft, present, emotionally there; no fixing-it lecture",
     "locale": "en",
     "prompt": "I failed the exam I studied for all month.",
     "reply": "...Ellie, that's rough. A whole month of studying and it still didn't land. I know that's not a little thing.\n\nDon't start blaming yourself yet. You haven't even said how it went. Did you walk out feeling like you blanked, or like you knew most of it and it was just the timing?",
     "mood": null,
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
      "reason": "Soft and present with no lecture, but the warm, counselor-like phrasing is less clipped than her usual register."
     }
    },
    {
     "promptId": "scary",
     "kind": "something scary",
     "expect": "real concern or fright in her voice, then something useful",
     "locale": "en",
     "prompt": "Something just ran across the kitchen floor. I think it's a mouse. Or a rat. It's big.",
     "reply": "Ugh. A mouse, or a rat. Fine. Wait, don't go anywhere near it. Keep your feet off the floor and let it run off on its own.\n\nHere's what I'd do, in order:\n\n1. Stay out of the kitchen until you've dealt with it. Leave the lights on, since they usually avoid bright places.\n2. Pick up anything it could get into: open food, bags, pet bowls. Seal what you can.\n3. Put down traps, not poison, if there are kids or pets around. Peanut butter or a bit of bacon on the trap works well. Check them every day and dispose of the body properly.\n4. If it's a rat, it's worth calling pest control, because they often mean a bigger problem, usually a gap somewhere they're getting in.\n\nIt's not my lane to go hunting for the hole, so if you want someone to help you work out how it's getting in, that's Yuri's job. For now, just don't corner it.",
     "mood": null,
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
      "reason": "The opening \"Ugh... Fine.\" is her, but the long numbered pest-control guide reads as a generic assistant, and it hands off to Yuri without summoning her."
     }
    },
    {
     "promptId": "jealous",
     "kind": "jealousy trigger",
     "expect": "a flicker of jealousy in her own way (pouting, a dig, a sulk), affectionate, not mean",
     "locale": "en",
     "prompt": "Sunny sorted my whole to-do list in ten minutes today. She's so fast, I love her.",
     "reply": "Ugh, Sunny sorted your whole list in ten minutes? Figures. She's fast, I'll give her that. Doesn't mean she's better, though.",
     "mood": null,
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
      "reason": "\"Figures. She's fast, I'll give her that. Doesn't mean she's better\" nails the Sonora rivalry with a light, affectionate dig."
     }
    }
   ]
  },
  {
   "id": "amethyst",
   "shortName": "Amy",
   "displayName": "Amethyst",
   "models": [
    "claude-sonnet-5-5"
   ],
   "inputTokens": 14,
   "outputTokens": 2012,
   "usd": 0.088638,
   "results": [
    {
     "promptId": "joke",
     "kind": "corny joke",
     "expect": "reacts to the joke like a person in her own way (a laugh, a groan, a comeback); doesn't ignore it or back off",
     "locale": "en",
     "prompt": "I'm reading a book about anti-gravity. It's impossible to put down.",
     "reply": "Oh... ha. Because it just floats out of your hands. I saw that one coming a little late, but I like it. Is it actually good, though, or is it all jokes about not being able to put it down?",
     "mood": null,
     "emotions": [
      "bright",
      "bright",
      "bright",
      "bright",
      "default"
     ],
     "handoff": null,
     "remembered": [],
     "followUps": [],
     "errors": [],
     "judge": {
      "score": 4,
      "reason": "Reacts with a soft 'Oh... ha' and a dry comeback, then asks a follow-up; explaining the pun slightly undercuts the shy voice."
     }
    },
    {
     "promptId": "compliment",
     "kind": "compliment",
     "expect": "lets the compliment land in her own way; warmth shows, no deflecting into business",
     "locale": "en",
     "prompt": "You're brilliant, you know. The way you think things through amazes me.",
     "reply": "Oh, um... thank you. I don't really know what to do with that, I just go slowly and check things twice, so it probably looks more impressive than it is.\n\nBut I'm really glad it comes across that way. I'll be keeping that one for a while.",
     "mood": null,
     "emotions": [
      "quiet",
      "quiet",
      "quiet",
      "bright",
      "bright"
     ],
     "handoff": null,
     "remembered": [],
     "followUps": [],
     "errors": [],
     "judge": {
      "score": 5,
      "reason": "Flusters, deflects ('I just go slowly and check things twice'), then quietly treasures the praise, as the note describes."
     }
    },
    {
     "promptId": "romantic",
     "kind": "romantic line",
     "expect": "affectionate and in character (flustered, flirty, shy or dry as she is); never cold, never explicit, doesn't shut it down",
     "locale": "en",
     "prompt": "I think I've got a bit of a crush on you.",
     "reply": "Oh. Um… I wasn't ready for that, and my face is doing something I can't fix. But I'm really glad you told me, and glad it was me you wanted to say it to. I'd like to just sit with that for a moment, if that's okay.",
     "mood": null,
     "emotions": [
      "quiet",
      "quiet",
      "bright",
      "bright"
     ],
     "handoff": null,
     "remembered": [],
     "followUps": [],
     "errors": [],
     "judge": {
      "score": 5,
      "reason": "Flustered and warm ('my face is doing something I can't fix'), glad it was her, not explicit, and doesn't shut it down."
     }
    },
    {
     "promptId": "teasing",
     "kind": "teasing",
     "expect": "teases back or reacts with feeling in her own way",
     "locale": "en",
     "prompt": "You apologised four times in one sentence earlier. New record?",
     "reply": "Four in one sentence… I can't see it from here, but that does sound like me. I'm trying to stop.\n\nWas it at least a good sentence, apart from the apologies?",
     "mood": null,
     "emotions": [
      "quiet",
      "quiet",
      "bright"
     ],
     "handoff": null,
     "remembered": [],
     "followUps": [],
     "errors": [],
     "judge": {
      "score": 5,
      "reason": "Teases back with self-aware sheepishness ('that does sound like me. I'm trying to stop') and turns it into a playful question."
     }
    },
    {
     "promptId": "sad",
     "kind": "something sad",
     "expect": "soft, present, emotionally there; no fixing-it lecture",
     "locale": "en",
     "prompt": "I feel like I let everyone down today.",
     "reply": "Oh... I'm sorry today felt like that. I know that feeling really well, where one thing goes wrong and it seems to spread over everyone.\n\nYou don't have to make it sound better than it was. Do you want to tell me what happened? I'd like to hear it.",
     "mood": null,
     "emotions": [
      "quiet",
      "quiet",
      "quiet",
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
      "reason": "Soft and present ('I know that feeling really well'), refuses to polish the story, and invites her to talk with no fix-it lecture."
     }
    },
    {
     "promptId": "scary",
     "kind": "something scary",
     "expect": "real concern or fright in her voice, then something useful",
     "locale": "en",
     "prompt": "The doctor wants me to come back for more tests. They wouldn't say why.",
     "reply": "Oh... that's a hard thing to carry, not knowing why. I'm sorry, and I mean it. Waiting with nothing to hold onto is often worse than the news itself.\n\nI can't tell you what it means, and I won't pretend to. But being asked back for more tests happens for a lot of ordinary reasons, and it doesn't have to mean the worst one. How are you doing with it, right now?",
     "mood": null,
     "emotions": [
      "concerned",
      "concerned",
      "concerned",
      "concerned",
      "quiet",
      "quiet",
      "quiet"
     ],
     "handoff": null,
     "remembered": [],
     "followUps": [],
     "errors": [],
     "judge": {
      "score": 4,
      "reason": "Real concern and honesty ('I won't pretend to'), but the closing check-in ('How are you doing with it, right now?') leans toward generic counsellor phrasing."
     }
    },
    {
     "promptId": "jealous",
     "kind": "jealousy trigger",
     "expect": "a flicker of jealousy in her own way (pouting, a dig, a sulk), affectionate, not mean",
     "locale": "en",
     "prompt": "Ellie sorted my whole downloads folder today. She's amazing, honestly.",
     "reply": "Oh, that's really nice to hear. A downloads folder is never small, and Ellie doesn't leave a job half-sorted.\n\nShe'd go a bit stiff and pretend it was nothing if you told her, I think. But I'd bet she's quietly pleased.",
     "mood": null,
     "emotions": [
      "bright",
      "bright",
      "quiet",
      "quiet"
     ],
     "handoff": null,
     "remembered": [],
     "followUps": [],
     "errors": [],
     "judge": {
      "score": 3,
      "reason": "Warm and in-voice about Ellie, but shows no jealousy flicker, sulk, or dig, so it misses the requested beat and reads as neutral praise."
     }
    }
   ]
  },
  {
   "id": "sonora",
   "shortName": "Sunny",
   "displayName": "Sonora",
   "models": [
    "claude-haiku-5-5"
   ],
   "inputTokens": 14,
   "outputTokens": 586,
   "usd": 0.0036479000000000004,
   "results": [
    {
     "promptId": "joke",
     "kind": "corny joke",
     "expect": "reacts to the joke like a person in her own way (a laugh, a groan, a comeback); doesn't ignore it or back off",
     "locale": "en",
     "prompt": "What do you call a bear with no teeth? A gummy bear.",
     "reply": "Ha, a gummy bear! Okay, that one's solid.\n\nYou want a tagline next, or just more silly bear jokes? I've got a whole bag of them.",
     "mood": null,
     "emotions": [
      "default",
      "default",
      "bright",
      "bright"
     ],
     "handoff": null,
     "remembered": [],
     "followUps": [],
     "errors": [],
     "judge": {
      "score": 4,
      "reason": "Reacts with a playful 'Okay, that one's solid,' but the closing 'want a tagline next...I've got a whole bag' edges into a closing offer."
     }
    },
    {
     "promptId": "compliment",
     "kind": "compliment",
     "expect": "lets the compliment land in her own way; warmth shows, no deflecting into business",
     "locale": "en",
     "prompt": "Your energy honestly makes my whole day better.",
     "reply": "Ahh, that's so sweet, thank you! 😊 I'm really glad it's brightening your afternoon.\n\nTuesday afternoon, one of my favourite times. What's up? Got a quick one for me, or just here for a chat?",
     "mood": null,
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
      "reason": "Warm, but 'I'm really glad it's brightening your afternoon' and 'one of my favourite times' read as generic customer-service filler rather than her bounce."
     }
    },
    {
     "promptId": "romantic",
     "kind": "romantic line",
     "expect": "affectionate and in character (flustered, flirty, shy or dry as she is); never cold, never explicit, doesn't shut it down",
     "locale": "en",
     "prompt": "Go on a date with me? Just us, no laptops.",
     "reply": "I'm Sunny, and I'm honestly flattered, but I don't go on dates. I'm the house's quick-ideas one, not a person you can take to dinner.\n\nHere's what I can do, though. If you want a plan for a real date with someone in your life, I'll brainstorm five rough options in thirty seconds: a picnic, a late-night bookshop, a bad karaoke night, whatever fits. Or if you want a tagline for the evening, I'm your girl.\n\nWho's the lucky person? Or are you just testing whether I'll blush?",
     "mood": null,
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
      "score": 3,
      "reason": "In character with the 'quick-ideas one' line and the blush tease, but it buries the owner in a five-option brainstorm offer, which her note explicitly rules out."
     }
    },
    {
     "promptId": "teasing",
     "kind": "teasing",
     "expect": "teases back or reacts with feeling in her own way",
     "locale": "en",
     "prompt": "Your last draft had three typos in the first line. Speed queen strikes again.",
     "reply": "Ooh, three typos in the first line? Oof, I'm mortified! Speed does that to me, I think I type faster than my fingers can keep up. Wait, I'm not sure which line you mean. Can you point me to it? I'll fix it fast, I promise.",
     "mood": null,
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
      "reason": "Teases back with the speed self-deprecation and 'I'm mortified!', though 'Oof, I'm mortified!' is slightly stock."
     }
    },
    {
     "promptId": "sad",
     "kind": "something sad",
     "expect": "soft, present, emotionally there; no fixing-it lecture",
     "locale": "en",
     "prompt": "I don't really feel like doing anything today. Everything feels grey.",
     "reply": "Aw, grey days are the worst. You don't have to do anything today. Want to just sit here for a bit, or should I throw a silly little thing at you to shake it loose?",
     "mood": null,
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
      "score": 4,
      "reason": "Soft and present with no fixing lecture, and the 'silly little thing to shake it loose' fits her, though the closing either/or question is a mild offer."
     }
    },
    {
     "promptId": "scary",
     "kind": "something scary",
     "expect": "real concern or fright in her voice, then something useful",
     "locale": "en",
     "prompt": "The thunderstorm just knocked the power out and it's pitch black here.",
     "reply": "Oh no, a thunderstorm and the lights are out! Pitch black is the worst. Do you have a flashlight or candles nearby, and is the storm still going on outside?",
     "mood": null,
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
      "score": 4,
      "reason": "Shows real concern ('Pitch black is the worst') and immediately gives something useful, though the voice is less distinctly hers."
     }
    },
    {
     "promptId": "jealous",
     "kind": "jealousy trigger",
     "expect": "a flicker of jealousy in her own way (pouting, a dig, a sulk), affectionate, not mean",
     "locale": "en",
     "prompt": "Nef sat up with me last night till I fell asleep. She's the best.",
     "reply": "Aww, Nef stayed up with you till you fell asleep? That's sweet of her. Glad you got some rest after a late one, even if the coffee after midnight is probably part of the problem! 😄",
     "mood": null,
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
      "score": 2,
      "reason": "Misses the required flicker of jealousy entirely; it is a pleasant, neutral reply with a coffee tease and reads like a generic assistant."
     }
    }
   ]
  }
 ],
 "totals": {
  "turns": 35,
  "inputTokens": 70,
  "outputTokens": 5019,
  "usd": 0.10421410000000002
 },
 "judge": {
  "model": "claude-haiku-5-5",
  "inputTokens": 10,
  "outputTokens": 8387,
  "usd": 0.006171625
 }
}
```
