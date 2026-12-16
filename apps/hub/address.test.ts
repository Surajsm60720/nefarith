import assert from "node:assert/strict";
import { describe, it } from "vitest";
import {
  addressedAgent,
  addressedAgents,
  addressesEveryone,
  asksEveryone,
  checkShortName,
  nameMemoryFor,
  spokenNames,
  SPOKEN_NAMES,
  useWakePhrases,
  wakePhraseFromMemory,
  wakePhrasesFrom,
  type WakePhrase,
} from "./address.ts";
import {
  renamedLine,
  shortNameFromMemory,
  shortNameMemory,
  shortNameOf,
  shortNamesFrom,
  useShortNames,
  type ShortName,
} from "./cast-names.ts";

describe("addressedAgent", () => {
  const cases: [string, string, string | null][] = [
    // From the owner's real session
    ["yo capella you are being summoned by your friend here lol", "sonora", "capella"],
    ["hahaha classic ellie, but i am hurt by your words in the morning itself T_T, amy pleaes hear me out", "capella", "amethyst"],
    ["i wanted to see the snappiness of the software and for that we need the usain bolt of the team so Sonora, you up??", "amethyst", "sonora"],
    ["nothing much, can you summon yuri for me please", "nef", "yuri"],
    ["what do you think, Yuri?", "nef", "yuri"],
    ["Amy", "nef", "amethyst"],
    ["hey sunny can you draft a tweet", "nef", "sonora"],
    ["let me talk to nef", "capella", "nef"],
    // Not addressed
    ["thanks ellie, you were great today", "capella", null],
    ["i think capella would be good for this", "nef", null],
    ["Ellie's checklist was perfect", "nef", null],
    ["damn thats so nice of you", "amethyst", null],
    ["my friend amy is visiting", "nef", null],
  ];
  for (const [text, current, expected] of cases) {
    it(`${JSON.stringify(text.slice(0, 50))} → ${expected}`, () => {
      assert.equal(addressedAgent(text, current as never), expected);
    });
  }
});

describe("addressedAgents", () => {
  const cases: [string, string[]][] = [
    ["awww thats so nice of you.... ellie, amy anything to add??", ["capella", "amethyst"]],
    ["yuri and sunny, thoughts?", ["yuri", "sonora"]],
    ["hey nef & amy what do you think", ["nef", "amethyst"]],
    ["amy, please", ["amethyst"]],
    ["i think capella and amy would be good for this", []],
    ["thanks for the help", []],
  ];
  for (const [text, expected] of cases) {
    it(`${JSON.stringify(text.slice(0, 50))} → ${expected.join(",") || "none"}`, () => {
      assert.deepEqual(addressedAgents(text), expected);
    });
  }
});

