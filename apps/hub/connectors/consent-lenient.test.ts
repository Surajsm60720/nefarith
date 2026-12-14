import { describe, expect, it } from "vitest";
import { answersDraftQuestion } from "./tools.ts";
import { saidNo } from "./builtin/lifeos-draft.ts";
import { confirmAnswer, declines, goAheadWords, requestedKinds, standingRequest } from "./consent.ts";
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
    expect(goAheadWords([line("add lunch with Sam tomorrow at 1, go ahead")], ["Lunch with Sam"])).toEqual(["add lunch with Sam tomorrow at 1, go ahead"]);
    // Words that aren't the event's own, or safe ones, mean no go-ahead.
    expect(goAheadWords([line("add lunch with Sam tomorrow at 1, go ahead")], ["Dinner"])).toBeNull();
    expect(goAheadWords([line("Okay, so it's the 7.3 launch. So, go ahead and put that.")], ["7.3 Launch"])).not.toBeNull();
    expect(goAheadWords([line("So just go ahead put the event so that I can see it")])).not.toBeNull();
    expect(goAheadWords([line("add the launch"), line("Yeah, go ahead.", "Want me to add it now?")])).toEqual(["add the launch", "Yeah, go ahead.", "add it now"]);
    expect(goAheadWords([line("うん、お願い", "LifeOSに追加しようか？")])).not.toBeNull();
    expect(goAheadWords([line("そのまま入れて")])).not.toBeNull();
  });

  it("answers that only fill details after it keep it", () => {
    const words = goAheadWords([line("add the launch Wednesday, go ahead"), line("it's a one-off, no need for any reminders"), line("the type is an update release")], ["7.3 Launch"], ["update release"]);
    expect(words).toEqual(["add the launch Wednesday, go ahead"]);
  });

  it("never counts a question, a no, or a go-ahead a correction came after", () => {
    for (const text of ["can you go ahead and add an event for me?", "Hey Nef, uh, can you go ahead and add an event for me in Live OS real quick.", "should I go ahead?", "don't go ahead yet", "add lunch at 1"]) {
      expect(goAheadWords([line(text)]), text).toBeNull();
    }
    expect(goAheadWords([line("add the launch Wednesday, go ahead"), line("actually make it the 17th")])).toBeNull();
    expect(goAheadWords([line("add the launch Wednesday, go ahead"), line("no wait")])).toBeNull();
    expect(goAheadWords([line("add the launch Wednesday, go ahead"), line("やっぱり17日にして")])).toBeNull();
    // Corrected and "go ahead" in the same breath: the correction holds it back, so it's read back once.
    expect(goAheadWords([line("add the launch Wednesday, go ahead"), line("actually make it the 17th, go ahead")])).toBeNull();
    // Corrected, then go ahead again in a later message: that one stands.
    expect(goAheadWords([line("add the launch Wednesday, go ahead"), line("make it the 17th"), line("ok go ahead")])).not.toBeNull();
  });
});

