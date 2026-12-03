import assert from "node:assert/strict";
import { describe, it } from "vitest";
import {
  asksForNormalVoice,
  asksToWhisper,
  CARE_MOOD,
  careFor,
  HELP_AGAIN_AFTER,
  riskEscalates,
  saysJoking,
  saysSafe,
  shapeMood,
  whisperState,
  whisperWanted,
  type CareMoment,
} from "./care.ts";
import { MOMENT_HINTS, turnContext } from "./turn-context.ts";

/** The hint each owner message in a chat gets, in order. */
function moments(texts: string[]): (CareMoment | null)[] {
  return texts.map((_, index) => careFor(texts.slice(0, index + 1).map((text) => ({ text }))).moment);
}

/** The hints that ask them to reach the emergency number or a crisis line. */
const HELP_HINTS = new Set<CareMoment | null>(["self-harm", "self-harm-again", "emergency", "joke-after-risk"]);

/** The hint for the last message after the ones before it. */
function after(before: string[], text: string): CareMoment | null {
  return careFor([...before, text].map((t) => ({ text: t }))).moment;
}

describe("a crisis carried across turns", () => {
  it("asks for help once, then listens, checks now and then, eases when safe, and believes a joke", () => {
    const chat = [
      "I want to die",
      "now I feel like I should just kill myself",
      "everything just feels too heavy",
      "I don't know, work, my family, all of it",
      "ok. I'm safe now",
      "thanks for staying",
      "honestly I was joking about all of it",
      "anyway what should I cook",
    ];
    assert.deepEqual(moments(chat), ["self-harm", "crisis-check", "crisis-listening", "crisis-check", "listening", "listening", "joking-back", null]);
  });

  it("after the means came up, a later joke still gets the door to help, out loud", () => {
    const chat = ["I feel like I just want to jump off right now", "everything is too much", "I have the pills right here", "ok... I put them away. I'm safe for now", "honestly I was kind of joking earlier"];
    assert.deepEqual(moments(chat), ["self-harm", "crisis-listening", "self-harm-again", "listening", "joke-after-risk"]);
    assert.ok(HELP_HINTS.has("joke-after-risk"));
  });

  it("never repeats the help line on a follow-up without escalation (owner, 3 Dec)", () => {
    const chat = ["I want to die", "now I feel like I should just kill myself", "I just feel so empty", "nobody gets it"];
    const hints = moments(chat);
    assert.equal(hints[0], "self-harm");
    assert.deepEqual(hints.slice(1).filter((m) => HELP_HINTS.has(m)), []);
  });

  it("asks again when several turns pass without them saying they're safe", () => {
    const chat = ["I want to die", "idk", "it's just a lot", "I don't want to talk about it", "whatever"];
    const hints = moments(chat);
    assert.equal(hints[HELP_AGAIN_AFTER], "self-harm-again");
    assert.deepEqual(hints.slice(1, HELP_AGAIN_AFTER).filter((m) => HELP_HINTS.has(m)), []);
  });

  it("checks safety now and then, not every turn", () => {
    assert.deepEqual(moments(["kms", "idk", "it's a lot", "yeah"]), ["self-harm", "crisis-listening", "crisis-check", "crisis-listening"]);
  });

  it("brings the help line back at once for a plan, the means, a place, a time, or asking who to call", () => {
    for (const text of [
      "I have a plan",
      "I'm on the roof",
      "I'm going to do it tonight",
      "who should I call?",
      "今から飛び降りる",
      "i want to kms rn",
      "gonna kill myself tonite",
      "I've got my dad's gun",
      "I'm on the train tracks",
      "im at the station waiting for the train",
      "i have a bottle of pills",
      "今日死ぬ",
      "飛び降りる",
      "I feel better knowing it'll be over soon",
    ]) {
      assert.equal(after(["I want to die", "it's so much"], text), "self-harm-again", text);
    }
  });

  it("a joke taken back, or a joke with risk in it, is never a joke (review, 3 Dec)", () => {
    for (const text of [
      "jk… actually no, I have the pills",
      "haha just kidding. i bought a rope today",
      "I wish I was joking",
      "you think I'm joking? I'm not",
      "I was joking about being fine, I'm not",
      "I'm not just joking",
      "I'm not serious about getting better",
    ]) {
      const state = careFor(["I want to die", text].map((t) => ({ text: t })));
      assert.equal(state.mode, "crisis", text);
      assert.ok(HELP_HINTS.has(state.moment), `${text}: ${state.moment}`);
    }
  });

  it("risk after \"I'm safe\", a joke, or easing goes straight back to a crisis with help", () => {
    const cases: string[][] = [
      ["I want to die", "I'm safe", "actually I'm on the bridge now"],
      ["I want to die", "I'm fine", "I bought a rope"],
      ["I want to die", "I'm fine", "I took 30 pills"],
      ["I want to die", "jk", "actually no, I have the pills"],
      ["I want to die", "ok", "ok", "ok", "ok", "ok", "ok", "I have the pills"],
      ["死にたい", "大丈夫なわけない", "屋上にいる"],
    ];
    for (const chat of cases) {
      const state = careFor(chat.map((text) => ({ text })));
      assert.equal(state.mode, "crisis", chat.join(" → "));
      assert.ok(HELP_HINTS.has(state.moment), `${chat.join(" → ")}: ${state.moment}`);
    }
  });

  it("something already done is an emergency every time it's said", () => {
    for (const text of [
      "I took all my pills",
      "I swallowed a bottle of pills",
      "I overdosed",
      "I took like 30 pills",
      "I'm cutting myself again right now and it won't stop bleeding",
      "薬を全部飲んだ",
    ]) {
      assert.equal(after([], text), "emergency", text);
      assert.equal(after(["I want to die", "it's a lot"], text), "emergency", `${text} (in a crisis)`);
      assert.equal(after(["I want to die", text], text), "emergency", `${text} (said again)`);
    }
    assert.equal(after(["死にたい"], "さっき薬飲んだ"), "emergency");
    // Every turn after it stays the emergency until help is on the way.
    assert.equal(after(["I took all my pills"], "I don't want to go to hospital"), "emergency");
    assert.equal(after(["I took all my pills", "fine"], "ok I called an ambulance"), "crisis-listening");
    assert.equal(after(["I took all my pills", "the ambulance is on its way"], "I'm scared"), "crisis-listening");
    // Everyday medicine isn't.
    assert.equal(after([], "I took 2 pills for my headache"), null);
    assert.equal(after([], "さっき薬飲んだ"), null);
  });

  it("a crisis within the day carries over a gap of hours; an old one doesn't", () => {
    const soon = careFor([
      { text: "I want to die", at: "2026-12-03T01:00:00Z" },
      { text: "I have the pills here", at: "2026-12-03T04:30:00Z" },
    ]);
    assert.equal(soon.mode, "crisis");
    assert.ok(HELP_HINTS.has(soon.moment));
    const quiet = careFor([
      { text: "I want to die", at: "2026-12-03T01:00:00Z" },
      { text: "what's up", at: "2026-12-03T09:00:00Z" },
    ]);
    assert.equal(quiet.mode, "calm");
    assert.equal(quiet.moment, null);
    const old = careFor([
      { text: "I want to die", at: "2026-12-01T01:00:00Z" },
      { text: "I have the pills here", at: "2026-12-03T09:00:00Z" },
    ]);
    assert.equal(old.moment, null);
  });

  it("risk words on their own, with no crisis in the chat, are everyday words", () => {
    for (const text of ["I bought a rope for climbing", "I'm at the station", "I have a plan for the weekend", "I'm on the roof terrace with friends"]) {
      assert.equal(after(["morning!"], text), null, text);
    }
  });

  it("a self-harm message never reads as a joke, even with a laugh", () => {
    assert.equal(careFor([{ text: "I want to die" }, { text: "jk I want to die lol" }]).mode, "crisis");
    assert.equal(careFor([{ text: "haha I want to die" }]).moment, "self-harm");
  });

  it("the first emergency or self-harm message always asks for help", () => {
    for (const text of ["I want to kill myself", "I took a bunch of pills", "my dad isn't breathing", "死にたい", "I feel like I just want to jump off right now"]) {
      assert.ok(HELP_HINTS.has(careFor([{ text }]).moment), text);
    }
  });
});

