import assert from "node:assert/strict";
import { describe, it } from "vitest";
import {
  loadAgents,
  parseHandoffDirective,
  speechCacheKey,
  systemPromptFor,
  voiceFor,
} from "./agents.ts";
import { useShortNames } from "./cast-names.ts";
import { loadConfig } from "./config.ts";
import { normalizeMemoryKey } from "./memory-store.ts";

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

  it("tells each companion to say I, never her own name, and to keep emoji out of speech", () => {
    const agents = loadAgents(loadConfig().root);
    const nef = systemPromptFor(agents.get("nef")!, "en", agents);
    assert.match(nef, /You are Nef, so you always say "I" and "me"\. Never say your own name \(Nef or Nefarith\)/);
    assert.match(systemPromptFor(agents.get("yuri")!, "en", agents), /Never say your own name about yourself/);
    assert.match(nef, /No emoji/);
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
      assert.match(prompt, /never quote them, start a reply with their words, or mention "the note"/);
    }
  });

  it("says there are no tools, without undoing the handoff rule", () => {
    const agents = loadAgents(loadConfig().root);
    for (const agent of agents.values()) {
      const prompt = systemPromptFor(agent, "en", agents);
      assert.match(prompt, /Your memory, reminder, note, open_view, open_app, control_window, arrange_windows and control_system tools and the connectors are your only tools here \(open_view opens this app's own screens; open_app opens an app installed on their Mac by name, control_window moves, resizes, minimises, closes or quits an app's window, arrange_windows tiles several apps' windows on the screen, and control_system plays, pauses and skips their music, says what's playing and where the sound goes \(AirPods, speakers\)[^)]*; nothing else on the Mac: no files, websites or commands\); call them, and never write a tool's name or a tool call as text[^\n]*fake results[^\n]*summon line, if it's someone else's/);
      assert.match(prompt, /end with exactly one line/);
    }
  });

  it("never puts a name on the owner they didn't give, least of all a companion's (4 Dec: \"thank you, Nefarith\")", () => {
    const agents = loadAgents(loadConfig().root);
    for (const agent of agents.values()) {
      assert.match(systemPromptFor(agent, "en", agents), /their name if a `\[memory preference …\]` line gives it; never make one up, and never call them by a name from the cast \(Nefarith, Amy, Sunny…\)/);
    }
  });

  it("teaches the memory tools: keys, asking out loud before proposing, closing tasks, speaking first", () => {
    const agents = loadAgents(loadConfig().root);
    const prompt = systemPromptFor(agents.get("sonora")!, "en", agents);
    const remembering = prompt.slice(prompt.indexOf("## Remembering"), prompt.indexOf("## Time"));
    for (const key of ["name", "pronouns", "music.likes", "music.avoid", "food.likes", "food.avoid", "schedule.sleep", "wake.<id>", "name.<id>", "language"]) {
      assert.ok(remembering.includes(key), key);
    }
    assert.match(remembering, /`propose_memory`[^\n]*question out loud in this same reply[^\n]*never silently/);
    assert.match(remembering, /`complete_task`[^\n]*\[memory task #id\]/);
    assert.match(remembering, /At most two tasks or developments a reply/);
    assert.match(remembering, /Speak first, then call the tool/);
    assert.match(remembering, /without a call keeps nothing/);
  });
});

