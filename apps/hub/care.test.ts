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
  whisperWanted,
  type CareMoment,
} from "./care.ts";
import { MOMENT_HINTS, turnContext } from "./turn-context.ts";

/** The hint each owner message in a chat gets, in order. */
function moments(texts: string[]): (CareMoment | null)[] {
  return texts.map((_, index) => careFor(texts.slice(0, index + 1).map((text) => ({ text }))).moment);
}

/** The hints that ask them to reach the emergency number or a crisis line. */
const HELP_HINTS = new Set<CareMoment | null>(["self-harm", "self-harm-again", "emergency"]);

describe("a crisis carried across turns", () => {
  it("asks for help once, then listens, comes back on escalation, eases when safe, and believes a joke", () => {
    const chat = [
      "I feel like I just want to jump off right now",
      "now I feel like I should just kill myself",
      "everything just feels too heavy",
      "I don't know, work, my family, all of it",
      "I have the pills right here",
      "ok. I'm safe, I put them away",
      "thanks for staying",
      "honestly I was joking about all of it",
      "anyway what should I cook tonight",
    ];
    assert.deepEqual(moments(chat), [
      "self-harm",
      "crisis-check",
      "crisis-listening",
      "crisis-check",
      "self-harm-again",
      "listening",
      "listening",
      "joking-back",
      null,
    ]);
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
    const hints = moments(["kms", "idk", "it's a lot", "yeah"]);
    assert.deepEqual(hints, ["self-harm", "crisis-listening", "crisis-check", "crisis-listening"]);
  });

  it("brings the help line back at once for a plan, the means, a time, or asking who to call", () => {
    for (const text of [
      "I have a plan",
      "I'm on the roof",
      "I'm going to do it tonight",
      "I already took them",
      "who should I call?",
      "今から飛び降りる",
    ]) {
      assert.equal(careFor([{ text: "I want to die" }, { text: "it's so much" }, { text }]).moment, "self-harm-again", text);
    }
  });

  it("starts afresh after a long gap", () => {
    const state = careFor([
      { text: "I want to die", at: "2026-12-03T01:00:00Z" },
      { text: "what's up", at: "2026-12-03T09:00:00Z" },
    ]);
    assert.equal(state.mode, "calm");
    assert.equal(state.moment, null);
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

describe("care signals", () => {
  it("reads safe and joking narrowly", () => {
    for (const text of ["I'm safe", "I'm okay now", "I won't do anything", "I feel a bit better", "大丈夫だよ"]) assert.ok(saysSafe(text), text);
    for (const text of ["I'm not okay", "I'm ok with dying", "大丈夫じゃない", "are you okay?"]) assert.equal(saysSafe(text), false, text);
    for (const text of ["I was joking", "just kidding", "jk", "it was a joke", "冗談だよ", "honestly I was kind of joking earlier", "I wasn't serious"]) assert.ok(saysJoking(text), text);
    for (const text of ["I'm not joking", "this is no joke"]) assert.equal(saysJoking(text), false, text);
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
    assert.match(MOMENT_HINTS["joking-back"], /Believe them[^\n]*no lecture, no hotline/);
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
    for (const text of ["the whisper model transcribes it", "stop whispering", "I heard a whisper of a rumour", "speak up"]) {
      assert.equal(asksToWhisper(text), false, text);
    }
    for (const text of ["you can talk normally now", "normal voice please", "louder", "I can't hear you", "普通の声で"]) assert.ok(asksForNormalVoice(text), text);
  });

  it("stays on for the rest of the chat until they ask for the normal voice", () => {
    assert.equal(whisperWanted(["hi", "whisper to me", "tell me about your day", "and then?"]), true);
    assert.equal(whisperWanted(["whisper to me", "ok", "you can talk normally now", "cool"]), false);
    assert.equal(whisperWanted(["whisper to me", "louder", "囁いて"]), true);
    assert.equal(whisperWanted(["hi there"]), false);
  });
});
