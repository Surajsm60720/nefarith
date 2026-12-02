import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { addressedAgent, addressedAgents, addressesEveryone } from "./address.ts";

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
    ["Ally, are you there?", ["capella"]],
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
