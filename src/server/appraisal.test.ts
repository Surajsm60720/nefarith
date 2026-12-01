import assert from "node:assert/strict";
import { describe, it } from "vitest";
import {
  APPRAISAL_MODEL,
  appraisalMessage,
  createAppraiser,
  heuristicMood,
  parseAppraisal,
  recentLines,
  type CreateMessage,
} from "./appraisal.ts";
import { MOODS } from "./mood.ts";

const input = (agentId: string, ownerText: string) => ({
  agentId,
  shortName: agentId,
  ownerText,
  recent: [],
});

describe("heuristicMood", () => {
  it("laughs at a corny joke, louder for Sunny, drier for Nef", () => {
    const joke = "What do you call a bear with no teeth? A gummy bear.";
    assert.equal(heuristicMood("yuri", joke).mood, "laughing");
    assert.ok(heuristicMood("sonora", joke).intensity > heuristicMood("nef", joke).intensity);
    assert.equal(heuristicMood("capella", "Why don't skeletons fight each other? They don't have the guts.").mood, "laughing");
    assert.equal(heuristicMood("nef", "Why is the build red?").mood, "neutral", "a plain question is not a joke");
  });

  it("meets a romantic line with affection in each companion's way", () => {
    const line = "You look really cute when you're concentrating, you know.";
    assert.equal(heuristicMood("capella", line).mood, "tsundere");
    assert.equal(heuristicMood("amethyst", line).mood, "flustered");
    assert.equal(heuristicMood("sonora", "Go on a date with me?").mood, "happy");
    for (const id of ["nef", "yuri", "capella", "amethyst", "sonora"]) {
      assert.notEqual(heuristicMood(id, line).mood, "neutral", id);
      assert.notEqual(heuristicMood(id, line).mood, "angry", id);
    }
  });

  it("keeps tsundere for Ellie only", () => {
    const praise = "You're honestly the most reliable person I know.";
    assert.equal(heuristicMood("capella", praise).mood, "tsundere");
    for (const id of ["nef", "yuri", "amethyst", "sonora"]) assert.notEqual(heuristicMood(id, praise).mood, "tsundere");
  });

  it("gets jealous when the owner is fond of another companion, not of herself", () => {
    const fond = "Sunny sorted my whole to-do list in ten minutes today. She's so fast, I love her.";
    const ellie = heuristicMood("capella", fond);
    assert.equal(ellie.mood, "jealous");
    assert.ok(ellie.intensity >= 0.6, "Sunny is Ellie's rival");
    assert.notEqual(heuristicMood("sonora", fond).mood, "jealous");
  });

  it("reads fear, grief and sadness", () => {
    assert.equal(heuristicMood("nef", "There's a weird scratching noise in the wall and I'm home alone.").mood, "scared");
    assert.equal(heuristicMood("nef", "My grandma's in hospital.").mood, "heartbroken");
    assert.equal(heuristicMood("yuri", "I don't really feel like doing anything. Everything feels grey.").mood, "whisper");
  });

  it("stays neutral for plain jobs and empty input", () => {
    assert.equal(heuristicMood("capella", "Rename the twelve invoice PDFs in Downloads by date.").mood, "neutral");
    assert.equal(heuristicMood("nef", "   ").mood, "neutral");
  });
});

describe("parseAppraisal", () => {
  it("reads the structured answer and rejects anything else", () => {
    assert.deepEqual(parseAppraisal('{"mood":"flustered","intensity":0.7}'), { mood: "flustered", intensity: 0.7 });
    assert.deepEqual(parseAppraisal('{"mood": "happy", "intensity": 0.5}'), { mood: "happy", intensity: 0.5 });
    assert.equal(parseAppraisal('{"mood":"ecstatic","intensity":1}'), null);
    assert.equal(parseAppraisal("happy 0.5"), null);
  });
});

