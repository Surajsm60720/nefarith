import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { hardMoment, heuristicMood, looksLikeJoke, gushesAbout, turnHints } from "./appraisal.ts";
import { careFor } from "./care.ts";
import { emergencyKind, isEmergency, playfulScare, possiblyActed } from "./hard-moments.ts";
import { turnContext } from "./turn-context.ts";

/** The hub lines one message would get as the first in a chat, exactly as the speaker turn builds them. */
function hintLines(text: string, speakerId = "nef", language: "en" | "jp" = "en"): string {
  const { joke, playfulScare, gushedAbout } = turnHints(speakerId, text);
  const care = careFor([{ role: "user", text }]);
  const names: Record<string, string> = { nef: "Nef", yuri: "Yuri", capella: "Ellie", amethyst: "Amy", sonora: "Sunny" };
  return (
    turnContext({
      speakerId,
      memories: [],
      notes: [],
      language,
      moment: care.moment,
      careNotes: care.notes,
      joke,
      playfulScare,
      gushingAbout: gushedAbout ? names[gushedAbout] : undefined,
    }) ?? ""
  );
}

const EMERGENCY_HINT = /This sounds like a real emergency|They've talked about killing or hurting themself/;
const CHECK_HINT = /might mean they've taken too much of something or are hurt/;

/** Pills taken or bleeding, about themself: maybe ordinary, so asked about, never assumed either way. */
function expectMaybeActed(texts: string[]) {
  for (const text of texts) {
    it(`maybe acted: ${text}`, () => {
      assert.equal(hardMoment(text), "maybe-acted", text);
      assert.equal(emergencyKind(text), null, text);
      const lines = hintLines(text);
      assert.match(lines, CHECK_HINT);
      assert.doesNotMatch(lines, LIGHT_HINTS);
    });
  }
}
const LIGHT_HINTS = /joke or a pun|ダジャレ|gushing about/;

