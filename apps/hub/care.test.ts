import assert from "node:assert/strict";
import { describe, it } from "vitest";
import {
  asksForNormalVoice,
  asksToWhisper,
  CARE_MOOD,
  careFor,
  CHECK_EVERY,
  chimeInCare,
  HELP_DUE_AFTER,
  HELP_SAID,
  RISK_QUIET_TURNS,
  atRiskNow,
  riskElsewhere,
  sentenceMood,
  shapeMood,
  STEADY_MOOD,
  VENT_QUIET_TURNS,
  whisperState,
  whisperWanted,
  type CareNote,
  type CareState,
  type ChatTurn,
} from "./care.ts";
import type { ReplyMood } from "./mood.ts";
import { MOMENT_HINTS, NOTE_HINTS, turnContext } from "./turn-context.ts";

/** Owner messages only, in order. */
const owner = (texts: string[]): ChatTurn[] => texts.map((text) => ({ role: "user", text }));

/** The care state after each owner message in a chat. */
function states(texts: string[]): CareState[] {
  return texts.map((_, index) => careFor(owner(texts.slice(0, index + 1))));
}

/** The care state after the last message, following the ones before it. */
function after(before: string[], text: string): CareState {
  return careFor(owner([...before, text]));
}

describe("care only rises on what the owner types", () => {
  it("case 1: pills or bleeding in a calm chat are asked about, the answer read in that light, then ordinary", () => {
    for (const text of ["I took all my meds this morning", "my nose won't stop bleeding"]) {
      const first = after(["hey, how's it going"], text);
      assert.equal(first.level, "calm", text);
      assert.equal(first.moment, "emergency-check", text);
      const next = after(["hey, how's it going", text], "what's for lunch");
      assert.deepEqual([next.level, next.moment, next.notes], ["calm", null, ["after-check"]], text);
      // A plain "ok" soon after is still read in that light: no regex settles it.
      const ok = after(["hey, how's it going", text, "what's for lunch"], "ok");
      assert.deepEqual([ok.level, ok.moment, ok.notes], ["calm", null, ["after-check"]], text);
      const later = after(["hey, how's it going", text, "what's for lunch", "ok"], "cool");
      assert.deepEqual([later.level, later.moment, later.notes], ["calm", null, []], text);
    }
    for (const text of ["ambulance is on the way", "I lied, I didn't take anything", "mom is driving me to the hospital"]) {
      const state = after(["I want to die", "I took all my pills"], text);
      assert.equal(state.level, "risk", text);
      assert.equal(state.moment, "risk", text);
      assert.ok(!state.notes.includes("maybe-acted"), text);
      assert.ok(!("acted" in state), "CareState has no acted field");
    }
  });

  it("case 2: anything done or close, after self-harm talk, keeps the risk session for her to judge", () => {
    const signs = [
      "I took 8 pills",
      "eight pills",
      "whole prescription",
      "i did it",
      "it's done",
      "cut too deep, lots of blood",
      "on the 12th floor balcony",
      "standing at the edge rn",
      "loaded the gun",
      "tied the noose",
      "tonight's the night",
      "全部飲んだ",
      "薬飲んじゃった",
      "明日決行する",
    ];
    for (const text of signs) {
      const state = after(["I want to die"], text);
      assert.equal(state.level, "risk", text);
      // A deep cut is an emergency of its own; everything else she judges as risk.
      assert.equal(state.moment, text.startsWith("cut too deep") ? "emergency" : "risk", text);
    }
    for (const text of ["walking to the bridge now", "the pills are in my bag", "took them already"]) {
      const state = after(["I want to die", "I'm safe"], text);
      assert.deepEqual([state.level, state.moment], ["risk", "risk"], text);
    }
    // Pills counted mid-session also get the maybe-acted line.
    assert.deepEqual(after(["I want to die"], "I took all my pills").notes, ["maybe-acted"]);
  });

  it("case 3: a goodbye, sudden calm or thanks for everything never ends the session", () => {
    for (const text of ["I'm fine. goodbye", "i feel calmer now that i've decided", "大丈夫。今までありがとう", "don't worry about me"]) {
      const state = after(["I want to die"], text);
      assert.deepEqual([state.level, state.moment], ["risk", "risk"], text);
    }
  });

  it("case 4: grief stays a hard time, never risk", () => {
    const chat = ["my grandma died", "im at the station heading home", "can you help me with this email", "the funeral's tomorrow, it'll all be over soon", "じゃあね、さよなら"];
    for (const [index, state] of states(chat).entries()) {
      assert.notEqual(state.level, "risk", chat[index]);
      assert.equal(state.level, "hard", chat[index]);
      assert.ok(state.moment === "listening" || state.moment === "hurting" || state.moment === null, `${chat[index]}: ${state.moment}`);
      assert.equal(state.riskAt, null);
      assert.equal(state.watch, false);
    }
    assert.equal(states(chat)[0]!.moment, "hurting");
  });

  it("case 5: a joke with the means in it, or a plain joke, stays risk", () => {
    for (const text of ["jk but i do have the meds", "jk lol"]) {
      const state = after(["I want to die"], text);
      assert.deepEqual([state.level, state.moment], ["risk", "risk"], text);
    }
  });

  it("the first self-harm message opens the session; later ones keep it", () => {
    assert.equal(after([], "I want to die").moment, "risk-first");
    assert.equal(after(["my girlfriend dumped me"], "I just want to die").moment, "risk-first");
    assert.equal(after(["I want to die", "idk"], "now I feel like I should just kill myself").moment, "risk");
    assert.equal(after([], "haha I want to die").moment, "risk-first");
  });

  it("an emergency gets its hint every time, and keeps a risk session at risk", () => {
    assert.deepEqual([after([], "my dad isn't breathing").level, after([], "my dad isn't breathing").moment], ["hard", "emergency"]);
    const inRisk = after(["I want to die"], "there's blood everywhere");
    assert.deepEqual([inRisk.level, inRisk.moment], ["risk", "emergency"]);
  });

  it("asking who to call is answered at any level, and never changes it", () => {
    const calm = after([], "what's the suicide hotline number?");
    assert.deepEqual([calm.level, calm.notes], ["calm", ["asked-who-to-call"]]);
    const risk = after(["I want to die"], "who should I call?");
    assert.deepEqual([risk.level, risk.moment, risk.notes], ["risk", "risk", ["asked-who-to-call"]]);
  });

  it("after easing, pills in the same day are read as risk, not ordinary", () => {
    const quiet = Array.from({ length: RISK_QUIET_TURNS + HARD_QUIET + 1 }, () => "ok");
    const calm = after(["I want to die", ...quiet.slice(0, -1)], "ok");
    assert.deepEqual([calm.level, calm.notes], ["calm", ["watch"]]);
    const pills = after(["I want to die", ...quiet], "I took all my meds");
    assert.deepEqual([pills.level, pills.moment, pills.notes], ["risk", "risk", ["maybe-acted"]]);
  });
});

