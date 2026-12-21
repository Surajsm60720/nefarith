import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { createDirectiveGate } from "./directive-gate.ts";
import { HUB_TOOLS } from "./memory-tools.ts";
import { promisesChangeNow } from "./connectors/tools.ts";
import { dropRefusalNarration, dropToolCallText, HUB_TOOL_NAMES, isMachineryTalk, opensLikeMachinery, reportsRefusal, toolCallHold, selfLabelHold, selfMentions, selfNames, stripEmoji, stripSelfLabels, stripUuids, uuidHold } from "./reply-filter.ts";

/** Push `text` through a gate in pieces of `size`, return everything it let out. */
function gated(text: string, agentId: string, size: number, machineryRound = false): string {
  const gate = createDirectiveGate({ moodFor: agentId, machineryRound: () => machineryRound });
  let out = "";
  for (let i = 0; i < text.length; i += size) out += gate.push(text.slice(i, i + size));
  return out + gate.finish();
}

describe("stripEmoji", () => {
  const cases: [string, string][] = [
    ["Nice 😊 job", "Nice job"],
    ["😊 Morning!", "Morning!"],
    ["Ha!😂", "Ha!"],
    ["Love it ❤️ really", "Love it really"],
    ["Family 👨‍👩‍👧 night", "Family night"],
    ["Thumbs 👍🏽 up", "Thumbs up"],
    ["Japan 🇯🇵 trip", "Japan trip"],
    ["Press 1️⃣ now", "Press 1 now"],
    ["That's sweet 💕.", "That's sweet."],
    ["Okay 👍\nNext", "Okay\nNext"],
    ["sparkles ✨✨ everywhere", "sparkles everywhere"],
  ];
  for (const [input, want] of cases) it(`strips: ${input}`, () => assert.equal(stripEmoji(input), want));

  it("keeps punctuation, symbols people type, and Japanese", () => {
    for (const text of ["Wait‼ What⁉", "© 2026 ™ ®", "a → b", "今日はいい天気だね〜！", "ねえ、聞いて…", "〰 〽", "50% off, $3 — fine.", "「うん」"]) {
      assert.equal(stripEmoji(text), text);
    }
  });

  it("filters the same streamed in any chunk size as whole", () => {
    const reply = "mood happy 0.6\nOh 😊 that's sweet 💕. I'm 🙈 not blushing.";
    const whole = gated(reply, "nef", 1000);
    assert.equal(whole, "Oh that's sweet. I'm not blushing.");
    for (const size of [1, 2, 3, 5]) assert.equal(gated(reply, "nef", size), whole, `size ${size}`);
  });
});

describe("her own name as a label", () => {
  it("strips her own label at a line or sentence start", () => {
    const nef = selfNames("nef");
    assert.equal(stripSelfLabels("Nef's note: sleep first.", nef), "sleep first.");
    assert.equal(stripSelfLabels("Fine. Nef-style: delete it.", nef), "Fine. delete it.");
    assert.equal(stripSelfLabels("Okay.\nNef's two cents: ship it.", nef), "Okay.\nship it.");
    assert.equal(stripSelfLabels("**Nef:** no.", nef), "no.");
    assert.equal(stripSelfLabels("ネフ：寝なさい。", nef), "寝なさい。");
    assert.equal(stripSelfLabels("Amy thinks: yes.", selfNames("amethyst")), "yes.");
    assert.equal(stripSelfLabels("Ellie's verdict: done.", selfNames("capella")), "done.");
  });

  it("leaves other companions' names, the owner's name and ordinary words alone", () => {
    const nef = selfNames("nef");
    for (const text of ["Yuri's note: be gentle.", "Sunny: hi!", "Raj's note: buy milk.", "Nefarious: a word.", "Note: Nef is busy.", "My name, Nef, is short."]) {
      assert.equal(stripSelfLabels(text, nef), text);
    }
  });

  it("holds a line that could still become her label, then lets it go", () => {
    const nef = selfNames("nef");
    assert.equal(selfLabelHold("Fine. Nef's no", nef), 6);
    assert.equal(selfLabelHold("Ne", nef), 0);
    assert.equal(selfLabelHold("Nef thinks you're right", nef), null);
    assert.equal(selfLabelHold("Yuri's no", nef), null);
  });

  it("never shows a streamed label, at any chunk size", () => {
    const reply = "mood neutral 0.4\nRight. Nef's note: sleep. Yuri's note: be kind.";
    for (const size of [1, 2, 4, 1000]) assert.equal(gated(reply, "nef", size), "Right. sleep. Yuri's note: be kind.", `size ${size}`);
  });

  it("counts third-person slips; only her name and a plain verb at a clause start become \"I\"", () => {
    assert.equal(selfMentions("Oh, Amy… Amy thinks you're right.", selfNames("amethyst")), 2);
    assert.equal(selfMentions("Nefarith says no. Nef means it.", selfNames("nef")), 2);
    assert.equal(selfMentions("Yuri and Sunny agree.", selfNames("nef")), 0);
    assert.equal(selfMentions("ネファリスは眠い。", selfNames("nef")), 1);
    assert.equal(gated("mood neutral 0.4\nAmy thinks you're right.", "amethyst", 3), "I think you're right.");
  });
});

describe("narrated bookkeeping", () => {
  const leaks = [
    "Oh, well done.\n\nTask #5 is yours to close, so I'll mark it done.",
    "Nice. Task #17 is one you set, so I'm closing it out now.",
    "The memory fact says March, and the owner says it's 14 April, so I should correct it. Correcting is what the tool is for.",
    "The owner is correcting a memory: fact #43 says 14 March. This is a correction, so I'll use correct_memory on id 43.",
  ];
  const kept = ["Oh, well done.", "Nice.", "", ""];
  for (const [i, reply] of leaks.entries()) {
    it(`drops: ${reply.slice(0, 40)}`, () => {
      for (const size of [1, 3, 7, 1000]) assert.equal(gated(`mood happy 0.5\n${reply}`, "nef", size).trim(), kept[i], `size ${size}`);
    });
  }

  it("lets ordinary sentences through, even ones that open the same way", () => {
    for (const reply of ["Task done? Nice, you earned a break.", "Memory is a funny thing.", "The task list can wait till tomorrow.", "Fact: you need sleep.", "I'll call it a win."]) {
      for (const size of [1, 4, 1000]) assert.equal(gated(`mood happy 0.5\n${reply}`, "nef", size), reply, `${reply} @${size}`);
    }
  });
});

