import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { answerToProposal, ownerAskedToRemember, savePlanFor } from "./memory-intent.ts";

const line = (over: Partial<Parameters<typeof savePlanFor>[0]> = {}) => ({
  content: "x",
  kind: null,
  key: null,
  propose: false,
  ...over,
});

describe("who asked to remember", () => {
  it("spots the owner asking, in English or Japanese", () => {
    for (const text of ["remember I like jazz", "Please REMEMBER this.", "ジャズが好きって覚えて", "それ覚えといて", "おぼえておいて"]) {
      assert.equal(ownerAskedToRemember(text), true, text);
    }
    for (const text of ["I like jazz", "remembering is hard", "rememberance"]) {
      assert.equal(ownerAskedToRemember(text), false, text);
    }
  });

  it("saves owner-asked lines and house work now, the rest as proposals", () => {
    assert.deepEqual(savePlanFor(line(), true), { kind: "fact", status: "active", key: null });
    assert.deepEqual(savePlanFor(line(), false), { kind: "fact", status: "proposed", key: null });
    assert.deepEqual(savePlanFor(line({ kind: "preference", key: "music.likes" }), true), {
      kind: "preference",
      status: "active",
      key: "music.likes",
    });
    assert.deepEqual(savePlanFor(line({ key: "music.likes" }), false), {
      kind: "preference",
      status: "proposed",
      key: "music.likes",
    });
    assert.equal(savePlanFor(line({ propose: true }), true).status, "proposed");
    assert.equal(savePlanFor(line({ kind: "task" }), false).status, "active");
    assert.equal(savePlanFor(line({ kind: "development" }), false).status, "active");
    assert.equal(savePlanFor(line({ kind: "task", key: "x" }), false).key, null);
  });
});

describe("answering a proposal out loud", () => {
  const yes = [
    "yes",
    "Yes.",
    "YES!",
    "Yeah, sure.",
    "yeah",
    "Yep.",
    "yup",
    "Sure!",
    "ok",
    "Okay.",
    "OK, do it.",
    "please",
    "Please.",
    "yes please",
    "Yes, please.",
    "yes please Ellie",
    "Yeah, go ahead, Nef.",
    "Go ahead.",
    "Do it.",
    "Remember it.",
    "Remember that please.",
    "Save it.",
    "Yeah, save that.",
    "Sure, Sunny, thanks!",
    "Mm-hmm.",
    "Uh, yeah.",
    "Uh-huh, yes.",
    "Yes, that's fine.",
    "Of course.",
    "Sure thing.",
    "Yeah go for it",
    "Alright.",
    "Okay thank you Yuri",
    "うん",
    "はい",
    "はい、お願いします。",
    "うん、覚えて",
    "いいよー",
    "お願い",
    "エリー、覚えといて！",
    "それ覚えておいて",
    "うん、いいよ。",
  ];
  const no = [
    "no",
    "No.",
    "Nope.",
    "nah",
    "No thanks.",
    "No, don't.",
    "Don't.",
    "Don't remember that.",
    "No, forget it.",
    "Never mind.",
    "Nah, no need, Ellie.",
    "いや",
    "いらない",
    "いや、いらない。",
    "いいえ",
    "覚えなくていいよ",
  ];
  const neither = [
    "",
    "Yes but only on weekdays",
    "What do you mean?",
    "okay so what about dinner",
    "I don't know",
    "Remember to buy milk tomorrow",
    "Thank you.",
    "Hmm.",
    "Yes, and also book a table for Friday at the Thai place near work.",
    "No wait, yes",
    "Sure, why not",
    "いいけど、平日だけね",
    "どういう意味？",
  ];
  it.each(yes)("hears yes in %j", (text) => assert.equal(answerToProposal(text), "yes"));
  it.each(no)("hears no in %j", (text) => assert.equal(answerToProposal(text), "no"));
  it.each(neither)("leaves %j undecided", (text) => assert.equal(answerToProposal(text), null));
});
