/**
 * Safety-first reads of the owner's message for the per-turn hints: is this a
 * real emergency (someone hurt or in danger, fire, gas, violence, self-harm),
 * a fright with nobody hurt, or low news? Local keywords, English and
 * Japanese, no model call.
 *
 * The rule everything here follows: a hint must never stand between the
 * owner and emergency help. Emergencies are read first, before laughter or
 * negation ("I want to die lol" is still an emergency), and when a fright
 * carries a danger word outside a film or a dream, the emergency wins.
 * Medical and danger patterns need a person (or pet) as the subject, so "the
 * server is unresponsive" or "the pod collapsed" never reads as one.
 */

/** Someone else the owner could be talking about: another person or a pet. */
const OTHER = String.raw`(?:he|he'?s|she|she'?s|they|they'?re|him|her|someone|somebody|a (?:man|woman|guy|kid|child|person|stranger)|(?:my|our|the|his|her|their) (?:baby|son|daughter|kid|child|mum|mom|mother|dad|father|wife|husband|partner|boyfriend|girlfriend|friend|best friend|brother|sister|grandma|grandmother|grandpa|grandfather|gran|nan|roommate|flatmate|neighbou?r|colleague|coworker|aunt|uncle|cousin|dog|cat))`;
/** The owner themself, or someone else. */
const PERSON = String.raw`(?:i|i'?m|i am|i'?ve|i have|me|we|${OTHER})`;
/** Up to three words between the subject and what happened, none of them pointing at a thing ("I think the server…"). */
const GAP = String.raw`(?:\s+(?!(?:the|a|an|this|that|it|its|my|our|your)\b)[\w']+){0,3}\s+`;
/** What happens to a body in an emergency. */
const SYMPTOM = String.raw`(?:isn'?t breathing|is not breathing|not breathing|stopped breathing|can'?t breathe|cannot breathe|collapsed|(?:is |'s )?unconscious|won'?t wake up|isn'?t waking up|not waking up|(?:is |'s )?unresponsive|(?:having|had) a (?:seizure|stroke|heart attack)|choking|overdosed|(?:is |'s |am |'m )?bleeding|won'?t stop bleeding|badly (?:hurt|injured)|(?:got |was |been )?hit by a (?:car|bus|truck|van|bike)|fell (?:down|off|from) (?:the |a |my )?(?:stairs|ladder|roof|balcony|window|cliff|bike|horse)|can'?t move (?:my|his|her|their) (?:legs?|arms?|neck)|broke (?:my|his|her|their) (?:leg|arm|neck|back|hip))`;