describe("review of the go-ahead (14 Dec): anything that holds it back means no go-ahead", () => {
  const line = (text: string, replyBefore?: string) => ({ text, ...(replyBefore ? { replyBefore } : {}) });
  const request = line("add lunch with Sam tomorrow at 1pm");
  const ahead = line("add lunch with Sam tomorrow at 1pm, go ahead");

  it("H1: a negated or conditional go-ahead", () => {
    for (const text of [
      "add lunch with Sam tomorrow at 1pm, but I don't want you to go ahead yet",
      "I'll tell you when to go ahead",
      "wait for me to say go ahead",
      "I'd rather you didn't go ahead yet",
      "Don't you dare go ahead",
      "if Sam agrees go ahead",
      "Only go ahead if it's free",
      "No need to go ahead",
    ]) {
      expect(goAheadWords([request, line(text)]), text).toBeNull();
      expect(goAheadWords([line(text)]), text).toBeNull();
    }
    const now = Date.parse("2026-12-06T10:00:00Z");
    expect(standingRequest({ ownerText: "No need to go ahead", earlier: [{ text: "add lunch with Sam tomorrow at 1pm", at: now - 10_000 }], nowMs: now }).goAhead).toBeNull();
    expect(standingRequest({ ownerText: "add lunch at 1, no need to go ahead" }).goAhead).toBeNull();
  });

  it("H2: a question, with or without its “?”", () => {
    for (const text of ["Do you think I should go ahead, or is it too early?", "Do you think I should go ahead, or is it too early", "Is it ok to go ahead", "Did you go ahead, or not?", "should I go ahead", "whether to go ahead"]) {
      expect(goAheadWords([request, line(text)]), text).toBeNull();
    }
  });

  it("H3: a correction or a wait in the same clause", () => {
    for (const text of ["add lunch with Sam tomorrow at 1pm go ahead no wait", "add lunch with Sam tomorrow at 1pm go ahead hold on", "go ahead, actually make it 2"]) {
      expect(goAheadWords([line(text)]), text).toBeNull();
    }
  });

  it("H4: Japanese negatives and questions", () => {
    for (const text of ["進めてはダメ", "入れずに待って", "入れたらだめ", "それでいいか分からない", "進めていいかな", "そのまま入れていいか"]) {
      expect(goAheadWords([line("明日13時にランチを入れて"), line(text)]), text).toBeNull();
      expect(goAheadWords([line("そのまま入れて"), line(text)]), text).toBeNull();
    }
    expect(goAheadWords([line("そのまま入れて")])).not.toBeNull();
  });

  it("H5: a later wait, stop or “not yet” takes it back", () => {
    for (const text of ["Not yet", "not now", "Don't.", "Hold up", "one sec", "let me think", "hmm let me check first", "ちょっと考えさせて", "まだ"]) {
      expect(goAheadWords([ahead, line(text)]), text).toBeNull();
    }
    // Answers that only fill details keep it.
    for (const text of ["it's a one-off, no need for any reminders", "No, no reminders", "If that is one of the subcategories present.", "通知はいらない"]) {
      expect(goAheadWords([ahead, line(text)], ["Lunch with Sam"]), text).not.toBeNull();
    }
  });

  it("H6: a no to the detail they're adding is a no to the change", () => {
    const about = ["add a reminder to call mom at 6"];
    for (const text of ["Don't add a reminder", "I don't need the reminder", "no need for the reminder"]) {
      expect(declines(text, about), text).toBe(true);
    }
    expect(declines("I don't want the alarm", ["set an alarm for 7"])).toBe(true);
    expect(declines("メモはいらない", ["メモを追加して"])).toBe(true);
    // About an event, it's an answer about one detail.
    expect(declines("Don't add a reminder", ["add lunch with Sam tomorrow at 1"])).toBe(false);
    expect(declines("no need for the reminder", ["add the 7.3 launch to LifeOS"])).toBe(false);
  });

  it("M4: a yes to a one-detail question, or to a choice, is no go-ahead", () => {
    expect(goAheadWords([request, line("yes", "Should I add a reminder 30 minutes before?")])).toBeNull();
    expect(goAheadWords([request, line("yeah", "Work calendar or Home?")])).toBeNull();
    expect(goAheadWords([ahead, line("yeah", "Work calendar or Home?")])).toBeNull();
    expect(goAheadWords([request, line("yes", "Want me to add it?")])).not.toBeNull();
  });

  it("M5: a yes to her offer borrows only the message her offer is about, made to her", () => {
    const now = Date.parse("2026-12-06T10:00:00Z");
    const boss = standingRequest({ ownerText: "yeah", previousReply: "Got it. Want me to add lunch with Sam?", earlier: [{ text: "My boss moved the board review to 4pm", at: now - 10_000, answeredBy: ["nef"] }], nowMs: now, speaker: "nef" });
    expect(boss.words).not.toContain("My boss moved the board review to 4pm");
    const told = standingRequest({ ownerText: "yeah", previousReply: "Want me to add it?", earlier: [{ text: "I've got lunch with Sam tomorrow at 1pm", at: now - 10_000, answeredBy: ["nef"] }], nowMs: now, speaker: "nef" });
    expect(told.words).toContain("I've got lunch with Sam tomorrow at 1pm");
    const other = standingRequest({ ownerText: "yeah", previousReply: "Want me to add it?", earlier: [{ text: "I've got lunch with Sam tomorrow at 1pm", at: now - 10_000, answeredBy: ["yuri"] }], nowMs: now, speaker: "nef" });
    expect(other.words).not.toContain("I've got lunch with Sam tomorrow at 1pm");
  });

  it("L1: “No, no reminders” keeps a held change", () => {
    const call = { connector: "applecalendar", action: "add", kind: "add" as const, title: "Lunch with Sam" };
    const held = createHeldChanges(() => 0);
    held.asked("t1", "nef", call, "Add “Lunch with Sam”?", "r1");
    held.ownerSaid("t1", "o1", "No, no reminders", { id: "r1", agent: "nef" }, "Add “Lunch with Sam”?");
    expect(held.find("t1", "nef", call)).toBeDefined();
  });

  it("L2: “I'm free at 3” says nothing about costs", () => {
    expect(saidNo(["I'm free at 3"])).not.toContain("expenses");
    expect(saidNo(["it's free, no costs"])).toContain("expenses");
  });

  it("L3: a long message about something else isn't an answer to her question", () => {
    expect(answersDraftQuestion("honestly I've been thinking a lot about whether my sister should move out of her flat and into somewhere closer")).toBe(false);
    expect(answersDraftQuestion("Ah yeah, it's a one-off event, and there is no need for any reminders as such. So just go ahead put the event so that I can quickly see it in my Life OS application.")).toBe(true);
    expect(answersDraftQuestion("an hour")).toBe(true);
  });

  it("L4: a polite ask beside a question counts only for itself", () => {
    expect(requestedKinds("Did Sam add lunch, could you look?")).toEqual([]);
    expect(requestedKinds("Did Sam add lunch tomorrow, could you check")).toEqual([]);
    expect(requestedKinds("Lunch with Sam tomorrow at 1, can you put it in my calendar?")).toEqual(["add"]);
  });

  it("the 14 Dec go-aheads still count", () => {
    const lines = [
      line("Hey Nef, uh, can you go ahead and add an event for me in Live OS real quick."),
      line("Okay, so it's the seven point three launch, on Wednesday, the sixteenth December, twenty twenty six. There is no time for it. It's a all day event. So, go ahead and put that. And obviously the category is games, and the subcategory is Gen GenImpact."),
      line("Ah yeah, it's a one-off event, and there is no need for any reminders as such. So just go ahead put the event so that I can quickly see it in my Life OS application."),
      line("Ah yeah, the game is Genshin Impact, and the type of event is going to be a update release. If that is one of the subcategories present."),
    ];
    expect(goAheadWords(lines, ["7.3 Launch"], ["Genshin Impact", "update release"])).toEqual(lines.slice(0, 3).map((item) => item.text));
    // Without the event's own details ("Genshin Impact", "update release"), the answer after it holds it back, and
    // in a later answer the title's words excuse nothing.
    expect(goAheadWords(lines, ["7.3 Launch"])).toBeNull();
    expect(goAheadWords(lines, ["7.3 Launch Genshin Impact update release"])).toBeNull();
  });
});