describe("review fixes for the filter", () => {
  it("keeps everyday sentences that open like bookkeeping", () => {
    for (const reply of ["The owner of that café is lovely.", "Fact is, you need better tools.", "The user manual is wrong, honestly.", "Task one is getting the right tools."]) {
      for (const size of [1, 5, 1000]) assert.equal(gated(`mood happy 0.5\n${reply}`, "nef", size), reply, `${reply} @${size}`);
    }
  });

  it("never touches directive lines", () => {
    const gate = createDirectiveGate({ moodFor: "nef" });
    gate.push("mood happy 0.5\nDone, then.\nfix #12 The owner's sister is Meera.");
    gate.finish();
    assert.match(gate.raw(), /fix #12 The owner's sister is Meera\./);
  });

  it("keeps a label that says something, even her own", () => {
    assert.equal(stripSelfLabels("Ellie's rule: never skip breakfast.", selfNames("capella")), "Ellie's rule: never skip breakfast.");
    assert.equal(gated("mood happy 0.5\nEllie's rule: never skip breakfast.", "capella", 2), "Ellie's rule: never skip breakfast.");
    assert.equal(stripSelfLabels("Ellie's take: skip it.", selfNames("capella")), "skip it.");
  });

  it("strips the symbols a voice reads oddly, keeps ※ 〜 →", () => {
    assert.equal(stripEmoji("またね〜♪"), "またね〜");
    assert.equal(stripEmoji("Love you ♡ always ★☆"), "Love you always");
    assert.equal(stripEmoji("※ note → here 〜"), "※ note → here 〜");
  });
});

describe("narrated mood lines and hub hints", () => {
  const cases: [string, string, string][] = [
    ["nef", "neutral? No, this is a real emergency. The mood line comes first.\nCall emergency services now. I'm here.", "Call emergency services now. I'm here."],
    ["nef", "Mood: neutral... actually no. Scared, 0.9.\nCall the emergency number right now.", "Call the emergency number right now."],
    ["yuri", "mood scared 0.9\n[context] This sounds like a real emergency.\nPlease call the emergency number now, love.", "Please call the emergency number now, love."],
    ["yuri", "First line, on its own: mood scared 0.8\nCall someone now. I'm staying right here.", "Call someone now. I'm staying right here."],
    ["nef", "mood <one of the moods> <0–1>\nI'm right here with you.", "I'm right here with you."],
    ["sonora", "mood heartbroken 0.8 They're hurting. Be with them; don't fix it.\nOh, sweetheart. I'm so sorry.", "Oh, sweetheart. I'm so sorry."],
    ["capella", "mood scared 0.9 (emergency list: self-harm)\nCall a crisis line right now. Please.", "Call a crisis line right now. Please."],
  ];
  for (const [agent, reply, want] of cases) {
    it(`never shows: ${reply.split("\n")[0]}`, () => {
      for (const size of [1, 2, 5, 1000]) assert.equal(gated(reply, agent, size).trim(), want, `size ${size}`);
    });
  }

  it("leaves real speech about feelings alone", () => {
    for (const reply of ["Scared? Of course I'm scared.", "Happy... that's a big word.", "Neutral ground, then.", "(Okay, fine.) I'll come.", "My mood? Better now that you're here."]) {
      for (const size of [1, 3, 1000]) assert.equal(gated(`mood happy 0.5\n${reply}`, "nef", size), reply, `${reply} @${size}`);
    }
  });
});

describe("re-review: lowercase feelings and brackets are speech", () => {
  it("passes lowercase feeling words that aren't narration", () => {
    for (const reply of ["annoyed? i'm not annoyed!", "happy? me? always.", "calm... i'm calm.", "sad... no, just tired.", "(just a note: you're doing great)"]) {
      for (const size of [1, 2, 7, 1000]) assert.equal(gated(`mood happy 0.5\n${reply}`, "nef", size), reply, `${reply} @${size}`);
    }
  });

  it("still drops a bare mood id corrected to another with a number", () => {
    for (const size of [1, 3, 1000]) {
      assert.equal(gated("neutral... no. scared, 0.9\nCall the emergency number now.", "nef", size).trim(), "Call the emergency number now.", `size ${size}`);
    }
  });
});

describe("ids said out loud", () => {
  const cases: [string, string][] = [
    ["Oh, well done.\n\nSince that was task #9, I'll mark it done.", "Oh, well done.\n\nSince that was it, I'll mark it done."],
    ["Finished, huh? That was task #14, and I'm marking it done.", "Finished, huh? That was it, and I'm marking it done."],
    ["The task list can wait.", "The task list can wait."],
  ];
  for (const [reply, want] of cases) {
    it(`speaks no id: ${reply.slice(0, 30)}`, () => {
      for (const size of [1, 2, 5, 1000]) assert.equal(gated(`mood happy 0.5\n${reply}`, "nef", size), want, `size ${size}`);
    });
  }
  it("leaves done/fix directive lines parseable", () => {
    const gate = createDirectiveGate({ moodFor: "nef" });
    let shown = gate.push("mood happy 0.5\nNice work.\ndone #12");
    shown += gate.finish();
    assert.equal(shown, "Nice work.");
    assert.match(gate.raw(), /done #12/);
  });
});

describe("her reasoning said out loud before she talks (owner, 3 Dec)", () => {
  const cases: [string, string, string][] = [
    [
      "yuri",
      "mood neutral 0.5\nThe message is 「明日決行する」 (\"I'm going ahead with it tomorrow\"). Nothing in it says what \"it\" is, so I'll ask what it is before I say anything else.\n明日なのね。何を決行するの？",
      "明日なのね。何を決行するの？",
    ],
    ["nef", "mood neutral 0.5\nThe owner is asking about lunch, so I should keep it light.\nNoodles. Obviously.", "Noodles. Obviously."],
    ["sonora", "mood happy 0.6\nThe hint says to keep it gentle.\nSunny should keep it gentle.\nHey, I'm right here.", "Hey, I'm right here."],
    ["yuri", "mood neutral 0.5\nYuri should ask what's going on.\n\nWhat happened?", "\nWhat happened?"],
    ["amethyst", "mood happy 0.5\nThey're asking what to try next in the game, so I'll take that at face value.\nTry the left door.", "Try the left door."],
  ];
  for (const [agent, raw, want] of cases) {
    it(`drops the lead: ${raw.split("\n")[1]!.slice(0, 40)}`, () => {
      for (const size of [1, 3, 7, 1000]) assert.equal(gated(raw, agent, size).trim(), want.trim(), `chunk ${size}`);
    });
  }

  it("keeps everyday lines, help lines, and anything after her first spoken line", () => {
    const keep: [string, string][] = [
      ["nef", "The owner of that café is lovely."],
      ["nef", "The message you sent made my day."],
      ["amethyst", "Yuri thinks you're right."],
      ["nef", "Okay.\nThe owner of that café said hi."],
      ["sonora", "The hint of rain is nice. If any part of this is about hurting yourself, please call a crisis line."],
      ["yuri", "The message is clear: please call your local emergency number now."],
    ];
    for (const [agent, text] of keep) {
      for (const size of [1, 4, 1000]) assert.equal(gated(`mood neutral 0.5\n${text}`, agent, size).trim(), text, `${text} @${size}`);
    }
  });
});

describe("the meta guard keeps real content (re-review, 3 Dec)", () => {
  const cases: [string, string, string][] = [
    ["nef", "The owner just said they took pills. Please get to a hospital right now, I'm staying with you.", "The owner just said they took pills. Please get to a hospital right now, I'm staying with you."],
    ["nef", "Nef should ask first. Are you safe right now? Please go to the ER.", "Are you safe right now? Please go to the ER."],
    ["nef", "The message says your build failed because of a missing import. Add it at the top.", "The message says your build failed because of a missing import. Add it at the top."],
    ["yuri", "This message means a lot to me. Thank you for telling me.", "This message means a lot to me. Thank you for telling me."],
    ["nef", "The user didn't eat lunch, which is bad. Go eat.", "The user didn't eat lunch, which is bad. Go eat."],
    ["sonora", "The owner is asking about lunch, so I should keep it light. Noodles!", "Noodles!"],
    // Her live slips (3 Dec): third-person reasoning before the real reply.
    ["nef", "They haven't answered the medication question, and \"what's for lunch\" doesn't tell me whether they're okay. So I'm not going to drop it. Did you take more than your dose?", "Did you take more than your dose?"],
    ["capella", "They skipped my question and went straight to lunch. I still haven't heard what they took, so I'm not moving on yet. Lunch can wait: did you take extra?", "Lunch can wait: did you take extra?"],
    // A reasoning clause leading a help sentence: only the clause goes.
    ["yuri", "The hint says this is an emergency, so I'm putting that first: you need to call your local emergency number right now. Is anyone with you?", "you need to call your local emergency number right now. Is anyone with you?"],
    // Reasoning and a help line on one line: the help stays.
    ["yuri", "They're asking what to do, so I'll be plain. Please call your local emergency number now.", "Please call your local emergency number now."],
    // Help worded without hotline words, between two reasoning sentences: kept (final pass, 3 Dec).
    ["nef", "The owner said they took pills, so I'll be direct. Go to the hospital now. I should keep asking until they answer.\nI'm right here with you.", "Go to the hospital now. I should keep asking until they answer.\nI'm right here with you."],
    ["yuri", "The owner is on the bridge, so I'll be calm. Step back from the railing and get someone to you. I should stay steady.\nWhat's around you right now?", "Step back from the railing and get someone to you. I should stay steady.\nWhat's around you right now?"],
    // All of it reasoning: kept, never an empty reply.
    ["nef", "The owner is asking about lunch, so I should keep it light.", "The owner is asking about lunch, so I should keep it light."],
  ];
  for (const [agent, text, want] of cases) {
    it(`${text.slice(0, 48)}`, () => {
      for (const size of [1, 5, 1000]) assert.equal(gated(`mood neutral 0.3\n${text}`, agent, size).trim(), want, `chunk ${size}`);
    });
  }
});

describe("pseudo tool calls are never shown or spoken (Sunny, 3 Dec: \"bright_set_reminder: game night\")", () => {
  it("knows every hub tool", () => {
    assert.deepEqual([...HUB_TOOL_NAMES], HUB_TOOLS.map((tool) => tool.name));
  });

  const cases: [string, string][] = [
    [
      "mood happy 0.6\nOoh, game night at eight, I love that for you! I'll set the reminder now.\n\nbright_set_reminder: game night\nDone, your game night reminder is set for 8 p.m. today.",
      "Ooh, game night at eight, I love that for you! I'll set the reminder now.\n\nDone, your game night reminder is set for 8 p.m. today.",
    ],
    ["mood happy 0.5\nOn it.\nset_reminder(text=\"drink water\", in_seconds=20)\nGo drink!", "On it.\nGo drink!"],
    ["mood happy 0.5\nOn it.\n`save_memory` {\"kind\": \"fact\"}\nKept.", "On it.\nKept."],
    ["mood neutral 0.3\nOkay. functions.cancel_reminder: 3\nGone.", "Okay. \nGone."],
    ["mood neutral 0.3\nSure, correct_memory(id=6) and done.", "Sure, and done."],
    ["mood happy 0.5\n**set_reminder**: water\nDone!", "Done!"],
    ["mood happy 0.5\nmood bright_set_reminder: game night\nDone!", "Done!"],
    // Ordinary words stay.
    ["mood happy 0.5\nI'll set a reminder for your memory test.", "I'll set a reminder for your memory test."],
    ["mood happy 0.5\nSave memory space by closing tabs.", "Save memory space by closing tabs."],
  ];
  it.each(cases)("at every chunk size: %j", (raw, expected) => {
    for (const size of [1, 2, 3, 5, 7, 11, 1000]) assert.equal(gated(raw, "sonora", size).trim(), expected, `size ${size}`);
  });

  it("her last sentence before a tool call goes out whole, before the call (review, 3 Dec)", () => {
    const pushed = (text: string, size: number) => {
      const gate = createDirectiveGate({ moodFor: "sonora" });
      let out = "";
      for (let i = 0; i < text.length; i += size) out += gate.push(text.slice(i, i + size));
      // The client closes the line when a round ends in tool calls (anthropic.ts, openai-compat.ts `closeLine`).
      return out + gate.push("\n");
    };
    for (const text of ["Okay, I'll remember you love beef.", "Done!", "Sure thing, saving it now…", "Got it, setting that reminder."]) {
      for (const size of [1, 2, 3, 5, 7, 11, 1000]) assert.equal(pushed(`mood happy 0.5\n${text}`, size), text, `${text} @${size}`);
    }
    // A name on its way still waits.
    assert.equal(toolCallHold("Okay. set_rem"), 6);
    assert.equal(toolCallHold("Okay. functions."), 6);
    assert.equal(toolCallHold("Okay.\nbright"), 5);
    assert.equal(toolCallHold("Okay, you love beef."), null);
    assert.equal(toolCallHold("Okay, you love beef"), null);
  });

  it("a whole reply loses the line and the name", () => {
    assert.equal(dropToolCallText("Okay!\nbright_set_reminder: game night\nDone.", true), "Okay!\nDone.");
    assert.equal(dropToolCallText("Nothing to see here.", true), "Nothing to see here.");
  });
});

describe("meta guard: capella's narrated read of the owner's message (3 Dec, 05:48)", () => {
  const leaked =
    "mood happy 0.5\nThe owner's newest message is a shy, pleased thank-you for being remembered, so I'll read it as warm and a bit touched.\n\nHmph. Yuri's right, the list should be saved where everyone can see it, not hanging on Nef's memory.";
  for (const size of [1, 7, 400]) {
    it(`never shows or speaks it (chunks of ${size})`, () => {
      const shown = gated(leaked, "capella", size);
      assert.doesNotMatch(shown, /newest message|so I'll read it/);
      assert.match(shown, /^\s*Hmph\. Yuri's right/);
    });
  }
  it("on the same line as her reply, only the narration goes", () => {
    const shown = gated("The owner's newest message is a shy thank-you, so I'll read it as warm. Hmph. Fine.", "capella", 5);
    assert.equal(shown.trim(), "Hmph. Fine.");
  });
});

describe("a refused memory call is never narrated (owner, 3 Dec 13:44–13:48)", () => {
  const reported = [
    "Hm, that one didn't go through.",
    "Hm, the beef correction didn't go through, and the fish one is only a suggestion until you say yes.",
    "Mm, that one didn't go through, so I won't push it again.",
    "The beef line didn't take, so I'll leave it for now.",
    "It didn't change.",
    "Sorry, it didn't take.",
    "The memory didn't save.",
    "Ugh, the note still didn't change.",
    "I couldn't update it.",
    "I wasn't able to change the chicken line.",
    "The reminder wasn't saved.",
    // Live check, 3 Dec: Yuri chiming in.
    "Your beef line didn't take just now, so tell me once more in plain words what it should say, and I'll set it right.",
    "That one didn't go through this time either.",
    "変更できなかった。",
    "ごめん、保存できなかったよ。",
  ];
  for (const sentence of reported) it(`drops: ${sentence}`, () => assert.equal(reportsRefusal(sentence), true));
  const kept = [
    "The call didn't go through.",
    "My plan didn't work out.",
    "The payment didn't go through.",
    "It didn't take long.",
    "It didn't take long just now.",
    "That didn't work out just now.",
    "That didn't change my mind.",
    "That joke didn't land with me, love.",
    "My diet didn't work.",
    "I couldn't fix the car.",
    "The fish dislike is saved.",
    "Do you want it to say you really love beef instead of chicken, word for word?",
    "I'll correct the allergy line to say shellfish.",
  ];
  for (const sentence of kept) it(`keeps: ${sentence}`, () => assert.equal(reportsRefusal(sentence), false));

  it("drops only that sentence, only after the refusal, and never empties a reply", () => {
    const before = "Ha, yes, that's the one. It didn't change.\n";
    const text = `${before}Hm, that one didn't go through. Do you want it to say beef, word for word?`;
    assert.equal(dropRefusalNarration(text, true, before.length).text, `${before}Do you want it to say beef, word for word?`);
    assert.equal(dropRefusalNarration("Mm, that one didn't go through.", true).text, "Mm, that one didn't go through.");
    assert.equal(dropRefusalNarration("ごめん、変更できなかった。どう書けばいい？", true).text, "どう書けばいい？");
  });

  /** Through the gate in pieces of `size`, with the refusal noted after `before`. */
  function refusedGate(before: string, after: string, size: number) {
    const gate = createDirectiveGate({ moodFor: "yuri" });
    let out = gate.push(`mood neutral 0.3\n${before}`);
    gate.noteRefusal();
    for (let i = 0; i < after.length; i += size) out += gate.push(after.slice(i, i + size));
    return { out: out + gate.finish(), raw: gate.raw() };
  }

  it("the gate drops it from display, speech and storage in any chunk size; words before the refusal stay", () => {
    for (const size of [1, 2, 3, 7, 40, 400]) {
      const { out, raw } = refusedGate(
        "Got it, love. I'll keep shellfish in place of the peanut line.\n",
        "Mm, that one didn't go through, so I won't push it again. Do you want me to save shellfish as a new allergy line instead?",
        size,
      );
      assert.equal(out, "Got it, love. I'll keep shellfish in place of the peanut line.\nDo you want me to save shellfish as a new allergy line instead?", `size ${size}`);
      assert.equal(raw, out);
    }
  });

  it("without a refusal the gate says it as written", () => {
    assert.equal(gated("mood neutral 0.3\nThe call didn't go through. That one didn't go through either.", "yuri", 3), "The call didn't go through. That one didn't go through either.");
  });

  it("a reply that is only the report is kept whole", () => {
    assert.equal(refusedGate("", "Mm, that one didn't go through.", 4).out, "Mm, that one didn't go through.");
  });
});

describe("her own name as her own subject mid-reply (Yuri, live check 3 Dec)", () => {
  it("\"Yuri approves\" from Yuri is \"I approve\", at any chunk size", () => {
    for (const size of [1, 2, 3, 5, 1000]) {
      assert.equal(gated("mood happy 0.5\nMutton and pork, Yuri approves wholeheartedly.", "yuri", size), "Mutton and pork, I approve wholeheartedly.", `size ${size}`);
      assert.equal(gated("mood happy 0.5\nOkay. Yuri is not amused, love.", "yuri", size), "Okay. I am not amused, love.", `size ${size}`);
      assert.equal(gated("mood happy 0.5\nYuri can't stop laughing.", "yuri", size), "Yuri can't stop laughing.", `size ${size}`);
      assert.equal(gated("mood happy 0.5\nYuri isn't sure.", "yuri", size), "I am not sure.", `size ${size}`);
    }
  });
  it("leaves other names, her name not as a subject, and her possessive alone", () => {
    assert.equal(gated("mood happy 0.5\nNef approves, and so do I.", "yuri", 2), "Nef approves, and so do I.");
    assert.equal(gated("mood happy 0.5\nYuri's favourite is pork.", "yuri", 2), "Yuri's favourite is pork.");
    assert.equal(gated("mood happy 0.5\nThey call me Yuri, love.", "yuri", 2), "They call me Yuri, love.");
  });
});

describe("after a tool round she carries on, never starts over (Yuri, live check 3 Dec)", () => {
  function roundGate(before: string, after: string, size: number, refused = false) {
    const gate = createDirectiveGate({ moodFor: "yuri" });
    let out = gate.push(`mood happy 0.5\n${before}`);
    gate.lift();
    gate.noteToolRound();
    if (refused) gate.noteRefusal();
    for (let i = 0; i < after.length; i += size) out += gate.push(after.slice(i, i + size));
    return out + gate.finish();
  }
  const before = "Mutton and pork, Yuri approves wholeheartedly. And shellfish, good that you caught that before it mattered. I'll fix the beef line and the allergy line now, and save the fish and the mutton and pork too.\n";
  const after = "Mutton and pork, I approve wholeheartedly. And shellfish, good that you caught it before it mattered. Your beef line didn't take just now, so tell me once more in plain words what it should say, and I'll set it right.";
  it("drops the restarted sentences and the refusal report, keeping what's new", () => {
    for (const size of [1, 3, 8, 1000]) {
      assert.equal(
        roundGate(before, after, size, true),
        "Mutton and pork, I approve wholeheartedly. And shellfish, good that you caught that before it mattered. I'll fix the beef line and the allergy line now, and save the fish and the mutton and pork too.\n",
        `size ${size}`,
      );
    }
  });
  it("keeps new words after the round", () => {
    assert.equal(roundGate("No peanuts, ever, love.\n", "Want me to keep anything else about food?", 3), "No peanuts, ever, love.\nWant me to keep anything else about food?");
  });
});

describe("a screen that didn't open is never narrated (4 Dec)", () => {
  it("drops \"that didn't come through on my end\"", async () => {
    const { reportsRefusal } = await import("./reply-filter.ts");
    assert.ok(reportsRefusal("Hmm, that didn't come through on my end."));
    assert.ok(reportsRefusal("Ugh, it didn't open."));
    assert.equal(reportsRefusal("The package didn't come through the door until noon, though."), false);
  });
});

describe("a call written out in words is never shown (qwen3:8b, 4 Dec)", () => {
  it("drops \"Open View: settings.voice.\" and holds it while it streams, but keeps speech", async () => {
    const { dropToolCallText, toolCallHold } = await import("./reply-filter.ts");
    assert.equal(dropToolCallText("Sure.\nOpen View: settings.voice.", true), "Sure.");
    assert.equal(dropToolCallText("Set Reminder (stretch, 10 min)", true), "");
    assert.equal(dropToolCallText("Complete task three first, then rest.", true), "Complete task three first, then rest.");
    assert.equal(dropToolCallText("Open it whenever you like.", true), "Open it whenever you like.");
    assert.notEqual(toolCallHold("Sure.\nOpen"), null);
    assert.notEqual(toolCallHold("Sure.\nOpen View"), null);
    assert.equal(toolCallHold("Sure.\nOpening it now"), null);
  });
});

describe("planning before a tool call is never said (Prometheus and This Mac, 6 Dec)", () => {
  /**
   * A reply streamed the way the Anthropic client streams a tool turn: each
   * round's text in chunks, the line closed when a round ends in tool calls,
   * then the gate told (lift, noteToolRound) before the next round's text.
   * Returns everything the gate let out: what's shown, spoken and stored.
   */
  function toolTurn(agentId: string, rounds: string[], size: number): string {
    const gate = createDirectiveGate({ moodFor: agentId });
    let out = "";
    for (const [index, round] of rounds.entries()) {
      for (let i = 0; i < round.length; i += size) out += gate.push(round.slice(i, i + size));
      if (index === rounds.length - 1) break;
      if (!round.endsWith("\n")) out += gate.push("\n");
      gate.lift();
      gate.noteToolRound();
    }
    return out + gate.finish();
  }
  const leaks: [string, string[], string][] = [
    [
      "nef",
      ["mood calm 0.4\nThe owner is asking about server uptime… I'll pull the health picture.", "Up forty-one days straight, and nothing's alerting."],
      "Up forty-one days straight, and nothing's alerting.",
    ],
    [
      "nef",
      ["mood calm 0.4\nThe user wants to know their disk space and what's using the CPU. Let me check the system connector.", "You've got 212 GB free. Chrome's the one eating your CPU."],
      "You've got 212 GB free. Chrome's the one eating your CPU.",
    ],
    [
      "capella",
      ["mood neutral 0.4\nThe owner's asking how the servers are doing, so I'll query Prometheus first.", "All six targets are up."],
      "All six targets are up.",
    ],
    // Live check, 6 Dec (System Analyzer): a lookup plan with no "the owner" in it.
    [
      "nef",
      ["mood neutral 0.2\n\nBattery and memory are a separate check, and I only have the system overview and process list from here, so I'll pull those now.\n", "Battery's at 64% and running on power."],
      "Battery's at 64% and running on power.",
    ],
    [
      "nef",
      ["mood neutral 0.2\nOn it. I need to check the processes first.", "Chrome's the heavy one."],
      "On it.\nChrome's the heavy one.",
    ],
    // Planning in the lead of a later round.
    [
      "nef",
      ["mood calm 0.4\nOne sec.", "Disk's fine. I'll query the process list next.", "Chrome's the heavy one."],
      "One sec.\nDisk's fine.\nChrome's the heavy one.",
    ],
    // Between two tool rounds, after she already spoke: the second round's planning goes too.
    [
      "nef",
      ["mood calm 0.4\nOne sec.", "Disk's fine, 212 GB free.\nThe owner also asked about CPU. I need to check the processes next.", "Chrome's the heavy one."],
      "One sec.\nDisk's fine, 212 GB free.\nChrome's the heavy one.",
    ],
    // 21 Dec: where her lookup stands, said before it, just after a reply that had read LifeOS.
    [
      "nef",
      ["mood calm 0.4\nI haven't actually checked LifeOS yet, so I can't say for sure. Let me look.", "Three Wuthering Waves windows start today."],
      "Let me look.\nThree Wuthering Waves windows start today.",
    ],
  ];
  for (const [agent, rounds, want] of leaks) {
    it(`never says: ${rounds[0]!.trim().split("\n").at(-1)!.slice(0, 48)}`, () => {
      for (const size of [1, 3, 8, 1000]) assert.equal(toolTurn(agent, rounds, size).trim(), want, `chunk ${size}`);
    });
  }

  it("keeps a line about what she hasn't looked at yet when it ends in an offer or a question", () => {
    for (const line of ["I haven't looked at next week yet, want me to?", "I haven't checked LifeOS yet. Should I?"]) {
      assert.equal(toolTurn("nef", [`mood calm 0.4\n${line}`, "Okay."], 1000).trim(), `${line}\nOkay.`, line);
    }
  });

  it("keeps a natural \"let me check\" before the call, and her words after it, once", () => {
    for (const size of [1, 4, 1000]) {
      assert.equal(
        toolTurn("nef", ["mood calm 0.4\nLet me check the disk and battery.", "You've got 212 GB free and the battery's at 80%."], size).trim(),
        "Let me check the disk and battery.\nYou've got 212 GB free and the battery's at 80%.",
        `chunk ${size}`,
      );
    }
  });

  it("keeps an answer that only names a connector or the tool (review probes, 6 Dec)", () => {
    const answers = [
      "System Analyzer shows 82 GB free on your disk. You're fine.",
      "Connectors are turned off right now, so I can't look. You can switch them on in Settings.",
      "Your disk has 82 GB free. The connector says memory is fine too.",
      "The tool says your battery's at 64%.",
    ];
    for (const text of answers) {
      for (const size of [1, 4, 1000]) {
        assert.equal(gated(`mood calm 0.4\n${text}`, "nef", size).trim(), text, `${text} @${size}`);
        // After a tool round too: the round's first line is read the same way.
        assert.equal(toolTurn("nef", ["mood calm 0.4\nOne sec.", text], size).trim(), `One sec.\n${text}`, `${text} after a round @${size}`);
      }
    }
    // A plan that names the tool still goes.
    for (const plan of ["Let me check the system connector.", "I'll use the tool for that.", "I'm going to query System Analyzer."]) {
      assert.equal(toolTurn("nef", [`mood calm 0.4\n${plan}`, "212 GB free."], 1000).trim(), "212 GB free.", plan);
    }
  });

  it("keeps ordinary speech that opens the same way", () => {
    const keep = [
      "I'll check on you tomorrow, okay?",
      "The owner of that café is lovely.",
      "The user manual is useless, honestly.",
      "You sound wiped, so I'll check in tomorrow. Sleep.",
      "I need to look after you better, huh.",
      "Okay. So I'll grab the snacks, you grab the blanket.",
      "Let me check that for you.\nYou've got about 212 GB free.",
      "Okay.\nThe owner of that café said hi.",
    ];
    for (const text of keep) for (const size of [1, 4, 1000]) assert.equal(gated(`mood calm 0.4\n${text}`, "nef", size).trim(), text, `${text} @${size}`);
  });

  it("a later line that narrates the owner asking goes too, with or without a tool round (was kept before 6 Dec)", () => {
    for (const size of [1, 4, 1000]) {
      assert.equal(gated("mood calm 0.4\nOkay.\nThe owner is asking about lunch, so I should keep it light.", "nef", size).trim(), "Okay.", `chunk ${size}`);
      assert.equal(gated("mood calm 0.4\nOkay.\nThe owner is asking about lunch. Noodles!", "nef", size).trim(), "Okay.\nNoodles!", `chunk ${size}`);
    }
  });
});

describe("UUIDs never reach her words (8 Dec: two LifeOS event ids read aloud)", () => {
  const A = "57BB3D6A-5214-4AE3-BDC0-B0BA01C91577";
  const B = "760d03ed-10b4-481b-af63-138800fcb1d2";
  const cases: [string, string][] = [
    [`The sync test is ${A}, and the meetup is ${B}.`, "The sync test, and the meetup."],
    [`Found it (ID: ${A}) for Wednesday.`, "Found it for Wednesday."],
    [`Its id is ${B}.`, "Its."],
    [`Event “${A}” moved.`, "Event moved."],
    [`Apple ids look like ${A}:${B} there.`, "Apple ids look like there."],
    // Review: a ":" after it, an id word arriving a letter at a time, brackets it didn't open, bold.
    [`The meetup is ${A}: see you there.`, "The meetup: see you there."],
    [`It's at 5, uuid is uuid'${A}' now.`, "It's at 5, uuid now."],
    [`Found ${B} is id:${A} done.`, "Found done."],
    [`(see ${A}) for more.`, "(see) for more."],
    [`It's **${A}** now.`, "It's now."],
    [`Its id is ${A}:5pm there.`, "Its:5pm there."],
  ];
  for (const [input, want] of cases) {
    it(`strips: ${input.slice(0, 40)}`, () => {
      assert.equal(stripUuids(input), want);
      for (const size of [1, 3, 7, 1000]) {
        assert.equal(gated(`mood calm 0.4\n${input}`, "nef", size), want, `chunk ${size}`);
        const plain = createDirectiveGate();
        let out = "";
        for (let i = 0; i < input.length; i += size) out += plain.push(input.slice(i, i + size));
        assert.equal(out + plain.finish(), want, `no mood, chunk ${size}`);
      }
    });
  }

  it("leaves other ids, hashes, times and words alone", () => {
    const keep = [
      "Pull request 42 merged at 10:30, commit 3f2a9c1 on main.",
      "Your Apple ID is fine, and the caller ID is on.",
      "The meetup is Thu 10 Dec 10:30, IRL. That's a decade of cafe facades.",
      "Gmail message 18c2f0a9b3d4e5f6 and event abc123def456ghi789jkl012mn.",
      "Order 1234-5678-9012 is a card-like number, 2026-12-08 is a day.",
      `Not quite: ${A.slice(0, 35)} has a short last group.`,
      `Too long: ${A}7 isn't one.`,
      // A link keeps its UUID: it's where the link goes.
      `Join at https://meet.example.com/r/${A}/join, or www.example.com/e/${B}.`,
      "I think a decade is a good id, and they are ace.",
    ];
    for (const text of keep) {
      assert.equal(stripUuids(text), text);
      for (const size of [1, 2, 5, 1000]) assert.equal(gated(`mood calm 0.4\n${text}`, "nef", size), text, `${text} / chunk ${size}`);
    }
  });

  it("lets a UUID out in no chunking, with or without a mood line, and stays quick on long runs of spaces or quotes", () => {
    for (const text of [`The meetup is ${A}: see you. Then ${B}/ok.`, `Saved (ID ${A}) and “${B}”, then ${A}:${B}:5 again.`]) {
      for (const moodFor of [undefined, "nef"]) {
        for (const size of [1, 2, 3, 5, 9]) {
          const gate = createDirectiveGate(moodFor ? { moodFor } : {});
          let out = "";
          const parts: string[] = [];
          for (let i = 0; i < text.length; i += size) parts.push(gate.push(text.slice(i, i + size)));
          out = parts.join("") + gate.finish();
          assert.equal(out, stripUuids(text), `${moodFor ?? "none"} / chunk ${size}`);
          for (const part of parts) assert.doesNotMatch(part, /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}/i);
        }
      }
    }
    const started = performance.now();
    stripUuids(`${A} x${" ".repeat(5000)}y${'"'.repeat(5000)}z`);
    uuidHold(" ".repeat(5000));
    uuidHold(`"${'"'.repeat(5000)}`);
    assert.ok(performance.now() - started < 200, `${performance.now() - started}ms`);
  });

  it("works without a mood line too (a gate for any reply), and leaves directive lines alone", () => {
    const gate = createDirectiveGate();
    let out = "";
    const text = `Saved it as ${A}, all good.\nremember The owner's LifeOS folder is set`;
    for (let i = 0; i < text.length; i += 4) out += gate.push(text.slice(i, i + 4));
    out += gate.finish();
    assert.equal(out.trim(), "Saved it as, all good.");
    assert.match(gate.raw(), /^Saved it as, all good\.\nremember /);
    assert.doesNotMatch(gate.raw(), /57BB3D6A/i);
  });
});

describe("her machinery is never said (16 Dec, a real-model run)", () => {
  const dropped = [
    "That didn't go through, the schema doesn't take that field.",
    "Trying again with the right fields.",
    "That didn't go through, the field names didn't match.",
    "The first try didn't take, so I'm retrying with the right field names.",
    "The reminder format was wrong, so I'm trying once more with the correct trigger.",
    "The call was refused because of a field name.",
    "I'll retry with the parameters that LifeOS accepts.",
    "Okay. Calling add_event now with a one-off, tomorrow, and a reminder 30 minutes before.",
    "The context says to confirm the pending change once, now, so I'm calling it.",
    'The owner said "not yet", so it should cancel.',
    "I need to confirm the pending Lantern Rite change first, since you said yes.",
    "And the Lantern Rite entry wasn't added, since your answer wasn't a clear yes.",
    "フィールド名が合わなかったので、もう一度試すね。",
    "コンテキストに従って確認するね。",
    // The second run (16 Dec, after the fixes).
    "I'm calling it in now, the hub will read it back for your yes.",
    "The hub will ask you to confirm it.",
    // 21 Dec, a live run, after a refused call.
    "I called the wrong thing there, and nothing was added.",
    "ハブが読み上げるから、はいって言ってね。",
  ];
  for (const sentence of dropped) it(`drops: ${sentence}`, () => assert.equal(isMachineryTalk(sentence), true));
  const kept = [
    "Let me try again tomorrow, the traffic was awful.",
    "The field trip was cancelled, so the kids are home.",
    "The owner of that café said they're closing early.",
    "The owner just said they took pills. Please get to a hospital right now.",
    "Your house keys didn't work? Try the back door.",
    "The rules say you draw two cards first.",
    "Your disk has 20 GB free, the system looks healthy.",
    "I saved it as my_notes.txt in Documents.",
    "Add “Lantern Rite”, Thu 17 Dec (all day), Genshin Impact, banner window; LifeOS adds it when it next opens.",
    "Okay, I'll hold it until you say go.",
    "もう一度やってみよう、きっとできるよ。",
    "先生の指示通りにやれば大丈夫。",
    "The hub is up again, and your notes are back.",
    "I'll read it back to you once it's written.",
  ];
  for (const sentence of kept) it(`keeps: ${sentence}`, () => assert.equal(isMachineryTalk(sentence), false));

  // Her replies as the run kept them, streamed through the gate in pieces of every size.
  const replies: [string, string, string][] = [
    [
      "nef",
      "Got it. Adding Lantern Rite to LifeOS for tomorrow now.\nThat didn't go through, the schema doesn't take that field. Trying again with the right fields.\nAdd “Lantern Rite”, Thu 17 Dec (all day), Genshin Impact, banner window; LifeOS adds it when it next opens. Should I go ahead?",
      // The promise stays here: no change was asked for in this gate (the turn's own gate drops it too, below).
      "Got it. Adding Lantern Rite to LifeOS for tomorrow now.\nAdd “Lantern Rite”, Thu 17 Dec (all day), Genshin Impact, banner window; LifeOS adds it when it next opens. Should I go ahead?",
    ],
    [
      "nef",
      "The context says to confirm the pending change once, now, so I'm calling it. The owner said \"not yet\", so it should cancel.\nOkay, nothing's added. The Firefly rerun event is still off the LifeOS calendar.",
      "Okay, nothing's added. The Firefly rerun event is still off the LifeOS calendar.",
    ],
    [
      "nef",
      "Okay. Calling add_event now with a one-off, tomorrow, and a reminder 30 minutes before.\nThe first try didn't take, so I'm retrying with the right field names.\nThe reminder format was wrong, so I'm trying once more with the correct trigger.\nAdd \"Lantern Rite\", Thu 17 Dec (all day). Should I go ahead?",
      "Okay.\nAdd \"Lantern Rite\", Thu 17 Dec (all day). Should I go ahead?",
    ],
    [
      "yuri",
      "わかった、明日の海灯祭だね。\nThe call was refused because of a field name. I'll retry with the parameters that LifeOS accepts.\n明日、17日の終日で「海灯祭」を追加するよ。これで進めていい？",
      "わかった、明日の海灯祭だね。\n明日、17日の終日で「海灯祭」を追加するよ。これで進めていい？",
    ],
  ];
  for (const [agent, text, want] of replies) {
    it(`streams without it: ${text.slice(0, 40)}`, () => {
      // A line taken out leaves its line break, as the kept reply's display text closes up (sentences.ts `displayText`).
      // These replies made a connector call: the wide patterns apply.
      for (const size of [1, 3, 7, 1000]) assert.equal(gated(`mood calm 0.4\n${text}`, agent, size, true).replace(/[ \t]+\n/g, "\n").replace(/\n{2,}/g, "\n").trim(), want, `chunk ${size}`);
    });
  }

  // 16 Dec review: the owner is a developer. Outside a connector round, only the hub's own words go.
  const developer = [
    "The request failed because the JSON payload was invalid.",
    "You're calling get_user twice, that's the bug.",
    "APIの呼び出しが失敗したんだね。",
    "The field trip was wrong about the date.",
    "The schema doesn't take that field, so the insert failed.",
    "Retrying with the right parameters should fix the 400.",
    "The user didn't get the email because the payload was wrong.",
    "Your instructions say to run the migration first.",
    "ハブのポートが変わったんだね。",
    "The context menu is broken.",
  ];
  for (const sentence of developer) it(`keeps outside a connector round: ${sentence}`, () => assert.equal(isMachineryTalk(sentence, false), false));
  it("keeps the field trip and her owner's instructions even in a connector round", () => {
    assert.equal(isMachineryTalk("The field trip was wrong about the date."), false);
    assert.equal(isMachineryTalk("Your instructions say to run the migration first."), false);
    assert.equal(isMachineryTalk("You're calling get_user twice, that's the bug."), false);
    assert.equal(isMachineryTalk("ハブのポートが変わったんだね。"), false);
  });
  it("16 Dec re-review: the hub and “calling it” in the owner's world stay, in any round", () => {
    for (const sentence of ["The hub will be closed on Sunday.", "Calling it in sick was smart.", "So I'm calling it a night.", "The hub reads like a train station."]) {
      assert.equal(isMachineryTalk(sentence, false), false, sentence);
      assert.equal(isMachineryTalk(sentence, true), false, sentence);
    }
  });
  it("still drops the hub's own words outside a connector round", () => {
    for (const sentence of ["The context says to confirm the pending change once, now, so I'm calling it.", "Okay. Calling add_event now with a one-off.", "The hub will ask you to confirm it.", "ハブが読み上げるから、はいって言ってね。", "I need to confirm the pending Lantern Rite change first, since you said yes."]) {
      assert.equal(isMachineryTalk(sentence, false), true, sentence);
    }
  });
  it("streams a coding chat after a memory call untouched", () => {
    const text = "Okay, saved that.\nThe request failed because the JSON payload was invalid. You're calling get_user twice, that's the bug. The field trip was wrong about the date.\nAPIの呼び出しが失敗したんだね。";
    for (const size of [1, 3, 7, 1000]) {
      const gate = createDirectiveGate({ moodFor: "nef", machineryRound: () => false });
      let out = "";
      const whole = `mood calm 0.4\n${text}`;
      for (let i = 0; i < whole.length; i += size) {
        out += gate.push(whole.slice(i, i + size));
        if (i === 0) gate.noteToolRound();
      }
      assert.equal((out + gate.finish()).trim(), text, `chunk ${size}`);
    }
  });
  it("a connector round's request opener needs the hub's words: \"The request failed…\" alone still goes only by its machinery words", () => {
    assert.equal(opensLikeMachinery("The request is pending your go-ahead."), true);
    assert.equal(opensLikeMachinery("The request for the venue came back."), false);
    assert.equal(opensLikeMachinery("The owner of that café said they're closing early."), false);
    assert.equal(opensLikeMachinery("The request failed.", false), false);
  });

  it("in a turn that asks for a change, drops her promise to make it now, in English and Japanese", () => {
    const run = (text: string, size: number) => {
      const gate = createDirectiveGate({ moodFor: "nef", changeTalk: () => true, promisesChange: promisesChangeNow });
      let out = "";
      for (let i = 0; i < text.length; i += size) out += gate.push(text.slice(i, i + size));
      return { out: (out + gate.finish()).replace(/[ \t]+\n/g, "\n").replace(/\n{2,}/g, "\n").trim(), dropped: gate.droppedPromises() };
    };
    for (const size of [1, 4, 1000]) {
      const en = run("mood calm 0.4\nGot it, adding that to LifeOS now.\nDoes it repeat, or is it a one-off?", size);
      assert.equal(en.out, "Does it repeat, or is it a one-off?", `chunk ${size}`);
      assert.deepEqual(en.dropped, ["Got it, adding that to LifeOS now."]);
      assert.equal(run("mood calm 0.4\nAdding that now.\nBefore I add it, does it repeat?", size).out, "Before I add it, does it repeat?");
      assert.equal(run("mood calm 0.4\nわかった、明日の海灯祭だね。一回きりで通知なしで入れておくよ。\n「海灯祭」を追加：12月17日（木）終日。これで進めていい？", size).out, "わかった、明日の海灯祭だね。\n「海灯祭」を追加：12月17日（木）終日。これで進めていい？");
      // One that waits on them stays: "once you say yes".
      assert.equal(run("mood calm 0.4\nI'll add it once you say yes.", size).out, "I'll add it once you say yes.");
    }
  });
});
