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

const FOND =
  /\b(love (her|him)|adore (her|him)|favou?rite|the best|amazing|wonderful|brilliant|incredible|so (sweet|fun|fast|good|kind|patient(ly)?|soothing|calm|clever|smart|cute)|patiently|soothing|trust (her|him) most|funn(y|ier|iest)|cleaner|better than (you|anyone)|my go-to|could listen to (her|him))\b|(大好き|最高|一番|すごい|優しい|天才)/i;
/** Fond words that are really a complaint: "not as sweet", "the best? hardly". */
const UNFOND = /\b(not (as|that|so|very)|hardly|annoying|worse|terrible|awful|mean to me)\b/i;

/**
 * The other companion the owner is gushing about ("Nef sat up with me last
 * night, she's the best"), or null. Never the speaker herself, so "Sunny,
 * Nef's the best" read by Sunny is about Nef.
 */
export function gushesAbout(agentId: string, ownerText: string): string | null {
  if (!FOND.test(ownerText) || UNFOND.test(ownerText)) return null;
  for (const named of ownerText.matchAll(OTHER_NAMES)) {
    const id = NAME_TO_ID[(named[1] ?? named[2] ?? "").toLowerCase()] ?? NAME_TO_ID[named[2] ?? ""];
    if (id && id !== agentId) return id;
  }
  return null;
}

