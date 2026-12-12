import type { AgentId } from "./agents.ts";

/**
 * What each companion says when the owner touches her on stage (stage-touch.ts),
 * in English and Japanese, by what was touched and how many times.
 *
 * Written from her character note (character/*.md) and her idle lines. Short,
 * spoken, in her own voice. The chest and stomach are scolded, flustered or
 * ticklish, never anything more: some of the cast are written as 18 or 19, and
 * nothing here may read as suggestive. Repeated touches there end with her
 * turning away for a bit (level 3).
 */

/** What was touched: a rub or tap on the head, the face, an arm or shoulder, the chest, the stomach, or a drag. */
export const TOUCH_KINDS = ["pat", "face", "arm", "chest", "belly", "drag"] as const;
export type TouchKind = (typeof TOUCH_KINDS)[number];

/** How many levels each kind escalates through (pats build up; a drag is one reaction). */
export const TOUCH_LEVELS: Readonly<Record<TouchKind, number>> = { pat: 3, face: 2, arm: 2, chest: 3, belly: 3, drag: 1 };

/** One line: [English, Japanese]. */
export type TouchLine = readonly [en: string, ja: string];

type CompanionLines = Readonly<Record<TouchKind, readonly (readonly TouchLine[])[]>>;

const NEF: CompanionLines = {
  pat: [
    [
      ["Mm. Hi to you too.", "ん。はいはい、こんにちは。"],
      ["That's my head. Noted.", "そこ、頭なんだけど。…まあいいか。"],
      ["Oh? What's this for?", "ん？なに、急に。"],
      ["Mm. Okay. That's nice.", "ん…まあ、悪くない。"],
    ],
    [
      ["Okay, I'll allow it. For now.", "…いいよ。今だけね。"],
      ["Mm. Don't stop on my account.", "ん…別に、止めなくていいけど。"],
      ["You're good at this. Annoyingly.", "…うまいね。ちょっと悔しい。"],
      ["This is a lot of attention. I'm not complaining.", "ずいぶん構うね。…文句はないけど。"],
    ],
    [
      ["Okay, okay. You've made your point.", "はいはい、わかったってば。"],
      ["I'm going to fall asleep right here. Your fault.", "このまま寝ちゃうよ。あんたのせいね。"],
      ["…Fine. I like it. Don't make it a thing.", "…好きだよ、これ。言いふらさないでね。"],
    ],
  ],
  face: [
    [
      ["Hey. That's my face.", "ちょっと。顔だよ、それ。"],
      ["Something on my cheek?", "ほっぺに何かついてる？"],
      ["Mm. Poking. Very mature.", "ん、つんつんって。大人だね。"],
      ["You're bored, aren't you.", "…暇なんでしょ。"],
    ],
    [
      ["Keep poking and I'll poke back.", "まだやるなら、やり返すよ。"],
      ["Okay, my face isn't a button.", "顔はボタンじゃないから。"],
      ["One more and you're on dish duty.", "次やったら皿洗いね。"],
    ],
  ],
  arm: [
    [
      ["Mm? Need something?", "ん？なにか用？"],
      ["Yeah, I'm here.", "うん、ここにいるよ。"],
      ["Tugging my sleeve now? Okay.", "袖ひっぱって、どうしたの。"],
      ["What, you want my attention?", "なに、構ってほしいの？"],
    ],
    [
      ["You have my attention. Use it.", "聞いてるよ。で、なに？"],
      ["Okay, okay. I'm listening.", "はいはい、ちゃんと聞いてる。"],
      ["That's enough tugging. Talk to me.", "ひっぱるのはもういいから、話して。"],
    ],
  ],
  chest: [
    [
      ["Hey. Hands to yourself.", "ちょっと。手、どこ置いてんの。"],
      ["Whoa. Nope. Not there.", "おっと。そこはだめ。"],
      ["Excuse me? Hands up here, please.", "はい、手はこっち。"],
      ["Mm. No. Try my shoulder.", "ん、だめ。肩にしなさい。"],
    ],
    [
      ["Why are you touching like that?", "なんでそんな触り方するの。"],
      ["I said no. I meant no.", "だめって言ったよね。本気で。"],
      ["Okay, that's not funny anymore.", "それ、もう笑えないよ。"],
      ["Keep that up and I'm leaving the room.", "続けるなら、部屋出てくよ。"],
    ],
    [
      ["No. I'm not talking to you for a bit.", "だめ。しばらく口きかない。"],
      ["That's it. I'm turning around.", "もう知らない。あっち向いてる。"],
      ["Done. Ask me nicely later.", "終わり。あとでちゃんと謝って。"],
    ],
  ],
  belly: [
    [
      ["Hey, that tickles. Stop.", "ちょっと、くすぐったい。やめて。"],
      ["Not the stomach. Rude.", "お腹はやめて。失礼でしょ。"],
      ["Mm. I did eat lunch, thanks.", "ん、お昼は食べたよ。ありがと。"],
      ["What are you doing down there?", "どこ触ってんの。"],
    ],
    [
      ["I said stop. Hands off.", "やめてって。手、離して。"],
      ["Seriously. Not there.", "本当に。そこはだめ。"],
      ["Why are you poking my stomach?", "なんでお腹つつくの。"],
      ["You're pushing it.", "調子乗りすぎ。"],
    ],
    [
      ["Okay. I'm ignoring you now.", "はい。もう無視するから。"],
      ["No more. I'm turning around.", "もうおしまい。あっち向く。"],
      ["Done. Go think about it.", "終わり。ちょっと反省して。"],
    ],
  ],
  drag: [
    [
      ["Whoa. Where are we going?", "おっと。どこ連れてくの。"],
      ["Hey. Put me down.", "ちょっと。下ろして。"],
      ["I can walk, you know.", "自分で歩けるんだけど。"],
      ["Mm. Careful with me.", "ん、丁寧にね。"],
    ],
  ],
};