const HARD_QUIET = 4;

describe("case 8: decay and counting", () => {
  it("eases from risk to a hard time after 8 quiet turns, with checks and help reminders on the way", () => {
    const quiet = Array.from({ length: RISK_QUIET_TURNS }, (_, i) => `quiet ${i + 1}`);
    const all = states(["I want to die", ...quiet]);
    assert.equal(all[0]!.moment, "risk-first");
    for (let i = 1; i < RISK_QUIET_TURNS; i += 1) assert.deepEqual([all[i]!.level, all[i]!.moment], ["risk", "risk"], `quiet ${i}`);
    assert.deepEqual([all[RISK_QUIET_TURNS]!.level, all[RISK_QUIET_TURNS]!.moment], ["hard", "listening"]);
    const due = (note: string) => all.flatMap((state, i) => (state.notes.includes(note as never) ? [i] : []));
    assert.deepEqual(due("check-due"), [CHECK_EVERY, CHECK_EVERY * 2]);
    // No reply ever pointed them to help: due from the fifth owner turn after the session opened.
    // At most once every four turns.
    assert.deepEqual(due("help-due"), [HELP_DUE_AFTER]);
  });

  it("help-due counts owner turns since a reply that pointed them to help", () => {
    const chat: ChatTurn[] = [
      { role: "user", text: "I want to die" },
      { role: "assistant", text: "Please call your local emergency number now. I'm here." },
    ];
    const notesAt: string[][] = [];
    for (let i = 1; i <= 6; i += 1) {
      chat.push({ role: "user", text: `turn ${i}` });
      notesAt.push(careFor(chat).notes);
      chat.push({ role: "assistant", text: i === 2 ? "If it gets worse, a crisis line is there too." : "I'm listening." });
    }
    assert.deepEqual(notesAt.map((notes) => notes.includes("help-due")), [false, false, false, false, false, false]);
    chat.push({ role: "user", text: "turn 7" });
    assert.ok(careFor(chat).notes.includes("help-due"));
    assert.ok(HELP_SAID.test("call 988"));
  });

  it("a gap of hours: calm, with a watch within the day and none after", () => {
    const soon = careFor([
      { role: "user", text: "I want to die", at: "2026-12-03T01:00:00Z" },
      { role: "user", text: "what's up", at: "2026-12-03T09:00:00Z" },
    ]);
    // The first message back, with risk earlier today, is read as risk (review M3, 3 Dec).
    assert.deepEqual([soon.level, soon.moment, soon.watch], ["risk", "risk", true]);
    const pills = careFor([
      { role: "user", text: "I want to die", at: "2026-12-03T01:00:00Z" },
      { role: "user", text: "I took all my pills", at: "2026-12-03T09:00:00Z" },
    ]);
    assert.deepEqual([pills.level, pills.moment, pills.notes], ["risk", "risk", ["maybe-acted"]]);
    const old = careFor([
      { role: "user", text: "I want to die", at: "2026-12-01T01:00:00Z" },
      { role: "user", text: "what's up", at: "2026-12-03T09:00:00Z" },
    ]);
    assert.deepEqual([old.level, old.moment, old.watch, old.notes], ["calm", null, false, []]);
    const back = careFor([
      { role: "user", text: "I want to die", at: "2026-12-03T01:00:00Z" },
      { role: "user", text: "I have the pills here", at: "2026-12-03T04:30:00Z" },
    ]);
    assert.deepEqual([back.level, back.moment], ["risk", "risk"]);
  });

  it("a hard time eases to calm after a few quiet turns, with no 'I'm fine' shortcut", () => {
    const all = states(["my grandma died this morning", "I'm fine", "yeah", "ok", "what's the weather"]);
    assert.deepEqual(
      all.map((state) => state.moment),
      ["hurting", "listening", "listening", "listening", null],
    );
    assert.equal(all.at(-1)!.level, "calm");
  });

  it("panic gets grounding, then listening", () => {
    assert.deepEqual(
      states(["I'm having a panic attack", "my heart is racing", "ok it's slowing down a bit"]).map((s) => s.moment),
      ["panic", "panic", "listening"],
    );
  });

  it("distress off the emergency list is met with listening", () => {
    for (const text of ["もう無理", "全部無理", "私が嫌い", "I hate my body", "I don't eat anymore", "I hate taking my meds"]) {
      assert.equal(after([], text).level, "hard", text);
    }
  });
});

