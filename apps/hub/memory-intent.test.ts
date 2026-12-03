import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { answerToProposal, asksToRemember, ownerAskedToRemember, ownerSaysDone, savePlanFor, statedPreference } from "./memory-intent.ts";

const line = (over: Partial<Parameters<typeof savePlanFor>[0]> = {}) => ({
  content: "x",
  kind: null,
  key: null,
  propose: false,
  ...over,
});

describe("who asked to remember", () => {
  const asks = [
    "remember I like jazz",
    "Please REMEMBER this.",
    "Remember that I want my files named date first, always.",
    "Ellie, remember I'm vegan",
    "remember, I'm allergic to peanuts",
    "can you remember that I'm vegan?",
    "Could you please remember my sister's name is Meera?",
    "I want you to remember this: I hate cilantro.",
    "ジャズが好きって覚えて",
    "それ覚えといて",
    "おぼえておいて",
    "覚えてね、私は猫派。",
    "これ覚えてくれる？",
  ];
  const notAsks = [
    "I like jazz",
    "remembering is hard",
    "rememberance",
    "do you remember when we went to Kyoto?",
    "Do you remember when we went to Kyoto",
    "I don't remember",
    "I don't remember that at all.",
    "you remember my sister?",
    "remember me?",
    "don't remember that",
    "Do not remember that.",
    "never remember this",
    "I remember the first time.",
    "I still remember Kyoto",
    "remember to buy milk",
    "Remember to call mum tomorrow.",
    "remember when we got lost?",
    "remember?",
    "覚えてる？",
    "覚えてない",
    "覚えていない",
    "京都のこと覚えてる？",
  ];
  it.each(asks)("hears an ask to remember in %j", (text) => assert.equal(ownerAskedToRemember(text), true));
  it.each(notAsks)("hears no ask to remember in %j", (text) => assert.equal(ownerAskedToRemember(text), false));

  it("knows when the owner says a task is finished", () => {
    for (const text of ["the cutover's done", "Done!", "finished it", "that's sorted", "did it", "終わった", "できたよ", "済んだ"]) {
      assert.equal(ownerSaysDone(text), true, text);
    }
    for (const text of ["is the cutover done?", "not done yet", "it isn't finished", "did the cutover happen", "まだ終わってない", "終わった？"]) {
      assert.equal(ownerSaysDone(text), false, text);
    }
  });

  it("knows when a reply asked out loud whether to keep something", () => {
    for (const text of [
      "Every morning? Show-off. Want me to remember that?",
      "[emotion:bright] Jazz. Should I keep that?",
      "Huh. Want me to save that? I can.",
      "Note that down?",
      "猫派なんだ。覚えておく？",
    ]) {
      assert.equal(asksToRemember(text), true, text);
    }
    for (const text of ["Want me to put on lo-fi?", "Remember that?! No way. Anyway, lunch?", "Got it.", "I'll remember. What's next?"]) {
      assert.equal(asksToRemember(text), false, text);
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
    "All right.",
    "no, keep it",
    "nah keep it",
    "No no, remember it",
    "no, remember that",
    "don't forget it",
    "do not forget that",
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
    "No, don't keep it.",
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
    "yeah right",
    "Yeah, right.",
    "oh sure",
    "Oh sure, Ellie.",
    "Yes?",
    "ok?",
    "No?",
    "はい？",
    "そう",
    "はいはい",
    "いいけど、平日だけね",
    "どういう意味？",
  ];
  it.each(yes)("hears yes in %j", (text) => assert.equal(answerToProposal(text), "yes"));
  it.each(no)("hears no in %j", (text) => assert.equal(answerToProposal(text), "no"));
  it.each(neither)("leaves %j undecided", (text) => assert.equal(answerToProposal(text), null));
});

describe("statedPreference", () => {
  const stated = [
    "I do not like fish food",
    "I don't like fish",
    "I love jazz",
    "I'm allergic to peanuts",
    "I'm vegetarian",
    "By the way, I can't stand cilantro. It ruins everything.",
    "I hate Mondays",
    "I'm not a fan of horror movies",
    "I have a nut allergy",
    "I don't drink coffee",
    "my favourite colour is green",
    "魚が苦手",
    "甘いもの大好き",
    "辛いものが苦手なんだ",
    "猫アレルギーがある",
    "私はビーガンです",
  ];
  const notStated = [
    "I don't like this weather today",
    "I'm tired",
    "I love you",
    "I love Sunny",
    "I hate this bug",
    "Do you like jazz?",
    "I'd like a coffee",
    "I love that idea",
    "I like it",
    "I hate myself",
    "I'm so tired of living",
    "I don't like being alone",
    "I don't like how you said that",
    "I love the song you just played",
    "I like your hair",
    "I love jazz lol",
    "I don't like the weather right now",
    "My sister Meera just moved to Berlin for work.",
    "I always wake up at 6, even on weekends. No alarm needed.",
    "ugh. finally done with work for today.",
    "君が好き",
    "今日は疲れた",
    "好きな人がいる",
    "寿司好き？",
    // Review, 3 Dec: distress, people and sarcasm are never auto-saved.
    "もう無理",
    "全部無理",
    "私が嫌い",
    "I hate my body",
    "I don't eat anymore",
    "I hate taking my meds",
    "I like Sarah",
    "I love my girlfriend",
    "I can't stand my boss",
    "彼が嫌い",
    "彼女が好き",
    "ママが嫌い",
    "I love getting stuck in traffic",
  ];
  it.each(stated)("hears a lasting preference in %j", (text) => assert.equal(statedPreference(text), true));
  it.each(notStated)("leaves %j alone", (text) => assert.equal(statedPreference(text), false));
});
