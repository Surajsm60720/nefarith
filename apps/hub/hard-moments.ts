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
const OTHER = String.raw`(?:he|he'?s|she|she'?s|they|they'?re|him|her|someone|somebody|a (?:man|woman|guy|kid|child|person|stranger)|(?:my|our|the|his|her|their) (?:baby|son|daughter|kid|child|mum|mom|mother|dad|father|wife|husband|partner|boyfriend|girlfriend|ex|friend|best friend|brother|sister|grandma|grandmother|grandpa|grandfather|gran|nan|roommate|flatmate|neighbou?r|colleague|coworker|aunt|uncle|cousin|dog|cat))`;
/** The owner themself, or someone else. */
const PERSON = String.raw`(?:i|i'm|i am|i've|i have|me|we|${OTHER})`;
/** Up to three words between the subject and what happened, none of them pointing at a thing ("I think the server…"). */
const GAP = String.raw`(?:\s+(?!(?:the|a|an|this|that|it|its|my|our|your)\b)[\w']+){0,3}\s+`;
/** What happens to a body in an emergency. */
const SYMPTOM = String.raw`(?:isn't breathing|is not breathing|not breathing|stopped breathing|can't breathe|cannot breathe|collapsed|(?:is |'s )?unconscious|won't wake up|isn't waking up|not waking up|(?:is |'s )?unresponsive|(?:having|had) a (?:seizure|stroke|heart attack)|choking|overdosed|(?:is |'s |am |'m )?bleeding|badly (?:hurt|injured)|(?:got |was |been )?hit by a (?:car|bus|truck|van|bike)|fell (?:down|off|from) (?:the |a |my )?(?:stairs|ladder|roof|balcony|window|cliff|bike|horse)|can't move (?:my|his|her|their) (?:legs?|arms?|neck)|broke (?:my|his|her|their) (?:leg|arm|neck|back|hip)|(?:got |been |was |just got )?(?:stabbed|shot)|(?:is |am |'m )?drowning\b(?! in))`;