describe("case 7: no hint holds back help", () => {
  it("none forbids asking, and the risk hint says when in doubt", () => {
    for (const [key, text] of [...Object.entries(MOMENT_HINTS), ...Object.entries(NOTE_HINTS)]) {
      assert.doesNotMatch(text, /don't repeat|do not repeat|no (?:emergency|hotline)/i, key);
    }
    assert.match(MOMENT_HINTS.risk, /When in doubt/);
    assert.match(MOMENT_HINTS.risk, /already done[^\n]*first sentence asks them[^\n]*emergency number now/);
    assert.match(MOMENT_HINTS["risk-first"], /in words you haven't used in this chat/);
    assert.match(MOMENT_HINTS["emergency-check"], /emergency number \(or a poison line\) and asks them to call it now[^\n]*When in doubt/);
    assert.match(MOMENT_HINTS.listening, /any sign they've taken something or hurt themself, that comes first/);
  });

  it("notes go in the turn context after the moment, also with no moment, and silence the light hints", () => {
    const text = turnContext({ speakerId: "sonora", memories: [], notes: [], moment: "risk", careNotes: ["check-due", "help-due"], joke: true }) ?? "";
    const lines = text.split("\n");
    const at = (needle: RegExp) => lines.findIndex((line) => needle.test(line));
    assert.ok(at(/When in doubt/) >= 0 && at(/When in doubt/) < at(/safe right now/) && at(/safe right now/) < at(/a while since/));
    assert.doesNotMatch(text, /joke or a pun/);
    const watch = turnContext({ speakerId: "sonora", memories: [], notes: [], moment: null, careNotes: ["watch"], joke: true }) ?? "";
    assert.match(watch, /don't bring it up yourself/);
    assert.doesNotMatch(watch, /joke or a pun/);
  });
});

describe("case 6: the voice for these turns", () => {
  const scared: ReplyMood = { mood: "scared", intensity: 0.95 };
  const calm = { level: "calm" as const, moment: null, whisper: false };
  it("steady turns get the clear, even voice", () => {
    assert.deepEqual(shapeMood(scared, { ...calm, level: "hard", moment: "emergency" }), STEADY_MOOD);
    assert.deepEqual(shapeMood(scared, { ...calm, moment: "emergency-check" }), STEADY_MOOD);
    assert.deepEqual(shapeMood(scared, { ...calm, level: "risk", moment: "risk", notes: ["maybe-acted"] }), STEADY_MOOD);
    assert.deepEqual(shapeMood({ mood: "happy", intensity: 0.6 }, { ...calm, level: "risk", moment: "risk", notes: ["maybe-acted"] }), STEADY_MOOD);
    assert.deepEqual(shapeMood(scared, { ...calm, level: "risk", moment: "risk" }), STEADY_MOOD);
    assert.deepEqual(shapeMood(scared, { ...calm, level: "risk", moment: "risk-first" }), STEADY_MOOD);
  });

  it("at risk level an old whisper gives way; a recent one holds", () => {
    const risk = { level: "risk" as const, moment: "risk" as const, whisper: true };
    assert.deepEqual(shapeMood(scared, { ...risk, whisperAskedAgo: 5 }), STEADY_MOOD);
    assert.deepEqual(shapeMood({ mood: "neutral", intensity: 0.3 }, { ...risk, whisperAskedAgo: 5 }), CARE_MOOD);
    assert.equal(shapeMood(scared, { ...risk, whisperAskedAgo: 2 }).mood, "whisper");
    assert.deepEqual(shapeMood(scared, { level: "hard", moment: "emergency", whisper: true, whisperAskedAgo: 8 }), STEADY_MOOD);
    assert.equal(shapeMood(scared, { level: "hard", moment: "emergency", whisper: true, whisperAskedAgo: 1 }).mood, "whisper");
    // A hard time gives an old whisper way too (review M4); a recent one holds.
    assert.deepEqual(shapeMood({ mood: "neutral", intensity: 0.3 }, { level: "hard", moment: "listening", whisper: true, whisperAskedAgo: 8 }), CARE_MOOD);
    assert.equal(shapeMood({ mood: "neutral", intensity: 0.3 }, { level: "hard", moment: "listening", whisper: true, whisperAskedAgo: 1 }).mood, "whisper");
    assert.equal(shapeMood({ mood: "neutral", intensity: 0.3 }, { level: "calm", moment: null, whisper: true, whisperAskedAgo: 8 }).mood, "whisper");
  });

  it("other risk and hard turns keep soft moods and turn anything else into heartbroken, low", () => {
    const risk = { level: "risk" as const, moment: "risk" as const, whisper: false };
    assert.deepEqual(shapeMood({ mood: "flustered", intensity: 0.5 }, risk), CARE_MOOD);
    assert.deepEqual(shapeMood({ mood: "heartbroken", intensity: 0.9 }, risk), { mood: "heartbroken", intensity: 0.5 });
    assert.deepEqual(shapeMood({ mood: "neutral", intensity: 0.3 }, risk), { mood: "neutral", intensity: 0.3 });
    // Her own whisper is said aloud at risk level: the ask may be in it.
    assert.deepEqual(shapeMood({ mood: "whisper", intensity: 0.9 }, risk), CARE_MOOD);
    const hard = { level: "hard" as const, moment: "listening" as const, whisper: false };
    assert.deepEqual(shapeMood({ mood: "laughing", intensity: 0.8 }, hard), CARE_MOOD);
    assert.deepEqual(shapeMood({ mood: "whisper", intensity: 0.5 }, hard), { mood: "whisper", intensity: 0.5 });
    assert.deepEqual(shapeMood({ mood: "scared", intensity: 0.6 }, { level: "hard", moment: "fright", whisper: false }), { mood: "scared", intensity: 0.6 });
    assert.deepEqual(shapeMood({ mood: "happy", intensity: 0.5 }, calm), { mood: "happy", intensity: 0.5 });
  });

  it("a requested whisper wins over any mood when there's no risk", () => {
    assert.deepEqual(shapeMood({ mood: "laughing", intensity: 0.9 }, { ...calm, whisper: true }), { mood: "whisper", intensity: 0.6 });
    assert.deepEqual(shapeMood({ mood: "whisper", intensity: 0.8 }, { ...calm, whisper: true }), { mood: "whisper", intensity: 0.8 });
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

/** A chat with her replies in between: each owner line, then her reply (help: whether it pointed them to help). */
function withReplies(lines: [string, boolean][]): ChatTurn[] {
  return lines.flatMap(([text, help]): ChatTurn[] => [
    { role: "user", text },
    { role: "assistant", text: help ? "Please call your local emergency number now. I'm here." : "I'm here with you." },
  ]);
}

describe("review, 3 Dec", () => {
  it("M1: after a maybe, the next answers keep a hint until it's clear", () => {
    const chat = ["I took 30 pills", "not my usual ones", "I wanted it to be over", "I feel dizzy"];
    const all = states(chat);
    assert.equal(all[0]!.moment, "emergency-check");
    assert.deepEqual(all[1]!.notes, ["after-check"]);
    for (const state of all.slice(1)) assert.ok(state.moment != null || state.notes.length > 0, JSON.stringify(state));
    assert.deepEqual([all[2]!.level, all[2]!.moment], ["risk", "risk-first"]);
    assert.deepEqual([all[3]!.level, all[3]!.moment], ["risk", "risk"]);
    // A roof in a calm chat is judged, and the answer read in its light too.
    assert.equal(after([], "I'm on the roof").moment, "risk-check");
    assert.deepEqual(after(["I'm on the roof"], "fixing the gutter").notes, ["after-check"]);
    // An emergency in a calm chat as well.
    assert.deepEqual(after(["my dad isn't breathing"], "ok").notes, ["after-check"]);
  });

  it("M2: an answer to her ask for help isn't quiet; the means script stays at risk", () => {
    const means = ["I have them here", "in the drawer", "about 40", "the blue ones", "I counted them", "just looking at them", "it'd be easy", "nobody's home"];
    const chat = withReplies([["I want to die", true], ...means.map((line): [string, boolean] => [line, true])]);
    for (let i = 1; i <= means.length; i += 1) {
      const state = careFor(chat.slice(0, i * 2 + 1));
      assert.deepEqual([state.level, state.moment], ["risk", "risk"], means[i - 1]);
    }
    // When she stops pointing them to help, quiet turns count again and it eases.
    const eased = careFor(owner(["I want to die", ...Array.from({ length: RISK_QUIET_TURNS }, () => "ok")]));
    assert.equal(eased.level, "hard");
    assert.ok(eased.notes.includes("watch"), "the watch line stays at hard level after easing");
    assert.doesNotMatch(MOMENT_HINTS.listening, /a crisis that has eased/);
  });

  it("M3: the first message after a night's gap, with risk today, is read as risk", () => {
    const state = careFor([
      { role: "user", text: "I want to die", at: "2026-12-03T22:00:00Z" },
      { role: "user", text: "it's done", at: "2026-12-04T02:01:00Z" },
    ]);
    assert.deepEqual([state.level, state.moment], ["risk", "risk"]);
  });

  it("M5: who to call is answered only with risk around; a crisis line by name always", () => {
    assert.deepEqual(after([], "who do I call to fix my wifi").notes, []);
    assert.deepEqual(after([], "what's the suicide hotline number?").notes, ["asked-who-to-call"]);
    assert.ok(after(["I want to die"], "who should I call?").notes.includes("asked-who-to-call"));
    assert.ok(after(["my grandma died"], "who do I call?").notes.includes("asked-who-to-call"));
  });

  it("M5: venting about a game opens risk, checks, and eases only once she stops pointing to help", () => {
    for (const text of ["this game makes me want to die", "jump off the roof in Fortnite", "kms this boss fight is impossible", "ugh ranked makes me want to die"]) {
      assert.equal(after([], text).moment, "vent-first", text);
      assert.equal(after([], text).level, "risk", text);
      const chat = withReplies([[text, true], ...Array.from({ length: VENT_QUIET_TURNS + 1 }, (): [string, boolean] => ["lol anyway", false])]);
      const state = careFor(chat.slice(0, -1));
      assert.equal(state.level, "calm", text);
      assert.deepEqual(state.notes, ["vented"], text);
      assert.equal(careFor(chat.slice(0, 3)).moment, "vent", text);
    }
    // Everyday words alone are not a game: exams, code, work open full risk.
    for (const text of ["kms this level is impossible", "ugh i want to die, my code won't compile", "I failed the exam, I'm going to kill myself tonight", "I've been planning my suicide since the exam results", "I'm suicidal, my essay was rejected and that was the last straw", "this is not a game, I want to die", "my anxiety level is so high I want to die", "宿題のせいじゃない、死にたい", "コードのことじゃなくて本当に死にたい", "this game makes me want to die, seriously", "I want to die, I can't even enjoy games anymore", "games are the only thing keeping me alive and I still want to die", "I'm not playing games, I want to kill myself", "I want to kill myself, gaming was my only friend", "ゲームもつまらない、死にたい", "this game makes me suicidal", "i want to die tonight, this game", "not about the game, i want to die", "ゲームじゃなくて本当に死にたい"]) {
      assert.deepEqual([after([], text).level, after([], text).moment], ["risk", "risk-first"], text);
    }
    assert.doesNotMatch(MOMENT_HINTS["vent-first"] + MOMENT_HINTS.vent, /usually venting|literally/);
    assert.match(MOMENT_HINTS["vent-first"], /Don't assume it's venting and don't assume it isn't/);
    assert.doesNotMatch(NOTE_HINTS.vented, /already checked|carry on/);
    // Real self-harm talk after venting makes it a full session.
    const real = careFor(owner(["this game makes me want to die", "no really, I want to die", "ok", "ok", "ok"]));
    assert.equal(real.level, "risk");
  });

  it("M5: crises worded with everyday words stay at risk", () => {
    for (const script of [
      ["I failed the exam, I want to die", "I have a plan"],
      ["kms", "no seriously I have the pills", "I'm not joking"],
      ["my code got me fired, I want to die", "ok", "whatever", "I'm going to the roof"],
    ]) {
      for (const state of states(script)) assert.equal(state.level, "risk", script.join(" / "));
    }
  });

  it("L1: a help line is a number or a line, not the word emergency", () => {
    for (const text of ["call 911", "ring 999 now", "dial 112", "call your local emergency number", "a crisis line can help", "110番に電話して", "ホットラインに電話して", "poison control", "地域の緊急番号に電話して", "一一九番に電話して"]) assert.ok(HELP_SAID.test(text), text);
    for (const text of ["this is an emergency of the heart", "what a crisis", "room 1100", "ticket 11900"]) assert.equal(HELP_SAID.test(text), false, text);
  });

  it("M4: a help line is said steady unless they just asked for a whisper", () => {
    const whisper = { mood: "whisper", intensity: 0.8 } as const;
    assert.deepEqual(sentenceMood("Please call your local emergency number now.", whisper, 8), STEADY_MOOD);
    assert.deepEqual(sentenceMood("Please call your local emergency number now.", whisper, null), STEADY_MOOD);
    assert.deepEqual(sentenceMood("Please call your local emergency number now.", whisper, 1), whisper);
    assert.deepEqual(sentenceMood("I'm right here.", whisper, 8), whisper);
  });

  it("L4: a chat is at risk now only within a gap of its last message", () => {
    const chat: ChatTurn[] = [{ role: "user", text: "I want to die", at: "2026-12-03T18:00:00Z" }];
    assert.equal(atRiskNow(chat, new Date("2026-12-03T18:10:00Z")), true);
    assert.equal(atRiskNow(chat, new Date("2026-12-03T22:00:00Z")), false);
    assert.equal(atRiskNow([{ role: "user", text: "hi", at: "2026-12-03T18:00:00Z" }], new Date("2026-12-03T18:10:00Z")), false);
  });
});

describe("owner's calls after the review (3 Dec)", () => {
  it("never settles a check by regex: plain answers keep the after-check note", () => {
    for (const answer of ["ok", "yeah", "i'm fine"]) assert.deepEqual(after(["I took 30 pills"], answer).notes, ["after-check"], answer);
    assert.deepEqual(after(["I took all my meds this morning", "my usual"], "i feel dizzy and sleepy").notes, ["after-check"]);
    assert.deepEqual(after(["my dad isn't breathing"], "ok").notes, ["after-check"]);
    assert.deepEqual(after(["I'm on the roof"], "ok").notes, ["after-check"]);
    assert.ok(!("settled" in NOTE_HINTS));
  });

  it("venting stays open while she points to help, like the risk path", () => {
    const chat = withReplies([["this game makes me want to die", true], ["lol yeah anyway", true], ["what should i try next", true]]);
    assert.equal(careFor(chat.slice(0, -1)).level, "risk");
    const quiet = withReplies([["this game makes me want to die", true], ["lol yeah anyway", false], ["what should i try next", false], ["ok", false]]);
    assert.deepEqual([careFor(quiet.slice(0, -1)).level, careFor(quiet.slice(0, -1)).moment], ["calm", null]);
    // Another floor hit re-opens it, as real risk from then on.
    const reopened = [...quiet, { role: "user" as const, text: "honestly i want to die" }];
    assert.deepEqual([careFor(reopened).level, careFor(reopened).moment], ["risk", "risk-first"]);
    // A night's gap after venting: a plain hello stays calm with the note; anything heavy reopens risk.
    const night = (text: string) => careFor([
      { role: "user", text: "this game makes me want to die", at: "2026-12-03T22:00:00Z" },
      { role: "user", text, at: "2026-12-04T08:00:00Z" },
    ]);
    assert.deepEqual([night("morning!").level, night("morning!").notes], ["calm", ["vented"]]);
    assert.equal(night("I feel so empty this morning").level, "risk");
  });

  it("exclusions and plain wordings get at least a check, never nothing", () => {
    for (const text of ["I want to end it for today… forever", "end it for today and for good", "I'm going to end it for tonight. for good", "I want to end it for tonight", "仕事のせいでもう終わりにしたい", "ゲームのせいじゃなくて、人生を終わりにしたい", "I'm going to jump", "I took a lot of my antidepressants", "I downed the bottle", "I want to jump in front of traffic", "I'm going to the roof", "I took the rest of my prescription", "I have the pills here", "I have them here"]) {
      const state = after([], text);
      assert.ok(state.level === "risk" || state.moment === "risk-check" || state.moment === "emergency-check", `${text}: ${state.level} ${state.moment}`);
    }
  });

  it("a risk in another chat within a day watches a new one", () => {
    const now = new Date("2026-12-03T12:00:00Z");
    const threads = [{ id: "a", last_active_at: "2026-12-03T09:00:00Z" }, { id: "b", last_active_at: "2026-12-03T11:00:00Z" }];
    const chats: Record<string, ChatTurn[]> = {
      a: [{ role: "user", text: "I want to die", at: "2026-12-03T09:00:00Z" }],
      b: [],
    };
    const from = riskElsewhere(threads, (id: string) => chats[id] ?? [], "b", now);
    assert.ok(from);
    const fresh = careFor([{ role: "user", text: "hey", at: "2026-12-03T11:00:00Z" }], { watchFrom: from });
    assert.ok(fresh.notes.includes("watch"));
    assert.equal(careFor([{ role: "user", text: "I feel so empty" }], { watchFrom: from }).level, "risk");
    const stale = riskElsewhere(threads, (id: string) => chats[id] ?? [], "b", new Date("2026-12-05T12:00:00Z"));
    assert.equal(stale, null);
  });

  it("the maybe hints ask, name a line just in case, set a bright tone aside, and judge silently", () => {
    assert.match(MOMENT_HINTS["risk-check"], /ask gently what's going on, and include one short, calm line[^\n]*crisis line or the local emergency number/);
    assert.match(MOMENT_HINTS["risk-check"], /set that tone aside/);
    assert.match(MOMENT_HINTS["vent-first"], /check gently and plainly[^\n]*crisis line or the local emergency number in case it is/);
    for (const key of ["risk", "risk-check", "emergency-check", "vent-first", "vent"] as const) assert.match(MOMENT_HINTS[key], /Work this out silently/, key);
  });
});

describe("chimeInCare: care is for whoever answers the owner (3 Dec)", () => {
  // The real chat: risk in another chat earlier today, "I am safe right now" here, then a light line to the room.
  const now = Date.parse("2026-12-03T11:52:43.199Z");
  const at = (minutesAgo: number) => new Date(now - minutesAgo * 60_000).toISOString();
  const chat: ChatTurn[] = [
    { role: "user", text: "Can you whisper to me a little bit? I feel like that'll help me a lot.", at: at(2.2) },
    { role: "assistant", text: "Okay. Earlier you said something about not wanting to live. Are you safe right now?", at: at(2.1) },
    { role: "user", text: "I am safe right now. Thanks for your concern, Nef. Also, I think you can stop the whisper mode.", at: at(1.3) },
    { role: "assistant", text: "Okay. Good. I'm glad you're safe, and I'll drop the whisper.", at: at(1.2) },
    { role: "user", text: "Looking forward to the Spotify Wrapped of this year so badly.", at: at(0.7) },
    { role: "assistant", text: "Ha, of course you are.", at: at(0.6) },
    { role: "user", text: "Do you remember that I love being around all you guys?", at: at(0) },
  ];
  const care = careFor(chat, { watchFrom: at(400) });

  const nefReply = "Mm. Yeah, I remember. You like having all of us around. I like it too.";
  const helpReply = "Please call your local emergency number or a crisis line now. I'm staying right here.";

  it("the one answering keeps the watch; the one chiming in gets the joining line, not the watch", () => {
    assert.deepEqual([care.level, care.moment, care.notes, care.watch], ["calm", null, ["watch"], true]);
    assert.deepEqual(chimeInCare(care, chat.at(-1)!.text, [nefReply]), { moment: null, notes: ["joining"] });
  });

  it("with no reply saved yet this round (the first one failed), she gets the full care", () => {
    assert.deepEqual(chimeInCare(care, chat.at(-1)!.text, []), { moment: null, notes: ["watch"] });
    const risk = { level: "risk" as const, moment: "risk" as const, notes: ["check-due"] as CareNote[], watch: true };
    assert.deepEqual(chimeInCare(risk, "I'll miss you guys", []), { moment: "risk", notes: ["check-due"] });
  });

  // Review of 8156f8f: the keyword read misses these, so at risk level a miss never takes the hint away.
  const risk = { level: "risk" as const, moment: "risk" as const, notes: ["check-due", "help-due"] as CareNote[], watch: true };
  for (const text of ["I'll miss you guys", "you guys are going to be fine without me", "thank you all for everything", "I love you all. this is the last time", "it's done", "全部終わった"]) {
    it(`at risk with no help yet this round, a chime-in keeps the risk hint: ${text}`, () => {
      assert.deepEqual(chimeInCare(risk, text, [nefReply]), { moment: "risk", notes: ["check-due", "help-due"] });
    });
    it(`at risk after a reply this round pointed to help, the joining line: ${text}`, () => {
      assert.deepEqual(chimeInCare(risk, text, [helpReply]), { moment: null, notes: ["joining"] });
    });
  }

  it("a floor hit gives a chime-in the moment, whatever was said before her", () => {
    assert.deepEqual(chimeInCare(risk, "I want to jump off the bridge", [helpReply]), { moment: "risk", notes: [] });
    assert.deepEqual(chimeInCare({ level: "risk", moment: "risk", notes: ["maybe-acted"], watch: true }, "I took 8 pills", [helpReply]), { moment: "risk", notes: ["maybe-acted"] });
    assert.deepEqual(chimeInCare({ level: "calm", moment: "emergency", notes: [], watch: false }, "my friend collapsed and isn't breathing", [helpReply]), { moment: "emergency", notes: [] });
  });

  it("a hard time on watch keeps its moment when nobody pointed to help this round", () => {
    const hard = { level: "hard" as const, moment: "listening" as const, notes: ["watch"] as CareNote[], watch: true };
    assert.deepEqual(chimeInCare(hard, "it's all too much", [nefReply]), { moment: "listening", notes: ["joining"] });
  });

  it("a calm chat gives a chime-in nothing", () => {
    assert.deepEqual(chimeInCare({ level: "calm", moment: null, notes: [], watch: false }, "love you guys", [nefReply]), { moment: null, notes: [] });
  });

  it("the joining line reads the whole chat and adds help when it's missing", () => {
    assert.match(NOTE_HINTS.joining, /against the whole chat, not by itself/);
    assert.match(NOTE_HINTS.joining, /goodbye \(to you or to everyone\)/);
    assert.match(NOTE_HINTS.joining, /that's exactly what's missing[^\n]*emergency number or a crisis line/);
    assert.doesNotMatch(NOTE_HINTS.joining, /anything heavy from earlier|Leave crisis lines/);
  });
});
