import assert from "node:assert/strict";
import { describe, it } from "vitest";
import {
  loadAgents,
  parseHandoffDirective,
  speechCacheKey,
  systemPromptFor,
  voiceFor,
} from "./agents.ts";
import { loadConfig } from "./config.ts";

describe("cast voices", () => {
  it("assigns distinct EN and JP Kokoro profiles with speeds", () => {
    const agents = loadAgents(loadConfig().root);
    const enVoices = [...agents.values()].map((agent) => voiceFor(agent, "en").voiceId);
    const jpVoices = [...agents.values()].map((agent) => voiceFor(agent, "jp").voiceId);
    assert.equal(new Set(enVoices).size, enVoices.length);
    assert.equal(agents.get("nef")?.voices.en.voiceId, "af_heart");
    assert.equal(agents.get("yuri")?.voices.en.voiceId, "bf_emma");
    assert.equal(agents.get("yuri")?.voices.en.voiceLang, "b");
    assert.equal(agents.get("capella")?.voices.en.voiceId, "af_sky");
    assert.equal(agents.get("amethyst")?.voices.en.voiceId, "af_river");
    assert.equal(agents.get("sonora")?.voices.en.voiceId, "af_aoede");
    assert.ok(jpVoices.every((voice) => voice.startsWith("jf_")));
    assert.equal(agents.get("nef")?.voices.jp.voiceLang, "j");
    assert.ok(voiceFor(agents.get("yuri")!, "en").speed < 1);
    assert.ok(voiceFor(agents.get("sonora")!, "en").speed > 1);
    assert.equal(
      speechCacheKey("m1", voiceFor(agents.get("nef")!, "jp")),
      "m1:jf_alpha:j:0.94",
    );
  });

  it("adds a Japanese reply hint when locale is jp", () => {
    const agents = loadAgents(loadConfig().root);
    const nef = agents.get("nef")!;
    assert.ok(systemPromptFor(nef, "en", agents).startsWith(nef.note.trim()));
    assert.doesNotMatch(systemPromptFor(nef, "en", agents), /日本語/);
    assert.match(systemPromptFor(nef, "jp", agents), /日本語/);
  });

  it("keeps protocol out of persona notes and lists the rest of the cast", () => {
    const agents = loadAgents(loadConfig().root);
    for (const agent of agents.values()) {
      assert.doesNotMatch(agent.note, /summon|\[emotion:/);
      const prompt = systemPromptFor(agent, "en", agents);
      assert.doesNotMatch(prompt, new RegExp("- `" + agent.id + "` —"));
      for (const other of agents.values()) {
        if (other.id !== agent.id) assert.match(prompt, new RegExp("`" + other.id + "` —"));
      }
    }
    assert.doesNotMatch(systemPromptFor(agents.get("nef")!, "en", agents), /hand_back/);
    assert.match(systemPromptFor(agents.get("capella")!, "en", agents), /hand_back/);
  });

  it("tells each companion her own lane and shows a handoff to someone else", () => {
    const agents = loadAgents(loadConfig().root);
    for (const agent of agents.values()) {
      const prompt = systemPromptFor(agent, "en", agents);
      assert.ok(prompt.includes(`Yours: ${agent.lane}`));
      const example = prompt.match(/^summon (\w+) /m);
      assert.ok(example, agent.id);
      assert.notEqual(example[1], agent.id);
      // No fence for the model to copy after its summon line.
      assert.doesNotMatch(prompt.slice(prompt.indexOf("## Passing the stage"), prompt.indexOf("## Feelings")), /```/);
      // Feelings and venting stay with whoever is on stage; no lane claims them.
      for (const other of agents.values()) assert.doesNotMatch(other.lane, /feelings/);
      // The clock is for reading the room, not reading out.
      assert.match(prompt, /never quote them or mention "the note"/);
    }
  });
});

describe("parseHandoffDirective", () => {
  it("reads a summon line inside a copied code fence and drops the fences", () => {
    const parsed = parseHandoffDirective("```\nHmph. That's Sunny's.\nsummon sonora quick tweet\n```\n");
    assert.equal(parsed.cleanText, "Hmph. That's Sunny's.");
    assert.deepEqual(parsed.action, { type: "summon", agentId: "sonora", reason: "quick tweet" });
    const code = "Run:\n```\nls\n```";
    assert.deepEqual(parseHandoffDirective(code), { cleanText: code, action: null, remember: [] });
  });

  it("reads a summon line written with a nickname and keeps it hidden", () => {
    const parsed = parseHandoffDirective("That's Ellie's, not mine.\nsummon ellie rename the screenshots");
    assert.equal(parsed.cleanText, "That's Ellie's, not mine.");
    assert.deepEqual(parsed.action, { type: "summon", agentId: "capella", reason: "rename the screenshots" });
    assert.deepEqual(parseHandoffDirective("Over to her.\nsummon Amy migration").action, { type: "summon", agentId: "amethyst", reason: "migration" });
    assert.deepEqual(parseHandoffDirective("Over to her.\nsummon sunny tweet").action, { type: "summon", agentId: "sonora", reason: "tweet" });
  });

  it("strips a trailing summon line", () => {
    const parsed = parseHandoffDirective("I'll pass this over.\nsummon capella checklist work");
    assert.equal(parsed.cleanText, "I'll pass this over.");
    assert.deepEqual(parsed.remember, []);
    assert.deepEqual(parsed.action, {
      type: "summon",
      agentId: "capella",
      reason: "checklist work",
    });
  });

  it("strips a trailing hand_back line", () => {
    const parsed = parseHandoffDirective("Done for now.\nhand_back back to daily chat");
    assert.equal(parsed.cleanText, "Done for now.");
    assert.deepEqual(parsed.action, { type: "hand_back", reason: "back to daily chat" });
  });

  it("collects remember lines alongside a handoff", () => {
    const parsed = parseHandoffDirective(
      "Noted, oat milk.\nremember The owner takes oat milk in coffee.\nremember: The owner hates mornings.\nsummon capella grocery list",
    );
    assert.equal(parsed.cleanText, "Noted, oat milk.");
    assert.deepEqual(parsed.remember, ["The owner takes oat milk in coffee.", "The owner hates mornings."]);
    assert.equal(parsed.action?.type, "summon");
  });

  it("leaves ordinary replies alone", () => {
    const parsed = parseHandoffDirective("Hello there.");
    assert.equal(parsed.cleanText, "Hello there.");
    assert.equal(parsed.action, null);
  });
});