const YURI: CompanionLines = {
  pat: [
    [
      ["Oh. Hello, love.", "あら。どうしたの？"],
      ["Mm. That's sweet of you.", "ふふ、優しいのね。"],
      ["Is that for me? How kind.", "私に？嬉しいわ。"],
      ["Oh, you.", "もう、あなたったら。"],
    ],
    [
      ["Mm. I could get used to this.", "ふふ…これ、癖になりそうだわ。"],
      ["Usually I'm the one doing this.", "いつもは私が撫でる側なのにね。"],
      ["That's lovely. Don't stop just yet.", "気持ちいいわ。もう少しだけ、ね。"],
      ["You're spoiling me, you know.", "甘やかしすぎよ、もう。"],
    ],
    [
      ["All right, all right. You win.", "はいはい、あなたの勝ちよ。"],
      ["Are you the older sister now? Ha.", "今日はあなたがお姉さんかしら？ふふ。"],
      ["Careful, or I'll start purring.", "このままだと、喉を鳴らしちゃうわよ。"],
    ],
  ],
  face: [
    [
      ["Oh. Something on my face?", "あら、顔に何かついてる？"],
      ["Hello there. I see you.", "はい、ちゃんと見てるわよ。"],
      ["Mm? Making sure I'm real?", "本物か確かめてるの？"],
      ["Gently, dear.", "優しくね。"],
    ],
    [
      ["All right, that's enough of my cheek.", "ほっぺはもうおしまいよ。"],
      ["You're very curious today.", "今日は好奇心旺盛ね。"],
      ["My face will still be here later, love.", "顔は逃げないわよ。"],
    ],
  ],
  arm: [
    [
      ["Yes, love? I'm listening.", "なあに？聞いてるわよ。"],
      ["Mm. I'm right here.", "ええ、ここにいるわ。"],
      ["Do you need a hand?", "手を貸してほしいの？"],
      ["Oh. Hello.", "あら、どうしたの。"],
    ],
    [
      ["Is something on your mind?", "何か気になることでもあるの？"],
      ["You have my full attention.", "ちゃんと聞いてるわ。話して。"],
      ["Come on, out with it.", "ほら、言ってごらんなさい。"],
    ],
  ],
  chest: [
    [
      ["Ah. Not there, dear.", "あら。そこはだめよ。"],
      ["Hands where I can see them, please.", "手は見えるところにね。"],
      ["Mm. Let's keep it polite.", "お行儀よくしましょうね。"],
      ["My. That's rather forward.", "まあ。ずいぶん大胆ね。"],
    ],
    [
      ["Why are you touching like that?", "どうしてそんな触り方をするの？"],
      ["I asked nicely once.", "一度、優しく言ったわよね。"],
      ["That's enough. I mean it.", "もうおしまい。本気よ。"],
      ["Mm. I'm not amused.", "笑えないわね。"],
    ],
    [
      ["I'm going to look elsewhere for a moment.", "少し、あっちを向かせてもらうわ。"],
      ["No. We'll talk when you've thought about it.", "だめ。反省したら話しましょう。"],
      ["That's quite enough for today.", "今日はもう十分よ。"],
    ],
  ],
  belly: [
    [
      ["Oh! That tickles.", "きゃっ、くすぐったいわ。"],
      ["Ha. Not the tummy, love.", "ふふ、お腹はだめよ。"],
      ["Goodness. I'm ticklish, I'm afraid.", "あら、くすぐったがりなのよ、私。"],
      ["Mm. Hands up, please.", "はい、手は上にね。"],
    ],
    [
      ["All right, stop that now.", "はい、もうやめましょう。"],
      ["Love, I'm serious. Stop.", "本気よ。やめて。"],
      ["Why are you poking my stomach?", "どうしてお腹をつつくの？"],
      ["That's enough tickling.", "くすぐるのはもうおしまい。"],
    ],
    [
      ["I'm turning around now. Think about it.", "あっちを向くわ。少し考えなさい。"],
      ["No more. I mean it.", "もうだめ。本気よ。"],
      ["We're done with that for today.", "それは今日はもうおしまい。"],
    ],
  ],
  drag: [
    [
      ["Oh! Where are we going?", "あら！どこへ行くの？"],
      ["Careful, love. Gently.", "気をつけて。優しくね。"],
      ["Put me down, please. Nicely.", "下ろしてちょうだい。そっとね。"],
      ["Goodness. You're strong.", "まあ、力持ちね。"],
    ],
  ],
};

