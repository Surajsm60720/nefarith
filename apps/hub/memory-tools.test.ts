import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, it } from "vitest";
import { laneReminder, loadAgents, systemPromptFor } from "./agents.ts";
import { createAnthropic, MAX_TOOL_ROUNDS, type ReplyClient } from "./anthropic.ts";
import { loadConfig } from "./config.ts";
import { openDb, type Db } from "./db.ts";
import { createLiveSpeech } from "./live-speech.ts";
import { correctiveNote, createMemoryToolbox, MEMORY_TOOLS, memoryClaim } from "./memory-tools.ts";
import { createTurnRunner } from "./run-turn.ts";
import { createSpeechCache } from "./speech-cache.ts";
import { createSpeechJobs } from "./speech-job.ts";
import { createUsageLog } from "./usage.ts";
import { createVoice } from "./voice.ts";

const baseCfg = loadConfig();

describe("memory tool definitions", () => {
  it("are closed, small, and in a fixed order", () => {
    assert.deepEqual(
      MEMORY_TOOLS.map((tool) => tool.name),
      ["save_memory", "propose_memory", "complete_task", "correct_memory"],
    );
    for (const tool of MEMORY_TOOLS) {
      assert.equal("strict" in tool, false, "strict tools cost ~0.7 s to first words");
      assert.equal(tool.input_schema.additionalProperties, false);
      for (const name of tool.input_schema.required) assert.ok(name in tool.input_schema.properties, `${tool.name}.${name}`);
    }
    assert.ok(Object.isFrozen(MEMORY_TOOLS));
    // Byte-stable between calls: the prompt cache keys on it.
    assert.equal(JSON.stringify(MEMORY_TOOLS), JSON.stringify(MEMORY_TOOLS));
  });
});

