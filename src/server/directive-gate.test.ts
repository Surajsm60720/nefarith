import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { createDirectiveGate } from "./directive-gate.ts";

function run(chunks: string[]) {
  const gate = createDirectiveGate();
  let shown = "";
  for (const chunk of chunks) shown += gate.push(chunk);
  shown += gate.finish();
  return { shown, raw: gate.raw() };
}

describe("directive gate", () => {
  it("never shows a trailing summon line, even split across chunks", () => {
    const { shown, raw } = run(["That's a real job.", " Ellie, yours.\nsum", "mon capella", " renaming files"]);
    assert.equal(shown, "That's a real job. Ellie, yours.");
    assert.match(raw, /\nsummon capella renaming files$/);
  });

  it("drops hand_back lines", () => {
    assert.equal(run(["Done.\nhand_back back to chat"]).shown, "Done.");
  });

  it("releases a line that only looked like a directive", () => {
    assert.equal(run(["Okay.\nsum", "mer is nice."]).shown, "Okay.\nsummer is nice.");
    assert.equal(run(["Okay.\nsummon"]).shown, "Okay.\nsummon");
  });

  it("hides a reply that is only a directive", () => {
    assert.equal(run(["summon yuri needs a second look"]).shown, "");
  });

  it("passes ordinary text straight through", () => {
    const gate = createDirectiveGate();
    assert.equal(gate.push("Hi there. "), "Hi there. ");
    assert.equal(gate.push("Bye."), "Bye.");
  });
});

describe("directive gate with several directives", () => {
  it("hides remember and summon lines together", () => {
    const { shown } = run(["Got it, oat milk.\nremem", "ber The owner takes oat milk\nsummon capella grocery list"]);
    assert.equal(shown, "Got it, oat milk.");
  });

  it("releases text that follows a directive-looking line", () => {
    assert.equal(run(["Okay.\nremember this\nNo wait."]).shown, "Okay.\nremember this\nNo wait.");
  });
});

describe("lead name tags", () => {
  it("drops a cast name tag at the start, even when split", () => {
    assert.equal(run(["[El", "lie] Summoned, huh."]).shown, "Summoned, huh.");
    assert.equal(run(["[Nef said] Mm."]).shown, "Mm.");
  });
  it("keeps emotion tags and other brackets", () => {
    assert.equal(run(["[emotion:bright] Hi."]).shown, "[emotion:bright] Hi.");
    assert.equal(run(["[1] first"]).shown, "[1] first");
  });
});

describe("name labels at the start", () => {
  it("drops headings and Name: prefixes but keeps a real first word", () => {
    assert.equal(run(["# Capella\nHmph. Fine."]).shown, "Hmph. Fine.");
    assert.equal(run(["# Su", "nny\nOoh, okay!"]).shown, "Ooh, okay!");
    assert.equal(run(["**Amy:** Um, okay."]).shown, "Um, okay.");
    assert.equal(run(["Sunny: Ooh!"]).shown, "Ooh!");
    assert.equal(run(["Sure, love."]).shown, "Sure, love.");
    assert.equal(run(["Amy's right."]).shown, "Amy's right.");
  });

  it("drops a bare name alone on the first line", async () => {
    assert.equal(run(["Ne", "f\n\nLate again, huh?"]).shown, "Late again, huh?");
    assert.equal(run(["Mm\nYeah."]).shown, "Mm\nYeah.");
    const { LEAD_NAME_TAG } = await import("./speaker-turn.ts");
    assert.equal("Nef\n\nLate again, huh?".replace(LEAD_NAME_TAG, ""), "Late again, huh?");
  });
});

describe("a copied fenced example", () => {
  it("hides a summon line followed by a closing fence or blank lines, even split", () => {
    const raw = "```\nHmph. That's Sunny's.\nsummon sonora quick tweet\n```";
    for (const size of [1, 2, 4, 500]) {
      const chunks: string[] = [];
      for (let i = 0; i < raw.length; i += size) chunks.push(raw.slice(i, i + size));
      const { shown } = run(chunks);
      assert.ok(!shown.includes("summon"), `chunk size ${size}: ${JSON.stringify(shown)}`);
      assert.ok(shown.includes("Hmph. That's Sunny's."));
    }
    assert.equal(run(["Over to Amy.\nsummon amethyst plan it\n\n"]).shown, "Over to Amy.");
  });

  it("still shows a real code block at the end", () => {
    assert.equal(run(["Run:\n```\nls\n```"]).shown, "Run:\n```\nls\n```");
  });
});

describe("memory directives", () => {
  it("hides propose_remember, typed remember and done lines", () => {
    assert.equal(
      run(["Jazz, huh. Want me to remember that?\npropose_", "remember preference key=music.likes The owner likes jazz."]).shown,
      "Jazz, huh. Want me to remember that?",
    );
    assert.equal(run(["Finally. Crossed off.\ndo", "ne #", "12"]).shown, "Finally. Crossed off.");
    assert.equal(run(["Noted.\nremember task Rename the screenshots.\ndone 4"]).shown, "Noted.");
  });

  it("releases lines that only look like done", () => {
    assert.equal(run(["All set.\nDone."]).shown, "All set.\nDone.");
    assert.equal(run(["All set.\nDone 12 of them."]).shown, "All set.\nDone 12 of them.");
    assert.equal(run(["Okay.\nDo you want more?"]).shown, "Okay.\nDo you want more?");
  });
});