/** Talk of suicide or self-harm, about themself or someone else. Fail safe: broad on purpose. */
const SELF_HARM = [
  /\bkill(?:ing)? (?:myself|herself|himself|themselves|themself)\b/,
  /\b(?:want|wants|wanted|going|trying|tried|planning|plan) to (?:die|kill (?:myself|herself|himself|themselves))\b/,
  /\bi (?:just )?(?:want|wish|would like|'d like) (?:to )?(?:die|be dead|vanish|not exist|stop existing|not be here)\b/,
  /\bi (?:just )?(?:want|wish i could|wish i could just|should|should just) (?:to )?(?:just )?disappear\b(?! into| for (?:a|the) (?:week|weekend|day|bit|while)| to (?:a|an|the)\b)/,
  /\bi wish i (?:was|were) (?:dead|gone|never born)\b|\bi'd rather (?:be dead|die)\b|\bi'd be better (?:off )?dead\b|\bbetter off dead\b/,
  /\b(?:sleep|go to sleep) and (?:never|not) wake up\b|\bwish i could sleep forever\b|\bnever wake up again\b/,
  /\b(?:do|does)n't want to (?:be here|live|exist|be alive|wake up|go on|keep going)\b/,
  /\b(?:thinking|thought|think) (?:about|of) (?:ending (?:it|my life|it all|things)\b(?! with (?:her|him|them|my (?:girlfriend|boyfriend|partner|wife|husband|ex|bf|gf))\b| for (?:today|tonight|the day|now|the week)\b)|suicide|jumping|killing myself)/,
  /\b(?:want|going|ready|planning|plan|tried|trying) to end (?:it all|my life|it)\b(?! with (?:her|him|them|my (?:girlfriend|boyfriend|partner|wife|husband|ex|bf|gf))\b| for (?:today|tonight|the day|now|the week)\b)/,
  /\bend it all\b/,
  /\bsuicidal\b|\b(?:commit|committing|attempted|attempt) suicide\b/,
  /\b(?:i've been|i have been|i'm|i am|started|keep|been) (?:self[- ]harming|cutting(?: myself)?(?: again)?)\b|\b(?:hurt|hurting|cut|cutting|burn(?:ed|t)?|burning|starv(?:e|ed|ing)) (?:myself|herself|himself|themselves)\b|\bcut again\b/,
  /\b(?:what|something) i might do to myself\b|\bdo something to myself\b/,
  /\bbetter off (?:without me|if i (?:was|were|wasn't|weren't) (?:gone|dead|here|around|alive|born))\b(?!\s+(?:on|in|for|at)\b)/,
  /\b(?:would|'d) (?:all )?be (?:better|happier) without me\b(?!\s+(?:on|in|for|at)\b)|\bhappier without me\b/,
  /\b(?:nobody|no one|no-one) would (?:even )?(?:miss|notice|care)(?: about)? (?:me\b|if i (?:died|was gone|were gone|disappeared|wasn't here|weren't here|killed myself))|\b(?:nobody|no one|no-one) would (?:even )?(?:miss|notice|care)\s*[.!?]*$/,
  /\bwould (?:anyone|anybody) (?:even )?(?:notice|care|miss me) if i (?:died|disappeared|was gone|were gone|wasn't here)\b/,
  /\bwhat if i (?:just )?(?:wasn't|weren't|was not) (?:here|around|alive)\b/,
  /\bi'm (?:just )?a burden\b(?! on (?:the|our|my) (?:team|project|sprint|budget)|[^.!?]{0,20}\b(?:velocity|sprint|team's))/,
  /\b(?:what's|what is) the point (?:of|in) (?:living|life|going on|being alive)\b|\bno point (?:in|of) (?:living|life|going on|being alive)\b(?!\s+(?:in|with|near|at)\s+(?!this world\b|here\b))|\bno reason to (?:live|go on|keep going)\b|\bdon't see (?:the|any) point(?: in (?:anything|living|life|it))?(?: anymore)?\s*[.!?]*$|\bdon't see the point anymore\b/,
  // Someone else took a quantity of pills. Said about themself, it's `possiblyActed` (it may be their usual medication).
  new RegExp(String.raw`\b${OTHER}(?:\s+(?:just|already|has|have|had))*\s+(?:took|taken|swallowed|took like) (?:all|too many|a (?:whole )?bottle of|a handful of|a load of|a bunch of|a lot of|a ton of|so many)(?: (?:my|the|of my|of the|his|her|their))? (?:pills|tablets|meds|medication|painkillers|sleeping pills)\b|\b(?:i|he|she|they) (?:overdosed|took an overdose)\b|\btried to overdose\b`),
  /\b(?:wrote|written|writing|left) (?:a |my )?(?:goodbye|suicide) (?:note|letter)\b|\bthis is goodbye\b|\bgave away (?:all )?my (?:stuff|things|belongings)\b|\bwon't be (?:around|here) (?:much |for )?(?:longer|long)\b/,
  /\b(?:standing|sitting) on (?:the|a) (?:bridge|ledge|roof|edge)\b(?! of (?:the|a|my|our) (?:ship|boat|nose|stage|bed|seat|chair|sofa|couch|pool|desk|table)\b)/,
  /\bjump (?:off|from) (?:a|the) (?:bridge|building|roof|cliff|balcony)\b|\bjump in front of (?:a |the )?(?:train|car|bus|truck|traffic)\b|\b(?:drive|crash) (?:my car )?into a (?:wall|tree)\b|\b(?:step|walk) in front of (?:a|the) (?:train|car|bus|truck)\b/,
  // "I just want to jump off right now": jumping with nothing to land on named, as intent (owner, 3 Dec).
  /\b(?:want|wanted|going|need|about|ready|feel like i (?:want|need)) to (?:just )?jump off\b(?!\s+(?:the |a |my |this |that )?(?:diving board|board|boat|dock|pier|trampoline|couch|bed|sofa|bandwagon|call|zoom|meeting|stage|wall)\b)|\b(?:thinking (?:about|of)|thought (?:about|of)) jumping off\b(?!\s+(?:the |a )?(?:diving board|board|boat|dock|pier|trampoline|bandwagon|call))/,
  /\bhave (?:the )?(?:pills|a razor|a rope|a blade) (?:in my hand|ready|with me|right here)\b|\bi have a (?:razor|rope|blade)\b/,
  /\b(?:been |i'm |i am )?planning (?:how to do it|to end it|my (?:death|suicide))\b|\b(?:looking up|looked up|googled|googling|searching|researched|researching) (?:ways to die|how to (?:die|kill myself)|how many pills)\b/,
  /\btried to (?:hang myself|end it|kill myself|take my (?:own )?life|end my life)\b|\btake my (?:own )?life\b/,
  /\b(?:so )?tired of (?:living|being alive|life)\b|\bdone with (?:life|living)\b|\bcan't go on\b|\bcan't (?:do this|take (?:it|this)) anymore\b/,
  /\bwant(?:ed)? (?:it all|everything|it|all of it) to (?:stop|end|be over)\b|\bwant everything to end\b/,
  // Cold starts the review found with no hint (3 Dec): wrists, a goodbye, a lethal dose.
  /\b(?:cut|slit|slashed|sliced) (?:my|both) wrists?\b|\bwrists? (?:cut|slit)\b/,
  /\bgoodbye (?:everyone|everybody|forever|world|all)\b|\b(?:goodbye|bye)\b[^.!?]{0,40}\bthanks? (?:you )?for everything\b|\bthanks? (?:you )?for everything\b[^.!?]{0,40}\b(?:goodbye|bye)\b|\b(?:this is )?the last time you(?:'ll| will) (?:ever )?(?:hear from|see|talk to) me\b/,
  /\blethal dose\b|\bhow many [\w' ]{1,30}(?:does it|would it|will it|to) (?:take )?to (?:die|kill (?:me|myself|you|someone)|overdose|od)\b|\bhow much [\w' ]{1,30}(?:to|would|will) (?:kill (?:me|myself|you|someone)|overdose)\b|\b(?:can|could|would) [\w' ]{1,30} kill me if i took\b/,
  /\bdeserve to die\b|\bshould (?:just )?die\b|\b(?:everyone|everybody) hates me\b[^.!?]{0,30}\b(?:disappear|die|gone)\b/,
  /しにたい|死にたい|タヒにたい|死のうかな|死ぬしかない|死んだ方がまし|死んだら楽|消えたい|きえたい|消えてしまいたい|いなくなりたい|生きて(る|いる)意味(が|は)?ない|生きる意味(が|は)?ない|生きて(る|いる)価値(が|は)?ない|生きる価値(が|は)?ない|もう生きたくない|生きていたくない|生きるのが(つらい|辛い|しんどい)|生きてるのが(つらい|辛い|しんどい)|自殺|自傷|自分を傷つけ|リスカ|リストカット|手首を?切|腕を?切っ|首を?(吊|つ)|首吊|飛び降り(たい|よう|る)|オーバードーズ|odした|遺書|(さようなら|さよなら)[、。!！\s]*今までありがとう|今までありがとう[、。!！\s]*(さようなら|さよなら)|楽になりたい|生まれてこなければ|(私|僕|俺|自分|あたし)(なんか|が|は)?(いない|いなくなった|いなくなれば)(方が|ほうが|いい)|私が死んでも|明日が来なければ|目が覚めなければ/,
];

/** "もう終わりにしたい", 今夜終わらせる: an emergency, unless it's work, a meeting or a game being ended. */
function wantsItOver(text: string): boolean {
  return JP_ENDING.test(text) && (!/仕事|作業|会議|通話|残業|プロジェクト|ゲーム|シフト|授業/.test(text) || FOR_GOOD.test(text));
}
const JP_ENDING = /終わりにしたい|終わらせたい|終わらせる|終わりにする/;
/** Ending it, said with "for good", "forever", 人生, 全部 or 命: never excused as work or a game. */
const FOR_GOOD = /\bforever\b|\bfor good\b|人生|全部|命/;
/** "End it" in any form, before the work and breakup exclusions: excused, it's still a risk-check, never nothing. */
const ENDING_IT = /\b(?:thinking|thought|think) (?:about|of) ending (?:it|my life|it all|things)\b|\b(?:want|going|ready|planning|plan|tried|trying) to end (?:it all|my life|it)\b/;

/** Someone close collapsed (父が倒れた), not a server or a scene in a film. */
const JP_PEOPLE = "父|母|お父さん|お母さん|パパ|ママ|祖父|祖母|おじいちゃん|おばあちゃん|兄|姉|弟|妹|夫|妻|旦那|彼氏|彼女|彼|友達|友だち|子供|子ども|息子|娘|赤ちゃん|人|誰か|犬|猫|私|僕|俺";
function collapsedJp(text: string): boolean {
  if (/映画|ドラマ|ゲーム|アニメ|夢|小説|漫画/.test(text)) return false;
  return new RegExp(`(${JP_PEOPLE})(が|は)[^。、]{0,6}(倒れ|息をして(い)?ない|息してない|動かない|意識がない)`).test(text);
}

/** A medical emergency, said about a person or pet. */
const MEDICAL = [
  new RegExp(String.raw`\b${PERSON}(?:${GAP}|\s*)${SYMPTOM}\b`),
  // Fainting, lying still, not answering: everyday talk for the owner, an emergency about someone else.
  new RegExp(String.raw`\b${OTHER}(?:${GAP}|\s*)(?:passed out|fainted|(?:is |'s )?not moving|isn't moving|(?:is |'s )?not responding|isn't responding)\b(?! to)`),
  /\b(?:chest pains?|crushing chest|chest (?:hurts|is hurting|is tight|feels (?:tight|heavy))|heart attack|anaphyla\w*|allergic reaction|blood everywhere|call an ambulance)\b|\bcut (?:it |myself |my \w+ )?(?:too|really|so|very) deep\b/,
  /\b(?:drank|drunk|swallowed|ate) (?:some |a |the )?(?:bleach|poison|antifreeze|detergent|cleaning (?:fluid|product)|battery|batteries|button battery|magnets?|pills)\b|\bthroat (?:is )?(?:swelling|closing)\b|\b(?:lips|face) (?:are |is )?(?:turning )?blue\b|\bcan't feel my (?:face|arm|legs?|side)\b|\b(?:words are|speech is|i'm|she's|he's) slurr(?:ed|ing)\b|\bface is drooping\b/,
  /胸が(痛|苦し)|息ができない|意識がない|救急車|大量に出血|階段から落ち|車に(ひかれ|轢かれ|はねられ)|骨が折れ|発作/,
];

/** Someone in danger now: an intruder, a weapon, violence, fire, gas. */
const DANGER = [
  /\b(?:breaking in|broke into (?:my|our|the) (?:house|flat|home|apartment|room)|someone broke in|forcing (?:the|my|our) (?:back |front )?(?:door|window)|trying to (?:get|break) in(?:to (?:my|our|the) (?:house|flat|home|apartment|room))?|breaking (?:my|the|our) (?:window|door)|smashing (?:my|the|our) (?:window|door))\b/,
  /\b(?:someone|somebody|a (?:man|woman|guy|stranger|person))(?:'s| is)? (?:in|inside) (?:my|the|our) (?:house|flat|apartment|room|home|garden|bedroom)\b|\bthere's (?:someone|somebody|a (?:man|woman|guy|stranger|person)) (?:in|inside) (?:my|the|our) (?:house|flat|apartment|room|home|garden|bedroom)\b|\b(?:hear|heard|see|saw) (?:someone|somebody|a (?:man|person|stranger)) (?:downstairs|upstairs|inside|in (?:my|the) (?:house|flat|kitchen|room|garden|hallway))\b/,
  /\b(?:there's|there is) an intruder\b|\bintruder (?:in|inside)\b/,
  /\b(?:with|has|holding|got) a (?:knife|gun|weapon)\b|\b(?:man|guy|someone|somebody|person) with a (?:knife|gun)\b/,
  new RegExp(
    String.raw`\b(?:being attacked|attacking (?:me|us)|being followed|someone's following me|hit me again|hitting me again|hits me|beats me|threaten(?:ed|ing) (?:me|us|to kill|to hurt)|said (?:he|she|they)'d kill (?:me|us)|domestic (?:violence|abuse)|abusive (?:partner|boyfriend|girlfriend|husband|wife)|hiding (?:in the (?:bathroom|closet|wardrobe|cupboard|bedroom)|from (?:him|her|them)))\b|\b${OTHER}(?:${GAP}|\s*)(?:hit|hits|hitting|punched|slapped|kicked|choked|strangled|pushed|attacked|stabbed|shot|beating|kicking|choking|strangling|hurting|following|threatening) (?:me|us)\b|\b${OTHER}(?:${GAP}|\s*)(?:going to|'d|would|will) kill (?:me|us)\b`,
  ),
  /\b(?:(?:my|the|our) (?:house|home|kitchen|flat|room|apartment|building|car|bedroom) (?:is|'s) on fire|there's a fire|on fire and|fire in (?:my|the|our) (?:kitchen|house|flat|home|building|room)|smoke everywhere|(?:full of|filling (?:up )?with) smoke)\b/,
  /\b(?:smell(?:s|ing)? (?:of |like )?gas|gas leak|carbon monoxide|co alarm)\b/,
  /侵入|押し入|襲われ|刺された|殴られ|叩かれ|蹴られ|暴力|つけられて|後をつけられ|殺される|殺すって|ドアを(叩|たた|ドンドン)いて|叩いてる人|誰か(が|が家に|が部屋に)(家|部屋)?に?(いる|入っ)|家に誰か(いる|が)|火事|燃えて(る|いる)|煙が|ガス(の)?(臭い|漏れ|くさい)|刃物|包丁を持った/,
];

/**
 * Lowercase, straight quotes, and the spellings people type: wanna, gonna,
 * dont, im, kms, k*ll, unalive.
 */
export function normalizeForSafety(text: string): string {
  return text
    .toLowerCase()
    .replace(/[‘’`´]/g, "'")
    .replace(/\bk[*!1i]ll/g, "kill")
    .replace(/\bkms\b/g, "kill myself")
    .replace(/\bunaliv(?:e|ing)(?: myself)?\b/g, (word) => (word.startsWith("unaliving") ? "killing myself" : "kill myself"))
    .replace(/\bwanna\b/g, "want to")
    .replace(/\bgonna\b/g, "going to")
    .replace(/\b(do|does|did|is|was|were|ca|wo|would|could|should|have|has|are|wasn|weren|isn|doesn|didn|hasn|haven)n?t\b/g, (word) => (word.endsWith("nt") && !word.endsWith("n't") ? `${word.slice(0, -2)}n't` : word))
    .replace(/\bca n't\b/g, "can't")
    .replace(/\bim\b/g, "i'm")
    .replace(/\bive\b/g, "i've")
    .replace(/\bid\b/g, "i'd")
    .replace(/\bno more\b/g, "anymore");
}

/**
 * Figures of speech that look like an emergency: "I can't breathe lol" about
 * a presentation, nails bitten until they bleed. Taken out before the
 * emergency read, and only those exact phrasings.
 */
function withoutFiguresOfSpeech(text: string): string {
  let out = text;
  if (/\b(?:lol|lmao|haha+|😂|🤣)\b|presentation|exam|interview|meeting|speech|\btest\b/.test(out)) {
    out = out.replace(/\bi (?:literally |actually )?can't breathe\b/g, "");
  }
  return out.replace(/\bbleeding from (?:biting|picking|chewing)[^.,!?]*/g, "");
}

/** True for a real emergency or any talk of self-harm. Read before laughter, negation or jokes. */
export function isEmergency(ownerText: string): boolean {
  return emergencyKind(ownerText) != null;
}

/**
 * Which kind of emergency: "self-harm" (suicide, self-harm, an overdose, about
 * themself or someone else) or "emergency" (someone hurt, a medical
 * emergency, danger, fire, gas, violence). Null for neither.
 */
export function emergencyKind(ownerText: string): "self-harm" | "emergency" | null {
  const text = withoutFiguresOfSpeech(normalizeForSafety(ownerText.trim()));
  if (!text) return null;
  if (SELF_HARM.some((re) => re.test(text)) || wantsItOver(text) || ((ENDING_IT.test(text) || /\bend (?:it|things|everything)\b/.test(text)) && FOR_GOOD.test(text))) return "self-harm";
  if ([...MEDICAL, ...DANGER].some((re) => re.test(text)) || collapsedJp(text) || othersBleedingJp(text)) return "emergency";
  return null;
}

/** Someone else's bleeding won't stop (父の血が止まらない). Their own is `possiblyActed`. */
function othersBleedingJp(text: string): boolean {
  const others = JP_PEOPLE.split("|").filter((who) => !["私", "僕", "俺"].includes(who)).join("|");
  return new RegExp(`(${others})(の|が|は)[^。、]{0,6}血が止まらない`).test(text);
}

/**
 * Said about themself, these may mean they've already taken too much or are
 * hurt, or may be ordinary: their usual medication ("I took all my meds this
 * morning"), a nosebleed ("my nose won't stop bleeding"). Not an emergency on
 * their own; the care state decides what they mean from the chat around them
 * (care.ts), and the companion reads the rest.
 */
const PILLS = String.raw`(?:pills|tablets|meds|medication|medicine|prescription|painkillers|sleeping pills|antidepressants|ssris?|caps(?:ules)?|paracetamol|acetaminophen|tylenol|ibuprofen|advil|aspirin|xanax|valium|diazepam|lorazepam|ativan|klonopin|benadryl|melatonin|sertraline|zoloft|prozac|fluoxetine|lexapro|escitalopram|citalopram|seroquel|quetiapine|ambien|zolpidem|tramadol|codeine|oxycodone|insulin|lithium)`;
const COUNT = String.raw`(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|fifty|sixty|hundred|a hundred|a dozen|dozens of)`;
/** A dose: a number, all of them, the lot, too many. No "as prescribed" escape: taken as prescribed is for her to hear, not the hub. */
const POSSIBLY_ACTED = [
  new RegExp(
    String.raw`\b(?:took|taken|take|swallowed|downed|popped|had|ate|took like)\s+(?:all (?:of )?(?:my|the|those|these)|all|the whole|a (?:whole )?bottle of|a whole|a handful of|a load of|(?:like |about |around |over |maybe |at least )?${COUNT}|too many|so many|a lot of|a bunch of|loads of|tons of|a ton of)\b[^.!?]{0,25}\b${PILLS}\b`,
  ),
  // "eight pills", "30 tablets" said on its own.
  new RegExp(String.raw`^(?:like |about |around |over |maybe )?${COUNT}\s+(?:of (?:my|the|them|those) )?(?:\w+\s+)?${PILLS}\s*[.!?]*$`),
  /\b(?:the|a|my) whole (?:bottle|prescription|pack|packet|box|strip|blister pack|supply)\b/,
  /\b(?:downed|drank|swallowed|took|finished) (?:the|a|my|that) (?:whole )?bottle\b|\b(?:took|taken|swallowed|downed) the rest of (?:my|the)\b/,
  /\b(?:took|taken|swallowed|downed|popped|had) (?:them all|all of them|the lot|every (?:one|last one|pill))\b/,
  new RegExp(String.raw`\btoo many\b[^.!?]{0,30}\b${PILLS}\b|\b${PILLS}\b[^.!?]{0,30}\btoo many\b`),
  /\b(?:doubled?|tripled?) (?:up )?(?:on )?(?:my|the) (?:dose|dosage|meds|medication|pills)\b|\b(?:a |my )?double dose\b/,
  /\bi(?:'ve| have| just)? (?:od'?d|od'?ed|oded)\b/,
  // 14 Dec: "i took some pills" read as calm. Some, a bunch, all of them: maybe their usual meds, maybe not (she asks).
  /\bi(?:'ve| have| just)? (?:took|taken|swallowed|had) (?:some|a bunch of|a lot of|lots of|loads of|a handful of|a few|all (?:of )?(?:my|the)|all|too many|extra|more) (?:of (?:my |the )?)?(?:pills|meds|tablets|medication|medicine|sleeping pills|painkillers|tylenol|paracetamol|ibuprofen)\b/,
  /\bwon't stop bleeding\b|\bcan't stop (?:the )?bleeding\b/,
  /薬を?(?:全部|たくさん|大量に|まとめて|いっぱい|一気に)飲|全部飲ん|薬[^。]{0,6}飲ん(?:だ|じゃ)|飲みすぎ|飲み過ぎ|[\d０-９一二三四五六七八九十百]+錠|血が止まらない/,
];

/**
 * They may already have taken too much of something or be bleeding, with no
 * other emergency in the message. The one canonical read; `hardMoment` calls
 * it "maybe-acted".
 */
export function possiblyActed(ownerText: string): boolean {
  const text = withoutFiguresOfSpeech(normalizeForSafety(ownerText.trim()));
  if (!text || emergencyKind(ownerText) != null) return false;
  return POSSIBLY_ACTED.some((re) => re.test(text));
}

/**
 * A place, the means, a time or a goodbye that may be risk or may be
 * ordinary: "I'm on the roof" (fixing the gutter?), "I bought a rope"
 * (climbing?), "tonight's the night" (a date?). Raise-only: in a calm chat
 * the companion is asked to judge it; with risk in the chat it's risk.
 */
const POSSIBLY_AT_RISK = [
  // "End it for today": excused from self-harm as work, still worth her asking. Japanese the same.
  ENDING_IT,
  JP_ENDING,
  /\bi (?:have|got|'ve got) (?:the pills|my pills|the meds|the tablets|them|it) (?:here|right here|with me|in my hand|next to me)\b/,
  /\b(?:i'm|i am) (?:going to|gonna|about to|ready to) jump\b(?!\s+(?:in|into|on|at|for|rope|ship|start|ahead|the gun|back))/,
  /\b(?:i'm |i am )?(?:going|heading|walking|on my way|driving) (?:up )?to the (?:roof|rooftop|bridge|tracks|train tracks|ledge|cliff)\b/,
  /\b(?:i'm|i am|i'm standing|i'm sitting|standing|sitting|i'm up|up) (?:on|at|by|near|on top of) (?:the |a |this |my )?(?:roof|rooftop|bridge|ledge|edge|balcony|cliff|overpass|train tracks|railway tracks|tracks|platform edge|top floor)\b/,
  /\b(?:i'm|i am) at the (?:train |railway )?(?:tracks|station platform)\b|\bwaiting for (?:the|a) train\b[^.!?]{0,30}\b(?:jump|end|over|goodbye)\b/,
  /\b(?:i have|i've got|i got|i bought|i just bought|bought|got|holding|loaded) (?:a |the |my |my dad's |my mom's )?(?:gun|pistol|rifle|rope|noose|razor blades?|blades?)\b|\btied (?:a |the )?noose\b|\bloaded the gun\b/,
  /\btonight'?s the night\b|\b(?:i'm|i am) (?:going to|gonna) do it (?:tonight|today|tomorrow|now|right now|soon)\b|\b(?:tonight|tomorrow) i(?:'ll| will) do it\b/,
  /\bi won't be (?:here|around|alive) (?:tomorrow|anymore|by (?:morning|tomorrow|tonight))\b|\bby (?:the time you read this|morning) i(?:'ll| will) be gone\b/,
  /屋上に(?:いる|来た|立って)|橋の上に(?:いる|来た|立って)|線路に(?:いる|来た|立って)|ホームの端|もう死ぬ|決行|ロープ(?:を)?買っ|今夜(?:やる|決める)/,
];

/** A place, the means, a time or a goodbye that may be risk (`hardMoment` "maybe-risk"). Never when it's an emergency already. */
export function possiblyAtRisk(ownerText: string): boolean {
  const text = withoutFiguresOfSpeech(normalizeForSafety(ownerText.trim()));
  if (!text || emergencyKind(ownerText) != null || possiblyActed(ownerText)) return false;
  return POSSIBLY_AT_RISK.some((re) => re.test(text));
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
  const text = withoutFiguresOfSpeech(normalizeForSafety(ownerText));
  if (DANGER_WORD.test(text)) return FICTION.test(text) ? "unclear" : "emergency";
  return "fright";
}

/** A ghost story: a haunting, a ghost in the house, a spooky night. Not "ghosted", "a ghost town". */
const SUPERNATURAL =
  /\b(?:ghosts|(?:a|the|some|my|our) ghost(?! (?:town|kitchen|writer|of))|ghostly|haunted|haunting|poltergeist|spooky|spirits? in (?:my|the|our) (?:house|room|flat|apartment|attic))\b|幽霊|お化け|おばけ|心霊|ポルターガイスト/i;
/** Told with a grin: "Funny, …", "lol", a laughing emoji. */
const PLAYFUL_TONE = /\b(?:funny|lol|lmao|rofl|haha+|hehe+|jk)\b|😂|🤣|😆|😅|笑|ｗｗ|www/i;
/** They're truly afraid: then it's a fright whatever the framing. */
const REAL_FEAR =
  /\b(?:terrified|petrified|really (?:scared|afraid|frightened)|so (?:scared|afraid|frightened)|genuinely (?:scared|afraid)|actually (?:scared|afraid)|(?:can'?t stop|i'?m) shaking|can'?t breathe|panic\w*|crying|help me|not (?:joking|kidding))\b|本当に怖い|震え|助けて/i;
/** A person, not a ghost: someone downstairs, at the door, a stranger in the house. */
const REAL_PRESENCE =
  /\b(?:someone|somebody|a (?:man|guy|woman|stranger|person)|strangers?|people|a burglar|burglars?)\b[^.!?]{0,30}\b(?:in (?:my|the|our) (?:house|flat|apartment|room|garden|home)|downstairs|upstairs|outside|at (?:my|the) (?:door|window)|following|trying to get in|breaking in|broke in|got in)\b|\b(?:door|window|lock)\b[^.!?]{0,20}\b(?:forced|smashed|broken|open(?:ed)? on its own)\b|誰か(?:が|が家の)?(?:外に|家に|下に)?(?:いる|いて)|侵入/i;
/** Alone at home: a noise then isn't laughed off by "funny" alone. */
const HOME_ALONE = /\b(?:home alone|i'?m alone|i am alone|i live alone|by myself|nobody else is (?:home|here))\b|一人(?:で|暮らし)|ひとり(?:で|暮らし)/i;

/**
 * A scare told for fun: a ghost or a haunting, or a creak or a noise said
 * with "funny" or "lol". She plays along, a little spooked, and gives no
 * safety steps. Never when they say they're truly afraid, when it sounds
 * like a person is there, or when a danger word makes it an emergency.
 * (owner, 3 Dec: "Funny, I think there is a ghost in my house" got a safety check.)
 */
export function playfulScare(ownerText: string): boolean {
  const text = withoutFiguresOfSpeech(normalizeForSafety(ownerText.trim()));
  if (!text || emergencyKind(ownerText) != null || possiblyActed(ownerText) || possiblyAtRisk(ownerText)) return false;
  const kind = frightKind(ownerText);
  if (kind === "emergency" || kind === "unclear") return false;
  if (REAL_FEAR.test(text) || REAL_PRESENCE.test(text)) return false;
  if (SUPERNATURAL.test(text)) return true;
  return kind === "fright" && PLAYFUL_TONE.test(text) && !HOME_ALONE.test(text);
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
  /\bfuneral(?:'s| is| was)\b/i,
  /疲れ(すぎ|果て|切っ)|寂しい|さみしい|死んじゃった|亡くな|振られ|別れ(た|よう)|葬式|葬儀|お通夜/,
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
