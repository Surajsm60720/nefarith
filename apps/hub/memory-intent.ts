import type { MemoryDirective } from "./agents.ts";
import type { MemoryKind } from "./memory-store.ts";

/**
 * The hub, not the model, decides whether a companion's memory line is saved
 * now or waits for the owner's OK. These rules are deterministic so a voice
 * session behaves the same every time.
 */

/** "can you remember …?", "I want you to remember …": a request even as a question. */
const POLITE_ASK = /\b(?:can|could|would|will) you (?:please |pls )?remember\b|\b(?:want|need) you to remember\b/;
/** Who's doing the remembering right before the word: "I remember", "do you remember". */
const REMEMBERING_SUBJECT = /\b(?:i|we|you|they|he|she|do|did|does|you'd|i'd|i'll|we'll)\s+(?:still\s+|even\s+|really\s+|also\s+)?$/;
const NEGATED = /\b(?:don't|dont|do not|didn't|never|not|can't|cannot|won't|wouldn't|no need to)\s+(?:\w+\s+)?$/;
/** "remember to …" is a reminder request, "remember when …" is reminiscing, "remember me?" is a question. */
const NOT_A_FACT_AFTER = /^\s+(?:to|when|how|where|what|who|why|if|whether|me)\b/;
const HOPE_KEPT =
  /\b(?:i hope|i want|i need|make sure|i'd like|i would like|i'd love)\b[^.?!]{0,50}?\b(?:is|are|gets?|got|be|been|stays?)\s+(?:also\s+|all\s+|really\s+|properly\s+)?(?:remembered|saved|noted|kept|on record)\b/;
const JP_ASK = /(?:覚え|おぼえ)(?:とい|ておい)て|(?:覚え|おぼえ)て(?=ね|よ|ください|ほしい|欲しい|くれ|[。！!、\s]|$)/;

/**
 * The owner asked for something to be kept this turn: "remember I like
 * jazz", "can you remember that?", 覚えて, 覚えといて. Not questions or
 * negations ("do you remember Kyoto?", "I don't remember", 覚えてる？,
 * 覚えてない), and not "remember to …", which asks for a reminder, not a memory.
 */
export function ownerAskedToRemember(text: string): boolean {
  const lower = text.toLowerCase().replace(/[’‘]/g, "'").trim();
  if (JP_ASK.test(lower)) return true;
  // "I hope my preferences are remembered", "make sure that's saved": asking, in the passive.
  if (HOPE_KEPT.test(lower) && !/\b(?:don't|dont|do not|never|not)\b/.test(lower)) return true;
  const polite = POLITE_ASK.test(lower);
  if (/[?？]\s*$/.test(lower) && !polite) {
    // A question after it ("Remember I'm vegetarian — what should I cook tonight?", 16 Dec review): the part
    // before the question still asks.
    const parts = lower.split(/(?<=[.!。！])\s+|\s+[—–]\s*|\s+-\s+|;\s*/).filter((part) => part.trim() && !/[?？]\s*$/.test(part));
    return parts.some(asksInClause);
  }
  return asksInClause(lower);
}

function asksInClause(lower: string): boolean {
  for (const match of lower.matchAll(/\bremember\b/g)) {
    const before = lower.slice(0, match.index);
    const after = lower.slice(match.index + match[0].length);
    if (NEGATED.test(before)) continue;
    if (REMEMBERING_SUBJECT.test(before) && !/\b(?:can|could|would|will) you (?:please |pls )?$|\bto $/.test(before)) continue;
    if (NOT_A_FACT_AFTER.test(after)) continue;
    return true;
  }
  return false;
}

/*
 * Stated preferences: "I don't like fish", "I love jazz", "I'm allergic to
 * peanuts", "I'm vegetarian", 魚が苦手, 甘いもの大好き. The owner's own words
 * about themself, so a save is kept right away (owner, 3 Dec: "I do not like
 * fish food" saved nothing). Read narrowly: today's mood, this weather, this
 * bug, a person, or a question is not a lasting preference.
 */
const LIKE_VERB = String.raw`(?:(?:really|absolutely|just|truly|totally|honestly|genuinely|kind of|kinda|so|also|still|actually)\s+)*(?:love|like|adore|enjoy|prefer|hate|dislike|despise|loathe|detest)`;
const DISLIKE_VERB = String.raw`(?:don't|do not|can't|cannot|never)\s+(?:(?:really|even|ever|actually)\s+)*(?:like|enjoy|eat|drink|stand|stomach|handle|tolerate)`;
/** "but anything like chicken, mutton, beef, or pork is right up my alley", "spicy food is my jam". */
const MY_JAM =
  /^(?:(?:oh|and|but|also|so|honestly|actually)[\s,]+)*(?<kind>(?:anything|stuff|things|something|food|foods|dishes|meat|meats)\s+)?(?:like\s+)?(?<object>[\w'][\w', -]{1,80}?)\s+(?:is|are)\s+(?:(?:right|totally|so|really|very much|always)\s+)*(?:up my (?:alley|street)|my (?:jam|thing|kind of \w+|go-to|weakness)|my favou?rites?)$/;
/**
 * What "X is my jam" may be about: something to eat, drink, hear, play,
 * watch or read. "The new job is my jam" and "Sunday is my favourite" aren't
 * a lasting taste to keep.
 */
const TASTE_THING =
  /\b(?:food|foods|dish|dishes|meat|meats|chicken|mutton|beef|pork|lamb|fish|seafood|prawns?|shrimp|sushi|ramen|noodles?|pasta|pizza|burgers?|tacos?|curry|curries|rice|biryani|dumplings?|spicy|sweets?|dessert|desserts|cake|chocolate|ice cream|snacks?|fries|cheese|eggs?|bread|salad|soup|fruit|veg|vegetables?|tofu|coffee|tea|matcha|boba|beer|wine|sake|whisky|whiskey|juice|soda|cuisine|music|songs?|bands?|albums?|genre|jazz|rock|pop|k-?pop|j-?pop|city pop|metal|rap|hip[- ]hop|lo-?fi|edm|techno|house|indie|classical|r&b|games?|gaming|rpgs?|shooters?|platformers?|anime|manga|shows?|series|movies?|films?|books?|novels?|podcasts?|horror|sci-?fi|fantasy|romance)\b/;

const EN_STATED = [
  new RegExp(String.raw`^(?:(?:oh|and|but|also|btw|by the way|fyi|honestly|actually|well|just so you know|for the record|um|so)[\s,]+)*i\s+(?:${LIKE_VERB}|${DISLIKE_VERB})\s+(?<object>.+)$`),
  /^(?:(?:oh|and|but|also|btw|by the way|fyi|honestly|actually|well|just so you know|for the record|so)[\s,]+)*i'?m\s+(?:(?:very|really|super|severely|deathly|a bit|mildly)\s+)?allergic to\s+(?<object>.+)$/,
  /^(?:(?:oh|and|but|also|btw|by the way|fyi|honestly|actually|well|just so you know|for the record|so)[\s,]+)*i\s+(?:have|'ve got|got) an?\s+(?<object>[\w -]{2,30}) allergy$/,
  /^(?:(?:oh|and|but|also|btw|by the way|fyi|honestly|actually|well|just so you know|for the record|so)[\s,]+)*i'?m\s+(?:a\s+)?(?:(?:strict|full|total|mostly)\s+)?(?<object>vegetarian|vegan|pescatarian|lactose[- ]intolerant|gluten[- ]free|coeliac|celiac|teetotal|teetotaller|halal|kosher|diabetic|tee-?total)$/,
  /^(?:(?:oh|and|but|also|btw|by the way|fyi|honestly|actually|well|just so you know|for the record|so)[\s,]+)*i'?m\s+(?:not\s+(?:a|much of a)|a\s+(?:big|huge)?\s*)\s*fan of\s+(?<object>.+)$/,
  /^(?:(?:oh|and|but|also|btw|by the way|fyi|so)[\s,]+)*my\s+favou?rite\s+(?<object>[\w -]{2,30})\s+(?:is|are)\s+.+$/,
  MY_JAM,
];
/** Objects that make it a moment, a person, a feeling or a question, not a lasting preference. */
const NOT_LASTING =
  /^(?:you|u|her|him|them|it|this|that|these|those|myself|yourself|life|living|everything|everyone|everybody|anything|anyone|people|my life|being|how|when|what|where|why|the way|it when|when you|the idea|the weather|your|his|their|our|nef|nefarith|yuri|ellie|capella|amy|amethyst|sunny|sonora)\b|\b(?:today|tonight|right now|now|this morning|this afternoon|this evening|this week|at the moment|currently|lately|anymore today|so far)\b|\b(?:bug|build|code|error|meeting|deploy|test|tests|server|weather|you|u|alone|lonely|sad|tired|dying|die|dead|myself|anymore|body|meds|medication|pills|stuck|traffic)\b|^(?:getting|being|waiting|having to)\b/;
/** People: an auto-save is about what they like, not who ("I love my girlfriend", "I can't stand my boss"). */
const PEOPLE =
  /^(?:my |our )?(?:(?:\w+'s )?(?:girlfriend|boyfriend|wife|husband|partner|ex|boss|manager|coworker|colleague|mum|mom|mother|dad|father|parents|sister|brother|siblings|son|daughter|kids|children|friend|friends|best friend|roommate|flatmate|neighbou?r|neighbou?rs|teacher|grandma|grandpa|aunt|uncle|cousin|family|in-laws|landlord|team|therapist|doctor))\b|^(?:he|she|they|him|her|them|someone|everybody|nobody)\b/;
const NOT_A_PERSON_NAME = /^(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|mondays|tuesdays|wednesdays|thursdays|fridays|saturdays|sundays|january|february|march|april|may|june|july|august|september|october|november|december|christmas|halloween)$/i;
const NOT_SERIOUS_PREF = /\b(?:lol|lmao|jk|j\/k|haha+|hehe|kidding|joking)\b|[?？]/;
const JP_STATED =
  /^(?:(?:私|わたし|僕|ぼく|俺|おれ|あたし|うち)(?:は|って))?(?<object>[^。！？!?、\s]{1,15}?)(?:が|は|って|も)?(?:苦手|嫌い|大嫌い|好き|大好き|アレルギー|食べられない|飲めない)(?!な[人の]|じゃない[？?]|か)(?:なんだ|なの|です|だ|だよ|なんです|で|がある|持ち)?[よね。！!〜ー…\s]*$|(?:ベジタリアン|ヴィーガン|ビーガン)(?:です|だ|なんだ|なの)/;
const JP_NOT_LASTING =
  /^(?:が|は|も|って|あなた|君|きみ|お前|おまえ|これ|それ|あれ|今日|今|この|その|あの|ネフ|ユリ|エリー|カペラ|エイミー|アメジスト|サニー|ソノラ|自分|人生|生きる|みんな|天気|仕事|私|わたし|僕|俺|あたし|彼|彼女|彼氏|ママ|パパ|母|父|お母さん|お父さん|兄|姉|弟|妹|夫|妻|旦那|嫁|友達|友だち|上司|先生|同僚|家族|あいつ|あの人|体|身体|薬|全部|もう)|(?:さん|ちゃん|くん|君|先輩)$/;

/**
 * Every like, dislike, allergy or diet the owner states in this message, in
 * their own words: "I don't really like fish meat, but anything like chicken,
 * mutton, beef, or pork is right up my alley" gives "fish meat" and
 * "chicken, mutton, beef, or pork". Same rules as `statedObject`.
 */
export function statedObjects(text: string): string[] {
  const lower = text.toLowerCase().replace(/[’‘]/g, "'").trim();
  if (!lower || lower.length > 400 || NOT_SERIOUS_PREF.test(lower)) return [];
  const original = text.replace(/[’‘]/g, "'").trim();
  const found: string[] = [];
  // Clauses: sentences, then a comma before a new clause ("…, but", "…, I"), never inside a list ("chicken, mutton, beef").
  for (const raw of lower.split(/[.!。！\n;]+|,\s*(?=(?:but|and|so|ah|um|uh|you know|i|if|well|actually|also)\b)/)) {
    const sentence = raw
      .trim()
      .replace(/[,…~]+$/, "")
      // "Remember me telling you that I love chicken", "like I said, I hate fish": what follows is the statement.
      .replace(/^(?:(?:do you |you )?remember (?:me )?(?:telling|saying)(?: to)?(?: you)?|like i (?:said|told you)|as i (?:said|told you)|i told you|i said)(?: that)?[\s,]+(?=i\b|i'm\b)/, "");
    if (!sentence) continue;
    const jp = sentence.match(JP_STATED);
    if (jp) {
      const object = jp.groups?.object ?? "";
      if (object && !JP_NOT_LASTING.test(object)) found.push(object);
      else if (!object) {
        const diet = sentence.match(/ベジタリアン|ヴィーガン|ビーガン/);
        if (diet) found.push(diet[0]);
      }
      continue;
    }
    for (const re of EN_STATED) {
      const match = sentence.match(re);
      if (!match) continue;
      const object = (match.groups?.object ?? "").trim();
      if (!object || object.split(/\s+/).length > 8 || NOT_LASTING.test(object) || PEOPLE.test(object)) continue;
      if (re === MY_JAM && !match.groups?.kind && !TASTE_THING.test(object)) continue;
      // A capitalised single word is likely a person ("I like Sarah"); days and months aren't.
      const at = original.toLowerCase().indexOf(object);
      const shown = at >= 0 ? original.slice(at, at + object.length) : object;
      if (/^[A-Z][a-z]+$/.test(shown) && !NOT_A_PERSON_NAME.test(shown)) continue;
      found.push(object);
      break;
    }
  }
  return [...new Set(found)];
}

/** The owner states a lasting like, dislike, allergy or diet about themself, in their own words. */
export function statedPreference(text: string): boolean {
  return statedObjects(text).length > 0;
}

/** The owner says something is finished, so a `done <id>` line may close a task. */
export function ownerSaysDone(text: string): boolean {
  const lower = text.toLowerCase().replace(/[’‘]/g, "'").trim();
  if (/[?？]\s*$/.test(lower)) return false;
  if (/\b(?:not|isn't|aren't|wasn't|haven't|hasn't|didn't|never)\b[^.!]*\b(?:done|finished|complete|completed|sorted)\b|まだ|終わってない|できてない|済んでない/.test(lower)) {
    return false;
  }
  return /\b(?:done|finished|finally finished|complete|completed|did it|sorted|wrapped up|taken care of|handled|crossed off)\b|終わった|終わりました|終わったよ|できた|できました|済んだ|済みました|完了|片付いた/.test(lower);
}

/*
 * Corrections are read narrowly. A false alarm lets a companion rewrite
 * memory; a miss only means the owner says it again. So each pattern is
 * anchored to the start of a sentence and to how a correction is phrased,
 * not to a word like "wrong" or "fix" that turns up in everyday talk.
 */

/** Joking or hedging anywhere: "that's incorrect lol jk", "maybe that's wrong". */
const NOT_SERIOUS = /\b(?:lol|lmao|jk|j\/k|haha+|hehe|kidding|joking)\b/;
/** Ends asking for confirmation: "that's not right... is it", "it's wrong, right?" */
const TAG_QUESTION = /(?:\b(?:is it|isn't it|isnt it|am i)|,\s*right)\s*[?？.!…]*$/;
/** A polite ask is a question that still corrects: "can you change that?" */
const POLITE_CHANGE = /^(?:please\s+)?(?:can|could|would)\s+you\s+(?:please\s+)?(?:change|correct|update)\s+(?:that|it)(?:\s+please|\s+to\s+\S.*|\s+in\s+(?:your\s+)?memory)?\s*[?？]$/;
/** What may open a correcting sentence: fillers, a "hey", a tease, a name. */
const LEAD = String.raw`(?:(?:no|nope|nah|um|uh|well|actually|sorry|hmm|wait|but|and|also|oh|ah|hey|yo|look|listen|silly|dummy|okay|ok|yeah|yes|so|nef|nefarith|yuri|capella|ellie|amethyst|amy|sonora|sunny)[\s,.!—–-]+)*`;
/** What may follow a verdict: the end, or the right version ("…, it's April"). */
const AFTER_VERDICT = String.raw`(?:\s+(?:any\s?more|now))?(?:[\s.!…]*$|\s*[,;:—–-]+\s*(?:it's|its|it is|it was|my|i|i'm|she|she's|he|he's|her|his|they|they're|their|the|actually|not)\b)`;
/** Not the thing being corrected: "not gonna lie", "not a fan", "not me". */
const NOT_A_VALUE = String.raw`(?!(?:gonna|going|a|an|me|my|you|him|her|us|them|sure|really|now|yet|today|bad|much|so|too|very|that|this|quite|exactly|like|even|just|always|ever|anymore|joking|kidding|fine|great|good|ok|okay)\b)(?![a-z]+ing\b)`;
/** "fine, not great" is an opinion, not a correction. */
const NOT_AN_OPINION = String.raw`(?!(?:fine|great|good|bad|ok|okay|perfect|terrible|awful|nice|much|that|really|so|too|very|bad)\b)`;

/**
 * Who may open an ask to edit: nobody (an imperative), or the owner asking
 * the house ("we can", "you should", "let's", "please", "can you", "I want
 * you to"). Not the owner doing it themself ("let me change that", "I have
 * to change it").
 */
const EDIT_OPENER = String.raw`(?:(?:i think|i guess|maybe|so|just|please|then|now)[\s,]+)*(?:(?:we|you)\s+(?:can|could|should|need to|have to|gotta|must|may)\s+(?:just\s+|please\s+)?|let's\s+(?:just\s+)?|(?:can|could|would|will)\s+you\s+(?:please\s+|just\s+)?|i\s+(?:want|need|'d like|would like)\s+you\s+to\s+|(?:please|just)\s+)?`;
const EDIT_VERB = String.raw`(?:edit|change|update|replace|correct|swap|switch|modify|amend|rewrite|redo)`;
/** What's being edited: what she keeps, not a file or a bug. "fix it" alone stays out (too everyday). */
const EDIT_OBJECT = String.raw`(?:(?:it|that|this)\s+in (?:your )?(?:memory|notes)\b|(?:it|that|this)[.!]*$|(?:the|that|this|my|your|the saved)\s+(?:note|memory|entry|one|bit|line)\b|what you (?:saved|wrote|noted|remembered|have)\b)`;
/** "it to beef", "it as beef": a new value, which could be about anything ("switch it to dark mode"). */
const EDIT_TO_VALUE = String.raw`(?:it|that|this)\s+(?:to|as|into|for|by|so)\b`;

const EN_CORRECTIONS: RegExp[] = [
  // "That's wrong.", "No, that's not right — it's April", "that's not quite right"
  new RegExp(
    String.raw`^${LEAD}(?:that's|thats|that is|it's|its|it is|this is|that was)\s+(?:all\s+|just\s+|totally\s+|completely\s+|a\s+bit\s+)?(?:(?:a|the)\s+)?(?:wrong|incorrect|not right|not true|not correct|not quite right|out of date|mistaken)(?:\s+(?:note|memory|one|thing|bit|info|entry|fact))?${AFTER_VERDICT}`,
  ),
  // "You got it wrong", "you've got my sister's name wrong", "you remembered that wrong"
  new RegExp(
    String.raw`^${LEAD}you(?:'ve|\s+have)?\s+(?:got|gotten|remembered|saved|written|wrote|noted)\s+(?:it|that|this|me|my\s+[\w']+(?:\s+[\w']+)?)\s+wrong${AFTER_VERDICT}`,
  ),
  new RegExp(String.raw`^${LEAD}you\s+(?:misremembered|mixed (?:it|that|them) up)(?:\s+(?:it|that))?${AFTER_VERDICT}`),
  new RegExp(String.raw`^${LEAD}you(?:'re|\s+are)\s+wrong\s+about\s+(?:my|me|that|this|it|when|where|who|what)\b`),
  // "Not March, it's April." / "No, not Tuesday — it's Thursday"
  new RegExp(
    String.raw`^${LEAD}(?:it's\s+|its\s+|it\s+is\s+|it\s+was\s+)?not\s+${NOT_A_VALUE}[\w':]+(?:\s+[\w':]+){0,2}\s*[,;—–-]+\s*(?:it's|its|it\s+is|it\s+was)\s+${NOT_AN_OPINION}\w`,
  ),
  // "It's April, not March." / "Actually it's April not March"
  new RegExp(
    String.raw`^${LEAD}(?:it's|its|it\s+is|it\s+was)\s+${NOT_AN_OPINION}[\w':]+(?:\s+[\w':]+){0,2},?\s+not\s+${NOT_A_VALUE}[\w':]+(?:\s+[\w':]+){0,2}[.!]*$`,
  ),
  // "I said Thursday, not Tuesday." (one word each side; "I meant it, not joking" isn't one)
  /^(?:no[\s,.!]+)?i\s+(?:said|meant)\s+(?!(?:it|so|that|this|hi|hello|yes|no|bye|thanks)\b)[\w':]+,?\s+not\s+(?!(?:joking|kidding|him|her|me|my|that|really|you)\b)[\w':]+[.!]*$/,
  /^(?:no[\s,.!]+)?(?:that's|thats|that\s+is)\s+not\s+what\s+i\s+(?:said|meant|told\s+you)\b/,
  /^(?:no[\s,.!]+)?i\s+never\s+said\s+that[.!]*$/,
  // "Change that.", "Please correct that", "update it to oat milk", "can you change that?"
  /^(?:please\s+|can\s+you\s+|could\s+you\s+|would\s+you\s+)?(?:change|correct|update)\s+(?:that|it)(?:\s+please|\s+to\s+\S.*|\s+in\s+(?:your\s+)?memory)?[.!?]*$/,
  /^(?:please\s+)?fix\s+(?:that|it)\s+in\s+(?:your\s+)?memory[.!]*$/,
  // "Wrong.", "Nope, wrong!"
  /^(?:(?:no|nope|nah)[,.!\s]+)?wrong[.!]*$/,
  // Asked to edit what's kept (owner, 3 Dec): "we can edit it", "please update that note", "change it".
  new RegExp(String.raw`^${LEAD}${EDIT_OPENER}${EDIT_VERB}\s+${EDIT_OBJECT}`),
  new RegExp(String.raw`^${LEAD}${EDIT_OPENER}fix\s+(?:the|that|this|my|your)\s+(?:note|memory|entry)\b`),
  // Said to her, out loud (owner, 3 Dec 13:23, by voice): "Let me update the memory line where it says…",
  // "I want to change the note". They can't edit her memory by talking, so with the memory named it's an ask.
  // "let me change that" on its own stays theirs.
  new RegExp(
    String.raw`^${LEAD}(?:let me|i\s+(?:want|wanna|need|'d like|would like)\s+to|i'm\s+gonna|can i|could i)\s+(?:just\s+|quickly\s+)?(?:${EDIT_VERB}|fix)\s+(?:the|that|this|my|your)\s+(?:saved\s+)?(?:note|memory|memories|entry)\b`,
  ),
];

/**
 * Shapes that read as a correction only about something she keeps: "make it
 * beef instead of chicken" is one, "I'll make pasta instead" or "swap shifts
 * with Raj" isn't. They count when the sentence shares words with a memory in
 * front of her (or, with no memories given, always: that only widens recall).
 */
const EN_CORRECTIONS_ABOUT_MEMORY: RegExp[] = [
  // "…where it says "I love chicken" to "I love beef"", "change chicken to beef", whoever opens it.
  new RegExp(String.raw`\b${EDIT_VERB}\b.*\b(?:where it says|it says|from|the part that says)\b.+\bto\b\s*\S`),
  new RegExp(String.raw`^${LEAD}(?:let me|i\s+(?:want|wanna|need|'d like|would like)\s+to)\s+(?:just\s+)?${EDIT_VERB}\s+${EDIT_TO_VALUE}`),
  new RegExp(String.raw`^${LEAD}${EDIT_OPENER}${EDIT_VERB}\s+${EDIT_TO_VALUE}`),
  // "Instead of chicken, make it beef", "put it as beef instead of chicken", "beef instead of chicken".
  new RegExp(String.raw`\binstead of\b[^.!?]*\b(?:put|make|write|say|change|set|mark|note|save|keep|swap|switch|replace|edit|update|use|it's|its|it should be|should say)\b|\b(?:put|make|write|say|change|set|mark|note|save|keep|swap|switch|replace|edit|update|use)\b[^.!?]*\binstead(?: of\b|[.!]*$)`),
  /^(?!i\b|we\b|you\b)(?:[\w'-]+\s+){0,1}[\w'-]+\s+instead of\s+[\w'-]+(?:\s+[\w'-]+){0,1}[.!]*$/,
  // "Replace chicken with beef", "swap chicken for beef".
  /^(?:please\s+|just\s+|can you\s+|could you\s+)?(?:replace|swap)\s+(?!(?:the\s+)?(?:battery|batteries|bulb|tyre|tire|file|bug|code|build|filter)\b)[\w' ]{1,30}?\s+(?:with|for)\s+\w/,
  // "I love beef, not chicken." / "Not chicken, beef."
  new RegExp(
    String.raw`^${LEAD}i\s+(?:(?:really|actually|just|only|also)\s+)*(?:love|like|prefer|hate|eat|drink|want|enjoy|adore|have|use|play|live in|work at|work in)\s+${NOT_AN_OPINION}[\w'-]+(?:\s+[\w'-]+){0,3},?\s+not\s+${NOT_A_VALUE}[\w'-]+(?:\s+[\w'-]+){0,2}[.!]*$`,
  ),
  new RegExp(String.raw`^${LEAD}not\s+${NOT_A_VALUE}[\w'-]+(?:\s+[\w'-]+){0,2}\s*[,;—–-]+\s*(?:but\s+)?${NOT_AN_OPINION}(?!it's|its|i'm|i\b)[\w'-]+(?:\s+[\w'-]+){0,2}[.!]*$`),
];

/** On the original casing: "No, it's April.", "No no, Meera." — a name or a number, not "no, it's fine". */
const EN_CASED_CORRECTIONS: RegExp[] = [
  /^(?:[Nn]o|[Nn]ope)[,.!—–-]*\s+(?:[Ii]t's|[Ii]ts|[Ii]t is)\s+(?:actually\s+)?(?!I\b)(?:[A-Z][a-z]+|\d[\d:.]*)(?:\s+\S+){0,3}[.!]*$/,
  /^[Nn]o[,.]?\s+no[,.!—–-]*\s+(?:(?:it's|its|it is)\s+)?(?!I\b)(?:[A-Z][a-z]+|\d[\d:.]*)(?:\s+\S+){0,2}[.!]*$/,
];

const JP_CORRECTIONS: RegExp[] = [
  // 違う, 違います, いや違うよ: as a verdict, not 違う店 ("a different shop").
  /(?:^|[、。！!\s]|いや|いえ|ううん)(?:ちが|違)(?:う|います|うよ|うね|うって|うわ|いますよ)(?=$|[、。！!…〜ー\s])/,
  // 間違ってる, 間違っています, 間違えてるよ: a state, not 間違えて電車に乗った ("got on the wrong train").
  /間違(?:って|えて)(?:る|いる|います|た|ました)?(?=$|[よね。！!、…\s]|って)/,
  /間違い(?:だ|です|だよ|ですよ)(?=$|[。！!、…\s]|ね|よ)/,
  /そうじゃない(?:よ|です|って)?(?=$|[、。！!\s])/,
  /訂正(?:して|しといて|しておいて|お願い)/,
];
const JP_CORRECTION_NEGATED = /間違ってない|間違っていない|間違ってません|違わない|間違いない|間違いなく/;

/**
 * How many sentences in the owner's message correct something: 0 means none.
 * `memories` are the ones in front of her: shapes that could be about
 * anything ("X instead of Y", "I love X, not Y") count only when they share
 * words with one. Left out, they always count (that only widens recall).
 */
export function correctionCount(text: string, memories?: readonly string[]): number {
  const memoryWords = memories ? contentWords(memories.join("\n")) : null;
  const aboutMemory = (sentence: string) => !memoryWords || overlaps(contentWords(sentence), memoryWords);
  const normal = text.replace(/[’‘]/g, "'").trim();
  if (!normal) return 0;
  const lower = normal.toLowerCase();
  if (NOT_SERIOUS.test(lower) || TAG_QUESTION.test(lower)) return 0;
  // Each sentence on its own: a question ("is that wrong?") asks, it doesn't correct.
  const sentences = normal.match(/[^.!?。！？\n]+(?:[.!?。！？…]+|$)/g) ?? [normal];
  let count = 0;
  for (const raw of sentences) {
    const original = raw.trim();
    const sentence = original.toLowerCase();
    if (!sentence) continue;
    if (/[?？]$/.test(sentence)) {
      if (POLITE_CHANGE.test(sentence)) count += 1;
      continue;
    }
    if (/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u.test(sentence)) {
      // 違うの / 違うか: asking, even without a question mark.
      if (/(?:違う|違います)(?:の|か)$/.test(sentence) || JP_CORRECTION_NEGATED.test(sentence)) continue;
      if (JP_CORRECTIONS.some((pattern) => pattern.test(sentence))) count += 1;
      continue;
    }
    if (
      EN_CORRECTIONS.some((pattern) => pattern.test(sentence)) ||
      EN_CASED_CORRECTIONS.some((pattern) => pattern.test(original)) ||
      (EN_CORRECTIONS_ABOUT_MEMORY.some((pattern) => pattern.test(sentence)) && aboutMemory(sentence))
    ) {
      count += 1;
    }
  }
  return count;
}

/**
 * The owner says something the house remembers is wrong ("that's wrong",
 * "not March, it's April", "you got it wrong", 違う, 間違ってる), so a
 * `fix #<id>` line may correct it.
 */
export function ownerCorrects(text: string): boolean {
  return correctionCount(text) > 0;
}

/**
 * Her reply ends asking whether to change something she keeps ("Should I
 * write that you love beef?", "Want me to change it to beef?",
 * 直しておこうか？): the last question in it is about changing, swapping,
 * updating or rewriting.
 */
export function asksToChange(reply: string, memories?: readonly string[]): boolean {
  const text = reply.replace(/[’‘]/g, "'");
  const questions = text.match(/[^.!?。！？\n]*[?？]/g);
  const last = questions?.at(-1)?.toLowerCase();
  if (!last) return false;
  const changing =
    /\b(?:change|swap|switch|update|fix|correct|edit|replace|rewrite|make it|put it|write (?:that|it|down)|note (?:that|it))\b/.test(last) ||
    /(?:直|変え|書き換え|訂正|修正)/.test(last) ||
    // "Want me to try it again?" after a change she was making (Sunny, 3 Dec 13:23).
    (/\b(?:want me to|should i|shall i|can i|do you want me to|would you like me to)\s+(?:\w+\s+)?(?:try|have another go|give it another (?:go|try)|do it|go ahead)\b/.test(last) &&
      /\b(?:change|changed|changing|fix|fixed|fixing|update|updated|correct|corrected|edit|edited|swap|swapped)\b/.test(text.toLowerCase()));
  if (!changing) return false;
  // About something she keeps, not "want me to switch the playlist?".
  return MEMORY_TALK.test(text.toLowerCase()) || Boolean(memories?.length && overlaps(contentWords(last), contentWords(memories.join("\n"))));
}

/** Her last question offers to do something ("want me to…?", "should I…?"). */
const OFFER_QUESTION = /\b(?:want me to|should i|shall i|can i|do you want me to|would you like me to)\b/;
const lastQuestion = (reply: string) => reply.replace(/[’‘]/g, "'").match(/[^.!?。！？\n]*[?？]/g)?.at(-1)?.toLowerCase() ?? "";

/** Her words are about what she keeps: a note, a memory, what she saved or wrote down. */
const MEMORY_TALK =
  /\b(?:notes?|memory|memories|remember(?:ed|s)?|saved|save it|kept|keep it|wrote(?: down)?|written|write (?:that|it|down)|noted|note (?:that|it)|on record)\b|覚え|メモ|記録|保存/;

/** "is it updated?", "did you change it?": checking on an edit they already asked for. It names the edit ("did you eat?" doesn't). */
const EDIT_FOLLOW_UP = /\b(?:updated|changed|fixed|corrected|edited|swapped|still says|(?:did|have) you (?:change|update|fix|edit|correct|swap))\b|直った|変わった|直して(?:くれた|ない)/;

/**
 * How many corrections the owner asked for: in this message, or (once) by
 * saying yes to her question about changing it, or by checking on an edit
 * they asked for in their message before. Never anything they didn't ask for.
 */
export function correctionConsent(
  ownerText: string,
  prior: { lastReply?: string | null; previousOwner?: string | null } = {},
  memories?: readonly string[],
): number {
  const own = correctionCount(ownerText, memories);
  if (own) return own;
  const yes = answerToProposal(ownerText) === "yes";
  if (prior.lastReply && asksToChange(prior.lastReply, memories) && yes) return 1;
  // They asked for the change, she came back with "want me to try it again?": their yes is the same ask.
  if (yes && prior.lastReply && prior.previousOwner && correctionCount(prior.previousOwner, memories) > 0 && OFFER_QUESTION.test(lastQuestion(prior.lastReply))) return 1;
  const lower = ownerText.toLowerCase().replace(/[’‘]/g, "'");
  if (prior.previousOwner && correctionCount(prior.previousOwner, memories) > 0 && !NOT_SERIOUS.test(lower) && EDIT_FOLLOW_UP.test(lower)) return 1;
  return 0;
}

/**
 * The owner's own words carry this change: they name what the old memory is
 * about and supply the new detail ("update chicken to beef", "not peanuts,
 * shellfish"). A passing mention ("I had chicken for lunch") supplies nothing
 * new, so it never rewrites a memory. Every change still shows with Undo.
 */
export function ownerSuppliesFix(args: { before: string; after: string; ownerText: string }): boolean {
  const own = new Set([...contentWords(args.ownerText)].filter((word) => !TOUCH_GENERIC.has(word)));
  if (!own.size) return false;
  const before = contentWords(args.before);
  if (!overlaps(own, before)) return false;
  const added = new Set([...contentWords(args.after)].filter((word) => !before.has(word) && !TOUCH_GENERIC.has(word)));
  return overlaps(own, added);
}

/** Words too common in memories to say which one is meant. */
const TOUCH_GENERIC = new Set("love loves loving like likes liked hate hates enjoy enjoys want wants need needs prefer prefers much lot always never usually remember memory memories note notes line update change edit".split(" "));

/** Words that say nothing about which memory is meant. */
const FIX_STOPWORDS = new Set(
  "the and for you your are was were with that this what when where which who why how can could would should will have has had not but all any just like about into from they them their there then than its it's i'm i've i'd i'll me my mine our ours she her his him also very really okay yeah yes no hey owner owner's owners is are be been being a an of to in on at by it as or so do does did wrong right actually sorry".split(" "),
);

/** Content words and numbers; Japanese runs as overlapping pairs of characters. */
export function contentWords(text: string): Set<string> {
  const out = new Set<string>();
  for (const raw of text.toLowerCase().replace(/[’‘]/g, "'").match(/[\p{L}\p{N}][\p{L}\p{N}'_-]*/gu) ?? []) {
    if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(raw)) {
      const chars = [...raw];
      if (chars.length === 1) out.add(raw);
      for (let i = 0; i + 2 <= chars.length; i += 1) out.add(chars.slice(i, i + 2).join(""));
      continue;
    }
    const word = raw.replace(/'s$/, "");
    if (/^\d/.test(word) || (word.length >= 3 && !FIX_STOPWORDS.has(word))) out.add(word);
  }
  return out;
}

export function overlaps(a: Set<string>, b: Set<string>): boolean {
  for (const word of a) if (b.has(word)) return true;
  return false;
}

/** A corrected memory reads like one: a sentence, not a fragment ("is the one I'd pick."). */
export function plausibleMemory(text: string): boolean {
  const trimmed = text.trim();
  if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(trimmed)) return [...trimmed].length >= 6;
  if (trimmed.length < 12 || /^[a-z]/.test(trimmed)) return false;
  return trimmed.split(/\s+/).length >= 3;
}

/**
 * Does `fix #id` fit what the owner just corrected? The old memory must be
 * about something said in the owner's message or the last lines, the new
 * words must share something with the old memory or the owner's message,
 * and the new text must be a memory sentence.
 */
export function fixFits(args: { before: string; after: string; ownerText: string; recentText: string }): boolean {
  if (!plausibleMemory(args.after)) return false;
  const before = contentWords(args.before);
  const owner = contentWords(args.ownerText);
  const talked = new Set([...owner, ...contentWords(args.recentText)]);
  if (!overlaps(before, talked)) return false;
  return overlaps(contentWords(args.after), new Set([...before, ...owner]));
}

/**
 * The reply ends by asking whether to keep something ("Want me to remember
 * that?"): the last question in it is about remembering, keeping or saving.
 */
export function asksToRemember(reply: string): boolean {
  const text = reply.replace(/\[emotion:[a-z]+\]/gi, "");
  const questions = text.match(/[^.!?。！？\n]*[?？]/g);
  const last = questions?.at(-1);
  if (!last) return false;
  return /\b(?:remember|keep|save|note|write (?:it|that|this) down|hold on to)\b|覚え|おぼえ|メモ|保存/i.test(last);
}

/** How a memory line is saved: house work and owner-asked lines now, the rest as proposals. */
export function savePlanFor(
  line: MemoryDirective,
  ownerAsked: boolean,
): { kind: MemoryKind; status: "active" | "proposed"; key: string | null } {
  const kind: MemoryKind = line.kind ?? (line.key ? "preference" : "fact");
  const key = kind === "preference" ? line.key : null;
  if (line.propose) return { kind, status: "proposed", key };
  if (kind === "task" || kind === "development") return { kind, status: "active", key };
  return { kind, status: ownerAsked ? "active" : "proposed", key };
}

/** Cast names and nicknames, so "yes please Ellie" still reads as a plain yes. */
const NAMES = new Set(["nef", "nefarith", "yuri", "capella", "ellie", "amethyst", "amy", "sonora", "sunny"]);
const JP_NAMES = /(?:ネファリス|ネフ|ユリ|カペラ|エリー|アメジスト|エイミー|ソノラ|サニー)(?:さん|ちゃん)?/g;

/** Words that may sit around a yes or a no without changing it. */
const FILLER = new Set(["um", "uh", "mm", "hmm", "well", "please", "pls", "thanks", "thank", "you"]);

const YES_WORDS = new Set(["yes", "yeah", "yep", "yup", "yea", "ya", "sure", "ok", "okay", "alright", "please", "absolutely", "definitely", "certainly"]);
const YES_PHRASES = [
  "go ahead",
  "do it",
  "go for it",
  "remember it",
  "remember that",
  "remember this",
  "save it",
  "save that",
  "keep it",
  "keep that",
  "of course",
  "sounds good",
];
/** A keep-it phrase turns a leading "no" into "no, don't drop it": "no, keep it", "no no, remember it". */
const KEEP_PHRASES = ["keep it", "keep that", "keep this", "remember it", "remember that", "remember this", "save it", "save that", "save this"];
/** Every word a short yes may contain. */
const YES_VOCAB = new Set([
  ...YES_WORDS,
  ...FILLER,
  ...YES_PHRASES.flatMap((phrase) => phrase.split(" ")),
  "that's",
  "fine",
  "good",
  "great",
  "cool",
  "thing",
]);

const NO_WORDS = new Set(["no", "nope", "nah", "don't", "dont"]);
const NO_PHRASES = ["do not", "forget it", "forget that", "never mind", "no need", "not really", "rather not", "no thanks"];
const NO_VOCAB = new Set([
  ...NO_WORDS,
  ...FILLER,
  "oh",
  ...NO_PHRASES.flatMap((phrase) => phrase.split(" ")),
  "remember",
  "save",
  "keep",
  "it",
  "that",
  "this",
  "i'd",
  "need",
  "to",
  "bother",
  "actually",
  "sorry",
]);

const JP_YES =
  /^(?:(?:うん|うんうん|はい|ええ|いいよ|いいね|いいですよ|もちろん|ぜひ|よろしく(?:ね|お願いします)?|お願い(?:します|ね)?|おねがい(?:します)?|(?:それ|これ)?(?:覚え|おぼえ)(?:て|ておいて|といて)(?:ね|よ|ください)?|(?:それ|これ)?保存して(?:ね|ください)?|ok|okay|yes)(?:ー|〜)*)+$/;
/** Dismissive or doubtful, not an OK: はいはい, そう. */
const JP_NOT_YES = /^(?:はい){2,}|^そう/;
const JP_NO =
  /^(?:(?:いやいい(?:よ|です)?|いや|いいえ|いえ|ううん|いらない|いらん|いらないよ|やめて|やめとく|大丈夫です?|結構です|(?:覚え|おぼえ)なくて(?:いい|大丈夫)(?:よ|です)?|だめ|ダメ|ごめん|no)(?:ー|〜)*)+$/;

const ASCII_ANSWER_MAX_WORDS = 8;

function words(text: string): string[] {
  return (
    text
      .toLowerCase()
      .replace(/[’‘`]/g, "'")
      // Transcribers write the murmured yes many ways.
      .replace(/\b(?:mm+-?hm+|uh-?huh|mhm+)\b/g, "yes")
      .replace(/\ball right\b/g, "alright")
      .match(/[a-z]+(?:'[a-z]+)?/g) ?? []
  ).filter((word) => !NAMES.has(word));
}

function containsPhrase(tokens: string[], phrases: string[]): boolean {
  const joined = ` ${tokens.join(" ")} `;
  return phrases.some((phrase) => joined.includes(` ${phrase} `));
}

/**
 * How the owner answered "want me to remember that?": a plain yes, a clear
 * no, or anything else (which leaves the proposal waiting). Only short
 * answers count; a yes inside a longer sentence is a new topic, not an OK.
 */
export function answerToProposal(text: string): "yes" | "no" | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  // "Yes?" and はい？ are asking back, not answering.
  if (/[?？]\s*$/.test(trimmed)) return null;
  if (/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u.test(trimmed)) {
    const compact = trimmed
      .toLowerCase()
      .replace(JP_NAMES, "")
      .replace(/[\s\p{P}\p{S}]/gu, "");
    if (!compact || compact.length > 24) return null;
    if (JP_NO.test(compact)) return "no";
    if (JP_NOT_YES.test(compact)) return null;
    if (JP_YES.test(compact)) return "yes";
    return null;
  }
  const tokens = words(trimmed);
  if (!tokens.length || tokens.length > ASCII_ANSWER_MAX_WORDS) return null;
  const joined = ` ${tokens.join(" ")} `;
  // Sarcasm reads as yes word by word.
  if (/ (?:yeah|yes|sure) right | oh sure | sure sure /.test(joined)) return null;
  const dontForget = /(?:don't|dont|do not|never) forget /.test(joined);
  const keepIt = KEEP_PHRASES.some((phrase) => new RegExp(`(?<!(?:don't|dont|not|never) )${phrase} `).test(joined));
  if (dontForget || keepIt) {
    const allowed = (word: string) => YES_VOCAB.has(word) || ["no", "nah", "nope", "don't", "dont", "do", "not", "never", "forget"].includes(word);
    return tokens.every(allowed) ? "yes" : null;
  }
  const negative = tokens.some((word) => NO_WORDS.has(word)) || containsPhrase(tokens, NO_PHRASES);
  if (negative) return tokens.every((word) => NO_VOCAB.has(word)) ? "no" : null;
  const positive = tokens.some((word) => YES_WORDS.has(word)) || containsPhrase(tokens, YES_PHRASES);
  if (positive && tokens.every((word) => YES_VOCAB.has(word))) return "yes";
  return null;
}
