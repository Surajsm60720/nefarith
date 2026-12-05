import assert from "node:assert/strict";
import { describe, it } from "vitest";
import {
  addressedAgent,
  addressedAgents,
  addressesEveryone,
  asksEveryone,
  useWakePhrases,
  wakePhraseFromMemory,
  wakePhrasesFrom,
  type WakePhrase,
} from "./address.ts";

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
