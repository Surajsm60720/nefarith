import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { createDirectiveGate } from "./directive-gate.ts";
import type { Memory } from "./memory-store.ts";
import {
  asksRepeat,
  dropsAsEcho,
  earlierLines,
  echoes,
  focusLine,
  mayEcho,
  refersBack,
  relevantMemories,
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
    // Dictated text may be copied into a tool call: the cap grows with it.
    assert.ok(replyTokenCap("instruction", "x".repeat(2000)) > replyTokenCap("instruction", "note this"));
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

  it("keeps who they are and drops what the message isn't about", () => {
    assert.deepEqual(ids("Hey Nef, what's up?"), [3]);
  });

  it("brings in a memory that shares a topic word", () => {
    assert.deepEqual(ids("I'm playing Genshin again"), [1, 3]);
    assert.deepEqual(ids("did the boiler get fixed?"), [3, 5]);
  });

  it("brings in an allergy for food talk with no shared word", () => {
    assert.deepEqual(ids("what should I cook for dinner?"), [3, 4]);
  });

  it("leaves their schedule out of an evening chat, in for sleep talk", () => {
    assert.deepEqual(ids("what's the plan for tonight?"), [3]);
    assert.deepEqual(ids("I can't get to bed on time"), [2, 3]);
  });

  it("brings in open tasks when they talk about tasks", () => {
    assert.deepEqual(ids("what's left to do?"), [3, 5]);
  });

  it("gives everything back when they point back at something", () => {
    assert.deepEqual(ids("remember what I told you about my evenings?"), [1, 2, 3, 4, 5, 6]);
    assert.equal(refersBack("what did we talk about yesterday"), true);
    assert.equal(refersBack("what's for dinner"), false);
  });

  it("always keeps a row the turn must see", () => {
    assert.deepEqual(ids("yes", { include: [2] }), [2, 3]);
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
});