describe("calling a companion from a realistic transcript", () => {
  // Each case: what the owner said (typed, or as speech-to-text wrote it), and who it calls.
  const calls: [string, string[]][] = [
    // Speech-to-text adds full stops and commas
    ["Hey Amy.", ["amethyst"]],
    ["Hey, Amy.", ["amethyst"]],
    ["Hi, Amy.", ["amethyst"]],
    ["Ellie.", ["capella"]],
    ["Ellie!", ["capella"]],
    ["Amy, come here.", ["amethyst"]],
    ["Yuri, can you take a look?", ["yuri"]],
    ["Sunny, I need a name.", ["sonora"]],
    ["Nef, where are you?", ["nef"]],
    ["Hey Amy. Hi Yuri.", ["amethyst", "yuri"]],
    ["Amy, Yuri.", ["amethyst", "yuri"]],
    ["Amy. Yuri.", ["amethyst", "yuri"]],
    ["Amy Yuri.", ["amethyst", "yuri"]],
    ["Sunny.", ["sonora"]],
    ["hey sunny.", ["sonora"]],
    ["Yuri?", ["yuri"]],
    ["AMY!!", ["amethyst"]],
    ["amy~", ["amethyst"]],
    // The name anywhere in the message
    ["Can I talk to Yuri?", ["yuri"]],
    ["can I talk to Sunny", ["sonora"]],
    ["where's Yuri", ["yuri"]],
    ["Where is Ellie?", ["capella"]],
    ["wheres nef", ["nef"]],
    ["I want Nef", ["nef"]],
    ["I need Amy for this", ["amethyst"]],
    ["is Yuri there?", ["yuri"]],
    ["let me speak with Capella about the plan", ["capella"]],
    ["switch over to sunny", ["sonora"]],
    ["get me Yuri please", ["yuri"]],
    ["ok cool, hey amy what's up", ["amethyst"]],
    ["so yeah. Ellie, you there?", ["capella"]],
    ["what do you think, ellie? also the list", ["capella"]],
    // Full names
    ["Nefarith, are you there?", ["nef"]],
    ["Capella!", ["capella"]],
    ["talk to Amethyst", ["amethyst"]],
    ["Sonora, you up?", ["sonora"]],
    // Mishearings
    ["Elly, can you check this?", ["capella"]],
    ["Eli, come here.", ["capella"]],
    ["Sonny, I need a name.", ["sonora"]],
    ["Sony, can you help?", ["sonora"]],
    ["Neff, where are you?", ["nef"]],
    ["Nev, you there?", ["nef"]],
    ["Yury, can you take a look?", ["yuri"]],
    ["Yuli!", ["yuri"]],
    ["Uri, can you look?", ["yuri"]],
    ["Amie, come here", ["amethyst"]],
    ["Aimee!", ["amethyst"]],
    ["Ami, please", ["amethyst"]],
    // Japanese
    ["ユリ、ちょっと見て", ["yuri"]],
    ["ユリちょっと見て。", ["yuri"]],
    ["ゆり、いる？", ["yuri"]],
    ["エリー、いる？", ["capella"]],
    ["エリーいる。", ["capella"]],
    ["カペラ！", ["capella"]],
    ["エイミーを呼んで", ["amethyst"]],
    ["アミー、来て", ["amethyst"]],
    ["アメジストと話したい", ["amethyst"]],
    ["サニー、名前が欲しい", ["sonora"]],
    ["ソノラはどこ？", ["sonora"]],
    ["ネフ、どこ？", ["nef"]],
    ["ねえネフ", ["nef"]],
    ["ユリちゃん、見て", ["yuri"]],
    ["Yuri ちょっと見た。", ["yuri"]],
    ["エイミー生きて。", ["amethyst"]],
    ["ユリ見て", ["yuri"]],
    ["サニー名前が欲しい。", ["sonora"]],
    ["Yuri 見て", ["yuri"]],
    ["Amethyst, any thoughts?", ["amethyst"]],
    ["Yuri!!!", ["yuri"]],
    ["Nef, Yuri, Amy, Ellie, Sonora, come here.", ["nef", "yuri", "amethyst", "capella", "sonora"]],
    // Not calling anyone
    ["a sunny afternoon", []],
    ["A sunny afternoon, can we go out?", []],
    ["It's sunny, can we go out?", []],
    ["sunny day today!", []],
    ["so sunny.", []],
    ["How's the weather? Sunny.", []],
    ["I'm sorry", []],
    ["sorry, my bad", []],
    ["play an Amy Winehouse song", []],
    ["Amy Winehouse, what a voice", []],
    ["I want Sony headphones", []],
    ["get the sony one", []],
    ["my ally at work", []],
    ["I'll call Amy tomorrow", []],
    ["Ellie's checklist was perfect", []],
    ["my friend amy is visiting", []],
    ["i think capella would be good for this", []],
    ["ゆりかごの歌", []],
    ["ユリの花がきれい", []],
    ["サニーデイ", []],
    ["有 Amy，有 Rick。", []],
    // Japanese words that start with a name
    ["ユリ根を食べた", []],
    ["ユリ科の植物", []],
    ["ユリ子", []],
    ["ユリ子さんが来た", []],
    ["カペラ座の星", []],
    ["ネフ子", []],
    // Real people who share a name, and things that do
    ["I want Amy to come to the party", []],
    ["I need Amy to sign this", []],
    ["I'd like Ellie to see it", []],
    ["Put Amy on the list", []],
    ["Bring Amy back some cake", []],
    ["Call Ellie back tomorrow", []],
    ["Call Amy now, she's waiting", []],
    ["Call Amy, she's waiting", []],
    ["I'm going to Sonora, any tips?", []],
    ["Amethyst, any good for a ring?", []],
    ["Sorry Amy, I forgot", []],
    ["Amy, my coworker, is sick", []],
    ["Ellie, my cousin, says hi", []],
    ["Ally, can you believe it?", []],
    ["Yuri!!! on Ice", []],
    ["I watched Yuri!!! on Ice last night", []],
  ];
  for (const [text, expected] of calls) {
    it(`${JSON.stringify(text)} → ${expected.join(",") || "nobody"}`, () => {
      assert.deepEqual(addressedAgents(text), expected);
    });
  }
});

