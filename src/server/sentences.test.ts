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
  it("sends the spoken sentences without emotion tags and leaves stored text alone", () => {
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
      "I'll keep this short. The build is ready.",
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

describe("quoted lines and wrapped tags survive the hub's stripping", () => {
  // The path a reply takes in speaker-turn: model stream → directive gate →
  // speech reader (spoken sentences), and raw → parseHandoffDirective →
  // displayText (stored message).
  async function throughHub(raw: string, size: number) {
    const { createDirectiveGate } = await import("./directive-gate.ts");
    const { parseHandoffDirective } = await import("./agents.ts");
    const { createSpeechReader, displayText } = await import("./sentences.ts");
    const gate = createDirectiveGate();
    const reader = createSpeechReader();
    const spoken: string[] = [];
    let shown = "";
    for (let i = 0; i < raw.length; i += size) {
      const out = gate.push(raw.slice(i, i + size));
      if (out) {
        const step = reader.push(out);
        shown += step.displayDelta;
        spoken.push(...step.sentences.map((s) => s.text));
      }
    }
    const rest = gate.finish();
    if (rest) {
      const step = reader.push(rest);
      shown += step.displayDelta;
      spoken.push(...step.sentences.map((s) => s.text));
    }
    const final = reader.finish();
    shown += final.displayDelta;
    spoken.push(...final.sentences.map((s) => s.text));
    const stored = displayText(parseHandoffDirective(gate.raw()).cleanText);
    return { spoken, shown, stored };
  }

  it("keeps an italic draft introduced with a colon (Yuri's missing tweet)", async () => {
    const raw =
      "[emotion:bright] Mm, quick one, then. Something like:\n\n*We're in beta. Come break things with us.*\n\nIf that's too much, cut the last line.";
    for (const size of [1, 3, 7, 500]) {
      const { spoken, stored } = await throughHub(raw, size);
      assert.equal(
        stored,
        "Mm, quick one, then. Something like:\n\nWe're in beta. Come break things with us.\n\nIf that's too much, cut the last line.",
        `chunk size ${size}`,
      );
      assert.ok(spoken.join(" ").includes("We're in beta. Come break things with us."), `spoken, chunk size ${size}: ${JSON.stringify(spoken)}`);
    }
  });

  it("still drops a narrated action on its own line", async () => {
    const { stored } = await throughHub("Here's the plan.\n*Ellie cracks her knuckles.*\nDone.", 500);
    assert.equal(stored, "Here's the plan.\nDone.");
  });

  it("drops backticks or asterisks wrapped around an emotion tag (stray ` ` marks)", async () => {
    const raw =
      "`[emotion:concerned]` 新しいお仕事、迷うわよね。`[emotion:quiet]` まず書き出してみたらどう？\nsummon sonora quick tweet";
    for (const size of [1, 2, 5, 500]) {
      const { spoken, shown, stored } = await throughHub(raw, size);
      assert.equal(stored, "新しいお仕事、迷うわよね。 まず書き出してみたらどう？", `chunk size ${size}`);
      assert.ok(!shown.includes("`"), `display stream, chunk size ${size}: ${JSON.stringify(shown)}`);
      assert.deepEqual(spoken, ["新しいお仕事、迷うわよね。", "まず書き出してみたらどう？"], `chunk size ${size}`);
    }
    const { stored } = await throughHub("*[emotion:bright]* Okay! **[emotion:quiet]** Night.", 500);
    assert.equal(stored, "Okay! Night.");
  });
});

describe("wrapped tags: review fixes", () => {
  it("holds a bold marker that may wrap a tag, while streaming", () => {
    const raw = "Hi there. **[emotion:quiet]** Okay then.";
    for (const size of [1, 2, 3, 500]) {
      const reader = createSpeechReader();
      let shown = "";
      for (let i = 0; i < raw.length; i += size) shown += reader.push(raw.slice(i, i + size)).displayDelta;
      shown += reader.finish().displayDelta;
      assert.ok(!shown.includes("*"), `chunk size ${size}: ${JSON.stringify(shown)}`);
      assert.equal(shown, "Hi there. Okay then.", `chunk size ${size}`);
    }
  });

  it("only unwraps markers that hug the tag and open a span", async () => {
    const { displayText } = await import("./sentences.ts");
    assert.equal(displayText("Run `npm test` [emotion:quiet] `ok` should print."), "Run `npm test` `ok` should print.");
    assert.equal(displayText("Run `npm test`[emotion:quiet]`ok` should print."), "Run `npm test` `ok` should print.");
    const parsed = parseReply("*He nods.* [emotion:quiet] *She looks away.* Okay.");
    assert.equal(parsed.sentences.at(-1)?.emotion, "quiet");
    assert.equal(displayText("`[emotion:quiet]` Fine."), "Fine.");
  });
});
