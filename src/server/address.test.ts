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
  ];
  for (const [text, expected] of cases) {
    it(`${JSON.stringify(text.slice(0, 50))} → ${expected}`, () => {
      assert.equal(addressesEveryone(text), expected);
    });
  }
});