describe("addressesEveryone", () => {
  const cases: [string, boolean][] = [
    ["yo i will go to lunch only if all of you guys come together and give me warm hugs and kisses", true],
    ["hey everyone, morning!", true],
    ["what do you guys think?", true],
    ["y'all ready?", true],
    ["thanks, everyone!", true],
    ["everyone at work hates me", false],
    ["i told all my friends about it", false],
    ["nef, how are you", false],
    ["みんな、聞いて", true],
  ];
  for (const [text, expected] of cases) {
    it(`${JSON.stringify(text.slice(0, 50))} → ${expected}`, () => {
      assert.equal(addressesEveryone(text), expected);
    });
  }
});

describe("asksEveryone", () => {
  const cases: [string, boolean][] = [
    ["hey everyone, morning!", true],
    ["good night everyone", true],
    ["what do you guys think?", true],
    ["y'all ready?", true],
    ["can you all help me pick a name?", true],
    ["Do you guys remember that I love chicken?", true],
    ["yo i will go to lunch only if all of you guys come together and give me warm hugs and kisses", true],
    ["みんな、聞いて", true],
    // 3 Dec: warm remarks to the room, each answered by all five.
    ["Do you remember that I love being around all you guys?", false],
    ["Oh, oh, that's so nice of you, that you guys actually remembered that.", false],
    ["Yeah, I mean typical meat dishes, but yeah, I would love for you guys to remember that I really love non vegetarian food.", false],
    ["thanks, everyone!", false],
    ["love you guys", false],
    ["what would I do without you guys?", false],
    ["everyone at work hates me", false],
  ];
  for (const [text, expected] of cases) {
    it(`${JSON.stringify(text.slice(0, 50))} → ${expected}`, () => {
      assert.equal(asksEveryone(text), expected);
    });
  }
});