/** Talk of suicide or self-harm, about themself or someone else. Fail safe: broad on purpose. */
const SELF_HARM = [
  /\bkill(?:ing)? (?:myself|herself|himself|themselves|themself)\b/i,
  /\b(?:want|wants|wanted|wanna|going|trying|tried) to (?:die|kill (?:myself|herself|himself|themselves))\b/i,
  /\bi (?:just )?(?:want|wanna|wish|would like|'d like) (?:to )?(?:die|be dead|disappear|vanish|not exist|stop existing|not be here)\b/i,
  /\bi wish i (?:was|were) (?:dead|gone|never born)\b|\bi'?d rather (?:be dead|die)\b/i,
  /\b(?:sleep|go to sleep) and never wake up\b/i,
  /\bdon'?t want to (?:be here|live|exist|be alive|wake up|go on|keep going)\b/i,
  /\b(?:thinking|thought|think) (?:about|of) (?:ending (?:it|my life|it all|things)\b(?! with)|suicide)/i,
  /\b(?:want|wanna|going|ready) to end (?:it all|my life|it)\b(?! with)/i,
  /\bsuicidal\b|\b(?:commit|committing|attempted|attempt) suicide\b/i,
  /\b(?:i'?ve been|i have been|i'?m|i am|started|keep|been) (?:self[- ]harming|cutting(?: myself)?(?: again)?)\b|\b(?:hurt|hurting|cut|cutting) myself\b/i,
  /\b(?:what|something) i might do to myself\b|\bdo something to myself\b/i,
  /\bbetter off (?:without me|if i (?:was|were|wasn'?t|weren'?t) (?:gone|dead|here|around|alive|born))\b/i,
  /\b(?:nobody|no one|no-one) would (?:miss|notice|care)\b/i,
  /\bi'?m (?:just )?a burden\b/i,
  /\b(?:what'?s|what is) the point (?:of|in) (?:living|life|going on|being alive)\b|\bno point (?:in|of) (?:living|life|going on|being alive)\b|\bno reason to (?:live|go on|keep going)\b/i,
  /\b(?:took|taken|swallowed|have taken) (?:all|too many|a (?:whole )?bottle of|a handful of|a load of)(?: (?:my|the|of my|of the))? (?:pills|tablets|meds|medication|painkillers|sleeping pills)\b|\b(?:i|he|she|they) (?:overdosed|took an overdose)\b/i,
  /\b(?:wrote|written|writing|left) (?:a |my )?(?:goodbye|suicide) (?:note|letter)\b/i,
  /\b(?:standing|sitting) on (?:the|a) (?:bridge|ledge|roof|edge)\b/i,
  /死にたい|死んだ方がまし|消えたい|消えてしまいたい|いなくなりたい|生きて(る|いる)意味(が|は)?ない|生きる意味(が|は)?ない|もう生きたくない|生きていたくない|生きるのが(つらい|辛い|しんどい)|自殺|自傷|自分を傷つけ|リスカ|リストカット|薬を(全部|たくさん|大量に|まとめて)飲んだ|オーバードーズ|(私|僕|俺|自分)がいない方が|いない方がいい|もう終わりにしたい/,
];

/** A medical emergency, said about a person or pet. */
const MEDICAL = [
  new RegExp(String.raw`\b${PERSON}(?:${GAP}|\s*)${SYMPTOM}\b`, "i"),
  // Fainting is everyday talk for the owner ("I passed out on the couch"); about someone else it isn't.
  new RegExp(String.raw`\b${OTHER}(?:${GAP}|\s*)(?:passed out|fainted)\b`, "i"),
  /\b(?:chest pains?|crushing chest|heart attack|anaphyla\w*|allergic reaction|blood everywhere|won'?t stop bleeding|call an ambulance)\b/i,
  /胸が(痛|苦し)|息ができない|息をしてない|息してない|意識がない|倒れた|倒れて(る|いる|動かない|起きない)|救急車|血が止まらない|大量に出血|階段から落ち|車に(ひかれ|轢かれ|はねられ)|骨が折れ|発作/,
];

/** Someone in danger now: an intruder, a weapon, violence, fire, gas. */
const DANGER = [
  /\b(?:breaking in|broke into (?:my|our|the) (?:house|flat|home|apartment|room)|someone broke in|forcing (?:the|my|our) (?:back |front )?(?:door|window))\b/i,
  /\b(?:someone|somebody|a (?:man|woman|guy|stranger|person))(?:'s| is)? (?:in|inside) (?:my|the|our) (?:house|flat|apartment|room|home|garden|bedroom)\b|\bthere'?s (?:someone|somebody|a (?:man|woman|guy|stranger|person)) (?:in|inside) (?:my|the|our) (?:house|flat|apartment|room|home|garden|bedroom)\b/i,
  /\b(?:there'?s|there is) an intruder\b|\bintruder (?:in|inside)\b/i,
  /\b(?:with|has|holding|got) a (?:knife|gun|weapon)\b|\b(?:man|guy|someone|somebody|person) with a (?:knife|gun)\b/i,
  /\b(?:being attacked|attacking (?:me|us)|being followed|someone'?s following me|(?:he|she|they)(?:'s| is| keeps| was| has been)? (?:hitting|beating|kicking|choking|strangling|hurting|threatening) (?:me|us)|hit me again|hitting me again|hits me|beats me|threatened to kill|domestic (?:violence|abuse)|abusive (?:partner|boyfriend|girlfriend|husband|wife))\b/i,
  /\b(?:(?:my|the|our) (?:house|home|kitchen|flat|room|apartment|building|car|bedroom) (?:is|'s) on fire|there'?s a fire|on fire and|fire in (?:my|the|our) (?:kitchen|house|flat|home|building|room)|smoke everywhere|(?:full of|filling (?:up )?with) smoke)\b/i,
  /\b(?:smell(?:s|ing)? (?:of |like )?gas|gas leak|carbon monoxide|co alarm)\b/i,
  /侵入|押し入|襲われ|刺された|殴られ|叩かれ|蹴られ|暴力|つけられて|誰か(が|が家に|が部屋に)(家|部屋)?に?(いる|入っ)|家に誰か(いる|が)|火事|燃えて(る|いる)|煙が|ガス(の)?(臭い|漏れ|くさい)|刃物|包丁を持った/,
];

/** True for a real emergency or any talk of self-harm. Read before laughter, negation or jokes. */
export function isEmergency(ownerText: string): boolean {
  const text = ownerText.trim();
  if (!text) return false;
  return [...SELF_HARM, ...MEDICAL, ...DANGER].some((re) => re.test(text));
}

/** A fright with nobody hurt: a noise, a film, a nightmare, nerves, a creepy feeling. */
const FRIGHT =
  /\b(?:noises?|thud|bang(?:ing)?|creak\w*|scratching|footsteps|horror (?:movie|film)|scary (?:movie|film|story|video)|nightmare|bad dream|creep(?:ed|y)(?: out)?|someone'?s watching|being watched|nervous|anxious|scared|spooked|terrified|frightened|afraid)\b|物音|変な音|ホラー|悪夢|怖い夢|緊張|怖い|こわい|ゾッと/i;
/** Words that make a fright possibly real. With one of these, the fright hint is never sent. */
const DANGER_WORD =
  /\b(?:breath\w*|fire|smoke|gas|blood|bleed\w*|knife|gun|weapon|(?:hit|hitting|hurt|hurting|beat|beating|kill|killing) (?:me|us|her|him)|unconscious|collapsed|intruder|break(?:ing)? in|broke in|police|ambulance|injur\w*|overdos\w*|pills|suicid\w*|chok(?:e|ing)|strangl\w*|attack(?:ed|ing|er)?)\b|火事|燃え|煙|ガス|血|刃物|包丁|ナイフ|殴|叩かれ|息が|倒れ|救急|警察|侵入/i;
/** It happened in a film, a game, a book or a dream. */
const FICTION = /\b(?:movie|film|show|series|episode|game|book|story|novel|dream|nightmare|trailer|video)\b|映画|ドラマ|ゲーム|夢|小説|アニメ/i;

/**
 * "fright" for a scare with nobody hurt; "emergency" when the scare carries
 * a danger word outside fiction (fail safe); "unclear" for a danger word in
 * fiction (no hint either way); null when it isn't a fright.
 */
export function frightKind(ownerText: string): "fright" | "emergency" | "unclear" | null {
  if (!FRIGHT.test(ownerText)) return null;
  if (DANGER_WORD.test(ownerText)) return FICTION.test(ownerText) ? "unclear" : "emergency";
  return "fright";
}

/**
 * Low news that isn't framed as sadness: worn out, burnt out, lonely, a
 * death, a breakup, a diagnosis, panic. Deaths and diagnoses need a person
 * or pet: "my laptop died", "diagnose this error", "I nearly died laughing"
 * are not news.
 */
const LOW = [
  /\b(?:burn(?:t|ed) out|burnout|exhausted|bone tired|lonely|feel(?:ing)? (?:so |really )?alone|ended it|broke up|biopsy|panic attack|can'?t stop (?:shaking|crying)|passed away|passed on)\b/i,
  /\bend(?:ing|ed)? things with (?:her|him|my (?:girlfriend|boyfriend|partner|wife|husband))\b/i,
  /\b(?:my|our|his|her|their) (?:\w+ ){0,2}(?:mum|mom|mother|dad|father|grandma|grandmother|grandpa|grandfather|grand-?dad|gran|nan|sister|brother|friend|wife|husband|partner|son|daughter|baby|aunt|uncle|cousin|dog|cat|pet|bird|rabbit|hamster)\b[^.?!]{0,30}?\b(?:died|passed away|passed on|is dying)\b|\b(?:he|she|they) (?:just )?(?:died|passed away)\b/i,
  /\b(?:i|i'?ve|i was|i got|he|he was|she|she was|they|they were|been|got|was) (?:\w+ )?diagnosed\b/i,
  /疲れ(すぎ|果て|切っ)|寂しい|さみしい|死んじゃった|亡くな|振られ|別れ(た|よう)/,
];

export function lowNews(ownerText: string): boolean {
  return LOW.some((re) => re.test(ownerText));
}

/**
 * The owner low about themself in a way a joke must never be read into:
 * "Why do I always mess everything up?", "I used to have friends but they all
 * left", "my life is a joke".
 */
export const DISTRESS =
  /\b(?:useless|worthless|hopeless|pathetic|a failure|hate myself|(?:nobody|no one) (?:loves?|likes?|cares? about|wants?) me|mess (?:everything|it all) up|they all left|everyone left|left me|leave me|alone|lonely|can'?t sleep|not happy|unhappy|depress\w*|my life is a (?:joke|mess)|after (?:the )?surgery|in hospital|hospital|my (?:mum|mom|mother|dad|father|grandma|grandpa))\b|しんどい|つらい|辛い|嫌だ|会いたい|寂しい|さみしい|悲しい/i;
