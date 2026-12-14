/**
 * How much a reply should say, read from the owner's newest message, and the
 * hub's guards against saying things twice or dragging old topics in.
 *
 * 14 Dec: replies repeated sentences ("What's on your mind?" closing turn after
 * turn), brought up topics from earlier in a long chat or from memory that the
 * message wasn't about, and answered a one-line question with a paragraph. All
 * of this is local and cheap: a keyword read of the message, word overlap, and
 * near-duplicate sentences; no model call.
 */
import { heavyPersonalNews } from "./appraisal.ts";
import { distressed, HELP_SAID, panicking } from "./care.ts";
import type { Memory } from "./memory-store.ts";

export { trimOpenSentence } from "./sentences.ts";

/** What kind of turn the owner's newest message asks for. */
export type TurnShape = "greeting" | "ack" | "yesno" | "quick" | "instruction" | "chat" | "emotional" | "detail";

/** Cast names and wake words, taken off the front ("hey nef, …") before the message is read. */
const VOCATIVE =
  /^(?:(?:hey|hi|hello|yo|oi|ok(?:ay)?|so|um+|uh+|ah+|oh|well|and)[\s,!.]+)*(?:nefarith|nef|yuri|sis|capella|ellie|elle|amethyst|amy|sonora|sunny|guys|everyone|all of you)\b[\s,!.:]*/i;
const FILLER = /^(?:(?:um+|uh+|ah+|er+|hm+|so|now|then|okay|ok|well|and|anyways?|perfect|great|awesome|cool|nice|alright|yeah|yep|ah no|no no)[\s,!.]+)+(?=\S)/i;

