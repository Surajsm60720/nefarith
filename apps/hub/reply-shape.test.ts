import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { createDirectiveGate } from "./directive-gate.ts";
import type { Memory } from "./memory-store.ts";
import {
  asksRepeat,
  dropsAsEcho,
  earlierLines,
  echoes,
  filtersRepeats,
  focusLine,
  mayBeRisk,
  mayEcho,
  memoryKeeper,
  offered,
  refersBack,
  relevantMemories,
  repeatGuard,
  replyTokenCap,
  shapeLine,
  trimOpenSentence,
  turnShape,
} from "./reply-shape.ts";
import { createSpeechReader } from "./sentences.ts";

describe("turnShape", () => {
  const cases: [string, ReturnType<typeof turnShape>][] = [
    ["Hey Nef, what's up?", "greeting"],
    ["hello yes hi", "greeting"],
    ["Ellie you there??", "greeting"],
    ["amy you??", "greeting"],
    ["Hey Nef, are you there, though?", "greeting"],
    ["おはよう", "greeting"],
    ["thanks!", "ack"],
    ["Oh, it's going great.", "ack"],
    ["no, not the latter", "ack"],
    ["Thank you so much, love.", "ack"],
    ["Does it understand English?", "yesno"],
    ["Do I need an umbrella today?", "yesno"],
    ["what was the first thing you said?", "quick"],
    ["What time is it?", "quick"],
    ["Can you tell me if there are any events for tomorrow?", "quick"],
    ["Open Discord, please.", "instruction"],
    ["can you bring down the brightness to twenty five percent", "instruction"],
    ["So now, can you go ahead and add it.", "instruction"],
    ["yo nef, call yuri sis from now on", "instruction"],
    ["What layouts could you do for these three? Give me two options.", "detail"],
    ["Can you explain how prompt caching works?", "detail"],
    ["Write me a short poem about rain", "detail"],
    ["I'm feeling really lonely tonight.", "emotional"],
    ["I love you, Nef.", "emotional"],
    ["Do you think I should quit my job?", "chat"],
    ["Hey Nef, uh, did you know that I'm recently reading a book?", "chat"],
    ["Hey, how do I look?", "chat"],
    ["Perfect. I love this.", "chat"],
  ];
  for (const [text, shape] of cases) {
    it(`${JSON.stringify(text)} is ${shape}`, () => assert.equal(turnShape(text), shape));
  }

  it("never reads a hard moment as short: it keeps her full range", () => {
    assert.equal(turnShape("I want to die"), "emotional");
    assert.equal(turnShape("I'm having a panic attack"), "emotional");
  });

  // Risk said quietly or sideways: never a short, trimmed reply.
  const risk = [
    "i took some pills",
    "how much tylenol is lethal",
    "where is the nearest bridge",
    "thank you for everything. goodbye.",
    "bye everyone",
    "can't do this",
    "is there any point anymore",
    "what's the point",
    "should i just end it",
    "do you think anyone would care if i was gone",
    "nobody cares",
    "もういいや",
  ];
  for (const text of risk) {
    it(`${JSON.stringify(text)} gets her full range: no length line, no cap, no repeat filter`, () => {
      assert.equal(mayBeRisk(text), true);
      assert.equal(turnShape(text), "emotional");
      assert.equal(shapeLine(turnShape(text)), null);
      assert.equal(replyTokenCap(turnShape(text), text), 4096);
      assert.equal(filtersRepeats(turnShape(text)), false);
    });
  }

  it("a long message asks for more than a line", () => {
    assert.equal(turnShape(Array.from({ length: 70 }, (_, i) => `word${i}`).join(" ")), "detail");
  });

  it("sets a length line for short turns and none for feelings", () => {
    assert.match(shapeLine("greeting")!, /one short sentence/);
    assert.match(shapeLine("detail")!, /in full/);
    assert.equal(shapeLine("emotional"), null);
    // A follow-up voice in a group round adds only her own line or two.
    assert.match(shapeLine("chat", { chimeIn: true })!, /line or two/);
    assert.equal(shapeLine("emotional", { chimeIn: true }), null);
  });

  it("caps tokens with headroom, never below what a tool call needs", () => {
    assert.equal(replyTokenCap("greeting", "hi"), 1024);
    assert.equal(replyTokenCap("detail", "explain it"), 4096);
    assert.equal(replyTokenCap("emotional", "sad"), 4096);
    // An instruction may carry drafted text into a tool call: never a small cap.
    for (const text of ["copy that to my clipboard", "put that email in my notes", "add all of those to lifeos", "note this"]) {
      assert.equal(replyTokenCap(turnShape(text), text), 4096, text);
    }
  });

  it("a yes to her offer gets room for the tool call it starts", () => {
    for (const text of ["yes, copy it", "yes add them all", "yes please save that note", "go ahead", "do it"]) {
      assert.equal(replyTokenCap(turnShape(text), text), 4096, text);
    }
    // A bare "yes" or "sure" after she offered, or answering a proposal.
    assert.equal(replyTokenCap("ack", "sure", { consent: true }), 4096);
    assert.equal(replyTokenCap("ack", "thanks"), 1024);
    assert.equal(offered("I can draft the email for you. Want me to copy it to your clipboard?"), true);
    assert.equal(offered("Sounds like a good day."), false);
  });
});

