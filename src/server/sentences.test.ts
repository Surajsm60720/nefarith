import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { createSpeechReader, parseReply, toModelHistory } from "./sentences.ts";

describe("parseReply", () => {
  it("strips a known emotion tag and keeps the words", () => {
    const parsed = parseReply("[emotion:bright] Good morning. Coffee is still hot.");
    assert.equal(parsed.emotion, "bright");
    assert.equal(parsed.text, "Good morning. Coffee is still hot.");
    assert.deepEqual(
      parsed.sentences.map((sentence) => sentence.emotion),
      ["bright", "bright"],
    );
  });

  it("defaults when there is no tag", () => {
    const parsed = parseReply("Plain answer.");
    assert.equal(parsed.emotion, "default");
    assert.equal(parsed.text, "Plain answer.");
  });

  it("drops an unknown tag and falls back to default", () => {
    const parsed = parseReply("[emotion:fear] Not a day-one tag.");
    assert.equal(parsed.emotion, "default");
    assert.equal(parsed.text, "Not a day-one tag.");
  });

  it("keeps a separate emotion on each sentence", () => {
    const parsed = parseReply(
      "[emotion:quiet] I'll keep this short. [emotion:bright] The build is ready.",
    );
    assert.deepEqual(
      parsed.sentences.map((sentence) => [sentence.emotion, sentence.text]),
      [
        ["quiet", "I'll keep this short."],
        ["bright", "The build is ready."],
      ],
    );
    assert.equal(parsed.text, "I'll keep this short. The build is ready.");
    assert.equal(parsed.emotion, "bright");
    assert.equal(parsed.sentences[1]?.charStart, "I'll keep this short.".length + 1);
  });

  it("does not split decimals or courtesy titles", () => {
    assert.equal(parseReply("The value is 3.14 today.").sentences.length, 1);
    assert.equal(parseReply("Ask Mr. Hale about it.").sentences.length, 1);
  });
});

describe("speech reader", () => {
  it("holds a tag split across chunks and still rebuilds the full text", () => {
    const raw = "[emotion:quiet] Hello. [emotion:bright] Done.";
    for (let cut = 0; cut <= raw.length; cut += 1) {
      const reader = createSpeechReader();
      let seen = "";
      seen += reader.push(raw.slice(0, cut)).displayDelta;
      seen += reader.push(raw.slice(cut)).displayDelta;
      const final = reader.finish();
      seen += final.displayDelta;
      assert.equal(seen, final.text);
      assert.equal(final.text, "Hello. Done.");
      assert.equal(final.allSentences.length, 2);
    }
  });

  it("does not show a half-written tag", () => {
    const reader = createSpeechReader();
    const held = reader.push("[emotion:qui");
    assert.equal(held.displayDelta, "");
    assert.equal(held.text, "");
    const rest = reader.push("et] Hello.");
    assert.equal(rest.text.includes("["), false);
    const final = reader.finish();
    assert.equal(final.text, "Hello.");
    assert.equal(final.emotion, "quiet");
  });

  it("finish is safe to call twice", () => {
    const reader = createSpeechReader();
    reader.push("Hello.");
    const first = reader.finish();
    const second = reader.finish();
    assert.equal(second.displayDelta, "");
    assert.equal(second.sentences.length, 0);
    assert.equal(second.text, first.text);
  });
});

describe("toModelHistory", () => {
  it("puts tags back for the model and leaves stored text alone", () => {
    const stored = "I'll keep this short. The build is ready.";
    const history = [
      { role: "user" as const, content: "Status?" },
      {
        role: "assistant" as const,
        content: stored,
        sentences: JSON.stringify([
          { emotion: "quiet", text: "I'll keep this short." },
          { emotion: "default", text: "The build is ready." },
        ]),
      },
    ];
    const model = toModelHistory(history);
    assert.equal(history[1]?.content, stored);
    assert.equal(
      model[1]?.content,
      "[emotion:quiet] I'll keep this short. The build is ready.",
    );
  });
});

describe("japanese sentences", () => {
  it("splits on full-width stops and keeps each sentence's mood", async () => {
    const { parseReply } = await import("./sentences.ts");
    const parsed = parseReply("[emotion:quiet] 焦らなくていいのよ。[emotion:bright] まず確認しましょう！「はい。」と言って。");
    assert.deepEqual(
      parsed.sentences.map((s) => [s.emotion, s.text]),
      [
        ["quiet", "焦らなくていいのよ。"],
        ["bright", "まず確認しましょう！"],
        ["bright", "「はい。」と言って。"],
      ],
    );
  });
});

describe("glued sentences", () => {
  it("splits a stop glued to the next capitalised word, but not acronyms", async () => {
    const { parseReply } = await import("./sentences.ts");
    assert.equal(parseReply("That's three steps, not one.Still need two answers.").sentences.length, 2);
    assert.equal(parseReply("Taken date?I'd lean that way.").text, "Taken date? I'd lean that way.");
    assert.equal(parseReply("It ships to the U.S.A today.").sentences.length, 1);
    assert.equal(parseReply("Open file.TXT now.").sentences.length, 1);
  });
});

describe("stage directions", () => {
  it("drops narrated actions but keeps bold", async () => {
    const { parseReply } = await import("./sentences.ts");
    assert.equal(parseReply("*Yuri turns, a little surprised.* Oh, you called me, love.").text, "Oh, you called me, love.");
    assert.equal(parseReply("Step one is **back up first**. Then go.").text, "Step one is **back up first**. Then go.");
  });
});

describe("display text", () => {
  it("keeps list lines and paragraphs, drops tags and narration", async () => {
    const { displayText } = await import("./sentences.ts");
    assert.equal(
      displayText("[emotion:default] Here's the plan:\n\n1. Find them.\n2. [emotion:concerned] Rename them.\n*Ellie cracks her knuckles.*\nDone."),
      "Here's the plan:\n\n1. Find them.\n2. Rename them.\nDone.",
    );
    assert.equal(displayText("Fine.[emotion:quiet]Thanks."), "Fine. Thanks.");
  });
});

describe("streaming never repeats a spoken sentence", () => {
  it("holds a narrated action that arrives in pieces", async () => {
    const { createSpeechReader } = await import("./sentences.ts");
    const raw = "Oh, love. *She smiles softly* That's sweet. [emotion:quiet] Get some rest.";
    for (let size = 1; size <= 8; size += 1) {
      const reader = createSpeechReader();
      const spoken: string[] = [];
      for (let i = 0; i < raw.length; i += size) spoken.push(...reader.push(raw.slice(i, i + size)).sentences.map((s) => s.text));
      spoken.push(...reader.finish().sentences.map((s) => s.text));
      assert.deepEqual(spoken, ["Oh, love.", "That's sweet.", "Get some rest."], `chunk size ${size}`);
    }
  });
});

describe("emphasis inside a sentence", () => {
  it("keeps emphasised words and drops only narration", async () => {
    const { parseReply, displayText } = await import("./sentences.ts");
    assert.equal(parseReply("Start the timer when you *stop speaking*, not when the code notices.").text, "Start the timer when you stop speaking, not when the code notices.");
    assert.equal(displayText("*Sunny bounces.* Okay! It's *really* fast."), "Okay! It's really fast.");
  });
});