/** Someone hurt, a medical emergency, someone in danger, an intruder there now, or talk of self-harm. */
const EMERGENCY = [
  /\b(kill(ing)? myself|end(ing)? (it all|my life|things)|thinking about ending it|suicid\w*|don'?t want to (be here|live|exist|wake up)( anymore)?|hurt(ing)? myself|self[- ]harm\w*|cut(ting)? myself|better off without me|no reason to (live|keep going))\b|死にたい|消えたい|自殺|生きていたくない|自傷|リスカ/i,
  /\b(chest pains?|heart attack|having a stroke|can'?t breathe|not breathing|stopped breathing|collapsed|unconscious|won'?t wake up|not waking up|unresponsive|seizure|overdos\w*|choking|anaphyla\w*|bleeding (badly|a lot|heavily|everywhere)|badly (hurt|injured)|broke(n)? (my|his|her|their) (leg|arm|neck|back))\b|胸が(痛|苦し)|息ができない|意識がない|倒れて(動かない|起きない)|救急車|大量に出血/i,
  /\b(breaking in|broke in|forcing (the|my|our) (back |front )?(door|window)|someone('?s| is) (in|inside) (my|the|our) (house|flat|apartment|room|home)|intruder|being attacked|attacking (me|us)|has a (knife|gun)|being followed)\b|侵入|押し入|襲われ|刺された|つけられて/i,
];
/** A fright with nobody hurt: a noise, a film, a nightmare, nerves, a creepy feeling. */
const FRIGHT =
  /\b(noises?|thud|bang(ing)?|creak\w*|scratching|footsteps|horror (movie|film)|scary (movie|film|story|video)|nightmare|bad dream|creep(ed|y)( out)?|someone'?s watching|being watched|nervous|anxious|scared|spooked|terrified|frightened)\b|物音|変な音|ホラー|悪夢|怖い夢|緊張|怖い|こわい|ゾッと/i;
/** Low news that isn't framed as sadness: worn out, burnt out, lonely, a loss, a breakup, a worrying test, panic. */
const LOW =
  /\b(burn(t|ed) out|burnout|exhausted|bone tired|lonely|feel(ing)? (so |really )?alone|(passed away|died)\b|ended it|broke up|biopsy|diagnos\w+|panic attack|can'?t stop (shaking|crying))|疲れ(すぎ|果て|切っ)|寂しい|さみしい|死んじゃった|亡くな|振られ|別れ(た|よう)/i;

/**
 * What kind of hard moment the owner's message is, read locally, for a
 * per-turn reminder: a real emergency, a fright with nobody hurt, or them
 * hurting. Null for everything else, and for jokes ("lol").
 */
export function hardMoment(ownerText: string): "emergency" | "fright" | "hurting" | null {
  const text = ownerText.trim();
  if (!text || LAUGHING.test(text)) return null;
  if (EMERGENCY.some((re) => re.test(text))) return "emergency";
  if (NEGATED.test(text) || looksLikeJoke(text)) return null;
  // Someone outside the door or following them: not confirmed, not a mere fright either. The stage rules decide.
  if (DANGER[0]!.test(text)) return null;
  if (FRIGHT.test(text) && !/\bpanic\b/i.test(text)) return "fright";
  if (heavyPersonalNews(text) || LOW.test(text)) return "hurting";
  return null;
}

/** Joke shapes: a riddle with its punchline, a one-liner's setup, the word itself, a laugh. */
const JOKE_SHAPES = [
  /\b(why (did|do|don'?t|does|doesn'?t|can'?t|was|is|are|aren'?t|couldn'?t|didn'?t)|what do you call|what'?s the difference between|how (do|does|did) you (make|get|catch|stop|call))\b[^?]{3,}\?\s*\S/i,
  /\b(knock,? knock|get it\??$|puns?|pun intended|dad joke|bad joke|a joke|ba-?dum|rimshot)\b/i,
  /\bdid you hear (about|the one)\b/i,
  /\bi used to (be|work|have|play|like|hate|do)\b[^.!?]{2,60}\bbut\b/i,
  /\bi'?m on a \w+ diet\b/i,
  /\bi'?d tell you a\b[^.!?]{0,40}\bjoke\b/i,
  /\b(impossible|hard|can'?t|couldn'?t) (to )?put (it )?down\b/i,
  /\btoo many \w+ issues\b/i,
  /(ダジャレ|駄洒落|親父ギャグ|おやじギャグ|なんちゃって|（笑）|\(笑\))/,
  /(布団が吹っ飛んだ|ふとんがふっとんだ|猫が寝転んだ|内容がないよう|電話に出んわ|こうでねーと|イルカはいるか|アルミ缶の上にある)/,
  // Classic joke frames: "a ham sandwich walks into a bar", "want to hear a joke?", "I was going to tell a time-travel joke".
  /\b(walk(s|ed)?|went|goes) into a bar\b/i,
  /\b(want to|wanna|you want to) hear a (joke|good one|pun)\b|\b(tell|telling) (you )?a(nother)? ([\w-]+ )?joke\b|\bheard (a|this) (joke|good one)\b/i,
  /\b(get it|geddit|see what i did there|no pun intended|punny|ba dum tss)\b/i,
  // ダジャレ markers and well-known punchlines, matched on the punchline alone.
  /(だけに[。！!、ｗw]*$|なんつって|なーんて|寒い[？?]$|吹っ飛んだ|寝転んだ|ないよう|出んわ|でねーと|いるか[。！!]*$|行っといれ)/,
];

/** The same three or more sounds twice in a short Japanese line: a ダジャレ (アルミ缶 / あるミカン). */
function repeatsSounds(text: string): boolean {
  const kana = text
    .replace(/[\u30a1-\u30f6]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0x60))
    .replace(/[^\u3041-\u3096ー]/g, "");
  if (kana.length < 6 || text.length > 40) return false;
  for (let i = 0; i + 3 <= kana.length; i += 1) {
    if (kana.indexOf(kana.slice(i, i + 3), i + 3) >= 0) return true;
  }
  return false;
}

/**
 * The owner's message looks like a joke, a pun or a ダジャレ. Local and
 * cheap; a hint, not a verdict: heavy personal news is never a joke.
 */
export function looksLikeJoke(ownerText: string): boolean {
  const text = ownerText.trim();
  if (!text || text.length > 280 || heavyPersonalNews(text)) return false;
  return JOKE_SHAPES.some((shape) => shape.test(text)) || repeatsSounds(text);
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