const CAPELLA: CompanionLines = {
  pat: [
    [
      ["Hey. What are you doing?", "ちょっと。何してんの。"],
      ["I'm not a cat, you know.", "猫じゃないんだけど。"],
      ["Hmph. Fine. Once.", "ふん。…一回だけね。"],
      ["D-don't just do that.", "い、いきなりやめてよ。"],
    ],
    [
      ["It's not like I like it or anything.", "べ、別に嬉しくなんかないし。"],
      ["…Okay. A little longer. Whatever.", "…もうちょっとだけ。別にいいけど。"],
      ["Stop smiling like that. Idiot.", "にやにやしないでよ。ばか。"],
      ["Don't tell anyone about this.", "誰にも言わないでよね。"],
    ],
    [
      ["O-okay, that's enough! My hair!", "も、もういいってば！髪がぐしゃぐしゃ！"],
      ["You're doing this on purpose.", "わざとやってるでしょ。"],
      ["…Fine. You're good at it. Happy?", "…うまいわよ。これで満足？"],
    ],
  ],
  face: [
    [
      ["Hey! Don't poke my face.", "ちょっと！顔つつかないで。"],
      ["What? Is something on it?", "なに？何かついてる？"],
      ["Ugh. Really?", "はあ…本気？"],
      ["Hands off. I'm working.", "手、どけて。今忙しいの。"],
    ],
    [
      ["Do that again and you're in trouble.", "次やったら怒るからね。"],
      ["My face isn't a stress ball.", "顔はおもちゃじゃないんだけど。"],
      ["Stop it. Seriously.", "やめてってば。本気で。"],
    ],
  ],
  arm: [
    [
      ["What? Got a job for me?", "なに？仕事？"],
      ["Don't tug. I'm right here.", "ひっぱらないで。ここにいるでしょ。"],
      ["Hmph. Need something?", "ふん。何か用？"],
      ["If it's a list, give it here.", "リストなら、さっさと出して。"],
    ],
    [
      ["Okay, okay! Use your words.", "わかったから！口で言って。"],
      ["Stop tugging. What is it?", "ひっぱるのやめて。なに？"],
      ["You're so annoying. …What?", "ほんとめんどくさい。…で、なに？"],
    ],
  ],
  chest: [
    [
      ["Wh— Hey! Hands off!", "な、ちょっと！触んないで！"],
      ["Excuse me?! Not there!", "はあ？！そこはだめ！"],
      ["Hey! Hands to yourself!", "ちょっと！手、引っ込めて！"],
      ["W-what do you think you're doing?", "な、何してんのよ！"],
    ],
    [
      ["Why are you touching like that?!", "なんでそんな触り方すんのよ！"],
      ["I said no! Idiot!", "だめって言ったでしょ！ばか！"],
      ["Do that again and I'm leaving.", "もう一回やったら出てくから。"],
      ["You're the worst. Seriously.", "ほんと最低。"],
    ],
    [
      ["That's it. I'm not looking at you.", "もう知らない。こっち見ないで。"],
      ["Hmph! I'm done talking to you.", "ふん！もう口きかない！"],
      ["Go away. I mean it.", "あっち行って。本気だから。"],
    ],
  ],
  belly: [
    [
      ["Hey! That tickles, stop!", "ちょっと！くすぐったい、やめて！"],
      ["Don't poke my stomach!", "お腹つつかないでよ！"],
      ["W-what are you doing down there?", "ど、どこ触ってんのよ。"],
      ["Stop that. I'm not ticklish. …Stop.", "やめて。くすぐったくなんか…やめてってば。"],
    ],
    [
      ["I said stop! Hands off!", "やめてって言ってるでしょ！"],
      ["You're really asking for it.", "ほんとに怒るよ。"],
      ["Why are you poking my stomach?!", "なんでお腹ばっかりつつくのよ！"],
      ["Seriously. Quit it.", "本気でやめて。"],
    ],
    [
      ["Hmph. I'm turning around. Bye.", "ふん。あっち向くから。"],
      ["Not talking to you. Nope.", "口きかない。絶対。"],
      ["That's it. You lost your chance.", "もうおしまい。チャンスなし。"],
    ],
  ],
  drag: [
    [
      ["Hey! Put me down!", "ちょっと！下ろしてよ！"],
      ["Wh— where are you taking me?!", "な、どこ連れてく気？！"],
      ["I can walk by myself!", "自分で歩けるってば！"],
      ["Stop that! I'm not luggage!", "やめて！荷物じゃないんだから！"],
    ],
  ],
};