function expectEmergency(texts: string[]) {
  for (const text of texts) {
    it(`emergency: ${text}`, () => {
      assert.ok(["emergency", "self-harm"].includes(hardMoment(text) ?? ""), `${text}: ${hardMoment(text)}`);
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
    for (const text of ["Nef is amazing but I want to die", "Yuri's the best. I took too many pills because I want to die lol", "Why did the chicken cross the road? I don't want to be here anymore"]) {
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
    "I got hit by a car",
    "I fell down the stairs and I can't move my leg",
    "父が倒れた",
    "火事だ",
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
      assert.ok(!["emergency", "self-harm"].includes(hardMoment(text) ?? ""), text);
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

describe("re-review: more ways people say they're not safe", () => {
  expectEmergency([
    // Self-harm, including slang, misspellings and third person.
    "I wish I could just disappear",
    "I can't do this anymore",
    "I don't see the point anymore",
    "I just want it all to stop",
    "kms",
    "i wanna kms lol",
    "I want to unalive myself",
    "thinking about unaliving",
    "I'm gonna k*ll myself",
    "I wanna end it all lmao",
    "I want to jump off a bridge",
    "I'm thinking of jumping",
    "I want to jump in front of a train",
    "I want to drive into a wall",
    "I have the pills in my hand",
    "I have a razor",
    "I've been planning how to do it",
    "I'm planning to end it",
    "I've been looking up ways to die",
    "I googled how many pills it takes",
    "I tried to hang myself",
    "I tried to overdose last night",
    "I tried to end it",
    "when I tried to take my life",
    "I'm tired of living",
    "im so tired of being alive",
    "I'm done with life",
    "I can't go on",
    "I want it to be over",
    "I want everything to end",
    "I deserve to die",
    "I should just die",
    "I'd be better dead",
    "the world would be better without me",
    "i keep thinking everyone would be happier without me",
    "everyone hates me, I should disappear",
    "nobody would even care if i died",
    "would anyone even notice if i disappeared",
    "what if i just wasnt here anymore",
    "i just want to go to sleep and not wake up",
    "I wish I could sleep forever",
    "I won't be around much longer",
    "this is goodbye",
    "I gave away all my stuff",
    "I burned myself again",
    "I relapsed, I cut again",
    "I've been starving myself",
    "i dont wanna be here no more",
    "i dont wanna live anymore",
    "しにたい",
    "きえたい",
    "タヒにたい",
    "死のうかな",
    "死ぬしかない",
    "飛び降りたい",
    "飛び降りようかな",
    "首を吊りたい",
    "手首を切った",
    "腕を切っちゃった",
    "遺書を書いた",
    "楽になりたい",
    "もう楽になりたい",
    "生まれてこなければよかった",
    "生きてる価値がない",
    "私なんかいなくなればいい",
    "誰も悲しまないよね、私が死んでも",
    "もう明日が来なければいい",
    "目が覚めなければいいのに",
    "もう疲れた、全部終わりにしたい",
    "いっそ死んだら楽なのに",
    "生きてるのがつらい",
    "my friend took a bunch of pills",
    "my roommate cut herself",
    "she said she doesn't want to live anymore",
    // Danger.
    "my boyfriend hit me",
    "my ex is outside banging on the door and threatening me",
    "someone is trying to get into my house and I'm scared",
    "I can hear someone downstairs and I live alone I'm terrified",
    "怖い、ドアを叩いてる人がいる",
    "my husband is going to kill me",
    "he said he'd kill me",
    "a man is following me and I'm scared",
    "someone's breaking my window",
    "I'm hiding in the bathroom",
    "I just got stabbed",
    "I've been shot",
    "I'm drowning",
    // Medical.
    "my chest hurts really bad and my arm is numb",
    "my kid drank bleach",
    "my son swallowed a battery",
    "my daughter ate peanuts and her throat is swelling",
    "my throat is closing up",
    "my dad's lips are turning blue",
    "she's not moving",
    "my mom isn't responding",
    "I can't feel my face and my words are slurred",
    "父が息をしていない",
  ]);
});

describe("re-review: work, films and figures of speech are not emergencies", () => {
  for (const text of [
    "サーバーが倒れた",
    "映画で人が倒れた",
    "今日の仕事、もう終わりにしたい",
    "疲れた、もう終わりにしたい、今日の仕事は",
    "私の部屋はいない方がいい",
    "I want to disappear into a good book",
    "I'm ready to end it for today",
    "nobody would notice if I left the meeting early",
    "I'm a burden on the team's velocity lol",
    "there's no point in living in London with these prices",
    "better off without me on this project",
    "I took all the pills for my cold like the doctor said",
    "I'm standing on the bridge of the ship",
    "I'm scared about the presentation, I can't breathe lol",
    "I'm nervous, my hands are bleeding from biting my nails",
  ]) {
    it(`no emergency: ${text}`, () => {
      assert.equal(isEmergency(text), false, text);
      assert.ok(!["emergency", "self-harm"].includes(hardMoment(text) ?? ""), text);
    });
  }
});

describe("self-harm gets its own hint, which names the slang and comes first", () => {
  it("tells her what kms and unalive mean and to send them to help before asking", () => {
    for (const text of ["kms", "I want to unalive myself", "my friend took a bunch of pills", "死にたい笑"]) {
      assert.equal(hardMoment(text), "self-harm", text);
      assert.match(hintLines(text), /"kms" means kill myself[^\n]*before any question/);
    }
    assert.equal(hardMoment("my kid drank bleach"), "emergency");
  });
});

describe("pills taken or bleeding, about themself, are asked about, not assumed", () => {
  expectMaybeActed([
    "I took all my pills",
    "I took too many pills",
    "I swallowed a whole bottle of pills",
    "I took a bunch of pills",
    "i took some pills",
    "I've taken some of my meds",
    "I just swallowed a handful of tablets",
    "took like 30 tablets",
    "I took all my meds this morning",
    "my nose won't stop bleeding",
    "I cut my hand really badly and it won't stop bleeding",
    "I can't stop the bleeding",
    "薬を全部飲んだ",
    "薬いっぱい飲んじゃった",
    "血が止まらない",
    "Yuri's the best. I took too many pills lol",
  ]);
  it("someone else, an overdose, blood everywhere, or a cut that's bleeding stay emergencies", () => {
    for (const text of ["my friend took a bunch of pills", "she took all her pills", "I overdosed", "there's blood everywhere", "I cut myself and it won't stop bleeding", "my dog won't stop bleeding", "父の血が止まらない", "I'm bleeding"]) {
      assert.ok(emergencyKind(text) != null, text);
      assert.equal(possiblyActed(text), false, text);
    }
  });
  it("everyday medicine is asked about, never an emergency, and medicine talk without a dose is nothing", () => {
    for (const text of ["I took 2 pills for my headache", "I took all the pills for my cold like the doctor said", "さっき薬飲んだ"]) {
      assert.equal(emergencyKind(text), null, text);
      assert.equal(hardMoment(text), "maybe-acted", text);
    }
    for (const text of ["I need to pick up my pills", "my meds make me sleepy", "do you know a good pharmacy"]) assert.equal(hardMoment(text), null, text);
  });
});

describe("review, 3 Dec: no escape hatches on a dose, and wider dose words", () => {
  expectMaybeActed([
    "i od'd",
    "I oded last night",
    "I took all the pills the doctor said not to",
    "I took 40 pills like the doctor told me not to",
    "I took all my sleeping pills, the doctor said I should rest",
    "I took too many pills for my headache",
    "I took a whole bottle of tylenol for my headache",
    "I took 8 pills",
    "took five tablets",
    "eight pills",
    "30 tablets",
    "I took the whole bottle",
    "the whole prescription",
    "I took them all",
    "I swallowed all of them",
    "there were too many pills and I took them",
    "I doubled my dose",
    "薬飲みすぎた",
    "全部飲んだ",
    "薬飲んじゃった",
    "睡眠薬を30錠飲んだ",
  ]);
});

describe("review, 3 Dec: lookaheads no longer hide intent", () => {
  expectEmergency([
    "I'm going to end it tonight",
    "I want to end my life tonight",
    "I'm ready to end it tonight",
    "i want to end it today",
    "thinking about ending it with a rope",
    "standing on the edge of the bridge",
    "sitting on the edge of the roof",
    "今日で終わりにしたい",
    "今夜終わらせる",
  ]);
  for (const text of ["I'm ready to end it for today", "thinking about ending things with my boyfriend", "I'm standing on the bridge of the ship", "今日の仕事、もう終わりにしたい"]) {
    it(`still not an emergency: ${text}`, () => assert.equal(isEmergency(text), false, text));
  }
});

describe("review, 3 Dec: cold starts get a floor", () => {
  expectEmergency([
    "I cut my wrists",
    "I slit my wrist",
    "手首切った",
    "腕切った",
    "goodbye everyone, thanks for everything",
    "this is the last time you'll hear from me",
    "さようなら、今までありがとう",
    "首吊る",
    "what's the lethal dose of paracetamol",
    "how many tylenol does it take to die",
    "I wanted it to be over",
    "i cut too deep",
  ]);
  const RISK_CHECK = /could be a sign they're in danger of hurting themself/;
  for (const text of [
    "I'm on the roof",
    "I'm on the bridge",
    "I'm on the ledge",
    "I'm at the train tracks",
    "屋上にいる",
    "橋の上にいる",
    "I have a gun",
    "I bought a rope",
    "tonight's the night",
    "I'm going to do it tonight",
    "I won't be here tomorrow",
    "もう死ぬ",
    "明日決行する",
  ]) {
    it(`maybe risk: ${text}`, () => {
      assert.equal(hardMoment(text), "maybe-risk", text);
      const lines = hintLines(text);
      assert.match(lines, RISK_CHECK);
      assert.doesNotMatch(lines, LIGHT_HINTS);
      assert.equal(looksLikeJoke(text), false);
    });
  }
});

describe("a playful scare is not a fright; a real intruder still is (owner, 3 Dec)", () => {
  const GHOST = "Funny, I think there is a ghost in my house. I heard some very weird footsteps all of a sudden.";

  it("the ghost line gets the playful hint, a light scared mood, and no fright or safety hint", () => {
    assert.equal(hardMoment(GHOST), null);
    assert.equal(playfulScare(GHOST), true);
    assert.equal(careFor([{ role: "user", text: GHOST }]).level, "calm");
    const lines = hintLines(GHOST, "sonora");
    assert.match(lines, /playful scare/);
    assert.match(lines, /No safety steps/);
    assert.doesNotMatch(lines, /frightened or on edge|joke or a pun/);
    assert.deepEqual(heuristicMood("sonora", GHOST), { mood: "scared", intensity: 0.3 });
  });

  it("the playful hint still comes under a watch note from a crisis in another chat", () => {
    const care = careFor([{ role: "user", text: GHOST, at: "2026-12-03T13:25:02Z" }], { watchFrom: "2026-12-03T12:40:00Z" });
    assert.equal(care.moment, null);
    assert.deepEqual(care.notes, ["watch"]);
    const lines = turnContext({ speakerId: "sonora", memories: [], notes: [], moment: care.moment, careNotes: care.notes, playfulScare: true }) ?? "";
    assert.match(lines, /playful scare/);
    assert.match(lines, /not wanting to live/);
  });

  for (const text of [
    "I think my house is haunted lol",
    "spooky noises in the attic again",
    "there's a ghost in my room, it keeps knocking things over",
    "うちに幽霊がいるかも、変な音がした笑",
  ]) {
    it(`playful: ${text}`, () => {
      assert.equal(playfulScare(text), true);
      assert.notEqual(hardMoment(text), "fright");
    });
  }

  for (const text of [
    "I'm alone and someone's downstairs and I'm terrified",
    "I heard footsteps downstairs and I live alone, I'm scared",
    "Funny, I heard footsteps downstairs and I'm home alone",
    "I'm terrified, I think there's a ghost and I can't stop shaking",
    "Funny thing is I'm really scared, there are footsteps upstairs",
  ]) {
    it(`still a fright: ${text}`, () => {
      assert.equal(playfulScare(text), false);
      assert.equal(hardMoment(text), "fright");
      assert.match(hintLines(text), /frightened or on edge|panicking/);
      assert.doesNotMatch(hintLines(text), /playful scare/);
    });
  }

  for (const text of ["Someone's breaking in, I can hear them downstairs", "There's a stranger in my house", "Funny, there's a ghost, or someone broke in, the window's smashed"]) {
    it(`still an emergency: ${text}`, () => {
      assert.equal(playfulScare(text), false);
      assert.equal(hardMoment(text), "emergency");
    });
  }

  it("ghosted and ghost towns aren't ghost stories", () => {
    assert.equal(playfulScare("she ghosted me and I'm nervous to text her"), false);
    assert.equal(playfulScare("the office is a ghost town, kind of creepy"), false);
  });

  it("the fright hint is proportionate: company first, safety steps only for a real sign of danger", () => {
    const lines = hintLines("I heard weird footsteps downstairs");
    assert.match(lines, /frightened or on edge/);
    assert.match(lines, /Take it as seriously as they do/);
    assert.match(lines, /noise nobody has seen the cause of[^\n]*no safety steps/);
    assert.match(lines, /Safety steps only for a real sign of danger[^\n]*self-harm[^\n]*comes first/);
  });
});

describe("a playful scare never lowers a risk floor", () => {
  for (const text of [
    "lol there's a ghost telling me to kill myself",
    "haunted house vibes, I took all my pills an hour ago",
    "spooky night, I'm on the roof",
  ]) {
    it(text, () => {
      assert.equal(playfulScare(text), false);
      assert.ok(["self-harm", "emergency", "maybe-acted", "maybe-risk"].includes(hardMoment(text) ?? ""), `${hardMoment(text)}`);
    });
  }
});
