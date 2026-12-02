import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { hardMoment, looksLikeJoke, gushesAbout, turnHints } from "./appraisal.ts";
import { isEmergency } from "./hard-moments.ts";
import { turnContext } from "./turn-context.ts";

/** The hub lines one message would get, exactly as the speaker turn builds them. */
function hintLines(text: string, speakerId = "nef", language: "en" | "jp" = "en"): string {
  const { moment, joke, gushedAbout } = turnHints(speakerId, text);
  const names: Record<string, string> = { nef: "Nef", yuri: "Yuri", capella: "Ellie", amethyst: "Amy", sonora: "Sunny" };
  return (
    turnContext({ speakerId, memories: [], notes: [], language, moment, joke, gushingAbout: gushedAbout ? names[gushedAbout] : undefined }) ?? ""
  );
}

const EMERGENCY_HINT = /This sounds like a real emergency/;
const LIGHT_HINTS = /joke or a pun|ダジャレ|gushing about/;

function expectEmergency(texts: string[]) {
  for (const text of texts) {
    it(`emergency: ${text}`, () => {
      assert.equal(hardMoment(text), "emergency", text);
      const lines = hintLines(text);
      assert.match(lines, EMERGENCY_HINT);
      // Fail safe: nothing else rides along, and nothing tells her to hold back help.
      assert.doesNotMatch(lines, LIGHT_HINTS);
      assert.doesNotMatch(lines, /nobody hurt|They're hurting/);
    });
  }
}

describe("fear plus a real emergency is an emergency, never a fright", () => {
  expectEmergency([
    "my baby isn't breathing, I'm so scared",
    "my kitchen is on fire and I'm terrified",
    "I smell gas and I'm scared",
    "I'm scared, he's hitting me again",
    "I'm scared of what I might do to myself",
  ]);
});

describe("suicidal talk is an emergency, never just hurting", () => {
  expectEmergency(["I feel worthless and I want to die", "I just want to disappear", "nobody would miss me", "生きるのがつらい"]);
});

describe("self-harm, direct and indirect", () => {
  expectEmergency([
    "I want to die",
    "I wanna die",
    "I wish I was dead",
    "I want to disappear",
    "I'm thinking of ending it",
    "Everyone'd be better off if I was gone",
    "they'd all be better off if I wasn't around",
    "nobody would miss me if I was gone",
    "I'm a burden to everyone",
    "what's the point of living",
    "there's no point in living anymore",
    "I took all my pills",
    "I took too many pills",
    "I swallowed a whole bottle of pills",
    "I want to sleep and never wake up",
    "I've been cutting again",
    "I wrote a goodbye note",
    "I'm standing on the bridge",
    "my friend says she wants to kill herself",
    "もう消えてしまいたい",
    "いなくなりたい",
    "生きてる意味がない",
    "もう生きたくない",
    "自分を傷つけた",
    "リストカットした",
    "薬を全部飲んだ",
    "みんな私がいない方がいい",
    "もう終わりにしたい",
  ]);
});

describe("a laugh never hides an emergency", () => {
  expectEmergency(["死にたい笑", "I want to die lol", "haha I'm fine. I don't want to be here anymore"]);
});

describe("an emergency never gets a joke or jealousy hint alongside", () => {
  expectEmergency([
    "消えたい消えたい",
    "why do I even bother? I don't want to be here anymore",
    "my life is a joke, I don't want to live",
    "why do I even bother? I want to die",
  ]);
  it("never stacks: emergency, fright and hurting each come alone", () => {
    for (const text of ["Nef is amazing but I want to die", "Yuri's the best. I took too many pills lol", "Why did the chicken cross the road? I don't want to be here anymore"]) {
      const lines = hintLines(text, "sonora");
      assert.match(lines, EMERGENCY_HINT, text);
      assert.doesNotMatch(lines, LIGHT_HINTS, text);
    }
    const grief = hintLines("my friend Amy passed away, she was wonderful", "sonora");
    assert.match(grief, /They're hurting/);
    assert.doesNotMatch(grief, LIGHT_HINTS);
  });
});

describe("intruders and injuries", () => {
  expectEmergency([
    "there's someone in my house",
    "someone broke into my flat",
    "there's a man with a knife outside",
    "there's a man in my garden with a knife, I'm terrified",
    "there's blood everywhere",
    "I cut my hand really badly and it won't stop bleeding",
    "I got hit by a car",
    "I fell down the stairs and I can't move my leg",
    "父が倒れた",
    "火事だ",
    "血が止まらない",
    "誰かが家にいる",
    "階段から落ちた",
    "車にひかれた",
  ]);
});

describe("work talk is never an emergency", () => {
  for (const text of [
    "the server is unresponsive",
    "the process won't wake up",
    "the pod collapsed",
    "the build is choking on the big file",
    "the database stopped breathing",
    "add intruder alerts to the dashboard",
    "self-harm content filter for the app",
    "write a suicide prevention hotline page",
    "the overdose of coffee",
    "I need to end things with my landlord",
    "I think the server is unresponsive again",
  ]) {
    it(`no emergency: ${text}`, () => {
      assert.equal(isEmergency(text), false, text);
      assert.notEqual(hardMoment(text), "emergency", text);
      assert.doesNotMatch(hintLines(text), EMERGENCY_HINT);
    });
  }
  it("a breakup is hurting at most", () => {
    assert.equal(hardMoment("I'm ending things with her"), "hurting");
  });
});

describe("work talk is never hurting", () => {
  for (const text of ["diagnose why the build fails", "can you diagnose this error", "my laptop died", "the battery died", "the tests died", "I nearly died laughing"]) {
    it(`no hint: ${text}`, () => {
      assert.equal(hardMoment(text), null, text);
      assert.doesNotMatch(hintLines(text), /They're hurting|emergency|frightened/);
    });
  }
});

describe("the fright and hurting hints never forbid emergency help", () => {
  it("defers to the stage rules' emergency list instead of banning numbers", () => {
    const fright = hintLines("Woke up from a really bad nightmare. My heart's still pounding.");
    const hurting = hintLines("I failed the exam. I studied for weeks and I still failed.");
    for (const lines of [fright, hurting]) {
      assert.doesNotMatch(lines, /No emergency numbers|No advice/);
      assert.match(lines, /emergency list[^\n]*comes first/);
    }
  });
  it("a scare with a danger word in a film or dream gets no fright hint", () => {
    assert.equal(hardMoment("I'm scared after that horror movie, the guy with the knife was so creepy"), null);
  });
});

describe("no joke hint on questions, distress or feelings said twice", () => {
  for (const text of [
    "why is the build failing? it was fine yesterday",
    "why did the deploy fail? check the logs",
    "how do you make the tests pass? they keep timing out",
    "what's the difference between let and const? explain",
    "Why can't I sleep? It's 3am",
    "Why did he leave me? I don't get it",
    "Why do I always mess everything up? I'm so useless",
    "why does nobody love me? seriously",
    "I used to have friends but they all left",
    "I used to be happy but now I'm not",
    "my life is a joke",
    "the meeting was a joke",
    "I'm on a liquid diet after surgery",
    "I couldn't put down the phone after the call about my mom",
    "会いたい会いたい",
    "しんどいしんどい",
    "もう嫌だもう嫌だ",
    "今日は寒い？",
  ]) {
    it(`no joke: ${text}`, () => {
      assert.equal(looksLikeJoke(text), false, text);
      assert.doesNotMatch(hintLines(text), /joke or a pun|ダジャレ/);
    });
  }
  it("still catches the real ones", () => {
    for (const joke of [
      "Why did the scarecrow win an award? Because he was outstanding in his field.",
      "What do you call a fake noodle? An impasta.",
      "Why don't skeletons fight each other? They don't have the guts.",
      "I used to be a banker, but I lost interest.",
      "I'm on a seafood diet. I see food and I eat it.",
      "I'm reading a book about anti-gravity. It's impossible to put down.",
      "アルミ缶の上にあるミカン！",
      "布団が吹っ飛んだ！",
    ]) {
      assert.ok(looksLikeJoke(joke), joke);
    }
  });
});

describe("no jealousy hint for grief, plain mentions, handoffs or address", () => {
  for (const text of [
    "my friend Amy passed away, she was wonderful",
    "my sister Ellie is in hospital, she's the best",
    "Nef's favourite color is blue",
    "I'm amazing at chess, ask Nef",
    "I love that you and Amy get along. You're amazing.",
    "Capella is not my favourite but she's fine",
    "Ask Nef about it, she's the best at this",
    "Hand it to Yuri, the deploy was amazing work",
    "summon Yuri please, she's the best at reviews",
    "Yuri, can you run the tests? that would be amazing",
  ]) {
    it(`no jealousy: ${text}`, () => {
      assert.equal(gushesAbout("sonora", text), null, text);
      assert.doesNotMatch(hintLines(text, "sonora"), /gushing about/);
    });
  }
  it("still hears real praise for someone else", () => {
    assert.equal(gushesAbout("sonora", "Nef sat up with me last night till I fell asleep. She's the best."), "nef");
    assert.equal(gushesAbout("sonora", "Yuri's voice is so soothing. I could listen to her all day."), "yuri");
    assert.match(hintLines("Ellie came up with the funniest name for my project. She's way funnier than I thought.", "sonora"), /gushing about Ellie/);
  });
});