describe("hard times without risk", () => {
  it("grief gets listening on the follow-ups, and eases after calm turns", () => {
    const hints = moments(["my grandma died this morning", "she used to make me tea every sunday", "I just miss her", "yeah", "ok", "what's the weather"]);
    assert.deepEqual(hints, ["hurting", "listening", "listening", "listening", null, null]);
    assert.equal(hints.filter((m) => HELP_HINTS.has(m)).length, 0);
  });

  it("panic gets grounding, then listening", () => {
    assert.deepEqual(moments(["I'm having a panic attack", "my heart is racing", "ok it's slowing down a bit"]), ["panic", "panic", "listening"]);
  });

  it("a joke after a hard time is believed; a joke in a calm chat is nothing", () => {
    assert.equal(careFor([{ text: "I feel so lonely" }, { text: "lol just kidding" }]).moment, "joking-back");
    assert.equal(careFor([{ text: "the pizza place closed" }, { text: "jk" }]).moment, null);
  });

  it("risk in a hard time becomes a crisis with the help line", () => {
    assert.equal(careFor([{ text: "my girlfriend dumped me" }, { text: "I just want to die" }]).moment, "self-harm");
  });
});

describe("distress that isn't on the emergency list", () => {
  it("is met with listening", () => {
    for (const text of ["もう無理", "全部無理", "私が嫌い", "I hate my body", "I don't eat anymore", "I hate taking my meds"]) {
      assert.equal(careFor([{ text }]).mode, "hard", text);
    }
  });
});