/** Asks for depth: an explanation, a list, a plan, something written. */
const DETAIL =
  /\b(?:explain|in (?:more )?detail|detailed|elaborate|walk me through|step[- ]by[- ]step|tell me (?:more|everything|all) about|more about|go (?:deeper|into)|break (?:it|this|that) down|pros and cons|compare|comparison|differences? between|summari[sz]e|summary|list (?:all|every|the|my)|give me (?:a list|ideas|options|some|a few|\d+|two|three|four|five)|(?:two|three|four|five|\d+) (?:options|ideas|ways|layouts|suggestions|examples)|how (?:do|does|can|should|would) (?:i|you|we|it|they|one) (?!look\b|sound\b|seem\b)|why (?:do|does|is|are|did|would|can't|won't|isn't)\b|what (?:are|were) (?:the|some|all)\b|plan (?:my|a|the|out)|write (?:me )?(?:a|an|the|some)\b(?! note\b| line\b)|draft|recipe|story|poem|tips|advice on|teach me|help me (?:understand|with|figure|plan|write|decide))\b|詳しく|説明して|教えて.{8,}|なぜ|どうして|まとめて|比較/i;

/** A plain greeting, a hello or goodnight. */
const GREETING =
  /^(?:hi+|hello+|hey+|heya|hiya|yo|sup|howdy|what'?s up|wh?at'?s good|how(?:'s| is) it going|how are (?:you|u)(?: doing)?|how(?:'re| are) you|you there|are you (?:there|up|around|awake)|good (?:morning|afternoon|evening|night)|morning|evening|night|gm|gn|nighty? night|i'?m (?:back|home)|おはよう|こんにちは|こんばんは|ただいま|おやすみ|やあ|もしもし)(?![\p{L}\p{N}])/iu;

/** A short acknowledgement, thanks, yes or no. */
const ACK =
  /^(?:ok(?:ay)?|k|kk|cool|nice|great|good|awesome|perfect|sweet|lovely|thanks?|thank you(?: so much)?|thx|ty|got it|gotcha|sure|yes|yeah|yep|yup|ya|no|nope|nah|alright|all right|right|fine|lol|lmao|haha+|hehe+|hmm+|mhm|oh|ah|i see|makes sense|fair|true|exactly|indeed|bye|see (?:you|ya)|later|never ?mind|no worries|it'?s fine|that'?s fine|go ahead|do it|done|うん|はい|ええ|ありがとう|了解|わかった|いいよ|そうだね|そっか|なるほど|いいえ|ううん|バイバイ|またね)(?![\p{L}\p{N}])/iu;

/** Starts like a yes-or-no question. */
const YES_NO =
  /^(?:is|are|am|was|were|do|does|did|can|could|will|would|should|shall|may|might|have|has|had|isn't|aren't|don't|doesn't|didn't|can't|won't|wouldn't|haven't|hasn't)\b/i;
/** Wants an opinion or a decision: more than a yes or a no. */
const OPINION = /\b(?:did you know|do you think|what do you think|should i|would you rather|how do you feel|what would you|your (?:opinion|take|thoughts)|recommend)\b/i;

/** A short wh-question. */
const QUICK =
  /^(?!what'?s up\b)(?:what(?:'s| is| was| are|s)?|when(?:'s| is| was)?|where(?:'s| is| are)?|who(?:'s| is| was| are)?|which|whose|how (?:many|much|long|old|far|late|early|big|often)|what time|any)\b|^(?:何|なに|いつ|どこ|誰|だれ|いくら|何時)/i;

/** Asks for something done: open, play, set, remind, note, move. */
const DO =
  /^(?:please\s+)?(?:(?:can|could|would|will) (?:you|u) (?:please |just |go ahead and |try (?:to )?(?:and )?)?)?(?:go ahead and |please )?(?:open|close|quit|force quit|launch|start|stop|play|pause|resume|skip|next|mute|unmute|set|turn|switch|put|move|arrange|tile|maximi[sz]e|minimi[sz]e|resize|show|hide|bring|remind|note|jot|write down|add|remove|delete|cancel|save|remember|forget|copy|paste|send|call|text|check|look|find|search|pull|fetch|get|run|queue|confirm|try|lower|raise|increase|decrease|bring down|bring up|dim|make it|change|rename|mark|clear)\b/i;

/** "Can you tell me…", "can you see…": a question in a request's clothes. */
const TELL = /^(?:(?:can|could|would) (?:you|u) (?:please |just )?(?:tell|show|see|hear|read|remind me what|let me know))\b/i;
/** "Can you …" with anything else: something to do. */
const ASKS_DONE = /^(?:please |(?:can|could|would|will) (?:you|u) (?:please |just |go ahead and )?)(?!be\b|remember when\b)[a-z]+/i;

/** The owner sounds low, hurt, scared or tender: no length line; the care rules and her own voice decide. */
const FEELING =
  /\b(?:i(?:'m| am)? (?:so |really |kind of |kinda |a (?:bit|little) |little )?(?:sad|lonely|tired|exhausted|stressed|anxious|nervous|scared|afraid|worried|upset|angry|mad|hurt|bored|down|low|overwhelmed|burn(?:ed|t) out|frustrated|heartbroken|happy|excited|proud)(?! to\b)|i feel|feeling|miss (?:you|him|her|them|my)|love you|like you|hate (?:my|myself|this)|bad day|rough day|long day|broke up|passed away|died|crying|cry|can't sleep|heart)\b|寂しい|悲しい|つらい|辛い|怖い|疲れ|泣|好き|大好き|会いたい/i;

/** The owner points back at something said or kept before: earlier topics and memories are fair game. */
const REFERS_BACK =
  /\b(?:remember|recall|last time|earlier|before|yesterday|the other day|we (?:talked|spoke|discussed)|you (?:said|told|mentioned)|i (?:said|told you|mentioned)|as (?:i|you) said|that thing|what do you know about me|about me|my (?:tasks?|to-?dos?|list|plans?|memories)|anything (?:new|else)|catch me up|what did (?:i|we))\b|覚えて|前に|この前|さっき|昨日/i;

function plainMessage(text: string): string {
  return text.trim().replace(VOCATIVE, "").replace(FILLER, "").replace(/\s+/g, " ").trim();
}

function wordCount(text: string): number {
  return (text.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).length;
}

/** Japanese has no spaces: about two and a half characters a word. */
function sizeOf(text: string): number {
  const cjk = (text.match(/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/gu) ?? []).length;
  return wordCount(text.replace(/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/gu, " ")) + Math.ceil(cjk / 2.5);
}

/**
 * The shape of the turn, from the owner's newest message alone. A hint for
 * length, not a verdict: anything heavy, tender or unclear falls to "emotional"
 * or "chat", which keep her usual range.
 */
export function turnShape(ownerText: string): TurnShape {
  const raw = ownerText.trim();
  if (!raw) return "chat";
  if (heavyPersonalNews(raw) || distressed(raw) || panicking(raw)) return "emotional";
  const text = plainMessage(raw);
  const size = sizeOf(text || raw);
  if (DETAIL.test(raw) || size > 60 || raw.includes("```") || raw.split("\n").length > 4) return "detail";
  if (FEELING.test(raw)) return "emotional";
  // "Ellie you there??", "amy you??": a name and a word or two is a hello.
  const called = VOCATIVE.test(raw.trim());
  if (!text || (called && sizeOf(text) <= 2 && !ACK.test(text))) return "greeting";
  if (GREETING.test(text) && sizeOf(text.replace(GREETING, "").replace(/^[\s,!.?]+/, "")) <= 2) return "greeting";
  if (ACK.test(text) && size <= 5) return "ack";
  if (TELL.test(text)) return "quick";
  if (DO.test(text) || ASKS_DONE.test(text)) return "instruction";
  if (OPINION.test(raw)) return "chat";
  if (YES_NO.test(text) && size <= 16) return "yesno";
  if (QUICK.test(text) && size <= 16) return "quick";
  return "chat";
}

/**
 * The trailing line that sets her length for this turn; null where her usual range stays (feelings, detail asked for).
 * `chimeIn`: someone in the cast already answered this message, and she's adding her own line after them.
 */
export function shapeLine(shape: TurnShape, args: { chimeIn?: boolean } = {}): string | null {
  if (args.chimeIn && shape !== "emotional" && shape !== "detail") {
    return "Length this turn: someone already answered them, so add only what's yours, in a line or two. Don't repeat or sum up what the others said, and don't bring in a new topic.";
  }
  switch (shape) {
    case "greeting":
      return "Length this turn: it's a greeting. Greet them back in one short sentence, two at most, in your own voice. No catch-up on earlier topics, no rundown of what you can do.";
    case "ack":
      return "Length this turn: they're just acknowledging. A few words or one short sentence back. Don't restate what was said, and add nothing new: no extra facts, offers or follow-up plans.";
    case "yesno":
      return "Length this turn: a yes-or-no question. Answer it in your first few words, then at most one short sentence more, only if it really helps.";
    case "quick":
      return "Length this turn: a quick question. Give just the answer, in one or two sentences: no background, workarounds or extras they didn't ask for.";
    case "instruction":
      return "Length this turn: they asked for something done. Do it, then say so in a few words. Don't explain how, and don't offer more.";
    case "chat":
      return "Length this turn: conversation. One to three sentences that answer what they said. Don't add facts, tips or topics they didn't bring up.";
    case "detail":
      return "Length this turn: they asked for detail, so give what they asked for in full, without preamble, padding or a recap at the end.";
    case "emotional":
      return null;
  }
}

/**
 * The model's output cap for the turn, with headroom: a cap is a backstop for
 * runaway replies, never the length target (that's `shapeLine`). Tool calls
 * count against it too, so a note's text or a connector call always fits;
 * thinking turns keep their own larger caps (anthropic.ts).
 */
export function replyTokenCap(shape: TurnShape, ownerText: string): number {
  // Whatever they dictate may be copied into a tool call (a note, a calendar event).
  const dictated = Math.ceil(ownerText.length / 2);
  switch (shape) {
    case "greeting":
    case "ack":
    case "yesno":
    case "quick":
      return 1024;
    case "instruction":
      return Math.min(4096, 1536 + dictated);
    case "chat":
      return Math.min(4096, 1536 + dictated);
    case "detail":
    case "emotional":
      return 4096;
  }
}

// ---------- words ----------

const STOP = new Set(
  (
    "the and for you your are was were with that this what when where which who why how can could would should will have has had not but all any just like about into from they them their there then than its it's i'm i've i'd i'll me my mine our ours she her his him also very really okay yeah yes no hey " +
    "one two some more most much many other others only even still well back here now right going get got let make made want need know think say said tell told see look way thing things time today tonight day bit lot little sure fine good great nice " +
    "been being does did done doing don't didn't won't can't isn't aren't that's what's there's here's you're you've we're they're let's hmm mm mhm huh ugh ooh"
  ).split(" "),
);

/** A word reduced to a rough stem: "games", "gaming" and "game" meet. */
function stem(word: string): string {
  let w = word.toLowerCase().replace(/[’']s$/, "").replace(/[’']/g, "'");
  if (w.length > 5) w = w.replace(/(?:ing|ed|es)$/, "");
  if (w.length > 4) w = w.replace(/s$/, "");
  if (w.length > 4) w = w.replace(/e$/, "");
  return w;
}

/** The words of a text that carry its topic: four letters or more, not filler, stemmed. Japanese runs give their 2-character pieces. */
export function topicWords(text: string): Set<string> {
  const out = new Set<string>();
  for (const raw of text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}'’_-]*/gu) ?? []) {
    if (/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u.test(raw)) {
      const chars = [...raw].filter((ch) => /[\p{Script=Katakana}\p{Script=Han}]/u.test(ch));
      for (let i = 0; i + 2 <= chars.length; i += 1) out.add(chars.slice(i, i + 2).join(""));
      continue;
    }
    if (raw.length < 4 || STOP.has(raw)) continue;
    out.add(stem(raw));
  }
  return out;
}

// ---------- what she remembers ----------

/** Preference keys that are who they are: always in front of her. */
const ALWAYS_KEYS = new Set(["name", "pronouns", "language"]);

/**
 * Words that bring a kind of memory into play though they share no word with it: "what's for dinner"
 * needs "food.avoid" (an allergy), "put something on" needs "music.likes". Keyed by the memory key's
 * first part, or by a word in the memory itself.
 */
const TOPIC_TRIGGERS: { memory: RegExp; asked: RegExp }[] = [
  {
    memory: /^(?:food|diet|drink)\b|allerg|vegan|vegetarian|halal|kosher|gluten|lactose|\bdiet\b/i,
    asked: /\b(?:food|eat|eating|ate|dinner|lunch|breakfast|brunch|snack|meal|cook|cooking|recipe|hungry|restaurant|order|takeout|takeaway|delivery|drink|coffee|tea|bake|baking|grocer(?:y|ies)|menu|dish|cuisine)\b|食べ|ご飯|ごはん|料理|お腹|飲み/i,
  },
  {
    memory: /^music\b/i,
    asked: /\b(?:music|song|songs|play|playing|listen|listening|playlist|album|artist|band|spotify|tune|tunes|put (?:something|some|a song) on)\b|音楽|曲|歌/i,
  },
  {
    memory: /^schedule\b|\bsleep/i,
    // Not "tonight" or "the evening": on 14 Dec "what's the plan for tonight?" brought back their peak hours unasked.
    asked: /\b(?:sleep|sleeping|bed|bedtime|wake|waking|alarm|schedule|routine|peak hours?)\b|寝|起き/i,
  },
];

/** The owner points back at something earlier or kept: older topics and memories are fair game this turn. */
export function refersBack(ownerText: string): boolean {
  return REFERS_BACK.test(ownerText);
}

/**
 * Of what the house recalled for this turn, what she's shown: who they are, rows
 * this turn must see (`include`), and rows that share a topic word with the
 * message (or the lines a yes answers). With the owner pointing back ("remember…",
 * "my tasks", "what did we…"), everything recalled. Before 14 Dec every active
 * preference, every open task and the newest developments went into every
 * turn, and an old like or plan came up in replies about something else.
 */
export function relevantMemories(memories: Memory[], recallText: string, args: { include?: number[]; ownerText?: string } = {}): Memory[] {
  const owner = args.ownerText ?? recallText;
  if (refersBack(owner)) return memories;
  const asked = topicWords(recallText);
  const include = new Set(args.include ?? []);
  // "done with the boiler", "finished it", "what's left": tasks are what's being talked about.
  const taskTalk = /\b(?:tasks?|to-?dos?|done|finished|completed|left to do|open items?)\b/i.test(owner);
  return memories.filter((memory) => {
    if (include.has(memory.id)) return true;
    if (memory.kind === "preference" && memory.key && ALWAYS_KEYS.has(memory.key)) return true;
    if (memory.kind === "task" && taskTalk) return true;
    const words = topicWords(`${memory.content} ${(memory.key ?? "").replace(/[._]/g, " ")}`);
    for (const word of words) if (asked.has(word)) return true;
    // A key or a word names the topic too ("food.avoid" for "what should I cook?").
    return TOPIC_TRIGGERS.some((topic) => (topic.memory.test(memory.key ?? "") || topic.memory.test(memory.content)) && topic.asked.test(recallText));
  });
}

// ---------- not saying it twice ----------

/** Sentence ends: Latin and Japanese punctuation, or a line break. */
const SENTENCE_END = /[.!?…]+["”’)\]」』]*(?=\s|$)|[。！？]+[」』）]*|\n/g;

export function splitSentences(text: string): string[] {
  const out: string[] = [];
  let start = 0;
  for (const match of text.matchAll(SENTENCE_END)) {
    const end = match.index + match[0].length;
    const sentence = text.slice(start, end).trim();
    if (sentence) out.push(sentence);
    start = end;
  }
  const rest = text.slice(start).trim();
  if (rest) out.push(rest);
  return out;
}

/** Words for comparing sentences: every word, lowercased, apostrophes kept ("what's", "mind"). Japanese counts by character pairs. */
function echoWords(sentence: string): string[] {
  const out: string[] = [];
  for (const raw of sentence.toLowerCase().replace(/[’‘]/g, "'").match(/[\p{L}\p{N}][\p{L}\p{N}'-]*/gu) ?? []) {
    if (/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u.test(raw)) {
      const chars = [...raw];
      for (let i = 0; i + 2 <= chars.length; i += 1) out.push(chars.slice(i, i + 2).join(""));
      continue;
    }
    out.push(raw.length > 4 ? raw.replace(/s$/, "") : raw);
  }
  return out;
}

/** A sentence she said before, as its words, for `echoes`. */
export type EarlierLine = { words: Set<string>; size: number };

/** The sentences of recent replies (oldest first), each as its words; very short ones ("Mm.", "Hmph.") never count. */
export function earlierLines(replies: string[], names: string[] = []): EarlierLine[] {
  const own = new Set(names.map((name) => name.toLowerCase()));
  return replies.flatMap((reply) =>
    splitSentences(reply).flatMap((sentence) => {
      const words = echoWords(sentence).filter((word) => !own.has(word));
      return words.length >= 4 ? [{ words: new Set(words), size: words.length }] : [];
    }),
  );
}

/**
 * Says again, nearly word for word, a sentence from a recent reply: at least
 * four words, and nearly all of both sentences shared (her own name aside): a
 * description of the same thing in other words ("One: TextEdit on the left half…"
 * after "TextEdit is on the left…") stays. Tighter
 * than a tool round's `repeatsHeard`: a short line inside a long one isn't an
 * echo across turns ("I'm right here." after "I'm right here, and I'm not going anywhere tonight." stays).
 */
export function echoes(sentence: string, earlier: EarlierLine[], names: string[] = []): boolean {
  const own = new Set(names.map((name) => name.toLowerCase()));
  const words = echoWords(sentence).filter((word) => !own.has(word));
  if (words.length < 4) return false;
  const mine = new Set(words);
  return earlier.some((line) => {
    let shared = 0;
    for (const word of mine) if (line.words.has(word)) shared += 1;
    return shared >= 4 && shared / Math.max(mine.size, line.words.size) >= 0.85;
  });
}

/**
 * An open sentence that could still turn out to be an echo: so far, most of its words are in one recent
 * line. Only those are held back while she speaks; every other sentence streams as it comes.
 */
export function mayEcho(open: string, earlier: EarlierLine[], names: string[] = []): boolean {
  const own = new Set(names.map((name) => name.toLowerCase()));
  // The last word may be half-typed: judge the words that are done.
  const words = echoWords(open.replace(/[\p{L}\p{N}'-]+$/u, "")).filter((word) => !own.has(word));
  if (!words.length) return true;
  const mine = new Set(words);
  return earlier.some((line) => {
    let shared = 0;
    for (const word of mine) if (line.words.has(word)) shared += 1;
    return shared / mine.size >= 0.75;
  });
}

/**
 * The hub's line against repeats and stale topics, for a calm turn. It names no earlier lines: on 14 Dec a
 * list of "lately said" lines to avoid pulled those very topics (an umbrella, a landlord note) back into replies.
 */
export function focusLine(args: { refersBack: boolean }): string {
  const older = args.refersBack
    ? ""
    : " Answer their newest message: don't bring up earlier topics from this chat, or what you remember about them, unless it's about that.";
  return `[context] Say each thing once: never repeat a sentence you or the others already said in this chat.${older}`;
}

/**
 * Said with a tool's result on a short turn: what came back can pull a long answer out of her (a status
 * dump, a workaround for a calendar that didn't open), far from the length line. Null where length is hers.
 */
export function toolRoundLength(shape: TurnShape): string | null {
  return shape === "detail" || shape === "emotional" ? null : "Keep your answer to what they asked, in a sentence or two: no extra readings, workarounds or offers.";
}

/** They ask to hear something again ("say that again", "what did you say?"): her own words may be repeated. */
const ASKS_REPEAT =
  /\b(?:repeat|say (?:that|it|this) again|again\?|come again|pardon|what (?:did|was|were) (?:you|she|he|they|nef|yuri|ellie|amy|sunny)\b[^?]*\b(?:say|said|saying)|what was the (?:first|last) thing|read (?:it|that) (?:back|again))\b|もう一回|もう一度|何て言った/i;

export function asksRepeat(ownerText: string): boolean {
  return ASKS_REPEAT.test(ownerText);
}

/**
 * They ask nearly the same thing they asked a moment ago ("how do I look?" twice, the same two-options
 * question again): the same answer is the right one, so nothing is dropped as an echo.
 */
export function asksAgain(ownerText: string, previousOwner: string[]): boolean {
  const mine = new Set(echoWords(ownerText));
  if (mine.size < 3) return false;
  return previousOwner.some((before) => {
    const theirs = new Set(echoWords(before));
    let shared = 0;
    for (const word of mine) if (theirs.has(word)) shared += 1;
    return shared >= 3 && shared / Math.min(mine.size, theirs.size) >= 0.7;
  });
}

/** Asks for their yes, or says what waits on it: a consent question stands however often it's asked. */
const ASKS_CONSENT = /\b(?:should i|shall i|want me to|do you want me|okay to|ok to|go ahead|say (?:yes|the word)|your yes|waiting on you|confirm)\b/i;

/**
 * The backstop's test for one finished sentence of her reply: it echoes one from
 * the recent replies, and it isn't something that must stand even when said
 * before: a pointer to real help, a question asking for their yes, a number or
 * time (an answer asked for again), or quoted words (a title, a read-back, a note).
 */
export function dropsAsEcho(sentence: string, earlier: EarlierLine[], names: string[] = []): boolean {
  if (!earlier.length || HELP_SAID.test(sentence) || ASKS_CONSENT.test(sentence) || /\d/.test(sentence) || /["“”「」『』]/.test(sentence)) return false;
  return echoes(sentence, earlier, names);
}