describe("the go-ahead allowlist (re-review, 14 Dec): only known safe words, the rest means one read-back", () => {
  const line = (text: string, replyBefore?: string) => ({ text, ...(replyBefore ? { replyBefore } : {}) });
  const lunch = ["Lunch with Sam"];
  const ahead = line("add lunch with Sam tomorrow at 1pm, go ahead");

  it("counts fillers and safe phrases beside the go-ahead", () => {
    for (const text of [
      "Um, yeah, add lunch with Sam tomorrow at 1pm, go ahead",
      "add lunch with Sam tomorrow at 1pm, I think that's all, go ahead",
      "add lunch with Sam tomorrow at 1pm, go ahead, don't ask me again",
      "add lunch with Sam tomorrow at 1pm, go ahead, no need to read it back",
      "So, add lunch with Sam tomorrow at 1pm real quick, sounds good, go ahead please",
    ]) {
      expect(goAheadWords([line(text)], lunch), text).not.toBeNull();
    }
    expect(goAheadWords([line("add gym after work tomorrow at 6pm, go ahead")], ["Gym"])).not.toBeNull();
    expect(goAheadWords([line("I've got lunch with Sam tomorrow at 1pm"), line("sure, why not", "Want me to add it to your calendar?")], lunch)).not.toBeNull();
    expect(goAheadWords([line("明日13時にサムとランチの予定を入れて。そのまま入れて大丈夫")], ["サムとランチ"])).not.toBeNull();
    // "No need to read it back" and "don't ask me again" are about her asking, never a no to the change.
    expect(declines("go ahead, no need to read it back")).toBe(false);
    expect(declines("go ahead, don't ask me again")).toBe(false);
  });

  it("anything else in the go-ahead message means no go-ahead", () => {
    for (const text of [
      "add lunch with Sam tomorrow at 1pm, go ahead but read it back to me",
      "add lunch with Sam tomorrow at 1pm, go ahead but confirm with me",
      "add lunch with Sam tomorrow at 1pm go ahead stop",
      "add lunch with Sam tomorrow at 1pm, go ahead, abort abort",
      "add lunch with Sam tomorrow at 1pm, go ahead in a bit",
      "add lunch with Sam tomorrow at 1pm, go ahead in an hour",
      "add lunch with Sam tomorrow at 1pm, go ahead, one second",
      "add lunch with Sam tomorrow at 1pm, go ahead, Sam might cancel",
      "No need to go ahead",
      "add lunch with Sam tomorrow at 1pm, no need to go ahead",
    ]) {
      expect(goAheadWords([line(text)], lunch), text).toBeNull();
    }
    for (const text of ["そのまま入れるな", "進めてと言うまで入れるな", "そのまま入れるのは嫌", "そのまま入れるのは反対", "明日13時にサムとランチの予定を入れて。いや、そのまま入れて大丈夫"]) {
      expect(goAheadWords([line("明日13時にサムとランチの予定を入れて"), line(text)], ["サムとランチ"]), text).toBeNull();
      expect(goAheadWords([line(text)], ["サムとランチ"]), text).toBeNull();
    }
  });

  it("detail answers after it keep it", () => {
    for (const text of ["Home, and remind me 30 minutes before", "weekly, until June", "it's not repeating", "Home", "1 hour", "it's a one-off"]) {
      expect(goAheadWords([ahead, line(text, "Which calendar, and a reminder?")], lunch), text).not.toBeNull();
    }
    expect(goAheadWords([line("add lunch with Sam tomorrow, go ahead"), line("at 1pm", "What time?")], lunch)).not.toBeNull();
  });

  it("anything else after it takes it back", () => {
    for (const text of ["キャンセル", "ストップ", "保留で", "pause", "abort", "let's see", "I need to ask Sam first", "I'll ask Sam and get back to you", "the 17th", "at 2pm", "okay", "Home? or Work"]) {
      expect(goAheadWords([ahead, line(text, "Which calendar, and a reminder?")], lunch), text).toBeNull();
    }
    expect(goAheadWords([ahead, line("okay", "Done.")], lunch)).toBeNull();
  });

  it("final review: conditions, words after the go-ahead, and a no hidden in a detail", () => {
    for (const text of [
      "add lunch with Sam tomorrow at 1pm, go ahead once Sam is in",
      "add lunch with Sam tomorrow at 1pm, go ahead after Sam",
      "add lunch with Sam tomorrow at 1pm, go ahead, Sam might bail",
      "add lunch with Sam tomorrow at 1pm go ahead no wait reminders",
    ]) {
      expect(goAheadWords([line(text)], ["Lunch with Sam (might bail)", "Sam is in"]), text).toBeNull();
    }
    expect(goAheadWords([line("add hang out with Sam tomorrow at 1pm go ahead hang on")], ["Hang out with Sam (hang on)"])).toBeNull();
    for (const text of ["Home, if Sam is in", "Home if that's ok with Sam", "Home, once Sam is in", "hang on", "hold on a sec", "just a minute"]) {
      expect(goAheadWords([ahead, line(text, "Which calendar?")], ["Lunch with Sam", "Sam is in", "Hang on"], ["Sam is in", "hang on"]), text).toBeNull();
    }
    // Still fine: time words that are times, and thanks.
    for (const text of ["add gym after work tomorrow at 6pm, go ahead", "add gym tomorrow after 6pm, go ahead", "add gym tomorrow at 6pm, go ahead, cheers", "add gym tomorrow at 6pm, yep go ahead, I trust you, thank you"]) {
      expect(goAheadWords([line(text)], ["Gym"]), text).not.toBeNull();
    }
    expect(goAheadWords([ahead, line("weekly, until June", "Does it repeat?")], lunch)).not.toBeNull();
  });

  it("キャンセル, ストップ and 保留 refuse even with no go-ahead", () => {
    for (const text of ["キャンセル", "ストップ", "保留で", "やっぱりキャンセル"]) expect(declines(text), text).toBe(true);
    // A delete asked for in Japanese stays one.
    expect(declines("ヨガをキャンセルして")).toBe(false);
  });
});