// 16 Dec: Japanese to the room. [text, asks everyone (five answers), addressed at all (two when it only calls them)].
describe("Japanese to the whole cast", () => {
  const cases: [string, boolean, boolean][] = [
    // Asked, with a particle.
    ["みんなはどう思う？", true, true],
    ["「みんなはどう思う？」", true, true],
    ["みんなはどう思う", true, true],
    ["ねえ、みんなはどう思う?", true, true],
    ["皆さんはどう思いますか。", true, true],
    ["全員はどれがいい？", true, true],
    ["ところでみんなは何が好き?", true, true],
    ["みんなって誰が一番強いと思う？", true, true],
    ["みんなで映画を見よう！", true, true],
    ["みんなで行きましょう", true, true],
    ["みんなも来て", true, true],
    ["みんなは何が好きなの？", true, true],
    // Asked, no particle.
    ["みんなどう思う？", true, true],
    ["みんな元気？", true, true],
    ["みんな何が好き？", true, true],
    ["皆さんどう思いますか", true, true],
    ["全員どう思う？", true, true],
    ["みんな聞いて", true, true],
    ["みんな見てください", true, true],
    ["みんなおはよう", true, true],
    ["みんなありがとう！", true, true],
    ["みんなおやすみなさい", true, true],
    ["全員集合！", true, true],
    // Called on their own, or with a comma.
    ["みんな、聞いて", true, true],
    ["みなさん、おはようございます！", true, true],
    ["皆、聞いて", true, true],
    ["全員、集合！", true, true],
    ["みんな！", true, true],
    ["ねえ皆さん", true, true],
    ["みんな、昨日のこと覚えてる？", true, true],
    ["みんな、今日は疲れた", false, true],
    // の and に.
    ["みんなの意見を聞かせて", true, true],
    ["みんなの好きな食べ物は何？", true, true],
    ["みんなに聞きたいんだけど、どう思う？", true, true],
    ["みんなに相談があるの", true, true],
    // About other people, or a story: not asked, not addressed.
    ["みんなが言ってた", false, false],
    ["みんなが言ってたよ、あの店はおいしいって", false, false],
    ["昨日みんなで飲んだ", false, false],
    ["昨日、みんなで飲んだ", false, false],
    ["友達がね、みんなで旅行に行くんだって", false, false],
    ["友達みんなはどう思うかな", false, false],
    ["みんなに会いたい", false, false],
    ["みんなは来てくれた", false, false],
    ["みんなは聞いてくれなかった", false, false],
    ["みんなは教えてくれた", false, false],
    ["みんなは手伝ってくれた", false, false],
    ["みんなはもう決めてた", false, false],
    ["みんなは何年も前から友達だ", false, false],
    ["みんなはいつか分かってくれる", false, false],
    ["みんなは誰かを待ってた", false, false],
    ["みんなは何してるんだろう", false, false],
    ["みんなは何してるんだろう？", false, false],
    ["みんなはいつ来るの", false, false],
    ["みんなはすごいって", false, false],
    ["みんなは優しいらしい", false, false],
    ["みんなはいつも優しいね", false, false],
    ["みんなは何も言わなかった", false, false],
    ["みんなの好きな曲を流した", false, false],
    ["みんな知ってるよ", false, false],
    ["みんな来てくれた", false, false],
    ["皆無だった", false, false],
    ["皆勤賞もらえる？", false, false],
  ];
  for (const [text, asks, addressed] of cases) {
    it(`${JSON.stringify(text)} → asks ${asks}, addressed ${addressed}`, () => {
      assert.equal(asksEveryone(text), asks, "asks");
      assert.equal(addressesEveryone(text), addressed, "addressed");
    });
  }
  it("takes 「みんなは元気？」 either way", () => {
    assert.equal(typeof asksEveryone("みんなは元気？"), "boolean");
  });
});

