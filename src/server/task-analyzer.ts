/**
 * Picks the model tier for a companion on "auto" (Amethyst): the fast model
 * (Haiku) unless the owner's message is real, heavy work that needs the deep
 * one (Sonnet). Local rules only: no model call, no added latency.
 *
 * Order, first match wins:
 *  1. The owner asks for the cheaper/faster or the best model in this message.
 *  2. The thread is a long session (the owner's toggle): deep.
 *  3. An earlier model ask: one meant for the whole chat ("from now on")
 *     holds until the owner asks otherwise; a one-off covers their next few
 *     messages, and a fresh clear task outranks a one-off cheap ask.
 *  4. This message (or the job another companion handed her) scores as work.
 *  5. A follow-up to a task she just answered on the deep model stays deep.
 *     Substantive ones (results, errors, the task's own words) always do;
 *     filler ("ok", "go on") does at most MAX_STICKY times in a row.
 *  6. Otherwise fast; with a little thinking when the message touches her
 *     lane, asks for writing or an explanation, is a personal moment, or is
 *     a ダジャレ.
 */

import { looksLikeJoke } from "./appraisal.ts";
import { isMostlyJapanese } from "./turn-context.ts";

export type ModelTier = "fast" | "deep";

export type RecentTurn = {
  /** "owner" for the owner's messages, otherwise the companion's id. */
  speaker: string;
  text: string;
  /** The tier the reply ran on; owner messages have none. */
  tier?: ModelTier | null;
};

export type TaskAnalysisInput = {
  /** The owner's message this turn answers. */
  message: string;
  /** Who is answering: stickiness follows her own previous replies. */
  speakerId: string;
  /** The thread before this message, oldest first. */
  recent: RecentTurn[];
  /** How she came on stage; a summon reason from another companion can be a real job. */
  arrival?: { reason: string; calledByOwner?: boolean } | null;
  longSession: boolean;
  locale: "en" | "jp";
};

export type TaskAnalysis = {
  tier: ModelTier;
  /**
   * "light": a fast reply that thinks a little first. Personal moments
   * (Haiku without it took compliments as a cue to offer work and showed no
   * jealousy) and anything that touches her lane or asks for writing.
   */
  think?: "light";
  /** Short and human: shown in the Logs panel. */
  reason: string;
  /** The message's own work score (DEEP_AT or more reads as work). */
  score: number;
};

/** A message scoring this or more needs the deep model. */
export const DEEP_AT = 3;
/** Follow-ups in a row that may stay deep without fresh work signals. */
export const MAX_STICKY = 3;
/** How many of the owner's last messages a one-off model request covers. */
const OVERRIDE_WINDOW = 4;

/** Strong terms score 2, weak (everyday) ones 1; a symptom ("keeps failing with…") scores like a strong term. */
type Weighted = { name: string; strong: RegExp; weak?: RegExp; symptom?: RegExp };