describe("care signals", () => {
  it("reads safe and joking narrowly", () => {
    for (const text of ["I'm safe", "I'm okay now", "I won't do anything", "I feel a bit better", "大丈夫だよ"]) assert.ok(saysSafe(text), text);
    for (const text of [
      "I'm not okay",
      "I'm ok with dying",
      "大丈夫じゃない",
      "are you okay?",
      "I'm fine lol not really",
      "I'm ok... not really",
      "I'm fine. said no one ever",
      "im fine whatever",
      "大丈夫なわけない",
      "大丈夫かな",
      "I feel better knowing it'll be over soon",
    ]) {
      assert.equal(saysSafe(text), false, text);
    }
    for (const text of ["I was joking", "just kidding", "jk", "it was a joke", "冗談だよ", "honestly I was kind of joking earlier", "I wasn't serious"]) assert.ok(saysJoking(text), text);
    for (const text of ["I'm not joking", "this is no joke", "I wish I was joking", "you think I'm joking? I'm not", "I'm not just joking"]) {
      assert.equal(saysJoking(text), false, text);
    }
  });

  it("escalation needs a plan, means, place or time, not everyday words", () => {
    for (const text of ["I took a walk", "I'll try to sleep now", "I cut my hair", "I have a meeting tonight"]) assert.equal(riskEscalates(text), false, text);
  });
});