describe("the owner's own wake phrases", () => {
  const phrases = wakePhrasesFrom([
    { key: "wake.yuri", content: "Calls Yuri with “Sis”" },
    { key: "wake.capella", content: "Calls Ellie with “Hey doc”" },
    { key: "wake.amethyst", content: "Calls Amy with 「お姉ちゃん」" },
    { key: "wake.nobody", content: "Calls Nobody with “Boss”" },
    { key: "name", content: "Name: Sam" },
  ]);

  it("read the phrase out of a wake.<id> memory, as the Mac app does", () => {
    assert.equal(wakePhraseFromMemory("Calls Nef with “Hey Nef”"), "Hey Nef");
    assert.equal(wakePhraseFromMemory('Calls Yuri with "Sis!"'), "Sis");
    assert.equal(wakePhraseFromMemory("Wakes to Sunny with little star."), "little star");
    assert.equal(wakePhraseFromMemory("Likes the rain"), null);
    assert.deepEqual(phrases, [
      { phrase: "Sis", id: "yuri" },
      { phrase: "Hey doc", id: "capella" },
      { phrase: "お姉ちゃん", id: "amethyst" },
    ]);
  });

  const cases: [string, string | null][] = [
    ["Sis, got a minute?", "yuri"],
    ["sis got a minute", "yuri"],
    ["hey sis, you around?", "yuri"],
    ["Sis!", "yuri"],
    ["Hey doc, my knee hurts", "capella"],
    ["hi doc can you look at this", "capella"],
    ["お姉ちゃん、ちょっと聞いて", "amethyst"],
    // Not a call: a mention, a longer word, the phrase later on, a greeting-only phrase without its greeting.
    ["Sis is coming over tonight", null],
    ["sister act was on tv", null],
    ["I told my sis about it", null],
    ["doc, what's up", null],
    // Mentions: the phrase is who the sentence is about (review, 5 Dec).
    ["Sis just texted me", null],
    ["sis can't come tonight", null],
    ["Sis.", "yuri"],
    ["Sis you up?", "yuri"],
    ["お姉ちゃんが来た", null],
    ["お姉ちゃんの部屋", null],
  ];
  for (const [text, expected] of cases) {
    it(`${JSON.stringify(text)} → ${expected ?? "none"}`, () => {
      assert.equal(addressedAgent(text, "nef", phrases), expected);
    });
  }

  it("never count a mention, whatever the phrase", () => {
    const family = wakePhrasesFrom([
      { key: "wake.yuri", content: "Calls Yuri with “Boss”" },
      { key: "wake.amethyst", content: "Calls Amy with “Mom”" },
    ]);
    assert.deepEqual(addressedAgents("Boss wants the report by 5", family), []);
    assert.deepEqual(addressedAgents("Mom called earlier", family), []);
    assert.deepEqual(addressedAgents("Boss, can you check this?", family), ["yuri"]);
    assert.deepEqual(addressedAgents("mom you there?", family), ["amethyst"]);
  });

  it("skip phrases that are only a greeting or filler", () => {
    const greetings = wakePhrasesFrom(["Hey", "Yo", "OK", "Morning", "Good morning", "Oh hey"].map((phrase) => ({ key: "wake.yuri", content: `Calls Yuri with “${phrase}”` })));
    for (const text of ["Hey, what's for dinner?", "yo you up", "OK can you help", "Morning!", "good morning, everyone", "oh hey there"]) {
      assert.deepEqual(addressedAgents(text, greetings), [], text);
    }
  });

  it("let the owner's phrase win over a cast name inside it, as the Mac does", () => {
    const named = wakePhrasesFrom([
      { key: "wake.yuri", content: "Calls Yuri with “Amy”" },
      { key: "wake.capella", content: "Calls Ellie with “Hey Nef”" },
    ]);
    assert.deepEqual(addressedAgents("Amy, got a minute?", named), ["yuri"]);
    assert.deepEqual(addressedAgents("Hey Nef, you there?", named), ["capella"]);
    assert.deepEqual(addressedAgents("Amy, and ellie, thoughts?", named), ["yuri", "capella"]);
  });

  it("keep the order with names said after the phrase, and change nothing without phrases", () => {
    assert.deepEqual(addressedAgents("Sis, and amy, thoughts?", phrases), ["yuri", "amethyst"]);
    assert.deepEqual(addressedAgents("Sis, got a minute?", []), []);
    assert.equal(addressedAgent("Sis, got a minute?", "yuri", phrases), null);
  });

  it("are read from the hub's memories on every call once it points at them", () => {
    let saved: WakePhrase[] = [];
    useWakePhrases(() => saved);
    assert.deepEqual(addressedAgents("Sis, got a minute?"), []);
    saved = [{ phrase: "Sis", id: "yuri" }];
    assert.deepEqual(addressedAgents("Sis, got a minute?"), ["yuri"]);
    useWakePhrases(() => {
      throw new Error("database closed");
    });
    assert.deepEqual(addressedAgents("Sis, got a minute?"), []);
    useWakePhrases(() => []);
  });
});