describe("memory tools through the consent gates", () => {
  const dir = mkdtempSync(join(tmpdir(), "nef-memory-tools-"));
  let db: Db;
  beforeAll(() => {
    db = openDb({ ...baseCfg, dataDir: dir, dbPath: join(dir, "test.sqlite") });
  });
  afterAll(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const box = (ownerText: string, extra: Partial<Parameters<typeof createMemoryToolbox>[0]> = {}) =>
    createMemoryToolbox({
      db,
      ownerText,
      agentId: "nef",
      threadId: "t1",
      messageId: `m-${Math.random()}`,
      recalledIds: new Set(),
      recallText: ownerText,
      ...extra,
    });
  const call = (name: string, input: unknown) => ({ id: `toolu_${Math.random()}`, name, input });

  it("saves now when the owner asked", () => {
    const tools = box("remember I'm allergic to peanuts");
    const out = tools.apply(call("save_memory", { kind: "fact", content: "The owner is allergic to peanuts." }));
    assert.equal(out.content, "Saved.");
    assert.doesNotMatch(out.content, /#\d/, "no ids for the model to read out");
    assert.equal(tools.effects.remembered[0]?.status, "active");
    assert.equal(tools.saveAttempts(), 1);
  });

  it("keeps it as a suggestion when they didn't ask, and tells the model to ask", () => {
    const tools = box("I listen to a lot of jazz these days");
    const out = tools.apply(call("save_memory", { kind: "preference", key: "music.likes", content: "The owner loves jazz." }));
    assert.match(out.content, /only as a suggestion/);
    assert.equal(tools.effects.remembered[0]?.status, "proposed");
    assert.equal(tools.effects.remembered[0]?.key, "music.likes");
  });

  it("saves a preference the owner stated in their own words, even when she proposes it", () => {
    const fish = box("I do not like fish food");
    assert.equal(fish.apply(call("save_memory", { kind: "preference", key: "food.avoid", content: "The owner doesn't like fish." })).content, "Saved.");
    assert.equal(fish.effects.remembered[0]?.status, "active");
    assert.equal(fish.effects.remembered[0]?.key, "food.avoid");
    const peanuts = box("I'm allergic to peanuts");
    peanuts.apply(call("propose_memory", { kind: "fact", content: "The owner is allergic to peanuts." }));
    assert.equal(peanuts.effects.remembered[0]?.status, "active");
    const jp = box("魚が苦手");
    jp.apply(call("save_memory", { kind: "preference", key: "food.avoid", content: "The owner doesn't like fish (魚)." }));
    assert.equal(jp.effects.remembered[0]?.status, "active");
    // Japanese doesn't skip the check: an English line without their word waits for a yes.
    const jpEnglish = box("魚が苦手");
    jpEnglish.apply(call("save_memory", { kind: "preference", key: "food.avoid", content: "The owner dislikes seafood dishes." }));
    assert.equal(jpEnglish.effects.remembered[0]?.status, "proposed");
  });

  it("no auto-save during a hard conversation, people, sarcasm or distress", () => {
    const hard = box("I don't like fish", { hardTime: true });
    // Avoids add up, so this is a new line, not the one saved above.
    hard.apply(call("save_memory", { kind: "preference", key: "food.avoid", content: "The owner doesn't like fish at all." }));
    assert.equal(hard.effects.remembered[0]?.status, "proposed");
    for (const [text, content] of [
      ["I like Sarah", "The owner likes Sarah."],
      ["I love my girlfriend", "The owner loves their girlfriend."],
      ["I can't stand my boss", "The owner can't stand their boss."],
      ["I love getting stuck in traffic", "The owner loves getting stuck in traffic."],
      ["I hate my body", "The owner hates their body."],
      ["I hate taking my meds", "The owner hates taking their meds."],
    ]) {
      const tools = box(text!);
      tools.apply(call("save_memory", { kind: "preference", content: content! }));
      assert.notEqual(tools.effects.remembered[0]?.status, "active", text);
    }
  });

  it("a stated preference doesn't make an unrelated line or a hard moment a save", () => {
    const other = box("I love jazz");
    other.apply(call("save_memory", { kind: "fact", content: "The owner's sister lives in Berlin." }));
    assert.equal(other.effects.remembered[0]?.status, "proposed");
    const today = box("I don't like this weather today");
    today.apply(call("save_memory", { kind: "preference", key: "weather", content: "The owner dislikes this weather." }));
    assert.equal(today.effects.remembered[0]?.status, "proposed");
  });

  it("a yes is never an ask, and propose_memory always waits", () => {
    const yes = box("sure");
    yes.apply(call("save_memory", { kind: "fact", content: "The owner has a cat called Miso." }));
    assert.equal(yes.effects.remembered[0]?.status, "proposed");
    const asked = box("remember my sister is Meera");
    asked.apply(call("propose_memory", { kind: "fact", content: "The owner's sister is Meera." }));
    assert.equal(asked.effects.remembered[0]?.status, "proposed");
    const bad = box("hi").apply(call("propose_memory", { kind: "task", content: "Rename screenshots." }));
    assert.equal(bad.is_error, true);
  });

  it("saves house work now, at most two a reply, and owner facts at most three", () => {
    const tools = box("ok");
    const outs = ["a", "b", "c"].map((x) => tools.apply(call("save_memory", { kind: "task", content: `Rename screenshots ${x}.` })));
    assert.deepEqual(outs.map((o) => Boolean(o.is_error)), [false, false, true]);
    assert.equal(tools.effects.remembered.filter((m) => m.status === "active").length, 2);
    const owner = box("remember all of this");
    const facts = ["one", "two", "three", "four"].map((x) => owner.apply(call("save_memory", { kind: "fact", content: `The owner likes number ${x}.` })));
    assert.deepEqual(facts.map((o) => Boolean(o.is_error)), [false, false, false, true]);
  });

  it("two speakers saving the same line keep it once", () => {
    const shared = new Set<string>();
    box("remember I take oat milk", { savedThisTurn: shared }).apply(call("save_memory", { kind: "fact", content: "The owner takes oat milk." }));
    const second = box("remember I take oat milk", { savedThisTurn: shared }).apply(call("save_memory", { kind: "fact", content: "The owner takes oat milk" }));
    assert.match(second.content, /Already saved/);
  });

  it("a save already made by a companion asked alongside her counts as landed", () => {
    const shared = new Set<string>();
    box("remember I take oat milk", { savedThisTurn: shared }).apply(call("save_memory", { kind: "fact", content: "The owner takes oat milk." }));
    const second = box("remember I take oat milk", { savedThisTurn: shared });
    second.apply(call("save_memory", { kind: "fact", content: "The owner takes oat milk." }));
    assert.equal(second.landed(), 1);
  });

  it("won't revive something the owner turned down", () => {
    const first = box("tea is the worst");
    first.apply(call("save_memory", { kind: "fact", content: "The owner hates tea." }));
    db.memory.reject(first.effects.remembered[0]!.id, new Date().toISOString());
    const again = box("tea is the worst, honestly").apply(call("save_memory", { kind: "fact", content: "The owner hates tea." }));
    assert.equal(again.is_error, true);
    assert.match(again.content, /turned this down/);
    // Not even when they state it in their own words later.
    const stated = box("I hate tea").apply(call("save_memory", { kind: "fact", content: "The owner hates tea." }));
    assert.equal(stated.is_error, true);
  });

  it("rejects bad input instead of throwing", () => {
    const tools = box("remember this");
    assert.equal(tools.apply(call("save_memory", { kind: "mood", content: "x" })).is_error, true);
    assert.equal(tools.apply(call("save_memory", null)).is_error, true);
    assert.equal(tools.apply(call("delete_everything", {})).is_error, true);
    assert.equal(tools.effects.remembered.length, 0);
  });

  it("closes a task only when the owner says it's finished", () => {
    const task = db.memory.add({ content: "Rename the desktop screenshots.", kind: "task", status: "active", now: new Date().toISOString() });
    const early = box("how's the screenshot thing going").apply(call("complete_task", { id: task.id }));
    assert.match(early.content, /haven't said it's finished/);
    assert.equal(db.memory.get(task.id)?.status, "active");
    const tools = box("done with the screenshots!");
    assert.match(tools.apply(call("complete_task", { id: task.id })).content, /Task closed/);
    assert.equal(db.memory.get(task.id)?.status, "completed");
    assert.match(box("finished").apply(call("complete_task", { id: 99999 })).content, /isn't an open task/);
  });

  it("the owner's real asks of 3 Dec land: their words name the memory and the new detail", () => {
    const now = new Date().toISOString();
    const chicken = db.memory.add({ content: "The owner really loves chicken.", kind: "preference", key: "food.likes", status: "active", now });
    const peanuts = db.memory.add({ content: "The owner is allergic to peanuts.", kind: "fact", status: "active", now });
    const beef = { id: chicken.id, content: "The owner really loves beef." };
    const shellfish = { id: peanuts.id, content: "The owner is allergic to shellfish." };
    const recalled = { recalledIds: new Set([chicken.id, peanuts.id]) };
    assert.equal(box("hey nef, can you update the memory of me loving chicken to me loving beef instead??", recalled).apply(call("correct_memory", beef)).status, "corrected");
    db.memory.correct(chicken.id, "The owner really loves chicken.", now);
    const ask = "Ha, yes, that's the one. Do you want it to say you really love beef instead of chicken, word for word?";
    assert.equal(box("yes", { ...recalled, prior: { lastReply: ask, previousOwner: "hey nef, can you update the memory of me loving chicken to me loving beef instead??" } }).apply(call("correct_memory", beef)).status, "corrected");
    assert.equal(box("Ah, sorry, not peanuts. I meant shell, shellfish.", recalled).apply(call("correct_memory", shellfish)).status, "corrected");
    // A passing mention supplies nothing new: no rewrite.
    db.memory.correct(chicken.id, "The owner really loves chicken.", now);
    assert.equal(box("I had chicken for lunch today.", recalled).apply(call("correct_memory", beef)).status, "refused");
  });

  it("corrects only after a correction, only a recalled memory, only when it fits", () => {
    const sister = db.memory.add({ content: "The owner's sister's birthday is 14 March.", kind: "fact", status: "active", now: new Date().toISOString() });
    const fix = { id: sister.id, content: "The owner's sister's birthday is 14 April." };
    assert.match(box("my sister's birthday is coming up", { recalledIds: new Set([sister.id]) }).apply(call("correct_memory", fix)).content, /didn't ask for that change/);
    assert.match(box("No, it's April, not March.").apply(call("correct_memory", fix)).content, /isn't one of the memories/);
    const unrelated = box("No, it's April, not March.", { recalledIds: new Set([sister.id]) }).apply(
      call("correct_memory", { id: sister.id, content: "The owner drives a blue car." }),
    );
    assert.match(unrelated.content, /doesn't fit/);
    const ok = box("That's wrong, my sister's birthday is in April.", { recalledIds: new Set([sister.id]) });
    assert.match(ok.apply(call("correct_memory", fix)).content, /^Corrected/);
    assert.equal(db.memory.get(sister.id)?.content, fix.content);
    // One correction per thing they said was wrong.
    assert.match(ok.apply(call("correct_memory", { ...fix, content: "The owner's sister's birthday is 15 April." })).content, /one correction/);
  });

  it("applies directive lines written as text through the same gates and caps", () => {
    const tools = box("remember I'm vegetarian");
    tools.apply(call("save_memory", { kind: "fact", content: "The owner is vegetarian." }));
    tools.applyLines({ memories: [{ content: "The owner is vegetarian.", kind: null, key: null, propose: false }], done: [], fixes: [] });
    assert.equal(tools.effects.remembered.length, 1);
  });

  it("replays 3 Dec 13:46: a chiming-in companion's near-duplicate lands on the first line, and lines are clean sentences", () => {
    const savedThisTurn = new Set<string>();
    const owner = "So, if you guys don't know, I do not like fish much, but I really, really, really love chicken, mutton, beef, and pork.";
    const nef = box(owner, { savedThisTurn });
    assert.equal(nef.apply(call("save_memory", { kind: "preference", key: "food.avoid", content: "The owner does not like fish much." })).status, "saved");
    const yuri = box(owner, { agentId: "yuri", savedThisTurn });
    const again = yuri.apply(call("save_memory", { kind: "preference", key: "food.avoid", content: "The owner does not like fish much (I do not like fish much)." }));
    assert.equal(again.status, "duplicate");
    assert.equal(yuri.landed(), 1, "already saved still counts as landed");
    // One row says it, whichever line came first (an earlier test may have kept "doesn't like fish").
    const fish = db.memory.list({ status: "active" }).filter((m) => m.key === "food.avoid" && /\bfish\b/.test(m.content) && !/\(/.test(m.content));
    assert.equal(fish.filter((m) => /not like fish much|doesn't like fish\.?$/.test(m.content)).length, 1);
    assert.equal(db.memory.list({}).filter((m) => m.content.includes("(I do not like fish much)")).length, 0);
    // On its own, the owner's words glued on in brackets are taken off.
    const glued = box("I hate olives so much");
    glued.apply(call("save_memory", { kind: "preference", key: "food.avoid", content: "The owner hates olives (I hate olives so much)." }));
    assert.equal(glued.effects.remembered[0]?.content, "The owner hates olives.");
  });
});

describe("memoryClaim", () => {
  const claims = [
    "Noted.",
    "Peanuts. Noted, I'll keep you safe.",
    "I'll remember that.",
    "Got it, I'll remember.",
    "I will definitely remember your sister's name.",
    "Okay, I've saved that.",
    "Saved!",
    "I won't forget.",
    "Consider it noted.",
    "That's noted.",
    "I'll keep that in mind.",
    "I'll make a note of it.",
    "I've noted your allergy.",
    "Got it, I'll remember you're allergic to peanuts.",
    "I'll remember that you're allergic to peanuts.",
    "I'll remember your birthday is March 3.",
    "I'll remember you hate cilantro.",
    "I won't forget your birthday.",
    "I've saved that you're vegan.",
    "Noted: oat milk.",
    "Saved it.",
    "I'll remember that for next time.",
    "Okay! I'll remember the peanut thing.",
    "覚えたよ！",
    "うん、覚えておくね。",
    "覚えとく。",
    "覚えておきます。",
    "メモしたよ。",
    "忘れないよ。",
  ];
  const asks = ["Oh, nice. Want me to remember that?", "Should I keep that?", "Six, huh. Want me to keep that in mind?", "覚えておこうか？", "メモしとく？", "Want me to remember your wake-up time?", "Want me to keep that in mind for next time?"];
  const neither = [
    "I remember when you burned the toast.",
    "Do you remember Kyoto?",
    "Remember to drink water.",
    "I don't remember that.",
    "Did I save it?",
    "That's a noteworthy pun.",
    "Ha! Okay.",
    "You noted that yourself.",
    "覚えてる？",
    "覚えてない。",
    "覚えた！",
    "覚えました。",
    "Yay! I saved you a seat.",
    "I noted the time on the oven.",
    "Should I add milk to the list?",
    "Can I keep you company?",
    "I'd never forget a face like yours? No.",
  ];
  for (const text of claims) it(`hears a claim: ${text}`, () => assert.equal(memoryClaim(text), "claim"));
  for (const text of asks) it(`hears an offer: ${text}`, () => assert.equal(memoryClaim(text), "ask"));
  for (const text of neither) it(`ignores: ${text}`, () => assert.equal(memoryClaim(text), null));
  it("words the corrective note for each case", () => {
    assert.match(correctiveNote("claim"), /save_memory/);
    assert.match(correctiveNote("ask"), /propose_memory/);
  });
});

/**
 * One scripted model request: text pieces, then maybe tool calls. `thinkingAfterText` adds an empty
 * thinking block after the text (Sonnet 5.5's progress update); `fail` throws after the text.
 */
type Step = { text?: string[]; tools?: { name: string; input: unknown }[]; stop?: string; thinkingAfterText?: boolean; fail?: string; failStatus?: number };

/** A stand-in for the SDK client: records every request and plays the steps in order. */
function fakeClient(steps: Step[]) {
  const requests: Record<string, unknown>[] = [];
  const client = {
    models: { list: async () => ({}) },
    messages: {
      stream(params: Record<string, unknown>) {
        requests.push(structuredClone(params));
        const step = steps[Math.min(requests.length - 1, steps.length - 1)]!;
        const listeners: ((delta: string) => void)[] = [];
        return {
          on(event: string, cb: (delta: string) => void) {
            if (event === "text") listeners.push(cb);
            return this;
          },
          async finalMessage() {
            for (const piece of step.text ?? []) {
              await Promise.resolve();
              for (const cb of listeners) cb(piece);
            }
            if (step.fail) throw Object.assign(new Error(step.fail), step.failStatus ? { status: step.failStatus } : {});
            const content: unknown[] = [];
            if (step.text?.length) content.push({ type: "text", text: step.text.join(""), citations: null });
            if (step.thinkingAfterText) content.push({ type: "thinking", thinking: "", signature: "sig" });
            for (const [i, tool] of (step.tools ?? []).entries()) {
              content.push({ type: "tool_use", id: `toolu_${requests.length}_${i}`, name: tool.name, input: tool.input });
            }
            return {
              content,
              stop_reason: step.stop ?? (step.tools?.length ? "tool_use" : "end_turn"),
              usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 8, cache_creation_input_tokens: 0 },
            };
          },
        };
      },
    },
  };
  return { client: client as unknown as ReplyClient, requests };
}

const history = [{ id: "u1", thread_id: "t", role: "user" as const, content: "remember I'm allergic to peanuts", emotion: null, model: null, sentences: null, agent_id: null, created_at: new Date().toISOString() }];

function handlers() {
  const seen = { text: "", done: null as null | Record<string, unknown>, error: null as Error | null };
  return {
    seen,
    handlers: {
      onText: (delta: string) => {
        seen.text += delta;
      },
      onDone: (result: Record<string, unknown>) => {
        seen.done = result;
      },
      onError: (error: Error) => {
        seen.error = error;
      },
    },
  };
}

describe("streamReply with tools", () => {
  const direct = { ...baseCfg, anthropicApiKey: "test", anthropicBaseUrl: "https://api.anthropic.com" };
  const gateway = { ...baseCfg, anthropicApiKey: "test", anthropicBaseUrl: "http://gateway.example:18317" };

  it("streams words before and after a tool call, answers it, and passes the turn back whole", async () => {
    const { client, requests } = fakeClient([
      { text: ["mood happy 0.5\n", "No peanuts."], tools: [{ name: "save_memory", input: { kind: "fact", content: "The owner is allergic to peanuts." } }] },
      { text: ["Got it."] },
    ]);
    const { seen, handlers: h } = handlers();
    const calls: string[] = [];
    await createAnthropic(gateway, client).streamReply({
      system: "sys",
      history,
      tools: MEMORY_TOOLS,
      onToolCalls: (list) => ({ results: list.map((c) => (calls.push(c.name), { content: "Saved.", status: "saved" as const })) }),
      handlers: h,
    });
    assert.equal(seen.error, null);
    assert.deepEqual(calls, ["save_memory"]);
    // A later round starts on its own line, so a second mood line is still caught as one.
    assert.equal(seen.text, "mood happy 0.5\nNo peanuts.\nGot it.");
    assert.equal(requests.length, 2);
    const second = requests[1]!.messages as { role: string; content: unknown }[];
    assert.equal(second.at(-2)?.role, "assistant");
    assert.ok((second.at(-2)?.content as { type: string }[]).some((b) => b.type === "tool_use"));
    assert.deepEqual(second.at(-1), { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1_0", content: "Saved." }] });
    assert.equal(seen.done?.rounds, 2);
    assert.equal(seen.done?.toolCalls, 1);
    // Usage adds up over both requests.
    assert.equal(seen.done?.inputTokens, 20);
  });

  it("asks once more at 4096 when a small cap cuts a tool call, without saying her words twice", async () => {
    const draft = { name: "save_memory", input: { kind: "fact", content: "A long draft." } };
    const { client, requests } = fakeClient([
      { text: ["mood happy 0.5\n", "Sure, saving it."], tools: [{ name: "save_memory", input: { kind: "fact" } }], stop: "max_tokens" },
      { text: ["mood happy 0.5\n", "Sure, saving it.", " Here goes."], tools: [draft] },
      { text: ["Done."] },
    ]);
    const { seen, handlers: h } = handlers();
    const inputs: unknown[] = [];
    await createAnthropic(gateway, client).streamReply({
      system: "sys",
      history,
      tools: MEMORY_TOOLS,
      maxTokens: 1024,
      onToolCalls: (list) => ({ results: list.map((c) => (inputs.push(c.input), { content: "Saved.", status: "saved" as const })) }),
      handlers: h,
    });
    assert.equal(seen.error, null);
    assert.deepEqual(requests.map((r) => r.max_tokens), [1024, 4096, 4096]);
    // The cut call never ran; the retry's whole call did.
    assert.deepEqual(inputs, [draft.input]);
    assert.equal(seen.text, "mood happy 0.5\nSure, saving it. Here goes.\nDone.");
  });

  it("puts a newline after a mood line the model broke off at to call a tool", async () => {
    const { client } = fakeClient([{ text: ["mood happy 0.5"], tools: [{ name: "save_memory", input: {} }] }, { text: ["Okay."] }]);
    const { seen, handlers: h } = handlers();
    await createAnthropic(gateway, client).streamReply({ system: "s", history, tools: MEMORY_TOOLS, onToolCalls: (l) => ({ results: l.map(() => ({ content: "ok", status: "saved" as const })) }), handlers: h });
    assert.equal(seen.text, "mood happy 0.5\nOkay.");
  });

  it("ends the reply after the calls when the round says it's settled", async () => {
    const { client, requests } = fakeClient([{ text: ["No peanuts."], tools: [{ name: "save_memory", input: {} }] }, { text: ["Saved!"] }]);
    const { seen, handlers: h } = handlers();
    let applied = 0;
    await createAnthropic(gateway, client).streamReply({
      system: "s",
      history,
      tools: MEMORY_TOOLS,
      onToolCalls: (l) => ((applied += l.length), { results: l.map(() => ({ content: "Saved.", status: "saved" as const })), next: "stop" as const }),
      handlers: h,
    });
    assert.equal(applied, 1);
    assert.equal(requests.length, 1);
    assert.equal(seen.text, "No peanuts.\n");
    assert.equal(seen.done?.toolCalls, 1);
  });

  it("never runs a call from a cut-off turn, and stops answering after the round limit", async () => {
    const cut = fakeClient([{ text: ["Hm."], tools: [{ name: "save_memory", input: {} }], stop: "max_tokens" }]);
    let ran = 0;
    await createAnthropic(gateway, cut.client).streamReply({ system: "s", history, tools: MEMORY_TOOLS, onToolCalls: (l) => (ran += l.length, { results: l.map(() => ({ content: "ok", status: "saved" as const })) }), handlers: handlers().handlers });
    assert.equal(ran, 0);
    assert.equal(cut.requests.length, 1);

    const loop = fakeClient([{ tools: [{ name: "save_memory", input: {} }] }]);
    await createAnthropic(gateway, loop.client).streamReply({ system: "s", history, tools: MEMORY_TOOLS, onToolCalls: (l) => ({ results: l.map(() => ({ content: "ok", status: "saved" as const })) }), handlers: handlers().handlers });
    assert.equal(loop.requests.length, MAX_TOOL_ROUNDS + 1);
  });

  it("a quiet round's words go to onQuietText, never to the owner", async () => {
    const { client, requests } = fakeClient([{ text: ["No peanuts."], tools: [{ name: "save_memory", input: {} }] }, { text: ["Saved!\nsummon capella grocery list"] }]);
    const { seen, handlers: h } = handlers();
    const quiet: string[] = [];
    await createAnthropic(gateway, client).streamReply({
      system: "s",
      history,
      tools: MEMORY_TOOLS,
      onToolCalls: (l) => ({ results: l.map(() => ({ content: "Saved.", status: "saved" as const })), next: "quiet" as const }),
      onQuietText: (text) => quiet.push(text),
      handlers: h,
    });
    assert.equal(requests.length, 2);
    assert.equal(seen.text, "No peanuts.\n");
    assert.deepEqual(quiet, ["Saved!\nsummon capella grocery list"]);
  });

  it("closes her last line before the tool round, so the last sentence isn't held", async () => {
    const { client } = fakeClient([{ text: ["No peanuts."], tools: [{ name: "save_memory", input: {} }] }, { text: ["Okay."] }]);
    let textAtCall = "";
    const { seen, handlers: h } = handlers();
    await createAnthropic(gateway, client).streamReply({
      system: "s",
      history,
      tools: MEMORY_TOOLS,
      onToolCalls: (l) => ((textAtCall = seen.text), { results: l.map(() => ({ content: "ok", status: "saved" as const })) }),
      handlers: h,
    });
    assert.equal(textAtCall, "No peanuts.\n");
  });

  it("flags words hidden in a thinking block before a tool call (Sonnet 5.5 progress update)", async () => {
    const { client } = fakeClient([{ text: ["Um."], thinkingAfterText: true, tools: [{ name: "save_memory", input: {} }] }, { text: ["Okay."] }]);
    let hidden: boolean | null = null;
    await createAnthropic({ ...gateway, modelFast: "claude-sonnet-5-5" }, client).streamReply({
      system: "s",
      history,
      tools: MEMORY_TOOLS,
      onToolCalls: (l, info) => ((hidden = info.hiddenWords), { results: l.map(() => ({ content: "ok", status: "saved" as const })) }),
      handlers: handlers().handlers,
    });
    assert.equal(hidden, true);
  });

  it("never flags hidden words on a model that doesn't hide them (Haiku)", async () => {
    const { client } = fakeClient([{ text: ["Um."], thinkingAfterText: true, tools: [{ name: "save_memory", input: {} }] }, { text: ["Okay."] }]);
    let hidden: boolean | null = null;
    await createAnthropic(gateway, client).streamReply({
      system: "s",
      history,
      tools: MEMORY_TOOLS,
      onToolCalls: (l, info) => ((hidden = info.hiddenWords), { results: l.map(() => ({ content: "ok", status: "saved" as const })) }),
      handlers: handlers().handlers,
    });
    assert.equal(hidden, false);
  });

  /** Every tool_use in a request is answered by a tool_result in the very next message (the API's rule). */
  function answeredEverywhere(requests: Record<string, unknown>[]) {
    for (const request of requests) {
      const msgs = request.messages as { role: string; content: unknown }[];
      msgs.forEach((message, index) => {
        const blocks = Array.isArray(message.content) ? (message.content as { type: string; id?: string; tool_use_id?: string }[]) : [];
        const ids = blocks.filter((block) => block.type === "tool_use").map((block) => block.id);
        if (!ids.length) return;
        const after = msgs[index + 1];
        const results = Array.isArray(after?.content) ? (after.content as { type: string; tool_use_id?: string }[]) : [];
        assert.equal(after?.role, "user");
        assert.deepEqual(results.filter((block) => block.type === "tool_result").map((block) => block.tool_use_id), ids);
      });
    }
  }

  it("runs two calls in one turn and answers both, however the turn ended (4 Dec: 400 \"tool_use ids without tool_result\")", async () => {
    for (const stop of ["tool_use", "end_turn"]) {
      const { client, requests } = fakeClient([
        { text: ["Opening the reminders and your memories."], tools: [{ name: "open_view", input: { view: "reminders" } }, { name: "open_view", input: { view: "memory" } }], stop },
        { text: ["There."] },
      ]);
      const ran: unknown[] = [];
      let notes = 0;
      const { seen, handlers: h } = handlers();
      await createAnthropic(gateway, client).streamReply({
        system: "s",
        history,
        tools: MEMORY_TOOLS,
        onToolCalls: (l) => (ran.push(...l.map((call) => call.input)), { results: l.map(() => ({ content: "Opened.", status: "opened" as const })), next: "speak" as const }),
        // The "said she'd open it" pass must never send her unanswered calls back.
        onEndTurn: () => (notes += 1, "[context] call open_view now"),
        handlers: h,
      });
      assert.equal(seen.error, null, stop);
      assert.deepEqual(ran, [{ view: "reminders" }, { view: "memory" }], stop);
      assert.ok(requests.length >= 2, stop);
      answeredEverywhere(requests);
    }
  });

  it("forces a call in the quiet follow-up when the hub says one is owed, where the model allows it (4 Dec)", async () => {
    for (const [cfg, forced] of [[gateway, true], [{ ...gateway, modelFast: "claude-sonnet-5-5" }, false]] as const) {
      const { client, requests } = fakeClient([{ text: ["Moving TextEdit to the left half now."] }, { tools: [{ name: "control_window", input: { op: "move", app: "TextEdit", arrangement: "left" } }] }]);
      let ran = 0;
      await createAnthropic(cfg, client).streamReply({
        system: "s",
        history,
        tools: MEMORY_TOOLS,
        onToolCalls: (l) => ((ran += l.length), { results: l.map(() => ({ content: "Done.", status: "opened" as const })) }),
        onEndTurn: () => ({ note: "[context] call control_window", requireTool: true as const }),
        handlers: handlers().handlers,
      });
      assert.equal(ran, 1);
      assert.equal(requests[0]!.tool_choice, undefined);
      assert.deepEqual(requests[1]!.tool_choice, forced ? { type: "any" } : undefined);
    }
  });

  it("shows the answer after a lookup made in the quiet follow-up (6 Dec)", async () => {
    const { client, requests } = fakeClient([
      { text: ["Let me pull two from your MyAnimeList list."] },
      { text: ["Pulling them now."], tools: [{ name: "connector_invoke", input: { connector: "myanimelist", action: "watching" } }] },
      { text: ["Frieren and Dandadan."] },
    ]);
    const seen = handlers();
    let ran = 0;
    await createAnthropic(gateway, client).streamReply({
      system: "s",
      history,
      tools: MEMORY_TOOLS,
      onToolCalls: (l) => ((ran += l.length), { results: l.map(() => ({ content: "[...]", status: "read" as const })), next: "answer" as const }),
      onEndTurn: () => ({ note: "[context] call connector_invoke", requireTool: true as const }),
      handlers: seen.handlers,
    });
    assert.equal(ran, 1);
    assert.equal(requests.length, 3);
    assert.match(seen.seen.text, /Frieren and Dandadan/);
    assert.doesNotMatch(seen.seen.text, /Pulling them now/);
  });

  it("still ends a quiet follow-up after its call unless the round asks for an answer", async () => {
    const { client, requests } = fakeClient([
      { text: ["Opening it now."] },
      { tools: [{ name: "open_view", input: { view: "reminders" } }] },
      { text: ["Never asked for."] },
    ]);
    await createAnthropic(gateway, client).streamReply({
      system: "s",
      history,
      tools: MEMORY_TOOLS,
      onToolCalls: (l) => ({ results: l.map(() => ({ content: "Opened.", status: "opened" as const })) }),
      onEndTurn: () => ({ note: "[context] call open_view", requireTool: true as const }),
      handlers: handlers().handlers,
    });
    assert.equal(requests.length, 2);
  });

  it("never sends a follow-up after calls nobody ran", async () => {
    const { client, requests } = fakeClient([{ text: ["Hm."], tools: [{ name: "open_view", input: { view: "reminders" } }, { name: "open_view", input: { view: "memory" } }], stop: "end_turn" }]);
    let notes = 0;
    await createAnthropic(gateway, client).streamReply({ system: "s", history, tools: MEMORY_TOOLS, onEndTurn: () => (notes += 1, "[context] x"), handlers: handlers().handlers });
    assert.equal(notes, 0);
    assert.equal(requests.length, 1);
    answeredEverywhere(requests);
  });

  it("asks for one silent follow-up at most when the reply ends", async () => {
    const { client, requests } = fakeClient([{ text: ["Noted!"] }, { text: ["I did say noted."], tools: [{ name: "save_memory", input: {} }] }, { text: ["Saved."] }]);
    let asked = 0;
    const { seen, handlers: h } = handlers();
    await createAnthropic(gateway, client).streamReply({
      system: "s",
      history,
      tools: MEMORY_TOOLS,
      onToolCalls: (l) => ({ results: l.map(() => ({ content: "ok", status: "saved" as const })) }),
      onEndTurn: () => (asked += 1, "[context] call the tool"),
      handlers: h,
    });
    assert.equal(asked, 1);
    // The follow-up's words are dropped and its calls end the reply.
    assert.equal(requests.length, 2);
    assert.equal(seen.text, "Noted!\n");
    assert.deepEqual((requests[1]!.messages as unknown[]).at(-1), { role: "user", content: "[context] call the tool" });
    assert.equal(seen.done?.followUp, true);
  });

  it("drops the conversation marker for good if the API refuses it through the gateway", async () => {
    const { client, requests } = fakeClient([{ fail: "400 A maximum of 4 blocks with cache_control may be provided. Found 5.", failStatus: 400 }, { text: ["Hi."] }]);
    const chat = createAnthropic(gateway, client);
    const markers = (request: unknown) => JSON.stringify(request).match(/cache_control/g)?.length ?? 0;
    await chat.streamReply({ system: "s", history, trailingContext: "[context] x", handlers: handlers().handlers });
    await chat.streamReply({ system: "s", history, trailingContext: "[context] x", handlers: handlers().handlers });
    assert.equal(markers(requests[0]), 1);
    assert.equal(markers(requests[1]), 0);
  });

  it("sends the same tools before the system prompt on every request, cache marked on the conversation so far", async () => {
    for (const cfg of [direct, gateway]) {
      const { client, requests } = fakeClient([{ text: ["Hi."], tools: [{ name: "save_memory", input: {} }] }, { text: ["There."] }]);
      await createAnthropic(cfg, client).streamReply({
        system: "sys",
        history,
        trailingContext: "[memory fact #1] x",
        tools: MEMORY_TOOLS,
        onToolCalls: (l) => ({ results: l.map(() => ({ content: "ok", status: "saved" as const })) }),
        handlers: handlers().handlers,
      });
      assert.equal(requests.length, 2);
      for (const request of requests) {
        assert.deepEqual(Object.keys(request).slice(0, 4), ["model", "max_tokens", "system", "tools"]);
        assert.equal(JSON.stringify(request.tools), JSON.stringify(MEMORY_TOOLS));
        const markers = JSON.stringify(request).match(/cache_control/g)?.length ?? 0;
        if (cfg === direct) {
          // System (which caches the tools before it) and the last stable message; never the per-turn lines.
          assert.equal(markers, 2);
          assert.deepEqual(request.system, [{ type: "text", text: "sys", cache_control: { type: "ephemeral" } }]);
          const msgs = request.messages as { content: unknown }[];
          assert.match(JSON.stringify(msgs[0]), /cache_control/);
          assert.doesNotMatch(JSON.stringify(msgs.slice(1)), /cache_control/);
        } else {
          // The gateway marks the system prompt and the last message itself (1h): the hub adds only the
          // conversation so far, at the same lifetime, so the next turn reads it.
          assert.equal(markers, 1);
          assert.equal(request.system, "sys");
          const msgs = request.messages as { content: unknown }[];
          assert.deepEqual((msgs[0]!.content as { cache_control: unknown }[])[0]!.cache_control, { type: "ephemeral", ttl: "1h" });
          assert.doesNotMatch(JSON.stringify(msgs.slice(1)), /cache_control/);
        }
      }
      assert.equal(JSON.stringify(requests[0]!.tools), JSON.stringify(requests[1]!.tools));
    }
  });

  it("uses a Sonnet chat model's thinking fields with tools (Sonnet keeps between_tools)", async () => {
    const { client, requests } = fakeClient([{ text: ["Hi."] }]);
    await createAnthropic({ ...gateway, modelFast: "claude-sonnet-5-5" }, client).streamReply({
      system: "s",
      history: [{ ...history[0]!, content: "hey" }],
      tools: MEMORY_TOOLS,
      handlers: handlers().handlers,
    });
    assert.ok(requests[0]!.tools);
    assert.equal(requests[0]!.tool_choice, undefined, "auto by default: forced tool_choice is rejected on Sonnet 5.5");
  });
});

describe("a turn with memory tools", () => {
  const dir = mkdtempSync(join(tmpdir(), "nef-memory-turn-"));
  const cfg = { ...baseCfg, dataDir: dir, dbPath: join(dir, "test.sqlite"), notesDir: join(dir, "notes"), anthropicApiKey: "test", anthropicBaseUrl: "http://gateway.example:18317" };
  const agents = loadAgents(cfg.root);
  let db: Db;
  beforeAll(() => {
    db = openDb(cfg);
  });
  afterAll(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  async function turn(content: string, steps: Step[], opts: { agent?: string; model?: string; thread?: ReturnType<Db["createThread"]> } = {}) {
    const fake = fakeClient(steps);
    const turnCfg = opts.model ? { ...cfg, modelFast: opts.model } : cfg;
    const runTurn = createTurnRunner({
      cfg: turnCfg,
      db,
      anthropic: createAnthropic(turnCfg, fake.client),
      agents,
      liveSpeech: createLiveSpeech(),
      speech: createSpeechJobs({ cfg, voice: createVoice({ ...cfg, kokoroUrl: "http://127.0.0.1:59999" }), speechCache: createSpeechCache() }),
      logUsage: createUsageLog(db),
      log: { warn: () => {} },
    });
    const thread = opts.thread ?? db.createThread(`t-${Math.random()}`, "New chat", new Date().toISOString(), opts.agent ?? "nef");
    const events: { event: string; data: Record<string, unknown> }[] = [];
    await runTurn({ thread, content, source: "typed", speak: false, emit: (event, data) => events.push({ event, data: data as Record<string, unknown> }) });
    // Her own reply only: a summon brings the next speaker on, with the same scripted client.
    const firstDone = events.findIndex((e) => e.event === "done");
    const mine = firstDone >= 0 ? events.slice(0, firstDone + 1) : events;
    const shown = mine.filter((e) => e.event === "delta").map((e) => String(e.data.text)).join("");
    const done = events.find((e) => e.event === "done")?.data ?? {};
    const spoken = mine.filter((e) => e.event === "sentence").map((e) => String(e.data.text));
    return { thread, events, shown, done, spoken, requests: fake.requests };
  }

  /** A chat where she has just asked to change the chicken note (owner, 3 Dec). */
  function chickenChat(lastReply: string) {
    const at = Date.now() - 60_000;
    const thread = db.createThread(`t-${Math.random()}`, "New chat", new Date(at).toISOString(), "sonora");
    const memory = db.memory.add({ content: `The owner really loves chicken ${Math.random().toString(36).slice(2, 6)}.`, kind: "preference", key: null, now: new Date(at).toISOString() });
    const add = (role: "user" | "assistant", content: string, offset: number) =>
      db.addMessage({ id: `m-${Math.random()}`, thread_id: thread.id, role, content, emotion: null, model: null, sentences: null, agent_id: role === "assistant" ? "sonora" : null, created_at: new Date(at + offset).toISOString() });
    add("user", "Remember me telling you that I really love chicken.", 0);
    add("assistant", lastReply, 1000);
    return { thread, memory };
  }

  /** The owner's chat of 3 Dec, 13:17–13:24 UTC, word for word (thread 3a7e3d5e…): both corrections were refused. */
  function liveChat1323(onStage = "amethyst") {
    const at = Date.now() - 600_000;
    const thread = db.createThread(`t-1323-${Math.random()}`, "New chat", new Date(at).toISOString(), onStage);
    db.memory.save({ content: "The owner really loves chicken.", kind: "preference", key: "food.likes", now: new Date(at).toISOString() });
    const memory = db.memory.list({ status: "active" }).find((m) => m.content === "The owner really loves chicken.")!;
    const lines: [string | null, string][] = [
      [null, "Because everyone loves it, let's have pizza tonight. Yoho."],
      ["yuri", "Pizza it is, then. Yoho, indeed. I'm glad you're picking something that brings everyone together tonight. Just make sure you've had some water first, and let the rest of us do the teasing."],
      [null, "I miss you guys."],
      ["amethyst", "Missing us is real, and I'm glad you said it to us."],
      [null, "But my birthday is in the month of January."],
      ["amethyst", "Oh, your birthday's in January. That's a bit of a leap from where we were, but I'll take it."],
      [null, "Yeah, yeah, Amy. I'm safe. Don't worry about it."],
      ["amethyst", "Okay. I hear you, and I'm going to take your word for it for now. Is there anything that would help you feel less alone right now, even something small?"],
    ];
    lines.forEach(([agent, content], i) =>
      db.addMessage({ id: `m-${Math.random()}`, thread_id: thread.id, role: agent ? "assistant" : "user", content, emotion: null, model: null, sentences: null, agent_id: agent, created_at: new Date(at + i * 1000).toISOString() }),
    );
    return { thread, memory, at };
  }

  it("replays 3 Dec 13:23: \"Let me update the memory line where it says…\" by voice lands on the first ask", async () => {
    const { thread, memory } = liveChat1323();
    const { done } = await turn("Let me update the memory line where it says \"I love chicken\" to \"I love beef.\"", [
      { text: ["mood happy 0.4\n", "Done, beef it is."], tools: [{ name: "correct_memory", input: { id: memory.id, content: "The owner really loves beef." } }] },
    ], { thread, agent: "amethyst" });
    assert.equal(db.memory.get(memory.id)?.content, "The owner really loves beef.");
    assert.equal((done.updated as unknown[]).length, 1);
  });

  it("replays 3 Dec 13:24: \"Yep, go ahead.\" after \"Want me to try it again…?\" lands", async () => {
    const { thread, memory, at } = liveChat1323("sonora");
    const add = (role: "user" | "assistant", content: string, offset: number) =>
      db.addMessage({ id: `m-${Math.random()}`, thread_id: thread.id, role, content, emotion: null, model: null, sentences: null, agent_id: role === "assistant" ? "sonora" : null, created_at: new Date(at + offset).toISOString() });
    add("user", "Let me update the memory line where it says \"I love chicken\" to \"I love beef.\"", 20_000);
    add("assistant", "Hey, it's me, Sunny, and I'm on it. I already tried to fix that chicken note, and it didn't take, so I'm not going to pretend otherwise. Let me try once more with your plain words: \"I love beef, not chicken.\"\nUgh, it didn't change, and I'm sorry I kept saying it was on its way. Want me to try it again with exactly the wording you want?", 21_000);
    await turn("Yep, go ahead.", [
      { text: ["mood happy 0.5\n", "Okay!"], tools: [{ name: "correct_memory", input: { id: memory.id, content: "The owner really loves beef." } }] },
    ], { thread, agent: "sonora" });
    assert.equal(db.memory.get(memory.id)?.content, "The owner really loves beef.");
  });

  it("\"make a note…\" writes a note through add_note, and the done event says so", async () => {
    const { done, shown } = await turn("make a note: the boiler code is 4417", [
      { text: ["mood happy 0.4\n", "Got it, boiler code written down."], tools: [{ name: "add_note", input: { text: "Boiler code 4417" } }] },
      { text: ["Saved."] },
    ]);
    assert.equal(shown, "Got it, boiler code written down.");
    assert.deepEqual((done.notes as { added: { text: string }[] }).added.map((note) => note.text), ["Boiler code 4417"]);
    assert.deepEqual(done.missed, []);
    assert.deepEqual(done.remembered, []);
    assert.ok(db.notes.list().some((note) => note.text === "Boiler code 4417"));
  });

  it("\"It's in your notes\" with nothing written gets one forced quiet pass for add_note", async () => {
    const { requests, done } = await turn("make a note: the bins go out on Thursday", [
      { text: ["mood happy 0.4\n", "Done, it's in your notes."] },
      { text: [""], tools: [{ name: "add_note", input: { text: "Bins go out on Thursday" } }] },
      { text: [""] },
    ]);
    assert.ok(requests.length >= 2);
    assert.match(JSON.stringify((requests[1]!.messages as unknown[]).at(-1)), /didn't call add_note/);
    assert.ok(requests[1]!.tool_choice, "forced: she plainly said it's saved and they plainly asked");
    assert.equal((done.notes as { added: unknown[] }).added.length, 1);
    assert.deepEqual(done.missed, []);
  });

  it("a bare \"Noted.\" never forces a note (review, 5 Dec)", async () => {
    const loose = await turn("note that I'm tired today", [{ text: ["mood sad 0.3\n", "Noted. And honestly, rest."] }, { text: [""] }]);
    assert.ok(!loose.requests.some((request) => request.tool_choice), "no forced tool call");
    assert.deepEqual((loose.done.notes as { added: unknown[] }).added, []);
    const plain = await turn("make a note: gate code 4417", [{ text: ["mood happy 0.3\n", "Noted!"] }, { text: [""] }]);
    assert.ok(plain.requests.length >= 2, "a plain ask gets the quiet pass");
    assert.ok(!plain.requests.some((request) => request.tool_choice), "but unforced");
  });

  it("says plainly when she claimed a note and none was written, even after the pass", async () => {
    const { done } = await turn("jot this down: call the bank", [{ text: ["mood happy 0.4\n", "Jotted it down for you."] }, { text: [""] }]);
    assert.deepEqual(done.missed, [{ content: "jot this down: call the bank", note: true }]);
    assert.ok(!db.notes.list().some((note) => /bank/.test(note.text)));
  });

  it("changes a note in front of her when asked, and lists their notes with ids", async () => {
    const note = db.notes.add({ text: "Shopping: oat milk", now: new Date().toISOString() });
    const { done, requests } = await turn("add eggs to my shopping note", [
      { text: ["mood happy 0.4\n", "Eggs, added."], tools: [{ name: "edit_note", input: { id: note.id, mode: "replace", find: "oat milk", text: "oat milk, eggs" } }] },
      { text: [""] },
    ]);
    assert.match(JSON.stringify(requests[0]), new RegExp(`\\[note #${note.id}\\] Shopping: oat milk`));
    assert.equal(db.notes.get(note.id)?.text, "Shopping: oat milk, eggs");
    assert.deepEqual((done.notes as { edited: { id: number }[] }).edited.map((edit) => edit.id), [note.id]);
    assert.deepEqual(done.missed, []);
  });

  it("anyone corrects a memory: the prompt never lets her pass it on", () => {
    assert.match(systemPromptFor(agents.get("amethyst")!, "en", agents), /Never hand a memory ask \(or a reminder\) to someone else/);
    assert.match(laneReminder("amethyst")!, /correcting a memory, reminders, notes, and their Mac's apps, windows, music and sound are everyone's/);
  });

  it("a yes to her question about changing a note lets the correction through (owner, 3 Dec)", async () => {
    const { thread, memory } = chickenChat("Ha, okay, you caught me! So it's beef, not chicken? Should I write that you love beef?");
    const { done } = await turn("Yes.", [
      { text: ["mood happy 0.5\n", "Beef it is!"], tools: [{ name: "correct_memory", input: { id: memory.id, content: "The owner really loves beef." } }] },
    ], { thread });
    assert.deepEqual((done.updated as { after: string }[]).map((u) => u.after), ["The owner really loves beef."]);
    assert.equal(db.memory.get(memory.id)?.content, "The owner really loves beef.");
  });

  it("\"instead of chicken, make it beef\" is an ask to edit: the correction lands", async () => {
    const { thread, memory } = chickenChat("Ha, chicken! Want me to keep that one?");
    const { done } = await turn("Yeah, and okay, I think we can edit it by saying that instead of chicken, just put it as beef, probably.", [
      { text: ["mood happy 0.5\n", "Beef instead, done."], tools: [{ name: "correct_memory", input: { id: memory.id, content: "The owner really loves beef." } }] },
    ], { thread });
    assert.equal((done.updated as unknown[]).length, 1);
  });

  it("\"I'm fixing it\" with no call gets one quiet pass to make the call; nothing it writes is shown", async () => {
    const { thread, memory } = chickenChat("Want me to keep that one?");
    const { done, shown, requests } = await turn("That's wrong. I love beef, not chicken.", [
      { text: ["mood laughing 0.5\n", "Ha, okay! Fine, I'm fixing it: you love beef, not chicken."] },
      { text: ["(quiet)"], tools: [{ name: "correct_memory", input: { id: memory.id, content: "The owner really loves beef." } }] },
      { text: [""] },
    ], { thread });
    assert.ok(requests.length >= 2);
    assert.match(JSON.stringify(requests[1]), /didn't call correct_memory/);
    assert.equal(shown, "Ha, okay! Fine, I'm fixing it: you love beef, not chicken.");
    assert.equal((done.updated as unknown[]).length, 1);
    assert.deepEqual(done.missed, []);
  });

  it("a refused correction is never explained: the guidance asks for one short question at most", async () => {
    const { thread, memory } = chickenChat("Want me to keep that one?");
    const { requests } = await turn("I had chicken for lunch today.", [
      { text: ["mood happy 0.4\n", "Chicken again!"], tools: [{ name: "correct_memory", input: { id: memory.id, content: "The owner really loves beef." } }] },
      { text: ["Yum."] },
    ], { thread });
    const result = JSON.stringify(requests[1]);
    assert.match(result, /Don't report it: no \\"it didn't change\\"/);
    assert.match(result, /one short, plain question/);
    assert.match(result, /already heard what you said before this: carry on from there; never say it again or start over/);
    assert.equal(db.memory.get(memory.id)?.content.startsWith("The owner really loves chicken"), true);
  });

  it("saves through a tool call after her words; what she adds after a landed save is dropped; mood first and hidden", async () => {
    const { events, shown, done, thread, requests } = await turn("remember I'm allergic to peanuts", [
      { text: ["mood happy 0.4\n", "No peanuts, ", "ever."], tools: [{ name: "save_memory", input: { kind: "fact", content: "The owner is allergic to peanuts." } }] },
      { text: ["Saved, I've got you."] },
    ]);
    assert.equal(requests.length, 1, "nothing to hand off: no quiet request");
    const names = events.map((e) => e.event);
    assert.ok(names.indexOf("mood") < names.indexOf("delta"));
    const firstReal = events.find((e) => e.event === "mood" && !e.data.provisional);
    assert.equal(firstReal?.data.mood, "happy");
    assert.equal(shown, "No peanuts, ever.");
    assert.doesNotMatch(shown, /mood|save_memory|tool/);
    assert.deepEqual((done.remembered as { status: string }[]).map((m) => m.status), ["active"]);
    const stored = db.listMessages(thread.id).find((m) => m.role === "assistant")!;
    assert.equal(stored.content, "No peanuts, ever.");
    assert.equal(stored.id, done.id);
    // The proposal/save points at the stored reply.
    assert.equal((done.missed as unknown[]).length, 0);
  });

  it("streams on after a suggestion she hasn't asked about, and a spoken yes finds it", async () => {
    const first = await turn("I wake up at 6 every day", [
      { text: ["mood neutral 0.3\n", "Six? Brutal."], tools: [{ name: "save_memory", input: { kind: "preference", key: "schedule.sleep", content: "The owner wakes at 6 every day." } }] },
      { text: ["mood neutral 0.3\n", "Want me to remember that?"] },
    ]);
    assert.equal(first.requests.length, 2);
    // Words before and after the call; the second mood line is caught on its own line.
    assert.equal(first.shown, "Six? Brutal. Want me to remember that?");
    assert.match(JSON.stringify(first.requests[1]!.messages), /only as a suggestion/);
    const proposal = (first.done.remembered as { id: number; status: string }[])[0]!;
    assert.equal(proposal.status, "proposed");
    assert.deepEqual(db.memory.proposalsFrom([String(first.done.id)]).map((m) => m.id), [proposal.id]);
  });

  it("still applies a remember line written as text, and the gate hides it", async () => {
    const { shown, done } = await turn("remember my cat is Miso", [{ text: ["mood happy 0.5\n", "Miso! Cute.\n", "remember The owner's cat is called Miso."] }]);
    assert.equal(shown, "Miso! Cute.");
    assert.equal((done.remembered as unknown[]).length, 1);
  });

  it("nudges once when she claims a save without one; the nudge's call counts", async () => {
    const { requests, done, shown } = await turn("remember I drink oat milk", [
      { text: ["mood happy 0.4\n", "Oat milk. Noted."] },
      { text: ["I did say noted."], tools: [{ name: "save_memory", input: { kind: "fact", content: "The owner drinks oat milk." } }] },
      { text: ["Saved."] },
    ]);
    assert.equal(requests.length, 2);
    assert.match(JSON.stringify((requests[1]!.messages as unknown[]).at(-1)), /didn't call save_memory/);
    assert.equal((done.remembered as unknown[]).length, 1);
    assert.equal((done.missed as unknown[]).length, 0);
    assert.equal(shown, "Oat milk. Noted.");
  });

  it("tells the owner honestly when the nudge didn't help, and never nudges twice", async () => {
    const { requests, done } = await turn("remember I hate cilantro", [{ text: ["mood angry 0.3\n", "Ugh, same. Noted."] }, { text: ["Noted, really."] }]);
    assert.equal(requests.length, 2);
    assert.equal((done.remembered as unknown[]).length, 0);
    assert.deepEqual(done.missed, [{ content: "remember I hate cilantro" }]);
  });

  it("keeps a summon written before an unsettled round as the last line, never shown", async () => {
    const { shown, done, requests } = await turn("I wake up at 6 every day", [
      {
        text: ["mood neutral 0.3\n", "Six? Brutal.\n", "summon capella alarm schedule"],
        tools: [{ name: "save_memory", input: { kind: "fact", content: "The owner wakes at 6 every day." } }],
      },
      { text: ["Want me to remember that?"] },
    ]);
    assert.match(JSON.stringify(requests[1]!.messages), /only as a suggestion/);
    assert.doesNotMatch(shown, /summon/);
    assert.match(shown, /Six\? Brutal\.\s+Want me to remember that\?/);
    assert.deepEqual(done.handoff, { type: "summon", agentId: "capella", reason: "alarm schedule" });
  });

  it("never runs the quiet round when the arrival note forbids summoning, and drops memory lines and calls in it", async () => {
    const { mayHandOff } = await import("./speaker-turn.ts");
    assert.equal(mayHandOff("remember I'm allergic to peanuts", "nef"), false);
    assert.equal(mayHandOff("can someone make a grocery list", "nef"), true);
    assert.equal(mayHandOff("ask Yuri what she thinks", "nef"), true);
    assert.equal(mayHandOff("rename the screenshots on my desktop", "nef"), true);
    const { done, requests } = await turn("remember I'm allergic to peanuts, and can someone make a grocery list", [
      { text: ["mood happy 0.4\n", "No peanuts, ever."], tools: [{ name: "save_memory", input: { kind: "fact", content: "The owner is allergic to peanuts." } }] },
      { text: ["remember The owner likes rice.\nsummon capella grocery list"], tools: [{ name: "save_memory", input: { kind: "fact", content: "The owner likes noodles." } }] },
    ]);
    const contents = (done.remembered as { content: string }[]).map((m) => m.content);
    assert.deepEqual(contents, ["The owner is allergic to peanuts."]);
    assert.match(JSON.stringify(requests[1]!.messages), /write your summon line now; otherwise write nothing/);
  });

  it("no quiet round when two were asked together (the arrival note forbids summoning)", async () => {
    const { requests } = await turn("Ellie and Amy, can someone make a grocery list? And remember I'm allergic to peanuts.", [
      { text: ["mood happy 0.4\n", "No peanuts, ever."], tools: [{ name: "save_memory", input: { kind: "fact", content: "The owner is allergic to peanuts." } }] },
      { text: ["Okay."] },
    ]);
    assert.ok(requests.length >= 2);
    assert.doesNotMatch(JSON.stringify(requests), /write your summon line now/);
  });

  it("keeps a summon written after a settled save, in the quiet round", async () => {
    const { shown, done } = await turn("remember I'm allergic to peanuts, and can someone make a grocery list", [
      { text: ["mood happy 0.4\n", "No peanuts, ever."], tools: [{ name: "save_memory", input: { kind: "fact", content: "The owner is allergic to peanuts." } }] },
      { text: ["Saved!\nsummon capella grocery list"] },
    ]);
    assert.equal(shown, "No peanuts, ever.");
    assert.deepEqual(done.handoff, { type: "summon", agentId: "capella", reason: "grocery list" });
  });

  it("a tool call before any words gets told to answer now, and the memory points at the stored reply", async () => {
    const { shown, done, requests } = await turn("jazz is so good", [
      { tools: [{ name: "save_memory", input: { kind: "preference", key: "music.likes", content: "The owner loves jazz." } }] },
      { text: ["mood happy 0.5\n", "Jazz? Good taste. Want me to keep that?"] },
    ]);
    assert.equal(requests.length, 2);
    assert.match(JSON.stringify(requests[1]!.messages), /haven't heard anything from you yet: answer them now/);
    assert.equal(shown, "Jazz? Good taste. Want me to keep that?");
    const proposal = (done.remembered as { id: number }[])[0]!;
    assert.deepEqual(db.memory.proposalsFrom([String(done.id)]).map((m) => m.id), [proposal.id]);
  });

  it("on Sonnet 5.5 as the chat model asks for tools first, and carries on when words were hidden", async () => {
    const { shown, requests } = await turn(
      "remember I'm allergic to peanuts",
      [
        { text: ["mood neutral 0.3\n", "Um."], thinkingAfterText: true, tools: [{ name: "save_memory", input: { kind: "fact", content: "The owner is allergic to peanuts." } }] },
        { text: ["No peanuts. I'll watch for them."] },
      ],
      { agent: "yuri", model: "claude-sonnet-5-5" },
    );
    assert.equal(requests.length, 2, "hidden words: she carries on instead of a quiet round");
    assert.match(JSON.stringify(requests[0]!.messages), /call it first, before you say anything/);
    assert.equal(shown, "Um. No peanuts. I'll watch for them.");
  });

  it("speaks her last sentence before the next request starts", async () => {
    const { events } = await turn("I wake up at 6 every day", [
      { text: ["mood neutral 0.3\n", "Six? Brutal."], tools: [{ name: "save_memory", input: { kind: "fact", content: "The owner wakes at 6 every day." } }] },
      { text: ["Want me to remember that?"] },
    ]);
    const sentences = events.filter((e) => e.event === "sentence").map((e) => String(e.data.text));
    assert.deepEqual(sentences.slice(0, 2), ["Six?", "Brutal."]);
  });

  it("keeps what she said and saved when the stream dies after a save", async () => {
    const { done, thread, events } = await turn("I wake up at 6 every day", [
      { text: ["mood neutral 0.3\n", "Six? Brutal."], tools: [{ name: "save_memory", input: { kind: "fact", content: "The owner wakes at 6 every day." } }] },
      { text: ["Want"], fail: "socket hang up" },
    ]);
    assert.ok(!events.some((e) => e.event === "error"));
    const stored = db.listMessages(thread.id).find((m) => m.role === "assistant")!;
    assert.match(stored.content, /^Six\? Brutal\./);
    assert.equal(stored.id, done.id);
    assert.deepEqual(db.memory.proposalsFrom([stored.id]).length, 1);
  });

  it("a failure before any words still shows what was saved, pointing at nothing", async () => {
    const { events } = await turn("remember I'm allergic to peanuts", [
      { tools: [{ name: "save_memory", input: { kind: "fact", content: "The owner is allergic to shellfish." } }] },
      { fail: "overloaded" },
    ]);
    const memory = events.find((e) => e.event === "memory")?.data as { remembered: { status: string }[] } | undefined;
    assert.equal(memory?.remembered[0]?.status, "active");
    assert.ok(events.some((e) => e.event === "error"));
  });

  it("no false alarm for a seat saved or an offer to keep them company", async () => {
    for (const reply of ["Yay! I saved you a seat.", "Can I keep you company?", "覚えました。"]) {
      const { done, requests } = await turn("hey", [{ text: ["mood happy 0.5\n", reply] }]);
      assert.equal(requests.length, 1, reply);
      assert.deepEqual(done.missed, [], reply);
    }
  });

  it("a refused save is reported honestly", async () => {
    const first = await turn("olives are the worst", [{ text: ["mood angry 0.3\n", "Same. Want me to keep that?"], tools: [{ name: "propose_memory", input: { kind: "fact", content: "The owner hates olives." } }] }]);
    db.memory.reject((first.done.remembered as { id: number }[])[0]!.id, new Date().toISOString());
    // Not asked this time, so her save can't bring back what they turned down.
    const again = await turn("olives are the worst, seriously", [
      { text: ["mood angry 0.3\n", "Olives, gross. Noted."], tools: [{ name: "save_memory", input: { kind: "fact", content: "The owner hates olives." } }] },
      { text: ["Hm."] },
    ]);
    assert.deepEqual(again.done.remembered, []);
    assert.equal((again.done.missed as unknown[]).length, 1);
  });

  it("says a cut-off reply was cut off", async () => {
    const { done } = await turn("I wake up at 6 every day", [
      { text: ["mood neutral 0.3\n", "Six? Brutal."], tools: [{ name: "save_memory", input: { kind: "fact", content: "The owner wakes at 6 every day." } }] },
      { text: ["Want"], fail: "socket hang up" },
    ]);
    assert.equal(done.cutOff, true);
  });

  it("“Noted.” with only a suggestion behind it is flagged as waiting for their OK", async () => {
    const { done } = await turn("cilantro tastes like soap", [
      { text: ["mood angry 0.3\n", "Ugh, cilantro. Noted."], tools: [{ name: "save_memory", input: { kind: "fact", content: "The owner can't stand cilantro." } }] },
      { text: ["Want me to keep that?"] },
    ]);
    assert.equal(done.unconfirmed, true);
    assert.deepEqual(done.missed, []);
  });

  it("a refused call is never narrated: the sentence goes from display, speech and storage; the log says why", async () => {
    const { thread, memory } = chickenChat("Want me to keep that one?");
    const { shown, spoken, done } = await turn("I had chicken for lunch today.", [
      { text: ["mood happy 0.4\n", "Chicken again!"], tools: [{ name: "correct_memory", input: { id: memory.id, content: "The owner really loves beef." } }] },
      { text: ["Hm, that one didn't go through. Was it good?"] },
    ], { thread });
    assert.match(shown, /^Chicken again!\s+Was it good\?$/);
    assert.doesNotMatch(spoken.join(" "), /go through/);
    assert.doesNotMatch(String(done.content), /go through/);
    const event = db.listUsageEvents({ kind: "llm", limit: 500 }).find((e) => e.thread_id === thread.id)!;
    assert.deepEqual(JSON.parse(event.meta!).tools, [{ name: "correct_memory", status: "refused", why: "Not changed: they didn't ask for that change." }]);
  });

  /** The owner's chat of 3 Dec, 13:47 UTC (thread 7eafbed1…): Yuri had just saved the peanut allergy. */
  function peanutChat() {
    const at = Date.now() - 60_000;
    const thread = db.createThread(`t-1347-${Math.random()}`, "New chat", new Date(at).toISOString(), "yuri");
    const memory = db.memory.add({ content: "The owner is allergic to peanuts.", kind: "fact", status: "active", now: new Date(at).toISOString() });
    const add = (role: "user" | "assistant", content: string, offset: number) =>
      db.addMessage({ id: `m-${Math.random()}`, thread_id: thread.id, role, content, emotion: null, model: null, sentences: null, agent_id: role === "assistant" ? "yuri" : null, created_at: new Date(at + offset).toISOString() });
    add("user", "I'm allergic to peanuts.", 0);
    add("assistant", "Oh, love, thank you for telling me that plainly. A peanut allergy is worth taking seriously, so I'm glad it's written down now. I'll keep it in mind whenever food comes up.", 1000);
    return { thread, memory };
  }

  it("replays 3 Dec 13:47:31: \"I'll correct that memory to say shellfish\" with no call gets the fix pass, and the fix lands", async () => {
    const { thread, memory } = peanutChat();
    const { requests, done, shown } = await turn("Ah, sorry, not peanuts. I meant shell, shellfish.", [
      {
        text: [
          "mood neutral 0.3\n",
          "No harm done, love. Shellfish is a different thing, so I'll note that in place of the peanut line. The peanut allergy is saved as a fact right now, so I'll correct that memory to say shellfish instead.",
        ],
      },
      { tools: [{ name: "correct_memory", input: { id: memory.id, content: "The owner is allergic to shellfish." } }] },
    ], { thread, agent: "yuri" });
    // The fix pass, not the save pass: before, "peanut line" didn't match "peanuts" and she was told to call save_memory.
    assert.match(JSON.stringify(requests[1]), /didn't call correct_memory/);
    assert.equal(db.memory.get(memory.id)?.content, "The owner is allergic to shellfish.");
    assert.deepEqual((done.updated as { after: string }[]).map((u) => u.after), ["The owner is allergic to shellfish."]);
    assert.deepEqual(done.missed, []);
    assert.doesNotMatch(shown, /didn't|go through/);
  });

  it("replays 3 Dec 13:48: a bare \"Yes.\" to her offer to change the allergy line lands", async () => {
    const { thread, memory } = peanutChat();
    const at = Date.now() - 30_000;
    const add = (role: "user" | "assistant", content: string, offset: number) =>
      db.addMessage({ id: `m-${Math.random()}`, thread_id: thread.id, role, content, emotion: null, model: null, sentences: null, agent_id: role === "assistant" ? "yuri" : null, created_at: new Date(at + offset).toISOString() });
    add("user", "Remember, I am allergic to shellfish.", 0);
    add("assistant", "Got it, love. I'll keep shellfish in place of the peanut line.\nDo you want the allergy line to say shellfish, word for word?", 1000);
    const { done, requests } = await turn("Yes.", [
      { text: ["mood happy 0.4\n", "Done, love."], tools: [{ name: "correct_memory", input: { id: memory.id, content: "The owner is allergic to shellfish." } }] },
    ], { thread, agent: "yuri" });
    // The line being talked about is in front of her, with its id.
    assert.match(JSON.stringify(requests[0]), new RegExp(`#${memory.id}\\] The owner is allergic to peanuts`));
    assert.equal(db.memory.get(memory.id)?.content, "The owner is allergic to shellfish.");
    assert.equal((done.updated as unknown[]).length, 1);
  });

  it("a chime-in is told what the one before her already did this turn, and isn't told to save it again", async () => {
    const fish = `The owner does not like fish much ${Math.random().toString(36).slice(2, 6)}.`;
    const { requests, events } = await turn("Nef and Yuri, I do not like fish much.", [
      { text: ["mood happy 0.5\n", "Fish, no. Got it."], tools: [{ name: "save_memory", input: { kind: "preference", key: "food.avoid", content: fish } }] },
      { text: ["mood happy 0.5\n", "No fish, love."] },
    ]);
    const speakers = events.filter((e) => e.event === "done").map((e) => e.data.agent_id);
    assert.deepEqual(speakers, ["nef", "yuri"]);
    const yuri = JSON.stringify(requests.at(-1));
    assert.match(yuri, new RegExp(`Already done this turn by whoever answered before you: saved \\\\"${fish.replace(/\./g, "\\.")}\\\\"`));
    assert.doesNotMatch(yuri, /call save_memory for it/);
    assert.doesNotMatch(JSON.stringify(requests[0]), /Already done this turn/);
  });

  it("the fix pass is silent: a refusal in it is never shown or spoken", async () => {
    const { thread } = peanutChat();
    const said = "No harm done, love. I'll correct that memory to say shellfish instead.";
    const { requests, shown, spoken, done } = await turn("Ah, sorry, not peanuts. I meant shell, shellfish.", [
      { text: ["mood neutral 0.3\n", said] },
      { text: ["Hm, that one didn't go through."], tools: [{ name: "correct_memory", input: { id: 999_999, content: "The owner is allergic to shellfish." } }] },
      { text: ["Mm, that one didn't go through, so I won't push it again."] },
    ], { thread, agent: "yuri" });
    assert.equal(requests.length, 2, "the reply ends with the fix pass");
    assert.equal(shown, said);
    assert.doesNotMatch(spoken.join(" ") + String(done.content), /go through/);
  });

  it("doesn't nudge plain chat or a memory she just recalls", async () => {
    const chat = await turn("tell me a joke", [{ text: ["mood laughing 0.6\n", "I remember when you laughed at my last one."] }]);
    assert.equal(chat.requests.length, 1);
    assert.deepEqual(chat.done.missed, []);
    assert.deepEqual(chat.done.remembered, []);
  });
});

describe("speech reader flush", () => {
  const cases: [string, string, string[]][] = [
    ["わかった", "他に何かある？", ["わかった", "他に何かある？"]],
    ["No peanuts, ever", " and that's final.", ["No peanuts, ever", "and that's final."]],
    ["Six? Brutal~", "\nWant me to keep that?", ["Six?", "Brutal~", "Want me to keep that?"]],
  ];
  for (const [before, after, want] of cases) {
    it(`never says a word twice: ${before} | ${after.trim()}`, async () => {
      const { createSpeechReader } = await import("./sentences.ts");
      for (const size of [1, 3, 1000]) {
        const reader = createSpeechReader();
        const said: string[] = [];
        const take = (step: { sentences: { text: string }[] }) => said.push(...step.sentences.map((s) => s.text));
        for (let i = 0; i < before.length; i += size) take(reader.push(before.slice(i, i + size)));
        take(reader.flush());
        for (let i = 0; i < after.length; i += size) take(reader.push(after.slice(i, i + size)));
        take(reader.finish());
        assert.deepEqual(said, want, `size ${size}`);
      }
    });
  }
});