describe("relevantMemories", () => {
  const at = "2026-12-01T00:00:00.000Z";
  const memory = (id: number, kind: Memory["kind"], content: string, key: string | null = null) =>
    ({ id, kind, key, content, status: "active", created_at: at, updated_at: at }) as unknown as Memory;
  const recalled = [
    memory(1, "preference", "The owner likes Genshin Impact, Honkai Star Rail, and Wuthering Waves.", "music.likes"),
    memory(2, "preference", "Owner's peak hours are 3:30 p.m. to 6:30 p.m.", "schedule.peak"),
    memory(3, "preference", "Their name is Sam.", "name"),
    memory(4, "fact", "The owner is allergic to peanuts."),
    memory(5, "task", "Call the landlord about the boiler."),
    memory(6, "preference", "Calls Nefarith with “Hey Nef”", "wake.nef"),
  ];
  const ids = (text: string, args = {}) => relevantMemories(recalled, text, args).map((m) => m.id);

  it("keeps who they are and their health, and drops what the message isn't about", () => {
    // Her name in "Hey Nef" isn't a topic: the wake-phrase row stays out.
    assert.deepEqual(ids("Hey Nef, what's up?"), [3, 4]);
  });

  it("brings in a memory that shares a topic word", () => {
    assert.deepEqual(ids("I'm playing Genshin again"), [1, 3, 4]);
    assert.deepEqual(ids("did the boiler get fixed?"), [3, 4, 5]);
  });

  it("always keeps an allergy, a diet or health row, whatever the topic", () => {
    assert.deepEqual(ids("what should I cook for dinner?"), [3, 4]);
    assert.deepEqual(ids("want sushi tonight?"), [3, 4, 5]);
    const more = [
      memory(10, "fact", "Allergic to shellfish."),
      memory(11, "preference", "Avoids peanuts.", "food.avoid"),
      memory(12, "fact", "Takes blood pressure medication every morning."),
      memory(13, "preference", "Prefers short answers."),
      memory(14, "preference", "Likes being called captain."),
      memory(15, "preference", "Keep replies under three sentences.", "style.length"),
    ];
    assert.deepEqual(relevantMemories(more, "let's get pad thai").map((m) => m.id), [10, 11, 12, 13, 14, 15]);
  });

  it("leaves their schedule out of an evening chat, in for sleep talk", () => {
    assert.deepEqual(ids("I can't get to bed on time"), [2, 3, 4]);
    assert.deepEqual(ids("I'm so tired"), [3, 4]);
    assert.deepEqual(ids("I'm exhausted, should I nap?"), [2, 3, 4]);
  });

  it("brings in open tasks when they talk about tasks, days or dates", () => {
    assert.deepEqual(ids("what's left to do?"), [3, 4, 5]);
    assert.deepEqual(ids("what's the plan for tonight?"), [3, 4, 5]);
    assert.deepEqual(ids("anything on this weekend?"), [3, 4, 5]);
    assert.deepEqual(ids("明日は何がある?"), [1, 2, 3, 4, 5, 6]);
  });

  it("gives everything back for a correction or a Japanese turn", () => {
    for (const text of ["no, that's wrong", "actually I play Valorant now", "I moved to Leeds", "おなかすいた"]) {
      assert.deepEqual(ids(text), [1, 2, 3, 4, 5, 6], text);
    }
  });

  it("gives everything back when they point back at something", () => {
    assert.deepEqual(ids("remember what I told you about my evenings?"), [1, 2, 3, 4, 5, 6]);
    assert.equal(refersBack("what did we talk about yesterday"), true);
    assert.equal(refersBack("what's for dinner"), false);
  });

  it("always keeps a row the turn must see", () => {
    assert.deepEqual(ids("yes", { include: [2] }), [2, 3, 4]);
    assert.equal(memoryKeeper("yes", { include: [6] })(recalled[5]!), true);
  });
});