describe("appraisalMessage and recentLines", () => {
  it("names the companion, her friendship and the lines before the owner's newest message", () => {
    const history = [
      { role: "user" as const, content: "old", agent_id: null },
      { role: "user" as const, content: "hey", agent_id: null },
      { role: "assistant" as const, content: "Hmph. What.", agent_id: "capella" },
      { role: "user" as const, content: "you're cute", agent_id: null },
    ];
    const recent = recentLines(history, { capella: "Ellie" });
    assert.deepEqual(recent, [
      { speaker: "Owner", text: "hey" },
      { speaker: "Ellie", text: "Hmph. What." },
    ]);
    const message = appraisalMessage({ agentId: "capella", shortName: "Ellie", ownerText: "you're cute", recent, friendship: "guarded" });
    assert.match(message, /Companion: Ellie \(id capella\)/);
    assert.match(message, /Friendship: guarded/);
    assert.match(message, /Ellie: Hmph\. What\./);
    assert.match(message, /Owner's new message: you're cute$/);
  });
});

describe("createAppraiser", () => {
  it("asks Haiku for a structured mood with thinking off, and maps tsundere off Ellie", async () => {
    let body: Record<string, unknown> = {};
    let options: { timeout: number; maxRetries: number } | null = null;
    const createMessage: CreateMessage = async (b, o) => {
      body = b;
      options = o;
      return {
        content: [{ type: "text", text: '{"mood":"tsundere","intensity":0.9}' }],
        usage: { input_tokens: 40, output_tokens: 20, cache_read_input_tokens: 900 },
      };
    };
    const appraise = createAppraiser({ createMessage, ownCache: false });
    const yuri = await appraise(input("yuri", "you're so pretty"));
    assert.deepEqual([yuri.mood, yuri.intensity, yuri.source], ["flustered", 0.9, "model"]);
    const ellie = await appraise(input("capella", "you're so pretty"));
    assert.equal(ellie.mood, "tsundere");
    assert.equal(body.model, APPRAISAL_MODEL);
    assert.deepEqual(body.thinking, { type: "disabled" });
    const format = (body.output_config as { format: { type: string; schema: { properties: { mood: { enum: string[] } } } } }).format;
    assert.equal(format.type, "json_schema");
    assert.deepEqual(format.schema.properties.mood.enum, [...MOODS]);
    assert.equal(typeof body.system, "string", "a gateway adds its own cache markers");
    assert.equal(options!.maxRetries, 0);
    assert.ok(ellie.estimatedUsd != null && ellie.estimatedUsd > 0);
  });

  it("marks the stable system prompt for caching on direct calls", async () => {
    let system: unknown;
    const appraise = createAppraiser({
      ownCache: true,
      createMessage: async (b) => {
        system = b.system;
        return { content: [{ type: "text", text: '{"mood":"happy","intensity":0.4}' }] };
      },
    });
    await appraise(input("nef", "thanks"));
    assert.deepEqual((system as { cache_control: unknown }[])[0]?.cache_control, { type: "ephemeral" });
  });

  it("falls back to the heuristic when the model is slow, fails, refuses or answers nonsense", async () => {
    const slow = createAppraiser({
      timeoutMs: 20,
      ownCache: false,
      createMessage: (_b, o) =>
        new Promise((_resolve, reject) => o.signal.addEventListener("abort", () => reject(new Error("aborted")))),
    });
    const started = Date.now();
    const timedOut = await slow(input("sonora", "Why did the chicken cross the road? Pun incoming."));
    assert.equal(timedOut.source, "heuristic");
    assert.equal(timedOut.mood, "laughing");
    assert.match(timedOut.fallbackReason ?? "", /timeout/);
    assert.ok(Date.now() - started < 500);

    const failing = createAppraiser({ ownCache: false, createMessage: async () => Promise.reject(new Error("529 overloaded")) });
    assert.equal((await failing(input("capella", "I love you"))).mood, "tsundere");

    const refused = createAppraiser({
      ownCache: false,
      createMessage: async () => ({ content: [], stop_reason: "refusal" }),
    });
    assert.equal((await refused(input("nef", "hi"))).fallbackReason, "refusal");

    const garbled = createAppraiser({
      ownCache: false,
      createMessage: async () => ({ content: [{ type: "text", text: "I feel great!" }] }),
    });
    assert.equal((await garbled(input("nef", "hi"))).source, "heuristic");

    const keyless = createAppraiser({ ownCache: false, createMessage: null });
    assert.equal((await keyless(input("nef", "hi"))).fallbackReason, "no API key");
  });
});