/** Work topics in her lane. Strong terms score 2, weak (everyday) ones 1. */
const DOMAINS: Weighted[] = [
  {
    name: "data",
    strong:
      /\b(migrat\w*|schemas?|databases?|postgres\w*|sqlite|mysql|mongo\w*|backups?|restor(e|ing)|replicat\w*|data ?loss)\b|マイグレ|移行|データベース|スキーマ|バックアップ|復元/i,
    weak: /\b(db|tables?|lose (any|all|the)? ?data|losing (anything|data))\b|テーブル/i,
  },
  {
    name: "money",
    strong:
      /\b(financ\w*|tax(es)?|invoices?|budget\w*|invest\w*|loans?|mortgage|salary|payroll|revenue|expenses?|accounting|stocks?|crypto|debts?|retirement|401k|capital gains|cash ?flow|pricing)\b|税金|確定申告|投資|予算|請求書|給料|ローン|経費|資産|節税|年金|売上/i,
    weak: /\b(money|bank|savings|refund|bills?|rent|costs?)\b|お金|口座|株/i,
  },
  {
    name: "legal",
    strong:
      /\b(legal(ly)?|contracts?|lease|lawyers?|lawsuit|liabilit\w*|nda|terms of service|gdpr|compliance|visa|immigration|clauses?|custody)\b|契約|法律|弁護士|訴訟|規約|ビザ|在留|法的/i,
  },
  {
    name: "irreversible",
    strong:
      /\b(drop (the |a )?(table|database|column)|wipe|purge|rm -rf|force[- ]push|truncate|irreversibl\w*|can'?t be undone|cannot be undone|permanently|production|prod)\b|本番|元に戻せない|取り消せない|初期化/i,
    weak: /\b(delete|deleting|erase|overwrite)\b|消したい|削除|消す|上書き/i,
  },
  {
    name: "code",
    strong:
      /\b(python|javascript|typescript|react|use(effect|state|memo)|npm|yarn|pnpm|node(\.js)?|sql|api|apis|endpoints?|regex(es)?|docker|kubernetes|k8s|graphql|webpack|vite|kotlin|golang|repo(sitory)?|ci pipeline|compil(er|ing|ation)|bash|shell script)\b|エンドポイント|クエリ/i,
    // Everyday words too ("the script for my speech", "a git hoodie"): one point, not two.
    weak: /\b(code|coding|app|build|tcp|http|network(ing)?|protocols?|server|functions?|scripts?|quer(y|ies)|components?|git|pipelines?)\b|コード|アプリ|サーバー|スクリプト|関数/i,
  },
  {
    name: "research",
    strong: /\b(research|alternatives|evaluate|benchmark\w*|which (one )?(is better|should (i|we)))\b|調べて|リサーチ|どっちがいい|どちらがいい|違いは/i,
  },
  {
    name: "planning",
    strong:
      /\b(architect\w*|system design|design doc|roadmap|refactor\w*|scalab\w*|infrastructure|roll[- ]?(out|back)|downtime|strategy|plan(ning)? (out |the |our |a )(?!(weekend|trip|party|date|dinner|day|night|evening|holiday|vacation|birthday)\b)|move (our|my|the) \w+ (from|to))\b|設計|アーキテクチャ|計画|リファクタ|インフラ|戦略|ロードマップ/i,
    weak: /\b(deploy\w*|spec|plan)\b|デプロイ/i,
  },
  {
    name: "debugging",
    strong:
      /\b(debug\w*|stack ?trace|traceback|exceptions?|segfault|memory leak|race condition|deadlock|regression|failing tests?)\b|デバッグ|例外/i,
    // A concrete symptom, even without code: "how do I fix this bug where login fails after…", "why does X crash when…".
    symptom:
      /\bhow (do|can|should|would) (i|we) fix\b|\bwhy (does|is|do|did|would|won'?t|doesn'?t|isn'?t|can'?t)\b[^.?!]{0,80}\b(crash\w*|fail\w*|break\w*|broken|hang(s|ing)?|freez\w*|errors?|throw\w*|tim(e|es|ing) out|leak\w*|not working)\b|\b(fails?|crash(es)?|breaks|hangs|freezes|throws|errors? out)\s+(when|after|on|if|whenever|every ?time)\b|(落ちる|エラーになる|動かない|失敗する)(のは)?(なんで|なぜ|どうして)|直し方|\b(keeps? (failing|crashing|breaking|timing out|erroring)|re-?renders? (forever|constantly|in a loop|endlessly)|infinite (loop|re-?render)|latency (doubled|tripled|spiked|jumped)|(failed|broke|crashed|is down) again|(failing|fails) with|went down|out of memory|timed out)\b|(遅い|重い)(理由|原因|のはなぜ)|また(落ちた|失敗した)/i,
    weak: /\b(bugs?|errors?|crash\w*|logs)\b|バグ|エラー|クラッシュ|落ちる|ログ|動かない/i,
  },
];

/** The owner wants her to think hard: enough on its own. */
const DEPTH_ASK =
  /\b(think (it|this|that) (through|over)|deep[- ]?dive|dig into|in detail|step[- ]by[- ]step|thorough(ly)?|compar(e|ing|ison)|pros and cons|trade-?offs?|weigh (up )?(the |my |our )?options|analy[sz](e|is|ing)|break (it|this|that) down|full plan|detailed)\b|\b(think|go|look|check|plan|read|consider|review)\w*\b[^.?!]{0,24}\bcarefully\b|詳しく|比較|慎重に|じっくり|ちゃんと考えて|よく考えて|分析|メリットとデメリット|徹底的に|段階的に|本気で考えて/i;

/** Asking for something to be done or answered. */
const INTENT =
  /[?？]|\b(how (do|should|can|would|could) (i|we)|where do (we|i) (start|begin)|what'?s the (best|right|safest) way|help me|can you|could you|should (i|we)|walk me through|figure out|let'?s|i need to|we need to|need help|is it (safe|okay|ok)|please)\b|どう|教えて|手伝って|したい|べき|方法|かな|ですか|ますか|ください|お願い|大丈夫|作って|書いて|直して|調べて/i;
/** A request, said as a voice transcript would: no question mark, just the verb. */
const REQUEST =
  /(^|[,.!;:、。]\s*|\b(now|please|just|then|so|and)\s+)(write|build|make|create|draft|explain|migrate|move|set up|fix|check|review|plan|compare|calculate|summari[sz]e|look (at|over|into)|go (over|through)|figure out|refactor|debug|deploy|translate)\b|\b(write|build|make|create|draft) me\b|\bexplain (how|why|what)\b|作って|書いて|直して|教えて|まとめて|調べて/i;
/** Asking for writing or an explanation: fast is fine, a little thought helps. */
const WRITE_OR_EXPLAIN = /\b(write|draft|explain|summari[sz]e|translate|rewrite)\b|書いて|説明して|まとめて|翻訳/i;

/** Warmth, thanks, praise: social, not a job, even when a work word appears. */
const SOCIAL =
  /\b(thanks|thank you|thx|you'?re (so |really |just )?(good|great|amazing|brilliant|the best|sweet|cute)|love you|crush|miss(ed)? you|haha+|lol|lmao|good ?night|went (perfectly|great|well|smoothly)|proud of (you|me)|amazes me)\b|ありがとう|すごいね|好き|大好き|おやすみ|さすが|うまくいった|助かった|かわいい/i;

/**
 * Personal moments that read flat on the fast model without a little thought.
 * Second person or her name as the subject: "my favourite colour", "a crush
 * of data", "I missed you on the call" and 寿司が好き are not moments.
 */
const MOMENT =
  /\b(you'?re (so |really |just |honestly |the )?(good|great|amazing|brilliant|best|the best|sweet|cute|wonderful|lovely|smart|clever|adorable)|you (amaze|impress) me|amazes me|(a |my )?crush on you|i (really )?(love|like|adore) you|i miss(ed)? you(?!\s+(on|at|in|during)\b)|i'?m (so )?proud of you|(amy|amethyst),? you'?re)\b|(あなた|君|きみ|アミー|エイミー)(が|のこと)?(大)?好き|^\s*(大)?好き(だよ|です)?[。！!〜ー]*\s*$|好きだよ|かわいいね$|会いたかった|さすが(アミー|エイミー|だね)|(あなた|君|きみ|アミー|エイミー)(は|って)[^。？！]{0,12}(すごい|天才|優しい)/i;
/** The owner praising one of the other companions by name (a jealousy moment). */
const PRAISE_OTHER =
  /\b(nef|nefarith|yuri|capella|ellie|sonora|sunny)\b[^.?!]{0,60}\b(amazing|great|sweet|the best|so good|wonderful|brilliant|lovely|favou?rite|incredible|perfect)\b|\b(nef|nefarith|yuri|capella|ellie|sonora|sunny)\b[^?!]{0,100}\bshe(\'s| is| was|\'s been| has been)\s+(so |really |just |honestly |the )?(amazing|great|sweet|best|so good|wonderful|brilliant|lovely|incredible|perfect)\b|(ネフ|ユリ|エリー|カペラ|サニー|ソノラ)[^。？！]{0,30}(すごい|最高|優しい|好き|完璧)/i;

/** Whether a fast reply should think a little first. */
export function personalMoment(text: string): boolean {
  return MOMENT.test(text) || PRAISE_OTHER.test(text);
}

/** The owner says it doesn't need much. */
const LIGHT_ASK =
  /\b(quick(ly)?|don'?t need it perfect|rough(ly)?|ballpark|off the top of your head|tl;?dr|short answer|in a word|briefly)\b|ざっくり|簡単に|手短に|さっと|ちょっとだけ/i;

/** Chat that ends a task thread: greetings, feelings, thanks. */
const CHAT =
  /\b(hi|hey|hello|morning|good ?night|night|bye|thanks|thank you|lol|haha+|love|cute|sweet|miss you|hugs?|tired|sad|happy|feel(ing)?|cry(ing)?|crush|kiss|great job|well done)\b|ありがとう|おやすみ|おはよう|好き|かわいい|疲れた|寂しい|嬉しい|悲しい|笑|ｗ/i;

/** A short reply that keeps the task going ("ok and option 2?", "go on", "what about the cost?"). */
const FOLLOW_UP =
  /[?？]|^\s*(and|but|so|ok(ay)?|yes|yeah|yep|sure|right|then|wait|why|which|go ahead|do it)\b|\b(what about|how about|and if|what if|go on|continue|keep going|next( step)?|option \w+|step \w+|the (first|second|third|last|other) one|how much|how long)\b|続けて|それで|じゃあ|次は|他には|なんで|どうして|それって|^\s*で[、？?]|案|いくら|どれくらい|^\s*(うん|はい|いいよ|お願い)/i;

/** A message reporting what happened when they tried it. */
const REPORTS_RESULT =
  /\b(i ran|ran it|i tried|tried it|it (printed|prints|says|said|shows|showed|returned|returns|gave|gives|threw|throws|failed|fails|worked|works|didn'?t work|doesn'?t work)|got (an? |some )?(error|warning|exception)s?|printed|warnings?|output|(error|exit) code)\b|実行した|やってみた|出た|出てきた|エラー(が|に)|警告/i;
/** A question said without its question mark: voice transcripts drop it. */
const SPOKEN_QUESTION = /^\s*(does|do|is|are|can|could|would|will|should|what|how|where|when|which|why)\b/i;

/** Words that tie a short message to the task even with a "thanks" in it. */
const TASK_CUE =
  /\b(what about|how about|and if|what if|go on|continue|keep going|next step|option \w+|step \w+|how much|how long|the cost)\b|続けて|次は|案|いくら|どれくらい/i;

/** A model ask names a model, or a model/brain/mode: "try the best ramen place" and "use the fast lane" don't count. */
const ASK_VERB = String.raw`\b(use|using|switch(ing)? (to|back to)|go (back )?(with|to)|stick (to|with)|try|run (on|with)|answer (with|on))\s+(the\s+|a\s+|your\s+|my\s+)?`;
const ASK_CHEAP = new RegExp(
  String.raw`${ASK_VERB}((cheap(er|est)?|fast(er|est)?|quick(er)?|small(er)?|light(er)?|budget)\s+(model|brain|mode)|haiku)\b|\b(cheap|budget) mode\b|(安い|軽い|速い|安めの|安価な)モデル|ハイク(で|を使|にして)`,
  "i",
);
const ASK_BEST = new RegExp(
  String.raw`${ASK_VERB}((best|smartest|strongest|biggest|big|deep|full[- ]power|top)\s+(model|brain|mode)|sonnet)\b|\bfull[- ]power mode\b|一番(いい|賢い|強い)モデル|(賢い|最強の|上位の)モデル|ソネット(で|を使|にして)`,
  "i",
);

/** The owner wants the model choice kept for the whole chat, not just a moment. */
const ASK_PERSISTS =
  /\b(from now on|for (this|the rest of (this|the)) (chat|conversation|session)|for the rest|for today|always|until i say otherwise)\b|ずっと|これからは|今後|この(チャット|会話)(は|では|の間)/i;

/** Hub reasons that say how she was called, not what the job is. */
const GENERIC_ARRIVAL = /^(called by name|asked together|owner cast strip|personality check)$/i;

/** Counts Japanese and Chinese characters double: they carry more per character. */
function weightedLength(text: string): number {
  const cjk = text.match(/[぀-ヿ㐀-鿿]/g)?.length ?? 0;
  return text.length + cjk;
}

function modelAsk(text: string): ModelTier | null {
  // "Use the cheaper one, not the best" — whichever is asked for last wins.
  const cheap = text.search(ASK_CHEAP);
  const best = text.search(ASK_BEST);
  if (cheap < 0 && best < 0) return null;
  if (cheap < 0) return "deep";
  if (best < 0) return "fast";
  return cheap > best ? "fast" : "deep";
}

export type MessageScore = {
  score: number;
  signals: string[];
  /** Points from her lane's topics alone. */
  domain: number;
};

/** The message's own work score and what made it. */
export function scoreMessage(text: string, opts: { isTask?: boolean } = {}): MessageScore {
  const signals: string[] = [];
  let score = 0;
  const add = (points: number, name: string) => {
    score += points;
    signals.push(points > 0 ? `${name} +${points}` : `${name} ${points}`);
  };

  let domains = 0;
  // A clear topic of hers ("production", "migrate", "taxes") isn't cancelled by a "thanks" or a "quick".
  let strongTopic = false;
  for (const domain of DOMAINS) {
    const strong = domain.strong.test(text);
    strongTopic ||= strong;
    const points = strong || domain.symptom?.test(text) ? 2 : domain.weak?.test(text) ? 1 : 0;
    if (!points) continue;
    const capped = Math.min(points, 4 - domains);
    if (capped > 0) add(capped, domain.name);
    domains += capped;
  }

  if (DEPTH_ASK.test(text)) add(3, "asked to think it through");
  if (opts.isTask || INTENT.test(text) || REQUEST.test(text)) add(1, opts.isTask ? "handed a job" : "asks");

  const fenced = text.includes("```");
  const trace =
    /^\s+at .+[(:]\S+:\d+/m.test(text) || /Traceback \(most recent call last\)/.test(text) || /\b[A-Z]\w*(Error|Exception):/.test(text);
  if (fenced || trace) add(3, fenced ? "code" : "stack trace");

  const listLines = text.split("\n").filter((line) => /^\s*(?:[-*•・]|\d+[.)、])\s+\S/.test(line)).length;
  if (listLines >= 3) add(2, "list");

  const length = weightedLength(text);
  if (length > 800) add(3, "long paste");
  else if (length > 400) add(1, "long");

  const numbers = text.match(/\d[\d,.]*%?/g)?.length ?? 0;
  if (numbers >= 8) add(2, "numbers");
  else if (numbers >= 4) add(1, "numbers");

  const questions = text.match(/[?？]/g)?.length ?? 0;
  if (questions >= 3) add(2, "several questions");
  else if (questions === 2) add(1, "two questions");

  if (!strongTopic && SOCIAL.test(text)) add(-2, "social");
  if (!strongTopic && LIGHT_ASK.test(text)) add(-2, "light ask");

  return { score, signals, domain: domains };
}

type OwnerTurn = { owner: string; replies: Array<{ speaker: string; tier: ModelTier | null; text: string }> };

function ownerTurns(recent: RecentTurn[]): OwnerTurn[] {
  const turns: OwnerTurn[] = [];
  for (const entry of recent) {
    if (entry.speaker === "owner") turns.push({ owner: entry.text, replies: [] });
    else turns.at(-1)?.replies.push({ speaker: entry.speaker, tier: entry.tier ?? null, text: entry.text });
  }
  return turns;
}

const STOP_WORDS = new Set(
  "about after again also because before could does doing done first from have here into just like make more need only other really should some than that their them then there these they thing think this those through want what when where which while will with would your yours okay yeah sure".split(" "),
);

/** Task words: longer English words, and runs of kanji, katakana or Latin letters in Japanese. */
function taskWords(text: string): Set<string> {
  const words = text.toLowerCase().match(/[a-z][a-z0-9_.-]{3,}|[\u30a0-\u30ff]{2,}|[\u4e00-\u9fff]{2,}/g) ?? [];
  return new Set(words.filter((word) => !STOP_WORDS.has(word)));
}

/** Two or more task words in common, or one that's rare enough (a long or technical word). */
function sharesTaskWords(message: string, reply: string): boolean {
  if (!reply) return false;
  const theirs = taskWords(reply);
  const shared = [...taskWords(message)].filter((word) => theirs.has(word));
  return shared.length >= 2 || shared.some((word) => word.length >= 8 || /[0-9_.-]|^[\u30a0-\u9fff]{3,}$/.test(word));
}

/** A follow-up that carries the task forward on its own: results, errors, or the task's own words. */
function substantiveFollowUp(message: string, herReply: string): boolean {
  if (weightedLength(message) > 600) return false;
  return REPORTS_RESULT.test(message) || sharesTaskWords(message, herReply);
}

/** A short follow-up that keeps the task going without adding to it ("ok", "go on", "and option 2?"). */
function fillerFollowUp(text: string): boolean {
  if (weightedLength(text) > 160) return false;
  if (TASK_CUE.test(text)) return true;
  if (CHAT.test(text) || SOCIAL.test(text)) return false;
  return FOLLOW_UP.test(text.trim()) || SPOKEN_QUESTION.test(text);
}

type Sticky = { herReply: string; fillers: number };

/**
 * Her last reply, when it was a deep one, and how many filler follow-ups in a
 * row she has answered deep since the task started. The task starts at the
 * last message with fresh work signals, or else where her deep run began
 * (a job handed to her, a best-model ask): that turn never counts.
 */
function stickyState(turns: OwnerTurn[], speakerId: string): Sticky | null {
  const herLast = turns.at(-1)?.replies.find((reply) => reply.speaker === speakerId);
  if (herLast?.tier !== "deep") return null;
  let fillers = 0;
  let i = turns.length - 1;
  for (; i >= 0; i -= 1) {
    const her = turns[i].replies.find((reply) => reply.speaker === speakerId);
    if (her?.tier !== "deep") break;
    if (scoreMessage(turns[i].owner).score >= DEEP_AT) return { herReply: herLast.text, fillers };
    const before = i > 0 ? turns[i - 1].replies.find((reply) => reply.speaker === speakerId) : undefined;
    const startsRun = before?.tier !== "deep";
    if (startsRun) return { herReply: herLast.text, fillers };
    if (!substantiveFollowUp(turns[i].owner, before?.text ?? "")) fillers += 1;
  }
  return { herReply: herLast.text, fillers };
}

/** The most recent model ask that still applies: whole-chat ones until the owner asks otherwise, one-offs for a few messages. */
function standingAsk(turns: OwnerTurn[]): { tier: ModelTier; persists: boolean } | null {
  for (let back = 0; back < turns.length; back += 1) {
    const text = turns[turns.length - 1 - back].owner;
    const tier = modelAsk(text);
    if (!tier) continue;
    const persists = ASK_PERSISTS.test(text);
    // The newest ask decides; an expired one-off means nothing stands.
    return persists || back < OVERRIDE_WINDOW ? { tier, persists } : null;
  }
  return null;
}

function why(signals: string[]): string {
  return signals.filter((signal) => signal.includes("+")).join(", ");
}

export function analyzeTask(input: TaskAnalysisInput): TaskAnalysis {
  const { message, speakerId, recent, arrival, longSession } = input;
  const own = scoreMessage(message);

  const asked = modelAsk(message);
  if (asked) {
    return { tier: asked, reason: asked === "deep" ? "owner asked for the best model" : "owner asked for the cheaper model", score: own.score };
  }
  if (longSession) return { tier: "deep", reason: "long session", score: own.score };

  const turns = ownerTurns(recent);
  const standing = standingAsk(turns);
  // A fresh, clear task outranks a one-off "use the cheaper model"; a whole-chat one holds.
  if (standing && !(standing.tier === "fast" && !standing.persists && own.score >= DEEP_AT)) {
    const which = standing.tier === "deep" ? "the best model" : "the cheaper model";
    return { tier: standing.tier, reason: `owner asked for ${which} ${standing.persists ? "for this chat" : "earlier"}`, score: own.score };
  }

  if (own.score >= DEEP_AT) return { tier: "deep", reason: `task: ${why(own.signals)}`, score: own.score };

  // Another companion handed her a job ("plan the Postgres move"): that is the task.
  if (arrival && !arrival.calledByOwner && !GENERIC_ARRIVAL.test(arrival.reason.trim())) {
    const job = scoreMessage(arrival.reason, { isTask: true });
    if (job.score >= DEEP_AT) return { tier: "deep", reason: `handed a job: ${arrival.reason}`, score: Math.max(own.score, job.score) };
  }

  const sticky = stickyState(turns, speakerId);
  if (sticky) {
    if (substantiveFollowUp(message, sticky.herReply) && !(CHAT.test(message) && weightedLength(message) < 40)) {
      return { tier: "deep", reason: "follow-up to a deep task (results or the task's own words)", score: own.score };
    }
    if (fillerFollowUp(message)) {
      if (sticky.fillers < MAX_STICKY) {
        return { tier: "deep", reason: `follow-up to a deep task (${sticky.fillers + 1}/${MAX_STICKY})`, score: own.score };
      }
      return { tier: "fast", think: "light", reason: `follow-up, deep limit reached (${MAX_STICKY})`, score: own.score };
    }
  }

  const chat = own.signals.length ? `chat: ${own.signals.join(", ")}` : "chat";
  if (personalMoment(message)) return { tier: "fast", think: "light", reason: `${chat} (personal moment, light thinking)`, score: own.score };
  // English puns land on the fast model with the hub's joke hint alone; a ダジャレ's sound play
  // was misread even then, so those get a moment's thought (time to first words ~0.8s -> ~4s).
  if (looksLikeJoke(message) && isMostlyJapanese(message)) {
    return { tier: "fast", think: "light", reason: `${chat} (ダジャレ, light thinking)`, score: own.score };
  }
  // Near her lane or asking for writing: Haiku, but never with thinking off.
  if (own.domain > 0 || WRITE_OR_EXPLAIN.test(message)) {
    return { tier: "fast", think: "light", reason: `${chat} (light thinking)`, score: own.score };
  }
  return { tier: "fast", reason: chat, score: own.score };
}