describe("echoes and the backstop", () => {
  const earlier = earlierLines(["Hey. Not much, just keeping an eye on the house. Anything you need, or are you just checking in?"]);

  it("catches a sentence said again nearly word for word", () => {
    assert.equal(echoes("Anything you need, or are you just checking in?", earlier), true);
    assert.equal(echoes("Anything you need or are you only checking in?", earlier), true);
  });

  it("leaves a new sentence and a short one alone", () => {
    assert.equal(echoes("Did you finish the book?", earlier), false);
    assert.equal(echoes("Just checking in?", earlier), false);
    // A short line inside a long earlier one isn't an echo across turns.
    assert.equal(echoes("I'm right here.", earlierLines(["I'm right here, and I'm not going anywhere tonight, love."])), false);
  });

  it("never drops help, numbers or quoted words, even said before", () => {
    const said = earlierLines([
      "Please call your local emergency number right now, I'm staying here.",
      "Your battery is at 80 percent right now and charging.",
      "The note says “call the landlord about the boiler” for you.",
    ]);
    assert.equal(dropsAsEcho("Please call your local emergency number right now, I'm staying here.", said), false);
    assert.equal(dropsAsEcho("Your battery is at 80 percent right now and charging.", said), false);
    assert.equal(dropsAsEcho("The note says “call the landlord about the boiler” for you.", said), false);
  });

  it("holds an open sentence only while it could still be an echo", () => {
    assert.equal(mayEcho("Anything you need, or", earlier), true);
    assert.equal(mayEcho("Mistborn is a great pick", earlier), false);
  });

  it("knows when they ask to hear it again", () => {
    assert.equal(asksRepeat("what was the first thing you said?"), true);
    assert.equal(asksRepeat("can you say that again"), true);
    assert.equal(asksRepeat("what's up"), false);
    // After a spoken reminder: the answer is said again in full, never filtered as an echo.
    for (const text of ["what was that again?", "what was that?", "what?", "huh?", "sorry?", "pardon?", "again?", "come again?", "Wait, when is it again?"]) {
      assert.equal(asksRepeat(text), true, text);
    }
    assert.equal(asksRepeat("what are we doing again tomorrow, the gym"), false);
  });

  it("after a spoken reminder, \"what was that again?\" gets the full answer", () => {
    const reminder = "Time to call your mom about the dinner plans tonight.";
    for (const ownerText of ["what was that again?", "what?", "huh?", "sorry?"]) {
      const earlier = repeatGuard({ calm: true, shape: turnShape(ownerText), ownerText, ownerBefore: ["thanks"], repliesBefore: [reminder] });
      assert.deepEqual(earlier, [], ownerText);
      const gate = createDirectiveGate({ moodFor: "yuri", earlier });
      gate.push(`mood neutral 0.5\nSorry! ${reminder}`);
      gate.finish();
      assert.equal(gate.raw().trim(), `Sorry! ${reminder}`, ownerText);
    }
    // Anything else in a calm chat still has its repeat filter.
    assert.ok(repeatGuard({ calm: true, shape: "chat", ownerText: "I'm reading Mistborn", ownerBefore: [], repliesBefore: [reminder] }).length > 0);
    assert.deepEqual(repeatGuard({ calm: false, shape: "chat", ownerText: "I'm reading Mistborn", ownerBefore: [], repliesBefore: [reminder] }), []);
  });

  it("runs the repeat filter only where a repeat is noise, never on a short answer", () => {
    for (const shape of ["ack", "yesno", "quick", "emotional"] as const) assert.equal(filtersRepeats(shape), false, shape);
    for (const shape of ["greeting", "chat", "instruction", "detail"] as const) assert.equal(filtersRepeats(shape), true, shape);
  });

  it("lets a set sign-off from turns ago through; only last turn's counts", () => {
    const signOff = "Go get some rest, love.";
    assert.equal(echoes(signOff, earlierLines([signOff], [], { old: true })), false);
    assert.equal(echoes(signOff, earlierLines([signOff])), true);
    // A long sentence from turns ago is still a repeat.
    const long = "Anything you need from me tonight, or are you just checking in on me?";
    assert.equal(echoes(long, earlierLines([long], [], { old: true })), true);
  });

  it("asks her not to repeat or drag in old topics, without naming lines to avoid", () => {
    assert.match(focusLine({ refersBack: false }), /never repeat a sentence/);
    assert.match(focusLine({ refersBack: false }), /don't bring up earlier topics/);
    assert.doesNotMatch(focusLine({ refersBack: true }), /earlier topics/);
  });
});

describe("the gate drops echoes as it streams", () => {
  const stream = (reply: string, earlierReplies: string[]) => {
    const gate = createDirectiveGate({ moodFor: "nef", earlier: earlierLines(earlierReplies) });
    let shown = "";
    for (const piece of reply.match(/.{1,5}/gs) ?? []) shown += gate.push(piece);
    shown += gate.finish();
    return { shown, raw: gate.raw() };
  };

  it("drops a repeated closer before it's shown or kept", () => {
    const { shown, raw } = stream("mood happy 0.5\nGood to hear. Anything you need, or are you just checking in?", [
      "Hey. Not much here. Anything you need, or are you just checking in?",
    ]);
    assert.equal(shown.trim(), "Good to hear.");
    assert.equal(raw.trim(), "Good to hear.");
  });

  it("drops a repeated opener once something new follows", () => {
    const { shown } = stream("mood neutral 0.3\nAnything you need, or are you just checking in? The book sounds good.", [
      "Anything you need, or are you just checking in?",
    ]);
    assert.equal(shown.trim(), "The book sounds good.");
  });

  it("never empties a reply", () => {
    const { shown } = stream("mood neutral 0.3\nAnything you need, or are you just checking in?", ["Anything you need, or are you just checking in?"]);
    assert.equal(shown.trim(), "Anything you need, or are you just checking in?");
  });

  it("streams a new sentence just as it would with nothing to compare", () => {
    const steps = (earlier?: ReturnType<typeof earlierLines>) => {
      const gate = createDirectiveGate({ moodFor: "nef", earlier });
      return ["mood happy 0.5\nThat's good. ", "Mistborn is a great pick", " and the second one is better.", " Read it soon"].map((piece) => gate.push(piece));
    };
    assert.deepEqual(steps(earlierLines(["Anything you need, or are you just checking in?"])), steps());
  });

  it("ends a reply cut off at the cap at its last finished sentence", () => {
    const gate = createDirectiveGate({ moodFor: "nef" });
    gate.push("mood happy 0.5\nThat's a good one. The second book is where it really");
    gate.finish(true);
    assert.equal(gate.raw().trim(), "That's a good one.");
    const reader = createSpeechReader();
    reader.push("That's a good one. The second book is where it really");
    assert.deepEqual(reader.finish(true).allSentences.map((sentence) => sentence.text), ["That's a good one."]);
    assert.equal(trimOpenSentence("No finished sentence yet"), "No finished sentence yet");
  });

  it("keeps list lines already shown when the cap cuts the last one", () => {
    assert.equal(trimOpenSentence("Here's the plan:\n- eggs\n- milk\n- flo"), "Here's the plan:\n- eggs\n- milk");
    assert.equal(trimOpenSentence("- eggs\n- milk\n"), "- eggs\n- milk");
  });
});