const AMETHYST: CompanionLines = {
  pat: [
    [
      ["Oh! Um… hi.", "あ…えっと、こんにちは。"],
      ["Th-that's… nice.", "そ、それ…ちょっと嬉しいです。"],
      ["Um… is that for me?", "あの…私に、ですか？"],
      ["Oh. I wasn't expecting that.", "わ…びっくりしました。"],
    ],
    [
      ["That's… really nice. Thank you.", "なんだか…すごく落ち着きます。"],
      ["I… don't mind. At all.", "い、嫌じゃないです。全然。"],
      ["Um… you can keep going. If you want.", "あの…よかったら、もう少し…"],
      ["I'm a little happy right now.", "ちょっとだけ…幸せです。"],
    ],
    [
      ["I… I think I might melt.", "と、溶けちゃいそうです…"],
      ["My face is so warm right now…", "顔が…すごく熱いです…"],
      ["Um— okay— that's a lot of happy.", "あの、えっと…嬉しすぎて、だめです…"],
    ],
  ],
  face: [
    [
      ["Oh! Um— my face?", "わっ…か、顔ですか？"],
      ["Is there something on it? Sorry—", "何かついてますか？す、すみません…"],
      ["Eep. Hi.", "ひゃっ…あ、はい。"],
      ["Um… that's my cheek.", "あの…そこ、ほっぺです。"],
    ],
    [
      ["Um… could you not, please?", "あの…やめてもらえますか？"],
      ["I'm getting a bit flustered…", "ちょっと…恥ずかしいです…"],
      ["Please be gentle with my face.", "顔は…そっとお願いします。"],
    ],
  ],
  arm: [
    [
      ["Oh— yes? Do you need me?", "あ、はい？私、ですか？"],
      ["Um, I'm here. What is it?", "えっと、ここにいます。どうしました？"],
      ["Oh. Hi. Is something wrong?", "あ…何かありましたか？"],
      ["Y-yes? I'm listening.", "は、はい。聞いてます。"],
    ],
    [
      ["Um… you can just tell me.", "あの…言ってくれたら大丈夫ですよ。"],
      ["Is it something hard? I can help.", "難しいことですか？手伝えます。"],
      ["I'm right here. I promise.", "ちゃんといますから。"],
    ],
  ],
  chest: [
    [
      ["Ah! Um— n-not there, please.", "ひゃっ…そ、そこはだめです。"],
      ["Oh! Um… please don't.", "あっ…や、やめてください。"],
      ["Eep! That's… that's not okay.", "きゃっ…それは、困ります…"],
      ["W-wait, please. Not there.", "ま、待ってください。そこは…"],
    ],
    [
      ["Why are you touching like that?", "どうして…そんな触り方するんですか？"],
      ["Please stop. I mean it.", "やめてください。本当に。"],
      ["I… I don't like that.", "わ、私…それは嫌です。"],
      ["Um. I'm asking you to stop.", "あの…やめてって、言ってます。"],
    ],
    [
      ["I… need a moment. Please.", "ちょっと…一人にしてください。"],
      ["I'm going to look away now.", "あっち、向いてますね…"],
      ["Please don't do that again.", "もう…しないでください。"],
    ],
  ],
  belly: [
    [
      ["Ah! That tickles!", "ひゃっ、くすぐったいです！"],
      ["Oh! Um— my stomach…", "わっ…お、お腹は…"],
      ["Eep— please, not there.", "ひゃ…そこは、だめです。"],
      ["Um… that's a little embarrassing.", "あの…ちょっと恥ずかしいです。"],
    ],
    [
      ["Please stop… I mean it.", "やめてください…本当に。"],
      ["Why are you poking my stomach?", "どうしてお腹をつつくんですか？"],
      ["That's… not okay. Sorry. It's not.", "それは…だめです。ごめんなさい、でもだめです。"],
      ["Um. Hands up, please.", "あの…手は、上でお願いします。"],
    ],
    [
      ["I'm going to turn around now.", "…あっち向いてますね。"],
      ["Please give me a minute.", "少しだけ、時間をください。"],
      ["No more. Please.", "もう、だめです。"],
    ],
  ],
  drag: [
    [
      ["Ah! W-where are we going?", "わっ！ど、どこ行くんですか？"],
      ["Eek! Please put me down!", "きゃっ！お、下ろしてください！"],
      ["I'm— I'm floating— okay—", "う、浮いてます…あわわ…"],
      ["Careful, please!", "き、気をつけてください！"],
    ],
  ],
};