describe("parseHandoffDirective", () => {
  it("reads a summon line inside a copied code fence and drops the fences", () => {
    const parsed = parseHandoffDirective("```\nHmph. That's Sunny's.\nsummon sonora quick tweet\n```\n");
    assert.equal(parsed.cleanText, "Hmph. That's Sunny's.");
    assert.deepEqual(parsed.action, { type: "summon", agentId: "sonora", reason: "quick tweet" });
    const code = "Run:\n```\nls\n```";
    assert.deepEqual(parseHandoffDirective(code), { cleanText: code, action: null, memories: [], done: [], fixes: [] });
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
    assert.deepEqual(parsed.memories, []);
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
    assert.deepEqual(
      parsed.memories.map((m) => m.content),
      ["The owner takes oat milk in coffee.", "The owner hates mornings."],
    );
    assert.ok(parsed.memories.every((m) => m.kind === null && !m.propose));
    assert.equal(parsed.action?.type, "summon");
  });

  it("reads typed memory lines, proposals and done ids", () => {
    const parsed = parseHandoffDirective(
      [
        "Jazz it is. Want me to remember the 6am thing?",
        "remember preference key=Music.Like The owner likes jazz.",
        "remember preference [key=food.avoid] The owner avoids cilantro.",
        "propose_remember fact The owner wakes at 6am.",
        "remember task: Rename the desktop screenshots.",
        "done #12",
        "done 7",
        "summon capella screenshots",
      ].join("\n"),
    );
    assert.equal(parsed.cleanText, "Jazz it is. Want me to remember the 6am thing?");
    assert.deepEqual(parsed.memories, [
      { content: "The owner likes jazz.", kind: "preference", key: "Music.Like", propose: false },
      { content: "The owner avoids cilantro.", kind: "preference", key: "food.avoid", propose: false },
      { content: "The owner wakes at 6am.", kind: "fact", key: null, propose: true },
      { content: "Rename the desktop screenshots.", kind: "task", key: null, propose: false },
    ]);
    assert.deepEqual(parsed.done, [12, 7]);
    assert.equal(parsed.action?.type, "summon");
  });

  it("caps house work at two lines and owner facts at three", () => {
    const parsed = parseHandoffDirective(
      [
        "Big day.",
        "remember development Moved the hub to Fastify 5.",
        "remember development Picked Qwen3 for voices.",
        "remember development Dropped the old sigils.",
        "remember a",
        "remember b",
        "remember c",
        "remember d",
      ].join("\n"),
    );
    assert.equal(parsed.memories.filter((m) => m.kind === "development").length, 2);
    assert.deepEqual(parsed.memories.filter((m) => m.kind === null).map((m) => m.content), ["a", "b", "c"]);
  });

  it("reads done lines with a colon or a full stop", () => {
    assert.deepEqual(parseHandoffDirective("Finally.\nDone: 12").done, [12]);
    assert.deepEqual(parseHandoffDirective("Finally.\ndone 12.").done, [12]);
  });

  it("treats a spoken 'remember to…' as part of the reply, not a memory line", () => {
    const parsed = parseHandoffDirective("Night.\nremember to drink water");
    assert.equal(parsed.cleanText, "Night.\nremember to drink water");
    assert.deepEqual(parsed.memories, []);
    // With a kind it's a real line, whatever the words.
    assert.equal(parseHandoffDirective("Okay.\nremember task to call the bank").memories[0]?.kind, "task");
  });

  it("leaves a sentence that starts with done alone", () => {
    assert.equal(parseHandoffDirective("All set.\nDone 12 of them.").cleanText, "All set.\nDone 12 of them.");
    assert.deepEqual(parseHandoffDirective("All set.\nDone.").done, []);
  });

  it("leaves ordinary replies alone", () => {
    const parsed = parseHandoffDirective("Hello there.");
    assert.equal(parsed.cleanText, "Hello there.");
    assert.equal(parsed.action, null);
  });
});

describe("the owner's short names for the cast", () => {
  it("default to the built-in ones, and follow a name.<id> memory once there is one", () => {
    const agents = loadAgents(loadConfig().root);
    const capella = agents.get("capella")!;
    assert.equal(capella.displayName, "Capella");
    assert.equal(capella.shortName, "Ellie");
    const before = systemPromptFor(capella, "en", agents);
    assert.doesNotMatch(before, /own short names/);
    useShortNames(() => [
      { name: "Elle", id: "capella" },
      { name: "Big Sis", id: "yuri" },
    ]);
    try {
      assert.equal(capella.shortName, "Elle");
      assert.match(systemPromptFor(capella, "en", agents), /^You are Elle \(Capella is your full name/m);
      const nef = systemPromptFor(agents.get("nef")!, "en", agents);
      assert.match(nef, /`capella` — Capella \(Elle\)/);
      assert.match(nef, /The owner's own short names for the cast: Yuri “Big Sis” \(the notes above say Yuri\), Capella “Elle” \(the notes above say Ellie\)/);
      assert.deepEqual(parseHandoffDirective("Elle's on it.\nsummon elle tidy the list").action, {
        type: "summon",
        agentId: "capella",
        reason: "tidy the list",
      });
      assert.deepEqual(parseHandoffDirective("summon big sis check the plan").action, { type: "summon", agentId: "yuri", reason: "check the plan" });
      assert.deepEqual(parseHandoffDirective("summon amy check the plan").action, { type: "summon", agentId: "amethyst", reason: "check the plan" });
    } finally {
      useShortNames(() => []);
    }
    assert.equal(capella.shortName, "Ellie");
    assert.equal(parseHandoffDirective("summon bob do it").action, null);
  });

  it("are kept under name.<id>, with a nickname in the key read as her id", () => {
    assert.equal(normalizeMemoryKey("name.capella"), "name.capella");
    assert.equal(normalizeMemoryKey("Name.Ellie"), "name.capella");
    assert.equal(normalizeMemoryKey("name"), "name");
  });
});
