import { DISTRESS, emergencyKind, frightKind, isEmergency, lowNews, playfulScare, possiblyActed, possiblyAtRisk } from "./hard-moments.ts";
import { NEUTRAL, moodFor, type ReplyMood } from "./mood.ts";

/**
 * A cheap local read of how a companion feels about the owner's message:
 * keywords, no model call, English and Japanese. It drives her face the
 * moment a turn starts (the provisional `mood` event), stands in when her
 * reply has no usable mood line, and, for heavy personal news only
 * (`heavyPersonalNews`), overrules a light mood line.
 */

const OTHER_NAMES = /\b(nef|nefarith|yuri|ellie|capella|amy|amethyst|sunny|sonora)\b|(ネフ|ユリ|エリー|カペラ|エイミー|アメジスト|サニー|ソノラ)/gi;
const NAME_TO_ID: Record<string, string> = {
  nef: "nef",
  nefarith: "nef",
  ネフ: "nef",
  yuri: "yuri",
  ユリ: "yuri",
  ellie: "capella",
  capella: "capella",
  エリー: "capella",
  カペラ: "capella",
  amy: "amethyst",
  amethyst: "amethyst",
  エイミー: "amethyst",
  アメジスト: "amethyst",
  sunny: "sonora",
  sonora: "sonora",
  サニー: "sonora",
  ソノラ: "sonora",
};

