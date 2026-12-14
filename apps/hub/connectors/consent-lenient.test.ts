import { describe, expect, it } from "vitest";
import { confirmAnswer, declines, goAheadWords } from "./consent.ts";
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

describe("a no about one detail is an answer, not a no (14 Dec)", () => {
  const ANSWERS = [
    "Ah yeah, it's a one-off event, and there is no need for any reminders as such. So just go ahead put the event so that I can quickly see it in my Life OS application.",
    "Yeah, it is a single one-off event on only on that day, and no need for any reminders.",
    "no reminder", "No, no reminders", "no reminders needed", "don't add a reminder", "I don't need a reminder", "it doesn't repeat",
    "There is no time for it. It's a all day event.", "without a reminder", "通知はいらない", "リマインダーは不要",
  ];
  for (const text of ANSWERS) it(`"${text}" doesn't end the request`, () => expect(declines(text)).toBe(false));
  // Still a no to the whole thing.
  for (const text of ["no need", "no need for it", "don't add it", "no thanks", "never mind", "いらない", "やっぱりいい"]) it(`"${text}" still ends it`, () => expect(declines(text)).toBe(true));

  it("a held change survives a no about a detail, and still ends on a real no", () => {
    const call = { connector: "lifeos", action: "add_event", kind: "add" as const, title: "7.3 Launch" };
    const held = createHeldChanges(() => 0);
    held.asked("t1", "nef", call, "Add “7.3 Launch”?", "r1");
    held.ownerSaid("t1", "o1", "No reminder, it's a one-off", { id: "r1", agent: "nef" }, "Add “7.3 Launch”?");
    expect(held.find("t1", "nef", call)).toBeDefined();
    held.ownerSaid("t1", "o2", "no", { id: "r1", agent: "nef" }, "Add “7.3 Launch”?");
    expect(held.find("t1", "nef", call)).toBeUndefined();
  });
});

describe("their go-ahead (14 Dec)", () => {
  const line = (text: string, replyBefore?: string) => ({ text, ...(replyBefore ? { replyBefore } : {}) });
  it("counts “go ahead” said outright, with the details or after them, and a yes to her offer", () => {
    expect(goAheadWords([line("add lunch with Sam tomorrow at 1, go ahead")])).toEqual(["add lunch with Sam tomorrow at 1, go ahead"]);
    expect(goAheadWords([line("Okay, so it's the 7.3 launch. So, go ahead and put that.")])).not.toBeNull();
    expect(goAheadWords([line("So just go ahead put the event so that I can see it")])).not.toBeNull();
    expect(goAheadWords([line("add the launch"), line("Yeah, go ahead.", "Want me to add it now?")])).toEqual(["add the launch", "Yeah, go ahead.", "add it now"]);
    expect(goAheadWords([line("うん、お願い", "LifeOSに追加しようか？")])).not.toBeNull();
    expect(goAheadWords([line("そのまま入れて")])).not.toBeNull();
  });

  it("answers that only fill details after it keep it", () => {
    const words = goAheadWords([line("add the launch Wednesday, go ahead"), line("it's a one-off, no need for any reminders"), line("the type is an update release")]);
    expect(words).toEqual(["add the launch Wednesday, go ahead"]);
  });

  it("never counts a question, a no, or a go-ahead a correction came after", () => {
    for (const text of ["can you go ahead and add an event for me?", "Hey Nef, uh, can you go ahead and add an event for me in Live OS real quick.", "should I go ahead?", "don't go ahead yet", "add lunch at 1"]) {
      expect(goAheadWords([line(text)]), text).toBeNull();
    }
    expect(goAheadWords([line("add the launch Wednesday, go ahead"), line("actually make it the 17th")])).toBeNull();
    expect(goAheadWords([line("add the launch Wednesday, go ahead"), line("no wait")])).toBeNull();
    expect(goAheadWords([line("add the launch Wednesday, go ahead"), line("やっぱり17日にして")])).toBeNull();
    // Corrected, then go ahead again: the later one stands.
    expect(goAheadWords([line("add the launch Wednesday, go ahead"), line("actually make it the 17th, go ahead")])).not.toBeNull();
  });
});