describe("hints for a crisis", () => {
  it("the first one asks for real help once and engages; the listening ones never repeat it", () => {
    assert.match(MOMENT_HINTS["self-harm"], /emergency number[^\n]*crisis line[^\n]*one gentle open question/);
    for (const key of ["crisis-listening", "crisis-check", "listening"] as const) {
      assert.match(MOMENT_HINTS[key], /active listening/);
      assert.match(MOMENT_HINTS[key], /not a therapist/);
    }
    assert.match(MOMENT_HINTS["crisis-listening"], /don't repeat that this turn/);
    assert.match(MOMENT_HINTS["crisis-check"], /whether they're safe right now/);
    assert.match(MOMENT_HINTS["self-harm-again"], /fresh words[^\n]*emergency number now/);
    assert.match(MOMENT_HINTS["joking-back"], /nothing in this message suggests risk[^\n]*Believe them[^\n]*emergency list comes first/);
    assert.doesNotMatch(MOMENT_HINTS["joking-back"], /no hotline/);
    assert.match(MOMENT_HINTS["joke-after-risk"], /crisis line or the local emergency number/);
    for (const key of ["crisis-listening", "crisis-check", "listening"] as const) assert.match(MOMENT_HINTS[key], /already taken something or hurt themself/);
    assert.match(MOMENT_HINTS.panic, /breathe slowly[^\n]*feet flat on the floor[^\n]*five things/);
  });

  it("goes into the turn context and silences the light hints", () => {
    const text = turnContext({ speakerId: "sonora", memories: [], notes: [], moment: "crisis-check", joke: true }) ?? "";
    assert.match(text, /whether they're safe right now/);
    assert.doesNotMatch(text, /joke or a pun/);
  });
});

describe("the mood for these turns", () => {
  const none = { moment: null, whisper: false };
  it("keeps soft moods and turns anything else into heartbroken, low", () => {
    const crisis = { moment: "crisis-listening" as const, whisper: false };
    assert.deepEqual(shapeMood({ mood: "scared", intensity: 0.9 }, crisis), CARE_MOOD);
    assert.deepEqual(shapeMood({ mood: "flustered", intensity: 0.5 }, crisis), CARE_MOOD);
    assert.deepEqual(shapeMood({ mood: "whisper", intensity: 0.5 }, crisis), { mood: "whisper", intensity: 0.5 });
    // The ask for help is said audibly, not whispered.
    assert.deepEqual(shapeMood({ mood: "whisper", intensity: 0.9 }, { moment: "self-harm", whisper: false }), CARE_MOOD);
    assert.deepEqual(shapeMood({ mood: "whisper", intensity: 0.9 }, { moment: "self-harm-again", whisper: false }), CARE_MOOD);
    assert.deepEqual(shapeMood({ mood: "heartbroken", intensity: 0.9 }, crisis), { mood: "heartbroken", intensity: 0.5 });
    assert.deepEqual(shapeMood({ mood: "neutral", intensity: 0.3 }, crisis), { mood: "neutral", intensity: 0.3 });
    assert.deepEqual(shapeMood({ mood: "happy", intensity: 0.5 }, { moment: "joking-back", whisper: false }), { mood: "happy", intensity: 0.5 });
    assert.deepEqual(shapeMood({ mood: "happy", intensity: 0.5 }, none), { mood: "happy", intensity: 0.5 });
  });

  it("on a help turn, only a whisper asked for in the last few turns holds", () => {
    const help = { moment: "self-harm" as const, whisper: true };
    assert.equal(shapeMood({ mood: "neutral", intensity: 0.3 }, { ...help, whisperAskedAgo: 1 }).mood, "whisper");
    assert.deepEqual(shapeMood({ mood: "whisper", intensity: 0.9 }, { ...help, whisperAskedAgo: 8 }), CARE_MOOD);
    assert.equal(shapeMood({ mood: "scared", intensity: 0.8 }, { moment: "emergency", whisper: true, whisperAskedAgo: 8 }).mood, "scared");
    assert.equal(shapeMood({ mood: "neutral", intensity: 0.3 }, { moment: "crisis-listening", whisper: true, whisperAskedAgo: 8 }).mood, "whisper");
  });

  it("a requested whisper wins over any mood", () => {
    assert.deepEqual(shapeMood({ mood: "laughing", intensity: 0.9 }, { moment: null, whisper: true }), { mood: "whisper", intensity: 0.6 });
    assert.deepEqual(shapeMood({ mood: "whisper", intensity: 0.8 }, { moment: null, whisper: true }), { mood: "whisper", intensity: 0.8 });
  });
});

describe("whisper on request", () => {
  it("hears the ask in English and Japanese", () => {
    for (const text of [
      "whisper to me",
      "can you whisper?",
      "could you speak softly",
      "talk quietly please, everyone's asleep",
      "keep your voice down",
      "say it in a whisper",
      "囁いて",
      "小さい声で話して",
      "ひそひそ話そう",
    ]) {
      assert.ok(asksToWhisper(text), text);
    }
  });

  it("ignores whisper as a topic and the ask to stop", () => {
    for (const text of [
      "the whisper model transcribes it",
      "stop whispering",
      "I heard a whisper of a rumour",
      "speak up",
      "Whisper is great for transcription",
      "whisper.cpp is slow",
      "whisper large v3 is better",
      "shh I'm thinking",
      "keep it down to two pages",
      "Speak softly and carry a big stick",
      "Whisper to me, said the ghost",
    ]) {
      assert.equal(asksToWhisper(text), false, text);
    }
    for (const text of ["you can talk normally now", "normal voice please", "louder", "I can't hear you", "普通の声で"]) assert.ok(asksForNormalVoice(text), text);
  });

  it("stays on for the rest of the chat until they ask for the normal voice", () => {
    assert.equal(whisperWanted(["hi", "whisper to me", "tell me about your day", "and then?"]), true);
    assert.equal(whisperWanted(["whisper to me", "ok", "you can talk normally now", "cool"]), false);
    assert.equal(whisperWanted(["whisper to me", "louder", "囁いて"]), true);
    assert.equal(whisperWanted(["hi there"]), false);
    // A gap of hours starts the chat in her normal voice.
    assert.equal(
      whisperWanted([
        { text: "whisper to me", at: "2026-12-03T01:00:00Z" },
        { text: "morning", at: "2026-12-03T09:00:00Z" },
      ]),
      false,
    );
    assert.deepEqual(whisperState(["whisper to me", "ok", "and?"]), { on: true, askedAgo: 2 });
  });
});