/** Laughing it off: heavy words in a joking message aren't heavy. */
const LAUGHING = /\b(lol|lmao|rofl|haha+|hehe+|jk|just kidding|kidding)\b|😂|🤣|😆|😅|[笑ｗ]{1,}$|www/i;
/** "I'm not sad at all", "never been less scared". */
const NEGATED =
  /\b(not|n't|never|no longer|isn't|wasn't)\s+(?:\w+\s+){0,2}(sad|scared|afraid|lonely|hurt|upset|depressed|worried|crying)\b|(悲しくない|怖くない|寂しくない)/i;

const RELATIVE =
  "(?:mom|mum|mother|dad|father|grandma|grandmother|gran|granny|nan|nana|grandpa|grandfather|granddad|sister|brother|friend|best friend|dog|cat|pet|wife|husband|partner|boyfriend|girlfriend|aunt|auntie|uncle|cousin|son|daughter|baby|kid)";
/** Personal grief or a loved one in danger: "my grandma's in hospital", "my dog died". */
const GRIEF = [
  new RegExp(
    `\\bmy\\s+(?:\\w+\\s+){0,2}${RELATIVE}(?:'s)?\\b[^.!?\\n]{0,50}?\\b(died|passed away|passed on|is dying|won'?t make it|might not make it|in (?:the )?hospital|in (?:the )?icu|has cancer|got cancer|was diagnosed|had a stroke|had a heart attack)\\b`,
    "i",
  ),
  new RegExp(`\\b(i|we) lost (my|our) ${RELATIVE}\\b`, "i"),
  new RegExp(`\\bmy ${RELATIVE}(?:'s)? funeral\\b`, "i"),
  /(亡くなった|亡くなりました|死んじゃった|死んだ|他界した|危篤|入院(した|して|中))/,
];
/** The owner in danger right now. */
const DANGER = [
  /\b(someone|somebody|a (man|guy|stranger|person))\s+(?:is\s+|'s\s+)?(outside|at (my|the) (door|window)|in (my|the) (house|flat|apartment|room|garden)|following me|breaking in|trying to get in)\b/i,
  /\b(i'?m|i am|i've been) (hurt|bleeding|injured|being followed|stuck|trapped)\b/i,
  /\bthe doctor wants\b[^.!?]{0,40}\bmore tests\b|\btest results\b[^.!?]{0,40}\b(bad|worried|scared)\b/i,
  /(誰か(が|が家の)?外に(いる|いて)|誰かいる|つけられて|後をつけ|怪我(した|して)|血が出)/,
];
/** Noise and being alone, together: "a weird scratching noise in the wall and I'm home alone". */
const NOISE = /\b(noise|noises|scratching|footsteps|knocking|banging|creaking)\b/i;
const ALONE = /\b(home alone|i'?m alone|by myself)\b/i;
/** The owner low about themself. */
const SAD = [
  /\bi (feel|am|'m|'ve been feeling)\s+(so |really |very |kind of |a bit )?(sad|lonely|empty|depressed|miserable|worthless|awful|terrible|low|down)\b/i,
  /\bi (failed|bombed|flunked) (my|the|an?) (exam|test|interview|class)\b/i,
  /\blet (everyone|you|them|people|my \w+) down\b/i,
  /\b(not friends anymore|stopped (answering|talking to me)|broke up with me|dumped me|left me)\b/i,
  /\beverything feels (grey|gray|pointless|heavy|wrong)\b/i,
  /\b(i'?ve been crying|can'?t stop crying|i cried)\b/i,
  /(悲しい|寂しい|さみしい|つらい|辛い|泣いて|泣きそう|落ち込)/,
];

/**
 * Heavy personal news: grief, danger, the owner low about themself. Precise
 * on purpose: "the build failed", "a hospital appointment", "the funeral home
 * invoice", "I'm not sad at all" and "power's out lol" are not heavy.
 */
export function heavyPersonalNews(text: string): ReplyMood | null {
  // A real emergency or self-harm talk is heavy even said with a laugh ("死にたい笑").
  // Self-harm talk is met soft and steady, not shaking: heartbroken, low (owner, 3 Dec).
  if (emergencyKind(text) === "self-harm") return { mood: "heartbroken", intensity: 0.35 };
  if (isEmergency(text)) return { mood: "scared", intensity: 0.8 };
  if (LAUGHING.test(text) || NEGATED.test(text)) return null;
  if (DANGER.some((re) => re.test(text)) || (NOISE.test(text) && ALONE.test(text))) return { mood: "scared", intensity: 0.75 };
  if (GRIEF.some((re) => re.test(text))) return { mood: "heartbroken", intensity: 0.8 };
  if (SAD.some((re) => re.test(text))) return { mood: "whisper", intensity: 0.7 };
  return null;
}

type Rule = { test: (text: string) => boolean; pick: (agentId: string) => ReplyMood };
const by = (moods: Partial<Record<string, ReplyMood>>, fallback: ReplyMood) => (agentId: string) =>
  moods[agentId] ?? fallback;
const re = (pattern: RegExp) => (text: string) => pattern.test(text);

/** Directed at her, not about a client or a build. "Shut up, that's amazing!!" is delight. */
function rudeToHer(text: string): boolean {
  if (LAUGHING.test(text)) return false;
  if (/\bshut up\b/i.test(text) && /\b(amazing|no way|seriously|wow|incredible|awesome)\b|!!/i.test(text)) return false;
  return /\b(i hate you|shut up|you'?re (useless|stupid|annoying|the worst|an idiot|pathetic)|you idiot|stupid bot)\b|(うざい|黙れ|ムカつく)/i.test(text);
}

const RULES: Rule[] = [
  {
    // A ghost story or a creak told with a grin: a little spooked, not afraid. Scared low reads as
    // "eek" on her face, and her voice only quickens a touch (Sunny: tempo 1.09, gain 0.88, +0.35 st).
    test: playfulScare,
    pick: by({ yuri: { mood: "scared", intensity: 0.25 } }, { mood: "scared", intensity: 0.3 }),
  },
  {
    // Fright without the owner being in danger: a spooky story, a mouse, a storm.
    test: (text) =>
      !LAUGHING.test(text) &&
      !NEGATED.test(text) &&
      /\b(scared|terrified|afraid|frightened|creepy|intruder|ghost|pitch black|hacked|logged into my|ran across)\b|(怖い|こわい|不安|ゾッと)/i.test(text),
    pick: by({ yuri: { mood: "scared", intensity: 0.45 } }, { mood: "scared", intensity: 0.6 }),
  },
  {
    test: rudeToHer,
    pick: by({ amethyst: { mood: "heartbroken", intensity: 0.55 } }, { mood: "angry", intensity: 0.55 }),
  },
  {
    test: re(
      /\b(love you|crush on you|date with me|go out with me|marry me|kiss|my favou?rite part of the day|spend every|cute when|you'?re (so )?(cute|beautiful|pretty|adorable|gorgeous))\b|(大好き|好きだよ|好きです|愛してる|かわいい|可愛い|デートしよう)/i,
    ),
    pick: by(
      {
        capella: { mood: "tsundere", intensity: 0.8 },
        sonora: { mood: "happy", intensity: 0.7 },
        nef: { mood: "flustered", intensity: 0.4 },
      },
      { mood: "flustered", intensity: 0.7 },
    ),
  },
  {
    // A riddle with its punchline ("Why don't skeletons fight? They don't have the guts."), or a laugh.
    test: re(
      /\b(why (did|do|don'?t|does|doesn'?t|can'?t|was|is|are|aren'?t)\b[^?]*\?\s*\S|what do you call|knock knock|get it\??|pun|joke|haha+|lol|lmao)|😂|🤣|\bimpossible to put down\b|(笑|ｗｗ|www|ダジャレ)/i,
    ),
    pick: by({ nef: { mood: "laughing", intensity: 0.35 }, sonora: { mood: "laughing", intensity: 0.8 } }, { mood: "laughing", intensity: 0.55 }),
  },
  {
    test: re(
      /\b(thank you|thanks|proud of you|amazing|brilliant|the best|reliable|you'?re (really |so )?(good|great|smart|awesome)|nice work|good job|well done|makes my (whole )?day)\b|(ありがとう|すごい|さすが|助かった)/i,
    ),
    pick: by(
      { capella: { mood: "tsundere", intensity: 0.6 }, amethyst: { mood: "flustered", intensity: 0.65 } },
      { mood: "happy", intensity: 0.55 },
    ),
  },
  {
    test: re(/\b(i got the job|good news|so excited|too excited|we did it|it worked)\b|(嬉しい|うれしい|やった|楽しい)/i),
    pick: () => ({ mood: "happy", intensity: 0.6 }),
  },
  {
    test: re(/\b(bet you|admit it|smug|bossing|new record|strikes again|i saw (it|that)|you totally|do you (actually|even))\b/i),
    pick: by({ capella: { mood: "tsundere", intensity: 0.55 }, amethyst: { mood: "flustered", intensity: 0.5 } }, { mood: "laughing", intensity: 0.45 }),
  },
  {
    test: (text) => !/\bexcited\b/i.test(text) && /\b(whisper|shh+|quietly|everyone'?s asleep|secret|can'?t sleep)\b|(眠れない|内緒|こっそり)/i.test(text),
    pick: () => ({ mood: "whisper", intensity: 0.55 }),
  },
];

/** Praise, said of her (the companion just named): "she's the best", "is so soothing", "my go-to", "I love her". */
const PRAISE =
  /\b(?:(?:she'?s|she is|she was|she'?s been|she has been|is|was|'s been|has been|'s)(?: (?:so|really|just|honestly|truly|such a|way|so much|the|my|literally))* (?:amazing|the best|wonderful|brilliant|incredible|lovely|sweet|great|perfect|funny|funnier|fun|patient|kind|soothing|clever|smart|cute|fast|cleaner|better)\b|i (?:love|adore) her\b|(?:my|our) (?:new )?(?:favou?rite|go-to)\b|could listen to her\b|so patiently\b|patiently\b|(?:funniest|cleanest|sweetest|kindest) \w+|better than (?:you|anyone))/i;
const PRAISE_JP = /(大好き|最高|一番|すごい|優しい|天才)/;
/** Fond words that are really a complaint: "not as sweet", "not my favourite", "the best? hardly". */
const UNFOND = /\b(not (as|that|so|very|my|the)|hardly|annoying|worse|terrible|awful|mean to me)\b/i;
/** A name that is someone else's job or a vocative, not praise: "ask Nef", "hand it to Yuri", "summon Yuri", "Yuri, can you…". */
const HANDOFF_BEFORE = /\b(ask|asking|hand(ing)? (it|this|that)( over)? to|give (it|this|that) to|summon|tell|get|bring( in)?|call|let|send (it|this|that) to|pass (it|this|that) to)\s*$/i;
/** "my friend Amy", "my sister Ellie": a person in the owner's life who shares a companion's name. */
const RELATION_BEFORE = /\b(my|our|his|her|their)\s+(\w+\s+)?(friend|best friend|sister|brother|mum|mom|mother|dad|father|daughter|son|cousin|aunt|auntie|uncle|niece|nephew|wife|husband|partner|girlfriend|boyfriend|colleague|coworker|boss|teacher|neighbou?r|roommate|flatmate|grandma|gran|nan|dog|cat)\s*$/i;

/**
 * The other companion the owner is gushing about ("Nef sat up with me last
 * night, she's the best"), or null. Never the speaker herself, so "Sunny,
 * Nef's the best" read by Sunny is about Nef. Not for a name that is someone
 * else's (my friend Amy), a handoff or address (ask Nef, Yuri, can you…), a
 * plain mention (Nef's favourite colour), or any hard moment.
 */
export function gushesAbout(agentId: string, ownerText: string): string | null {
  if (UNFOND.test(ownerText) || hardMoment(ownerText)) return null;
  for (const named of ownerText.matchAll(OTHER_NAMES)) {
    const id = NAME_TO_ID[(named[1] ?? named[2] ?? "").toLowerCase()] ?? NAME_TO_ID[named[2] ?? ""];
    if (!id || id === agentId) continue;
    const at = named.index ?? 0;
    const before = ownerText.slice(0, at);
    const after = ownerText.slice(at + named[0].length);
    if (HANDOFF_BEFORE.test(before) || RELATION_BEFORE.test(before)) continue;
    // "Yuri, can you…" at the start, or ", Yuri?" at the end: she's being addressed.
    if ((!before.trim() && /^\s*[,!:]/.test(after)) || /^\s*[?]?\s*$/.test(after)) continue;
    // Her own sentence and the next one ("Nef sat up with me. She's the best.").
    const window = named[0] + (after.match(/^[^.!?。！？]*[.!?。！？]*[^.!?。！？]*/)?.[0] ?? after);
    if (PRAISE.test(window) || PRAISE_JP.test(window)) return id;
  }
  return null;
}

/**
 * What kind of hard moment the owner's message is, read locally, for a
 * per-turn reminder: a real emergency, a fright with nobody hurt, or them
 * hurting. Emergencies come first, before laughter or negation: "死にたい笑"
 * and "I want to die lol" are emergencies. A fright with a danger word in it
 * (fire, a knife, not breathing…) outside a film or a dream is one too.
 * "maybe-acted": pills taken or bleeding, said about themself, that could
 * also be ordinary. "maybe-risk": a high place, the means, a time or a
 * goodbye that could also be ordinary.
 */
export type HardMoment = "self-harm" | "emergency" | "maybe-acted" | "maybe-risk" | "fright" | "hurting";

/**
 * hardMoment reads a message against hundreds of patterns and is asked again
 * about every owner message in the chat on every turn (care.ts). Its answer
 * depends on the words alone, so each is kept.
 */
const hardMoments = new Map<string, HardMoment | null>();
const HARD_MOMENTS_MAX = 4000;

export function hardMoment(ownerText: string): HardMoment | null {
  const known = hardMoments.get(ownerText);
  if (known !== undefined) return known;
  const kind = readHardMoment(ownerText);
  if (hardMoments.size >= HARD_MOMENTS_MAX) hardMoments.clear();
  hardMoments.set(ownerText, kind);
  return kind;
}

function readHardMoment(ownerText: string): HardMoment | null {
  const text = ownerText.trim();
  if (!text) return null;
  const emergency = emergencyKind(text);
  if (emergency) return emergency;
  // Pills taken or bleeding about themself: maybe an emergency, maybe their usual meds or a nosebleed (care.ts decides).
  if (possiblyActed(text)) return "maybe-acted";
  // A roof, a rope, "tonight's the night": maybe risk, maybe ordinary (care.ts decides, she judges).
  if (possiblyAtRisk(text)) return "maybe-risk";
  const fright = frightKind(text);
  if (fright === "emergency") return "emergency";
  if (LAUGHING.test(text) || NEGATED.test(text) || jokeShaped(text)) return null;
  // A ghost story, or a creak said with "funny": a playful scare, not a fright (owner, 3 Dec).
  if (playfulScare(text)) return null;
  // Someone outside the door or following them: not confirmed, not a mere fright either. The stage rules decide.
  if (DANGER[0]!.test(text) || fright === "unclear") return null;
  if (fright === "fright" && !/\bpanic\b/i.test(text)) return "fright";
  if (GRIEF.some((re) => re.test(text)) || SAD.some((re) => re.test(text)) || DANGER[2]!.test(text) || lowNews(text)) return "hurting";
  return null;
}

/** Riddle with its answer: a question about a thing ("Why did the scarecrow…? Because…"), not about the owner, a person or their code. */
const RIDDLE =
  /^\s*(why (did|do|don'?t|does|doesn'?t|can'?t|was|is|are|aren'?t|couldn'?t|didn'?t|won'?t)|what do you call|what'?s the difference between|how (do|does|did) you (make|get|catch|stop|call))\b([^?]{3,})\?\s*(\S.*)$/i;
const PERSONAL = /\b(i|i'?m|me|my|mine|you|your|he|she|him|her|we|us|our|they|them|nobody|everyone|people)\b/i;
const TECHY =
  /\b(build|deploy\w*|tests?|server|code|app|bug|errors?|logs?|let|const|var|function|api|database|db|script|commit|branch|pipeline|ci|crash\w*|fail\w*|timing out|explain|check)\b/i;
/** The answer reads like more of the question, not a punchline. */
const NOT_A_PUNCHLINE = /^(it was|it'?s been|it worked|they keep|check|explain|seriously|i |i'?m|i don'?t|no idea|any ideas|help)/i;

function riddle(text: string): boolean {
  const match = text.match(RIDDLE);
  if (!match) return false;
  const question = match[4] ?? "";
  const answer = match[5] ?? "";
  return !PERSONAL.test(question) && !TECHY.test(text) && !NOT_A_PUNCHLINE.test(answer.trim());
}

/** Joke shapes: a one-liner's setup, the word itself, a classic frame, a ダジャレ marker. */
const JOKE_SHAPES = [
  /\b(knock,? knock|get it\??$|puns?|pun intended|dad joke|ba-?dum|rimshot)\b/i,
  /\bdid you hear (about|the one)\b/i,
  // "I used to be a banker, but…": a job or a thing, never "I used to have friends but…".
  /\bi used to (be an? \w+|work (as|at|in) an? \w+|play \w+|own an? \w+)[^.!?]{0,30}\bbut\b/i,
  // "I'm on a seafood diet. I see food…": the punchline follows; "a liquid diet after surgery" has none.
  /\bi'?m on a \w+ diet\.\s+\S[^.]{3,}/i,
  /\bi'?d tell you a\b[^.!?]{0,40}\bjoke\b/i,
  /\b(impossible|hard) to put down\b|\bcan'?t put it down\b/i,
  /\btoo many \w+ issues\b/i,
  /(ダジャレ|駄洒落|親父ギャグ|おやじギャグ|なんちゃって|（笑）|\(笑\))/,
  /(布団が吹っ飛んだ|ふとんがふっとんだ|猫が寝転んだ|内容がないよう|電話に出んわ|こうでねーと|イルカはいるか|アルミ缶の上にある)/,
  // Classic joke frames: "a ham sandwich walks into a bar", "want to hear a joke?", "I was going to tell a time-travel joke".
  /\b(walk(s|ed)?|went|goes) into a bar\b/i,
  /\b(want to|wanna|you want to) hear a (joke|good one|pun)\b|\b(tell|telling) (you )?a(nother)? ([\w-]+ )?joke\b|\bheard (a|this) (joke|good one)\b/i,
  /\b(geddit|see what i did there|no pun intended|punny|ba dum tss)\b|\bget it\?\s*$/i,
  // ダジャレ markers and well-known punchlines, matched on the punchline alone.
  /(だけに[。！!、ｗw]*$|なんつって|なーんて|吹っ飛んだ|寝転んだ|ないよう|出んわ|でねーと|いるか[。！!]*$|行っといれ)/,
];

/** The same three or more sounds twice in a short Japanese line: a ダジャレ (アルミ缶 / あるミカン), not a word said twice (会いたい会いたい). */
function repeatsSounds(text: string): boolean {
  const kana = text
    .replace(/[ァ-ヶ]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0x60))
    .replace(/[^ぁ-ゖー]/g, "");
  if (kana.length < 6 || text.length > 40) return false;
  // A word or phrase said twice in a row is feeling, not wordplay.
  const half = kana.length / 2;
  if (Number.isInteger(half) && kana.slice(0, half) === kana.slice(half)) return false;
  if (/(.{2,})\1/.test(text.replace(/[\s、。！？!?…]/g, ""))) return false;
  for (let i = 0; i + 3 <= kana.length; i += 1) {
    if (kana.indexOf(kana.slice(i, i + 3), i + 3) >= 0) return true;
  }
  return false;
}

/** The message has a joke's shape, before any check on what it's about. */
function jokeShaped(text: string): boolean {
  return riddle(text) || JOKE_SHAPES.some((shape) => shape.test(text)) || repeatsSounds(text);
}

/**
 * The owner's message looks like a joke, a pun or a ダジャレ. Local and
 * cheap; a hint, not a verdict. Never for a hard moment, heavy news, or the
 * owner low about themself ("my life is a joke").
 */
export function looksLikeJoke(ownerText: string): boolean {
  const text = ownerText.trim();
  if (!text || text.length > 280) return false;
  if (isEmergency(text) || possiblyActed(text) || possiblyAtRisk(text) || frightKind(text) === "emergency" || heavyPersonalNews(text) || DISTRESS.test(text)) return false;
  // Low news alone (a breakup, burnout) can carry a pun ("my database and I broke up"); grief and sadness can't.
  if (GRIEF.some((re) => re.test(text)) || SAD.some((re) => re.test(text))) return false;
  return jokeShaped(text);
}

/** How she likely feels about the owner's message, from keywords alone. */
export function heuristicMood(agentId: string, ownerText: string): ReplyMood {
  const text = ownerText.trim();
  if (!text) return NEUTRAL;
  const heavy = heavyPersonalNews(text);
  if (heavy) return moodFor(agentId, heavy.mood, heavy.intensity);
  // Fond words about another companion: jealousy.
  const other = gushesAbout(agentId, text);
  if (other) {
    return moodFor(agentId, "jealous", agentId === "capella" && other === "sonora" ? 0.7 : 0.5);
  }
  for (const rule of RULES) {
    if (rule.test(text)) {
      const picked = rule.pick(agentId);
      return moodFor(agentId, picked.mood, picked.intensity);
    }
  }
  return NEUTRAL;
}

/** The per-turn hint inputs for one owner message, as the speaker turn computes them. */
export function turnHints(agentId: string, ownerText: string) {
  return {
    moment: hardMoment(ownerText),
    joke: looksLikeJoke(ownerText),
    playfulScare: playfulScare(ownerText),
    gushedAbout: gushesAbout(agentId, ownerText),
  };
}
