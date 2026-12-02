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
    // A trailing space waits for the next word (an emoji after it would take it away).
    assert.equal(gate.push("Hi there. "), "Hi there.");
    assert.equal(gate.push("Bye."), " Bye.");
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

describe("leaked control tags", () => {
  it("drops a control tag wherever it lands, even split across chunks", () => {
    assert.equal(run(["Fine.<reason", "ing_effort>0</reasoning", "_effort> Which folder?"]).shown, "Fine. Which folder?");
    assert.equal(run(["<thinking>plan the list</thinking>Hmph. Fine."]).shown, "Hmph. Fine.");
    assert.equal(run(["Okay.\n<reasoning_effort>0</reasoning_effort>"]).shown.trim(), "Okay.");
  });

  it("still hides a directive with a control tag after it", () => {
    const { shown, raw } = run(["Got it.\npropose_remember fact The owner has a cat.\n<reasoning_", "effort>0</reasoning_effort>"]);
    assert.equal(shown, "Got it.");
    assert.equal(raw, "Got it.\npropose_remember fact The owner has a cat.\n");
  });

  it("keeps ordinary angle brackets", () => {
    assert.equal(run(["3 < 4 and <b>bold</b>"]).shown, "3 < 4 and <b>bold</b>");
  });
});

describe("lines said to the owner", () => {
  it("shows a closing 'remember to…' instead of hiding it", () => {
    assert.equal(run(["Night.\nRemember to drink water!"]).shown, "Night.\nRemember to drink water!");
    assert.equal(run(["Night.\nremember you've got this"]).shown, "Night.\nremember you've got this");
  });

  it("hides done lines written with a colon or a full stop", () => {
    assert.equal(run(["Finally.\nDone: 12"]).shown, "Finally.");
    assert.equal(run(["Finally.\ndone 12."]).shown, "Finally.");
  });
});

describe("fake tool calls", () => {
  const leak = [
    "Ugh, a bulk rename. Fine, that's my kind of job.",
    "",
    '<invoke name="bash">',
    '<parameter name="command">cd ~/Downloads && ls -la *.pdf</parameter>',
    "</invoke>",
    "error: Tool 'bash' is not available in this environment. You do not have access to any tools.",
  ].join("\n");

  it("drops an invoke block and the error made up after it, even when streamed in pieces", () => {
    assert.equal(run([leak]).shown.trim(), "Ugh, a bulk rename. Fine, that's my kind of job.");
    const pieces = leak.match(/[\s\S]{1,7}/g)!;
    const { shown, raw } = run(pieces);
    assert.equal(shown.trim(), "Ugh, a bulk rename. Fine, that's my kind of job.");
    assert.doesNotMatch(raw, /invoke|error:/);
  });

  it("drops function_calls, tool_use and tool_result blocks and command lines", () => {
    assert.equal(run(["Fine.\n<function_calls><invoke name=\"x\"></invoke></function_calls>\nError: tool x not found\nWhich folder?"]).shown, "Fine.\n\nWhich folder?");
    assert.equal(run(['On it.\n<tool_use>{"name":"bash"}</tool_use>\n<tool_result>ok</tool_result>\nDone.']).shown, "On it.\n\nDone.");
    assert.equal(run(['Checking.\n{"command": "ls ~/Downloads"}\nerror: command not available\nNever mind.']).shown, "Checking.\n\nNever mind.");
  });

  it("drops an unclosed fake call at the end, and keeps a directive before one", () => {
    assert.equal(run(['Fine.\n<invoke name="bash">\n<parameter name="command">ls']).shown.trim(), "Fine.");
    const { shown, raw } = run(['Amy\'s.\nsummon amethyst migration\n<invoke name="bash"></invoke>']);
    assert.equal(shown, "Amy's.");
    assert.match(raw, /summon amethyst migration/);
  });

  it("leaves ordinary braces and errors alone", () => {
    assert.equal(run(['Use {"a": 1} in the config.']).shown, 'Use {"a": 1} in the config.');
    assert.equal(run(["The error: tools aren't the problem, the plan is."]).shown, "The error: tools aren't the problem, the plan is.");
  });
});