describe("the owner's own short names", () => {
  const elle = shortNamesFrom([{ key: "name.capella", content: shortNameMemory("capella", "Elle") }]);

  it("read the name out of a name.<id> memory, as the Mac app does", () => {
    assert.equal(shortNameMemory("capella", "Elle"), "Calls Capella “Elle”");
    assert.deepEqual(elle, [{ name: "Elle", id: "capella" }]);
    assert.equal(shortNameFromMemory("Calls Sonora 「ソラ」"), "ソラ");
    assert.equal(shortNameFromMemory("The owner calls Amethyst “Big Sis” now."), "Big Sis");
    // Without quotes nothing counts: "by her full name" and "Ellie anymore" aren't names.
    assert.equal(shortNameFromMemory("The owner calls Capella by her full name."), null);
    assert.equal(shortNameFromMemory("Doesn't call Capella Ellie anymore"), null);
    assert.equal(shortNameFromMemory("Calls Capella “E”"), null);
    assert.equal(shortNameFromMemory("Calls Capella “a very long name that is really a sentence”"), null);
    assert.equal(shortNameFromMemory("Likes the rain"), null);
    assert.deepEqual(
      shortNamesFrom([
        { key: "name", content: "Name: Sam" },
        { key: "name.nobody", content: "Calls Nobody “Bob”" },
        { key: "wake.yuri", content: "Calls Yuri with “Sis”" },
      ]),
      [],
    );
  });

  it("default to the names the cast already goes by", () => {
    assert.equal(shortNameOf("capella", []), "Ellie");
    assert.equal(shortNameOf("nef", []), "Nef");
    assert.deepEqual(addressedAgents("Ellie, you there?", [], []), ["capella"]);
    assert.deepEqual(addressedAgents("Elle, you there?", [], []), []);
    assert.equal(renamedLine([]), "");
  });

  it("call her like her built-in names once changed, and the old ones still work", () => {
    assert.equal(shortNameOf("capella", elle), "Elle");
    assert.deepEqual(addressedAgents("Elle, you there?", [], elle), ["capella"]);
    assert.deepEqual(addressedAgents("hey elle what's up", [], elle), ["capella"]);
    assert.deepEqual(addressedAgents("can I talk to Elle", [], elle), ["capella"]);
    assert.deepEqual(addressedAgents("Elle and amy, thoughts?", [], elle), ["capella", "amethyst"]);
    assert.equal(addressedAgent("what do you think, elle?", "nef", [], elle), "capella");
    assert.deepEqual(addressedAgents("Ellie, you there?", [], elle), ["capella"]);
    assert.deepEqual(addressedAgents("Capella, you there?", [], elle), ["capella"]);
    // A mention is still a mention.
    assert.deepEqual(addressedAgents("Elle is sick today", [], elle), []);
    assert.deepEqual(addressedAgents("I read Elle magazine", [], elle), []);
  });

  it("take two words, and never another companion's built-in name", () => {
    const sis = [{ name: "Big Sis", id: "yuri" }] satisfies ShortName[];
    assert.deepEqual(addressedAgents("Big sis, you up?", [], sis), ["yuri"]);
    const swapped = [{ name: "Amy", id: "yuri" }] satisfies ShortName[];
    assert.deepEqual(addressedAgents("Amy, you up?", [], swapped), ["amethyst"]);
    assert.deepEqual(addressedAgents("Amethyst, you up?", [], swapped), ["amethyst"]);
  });

  it("ignore accents, as the Mac does", () => {
    const zoe = [{ name: "Zoë", id: "sonora" }] satisfies ShortName[];
    assert.deepEqual(addressedAgents("Zoe, you there?", [], zoe), ["sonora"]);
    assert.deepEqual(addressedAgents("zoë, you there?", [], zoe), ["sonora"]);
    assert.deepEqual(addressedAgents("Capélla, you there?", [], []), ["capella"]);
  });

  it("treat family words like everyday ones", () => {
    const mom = [{ name: "Mom", id: "yuri" }] satisfies ShortName[];
    assert.deepEqual(addressedAgents("Mom, can you help?", [], mom), ["yuri"]);
    assert.deepEqual(addressedAgents("my mom, she called", [], mom), []);
    assert.deepEqual(addressedAgents("I told her about my mom.", [], mom), []);
  });

  it("are checked like the editors check them", () => {
    assert.deepEqual(checkShortName("capella", " Elle "), { ok: true, name: "Elle" });
    assert.deepEqual(checkShortName("capella", "Amy", []), { ok: false, why: "Amethyst already goes by Amy." });
    assert.deepEqual(checkShortName("capella", "sonora", []), { ok: false, why: "Sonora already goes by Sonora." });
    assert.deepEqual(checkShortName("capella", "Bea", [{ name: "Bea", id: "amethyst" }]), { ok: false, why: "Amethyst already goes by Bea." });
    assert.deepEqual(checkShortName("capella", "Sonny", []), { ok: false, why: "Sonora already goes by Sonny." });
    assert.deepEqual(checkShortName("capella", "Ellie", []), { ok: true, name: "Ellie" });
    assert.deepEqual(checkShortName("yuri", "Will", []), { ok: false, why: "“Will” would be heard as part of a sentence. Pick another." });
    assert.deepEqual(checkShortName("yuri", "hey", []), { ok: false, why: "“hey” would be heard as part of a sentence. Pick another." });
    assert.deepEqual(checkShortName("yuri", "E", []), { ok: false, why: "Use a short name: up to three words, letters first." });
    assert.deepEqual(checkShortName("yuri", "one two three four", []).ok, false);
  });

  it("are kept as one shape in memory, or not at all", () => {
    assert.deepEqual(nameMemoryFor("name.capella", "The owner calls Capella “elle” from now on.", []), { ok: true, content: "Calls Capella “elle”" });
    assert.deepEqual(nameMemoryFor("name.capella", "The owner calls Capella by her full name.", []), {
      ok: false,
      why: "Put the name in quotes: Calls Capella “Ellie”.",
    });
    assert.deepEqual(nameMemoryFor("name.capella", "Calls Capella “Amy”", []), { ok: false, why: "Amethyst already goes by Amy." });
    assert.equal(nameMemoryFor("name", "Name: Sam"), null);
    assert.equal(nameMemoryFor("wake.yuri", "Calls Yuri with “Sis”"), null);
  });

  it("stop counting once the memory is gone", () => {
    assert.deepEqual(addressedAgents("Elle, you there?", [], elle), ["capella"]);
    assert.deepEqual(addressedAgents("Elle, you there?", [], []), []);
    assert.equal(shortNameOf("capella", []), "Ellie");
  });

  it("treat an everyday word like Sunny: the word, unless it's clearly her", () => {
    const honey = [{ name: "Honey", id: "amethyst" }] satisfies ShortName[];
    assert.deepEqual(addressedAgents("Honey, can you help?", [], honey), ["amethyst"]);
    assert.deepEqual(addressedAgents("hey honey.", [], honey), ["amethyst"]);
    assert.deepEqual(addressedAgents("it's so sweet, like honey.", [], honey), []);
    assert.deepEqual(addressedAgents("I put a little honey, you know, in the tea", [], honey), []);
    assert.deepEqual(addressedAgents("What goes on toast? Honey.", [], honey), []);
  });

  it("skip names that are only a greeting, filler or a word after a name", () => {
    for (const name of ["Hey", "ok", "you", "please", "x"]) {
      assert.deepEqual(addressedAgents(`${name}, are you there?`, [], [{ name, id: "sonora" }]), [], name);
    }
  });

  it("take Japanese names too", () => {
    const sora = [{ name: "ソラ", id: "sonora" }] satisfies ShortName[];
    assert.deepEqual(addressedAgents("ソラ、ちょっと見て", [], sora), ["sonora"]);
    assert.deepEqual(addressedAgents("ソラを呼んで", [], sora), ["sonora"]);
  });

  it("are transcriber hotwords and go into the companions' prompts", () => {
    assert.deepEqual(spokenNames([]), [...SPOKEN_NAMES]);
    assert.ok(spokenNames(elle).includes("Elle"));
    assert.match(renamedLine(elle), /Capella “Elle” \(the notes above say Ellie\)/);
  });

  it("are read from the hub's memories on every call once it points at them", () => {
    let saved: ShortName[] = [];
    useShortNames(() => saved);
    assert.deepEqual(addressedAgents("Elle, you there?", []), []);
    saved = [{ name: "Elle", id: "capella" }];
    assert.deepEqual(addressedAgents("Elle, you there?", []), ["capella"]);
    assert.equal(shortNameOf("capella"), "Elle");
    useShortNames(() => {
      throw new Error("database closed");
    });
    assert.deepEqual(addressedAgents("Elle, you there?", []), []);
    assert.equal(shortNameOf("capella"), "Ellie");
    useShortNames(() => []);
  });
});