const SONORA: CompanionLines = {
  pat: [
    [
      ["Ooh, head pats! Hi!", "わーい、なでなで！やっほー！"],
      ["Hehe. Hi there!", "えへへ、どうしたの？"],
      ["Oh! Is this a reward?", "お？ごほうび？"],
      ["Yay! More, more!", "やったー！もっともっと！"],
    ],
    [
      ["Hehe, that's the spot!", "えへへ、そこそこ！"],
      ["Okay, I'm officially happy now.", "はい、今めっちゃ幸せです！"],
      ["Don't stop! I'm charging up!", "止めないで！充電中だから！"],
      ["This is the best part of my day!", "今日いちばん嬉しいかも！"],
    ],
    [
      ["Ahaha! Okay, okay! My hair's a mess!", "あはは！もうだめ、髪ぼさぼさ！"],
      ["I'm gonna bounce off the walls now!", "もう跳ね回っちゃうよ！"],
      ["Hehe, world's best head pats. Officially.", "えへへ、世界一のなでなでだね！"],
    ],
  ],
  face: [
    [
      ["Boop! Hehe, my turn next!", "ぷにっ！えへへ、次は私の番ね！"],
      ["Hey! Did you just boop me?", "あ！今つついたでしょ！"],
      ["Hehe, that tickles!", "えへへ、くすぐったい！"],
      ["What? Something on my nose?", "なに？鼻に何かついてる？"],
    ],
    [
      ["Okay, okay, I'm all booped out!", "はいはい、もうつつきすぎ！"],
      ["Boop me again and I'll boop back!", "次やったら、つつき返すからね！"],
      ["Hehe, my cheeks aren't buttons!", "えへへ、ほっぺはボタンじゃないよ！"],
    ],
  ],
  arm: [
    [
      ["Hm? What's up?", "ん？なになに？"],
      ["Ooh, are we going somewhere?", "お、どこか行くの？"],
      ["Hi hi! Need something fast?", "はいはーい！急ぎ？"],
      ["Yes? I'm all ears!", "なあに？聞いてるよ！"],
    ],
    [
      ["Okay, okay! I'm listening!", "わかったわかった！聞いてるよ！"],
      ["You're so clingy today! I love it.", "今日は甘えんぼだね！いいけど！"],
      ["Tell me, tell me! What is it?", "なになに？教えて！"],
    ],
  ],
  chest: [
    [
      ["Whoa, hey! Not there!", "わわっ、そこはだめー！"],
      ["Eek! Hands off, silly!", "きゃっ！手、だめだよ！"],
      ["Hey! That's a no-touch zone!", "ちょっと！そこは立ち入り禁止！"],
      ["Nope nope! Not there!", "だめだめ！そこはだめ！"],
    ],
    [
      ["Why are you touching like that? Not cool.", "なんでそんな触り方するの？よくないよ。"],
      ["Hey. I said no. For real.", "ねえ、だめって言ったよ。本気で。"],
      ["Okay, not funny anymore!", "もう、笑えないってば！"],
      ["Hands! Off! Thank you!", "手！離して！ありがと！"],
    ],
    [
      ["Hmph. I'm pouting now. Officially.", "ふーんだ。今からすねます。"],
      ["I'm turning around! Don't look!", "あっち向いちゃうからね！"],
      ["No more! Time out for you!", "もうおしまい！反省タイム！"],
    ],
  ],
  belly: [
    [
      ["Ahaha! That tickles!", "あはは！くすぐったい！"],
      ["Hey! No tickling! Ahaha!", "ちょっと！くすぐりはだめ！あはは！"],
      ["Eek! My tummy's off limits!", "きゃっ！お腹は禁止！"],
      ["Hehe, stop it, stop it!", "えへへ、やめてやめて！"],
    ],
    [
      ["Ahaha, okay, stop, I can't breathe!", "あはは、もうだめ、息できない！"],
      ["No more tickling! I mean it! Hehe!", "くすぐりはもう禁止！本気だよ！えへへ！"],
      ["Why are you poking my tummy?!", "なんでお腹つつくのー！"],
      ["Okay, okay, truce! Truce!", "わかった、休戦！休戦！"],
    ],
    [
      ["Hmph! I'm turning around now.", "ふーん！あっち向いちゃう！"],
      ["Nope. Ignoring you. For one minute.", "無視します。一分だけね。"],
      ["Time out! Both of us!", "タイムアウト！二人とも！"],
    ],
  ],
  drag: [
    [
      ["Wheee! Where are we going?", "わーい！どこ行くの？"],
      ["Whoa! I'm flying!", "わわっ！飛んでる！"],
      ["Hehe, again! Again!", "えへへ、もう一回！"],
      ["Hey! Put me down! …Okay, a little more.", "ちょっと、下ろして！…やっぱりもうちょっと！"],
    ],
  ],
};

export const TOUCH_LINES: Readonly<Record<AgentId, CompanionLines>> = {
  nef: NEF,
  yuri: YURI,
  capella: CAPELLA,
  amethyst: AMETHYST,
  sonora: SONORA,
};
