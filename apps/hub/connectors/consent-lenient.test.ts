import { describe, expect, it } from "vitest";
import { confirmAnswer, declines } from "./consent.ts";
import { createHeldChanges, MAX_ASKS } from "./held.ts";

/**
 * 13 Dec (owner): consent should be lenient and quick. Natural yeses run the change; clear nos end it; the
 * ambiguous ones ("that's fine", "all good", "ok thanks") still don't count, and a yes with a change in it
 * is still a change.
 */

const YES = [
  "yeah go ahead", "sure", "do it", "yep that's right", "ok send it", "yes do it", "go for it", "yup", "sounds good", "absolutely",
  "please", "yes please", "that works", "perfect go ahead", "k", "kk", "ya sure", "sure why not", "sure, why not", "ok cool",
  "yes that's correct", "yeah do it", "yeah sure go ahead", "fine", "fine by me", "works for me", "go", "ok do it", "lgtm", "👍", "👍🏽", "✅",
  "yes!", "Yeah, go ahead!", "yep, that's right", "Yes. Send it.", "uh huh", "mhm", "right", "exactly", "you got it", "yeah add it",
  "sure, add it", "go on then", "alright do it", "okay go", "Sure thing", "correct", "yeah, sounds good to me", "just do it",
  "Go ahead please", "right, go ahead", "ok go ahead and add it", "looks right", "looks good to me", "yes 👍", "do it!! 🙏", "aye",
];
const NO = [
  "no", "nope", "don't", "not now", "cancel", "never mind", "nevermind", "nah leave it", "no thanks", "stop", "hold off", "skip it",
  "forget it", "forget about it", "don't send it", "wait", "leave it", "no don't", "nah", "not yet", "cancel it", "scrap that",
  "hold on", "don't do it", "actually no", "let's not", "no need", "skip", "drop it", "👎", "❌",
];
const NOT_YES = ["that's fine", "all good", "ok thanks", "sure, thanks", "yes but at 11", "yeah right", "you sure", "yes?", "go to the store", "maybe", "right after lunch", "please move it to 6"];

describe("lenient consent", () => {
  it("reads natural yeses as yes", () => {
    for (const text of YES) expect(confirmAnswer(text, ["add"]), text).toBe("yes");
  });

  it("reads clear nos as no", () => {
    for (const text of NO) expect(confirmAnswer(text, ["add"]), text).toBe("no");
  });

  it("still never takes an ambiguous answer, a change or a question as a yes", () => {
    for (const text of NOT_YES) expect(confirmAnswer(text, ["add"]), text).not.toBe("yes");
  });

  it("reads everyday Japanese yeses, and still not the brush-offs", () => {
    for (const text of ["了解", "りょうかい！", "そうして", "うん、そうして", "もちろん", "ぜひお願いします", "はーい", "それでお願い"]) expect(confirmAnswer(text, ["add"]), text).toBe("yes");
    for (const text of ["はいはい", "いいです", "大丈夫"]) expect(confirmAnswer(text, ["add"]), text).not.toBe("yes");
  });

  it("knows the new nos end a request too", () => {
    for (const text of ["scrap that", "hold off", "drop it", "leave it"]) expect(declines(text), text).toBe(true);
  });
});

describe("held changes with a lenient yes", () => {
  const call = { connector: "lifeos", action: "add_event", kind: "add" as const, title: "Genshin event" };

  it("a natural yes right after her read-back approves it, so a fixed call runs without asking again", () => {
    let t = 0;
    const held = createHeldChanges(() => t);
    held.asked("t1", "nef", call, "Add “Genshin event” tomorrow at 6?", "r1");
    held.ownerSaid("t1", "o1", "sure why not", { id: "r1", agent: "nef" }, "Add “Genshin event” tomorrow at 6?");
    t += 1000;
    expect(held.find("t1", "nef", call)?.approvedBy).toBe("o1");
  });

  it("a thumbs-down ends every held change in the chat", () => {
    const held = createHeldChanges(() => 0);
    held.asked("t1", "nef", call, "Add “Genshin event”?", "r1");
    held.ownerSaid("t1", "o1", "forget it", { id: "r1", agent: "nef" }, "Add “Genshin event”?");
    expect(held.find("t1", "nef", call)).toBeUndefined();
  });

  it("counts each of her asks once, up to the cap", () => {
    const held = createHeldChanges(() => 0);
    for (let i = 1; i <= MAX_ASKS + 1; i += 1) held.asked("t1", "nef", call, "Add “Genshin event”?", `r${i}`);
    // The same reply never counts twice.
    held.asked("t1", "nef", call, "Add “Genshin event”?", "r1");
    expect(held.find("t1", "nef", call)?.askedIn.size).toBe(MAX_ASKS + 1);
    expect(MAX_ASKS).toBe(3);
  });
});

describe("no false yes from a question or a hesitation (review, 13 Dec)", () => {
  const QUESTIONS = ["is that right", "is it correct", "is that ok", "is it fine", "why is that right", "why right now", "why go", "should I", "can you do it", "do you think so"];
  for (const text of QUESTIONS) it(`"${text}" is not a yes`, () => expect(confirmAnswer(text, ["add"])).toBeNull());
  for (const text of ["そうですね…", "そうねー", "そう", "それで", "そうだね"]) it(`「${text}」 is not a yes`, () => expect(confirmAnswer(text, ["add"])).toBeNull());
  for (const text of ["はい", "うん", "お願い", "いいよ", "そうです", "そうして", "yeah, sounds good to me", "go on then", "sure why not", "everything is right", "do it"])
    it(`"${text}" is still a yes`, () => expect(confirmAnswer(text, ["add"])).toBe("yes"));
});
