import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { planThinking } from "./anthropic.ts";

describe("planThinking", () => {
  it("skips thinking for casual chat on fast agents", () => {
    assert.deepEqual(planThinking({ deep: false, latestUserText: "hey how are you" }), { mode: "off" });
  });
  it("thinks lightly when a fast agent gets real work", () => {
    assert.deepEqual(planThinking({ deep: false, latestUserText: "fix this\n```ts\nx\n```" }), { mode: "light" });
    assert.deepEqual(planThinking({ deep: false, latestUserText: "a".repeat(401) }), { mode: "light" });
  });
  it("thinks lightly when asked to, even for chat", () => {
    assert.deepEqual(planThinking({ deep: false, latestUserText: "you're amazing", light: true }), { mode: "light" });
    assert.deepEqual(planThinking({ deep: true, latestUserText: "hi", light: true }), { mode: "full" });
  });
  it("thinks fully on deep agents and long sessions", () => {
    assert.deepEqual(planThinking({ deep: true, latestUserText: "hi" }), { mode: "full" });
  });
});

describe("marksOwnCache", () => {
  it("marks only direct API calls", async () => {
    const { marksOwnCache } = await import("./anthropic.ts");
    assert.equal(marksOwnCache("https://api.anthropic.com"), true);
    assert.equal(marksOwnCache("https://gateway.example:18317"), false);
    assert.equal(marksOwnCache("not a url"), false);
  });
});

describe("withCacheBreakpoint", () => {
  it("marks the last stable message, so the per-turn hub lines after it stay out of the cache key", async () => {
    const { withCacheBreakpoint } = await import("./anthropic.ts");
    const marked = withCacheBreakpoint([
      { role: "user" as const, content: "hi" },
      { role: "assistant" as const, content: "Mm. Hey." },
      { role: "user" as const, content: "how's it going" },
    ]);
    assert.equal(marked[0]?.content, "hi");
    assert.deepEqual(marked[2]?.content, [{ type: "text", text: "how's it going", cache_control: { type: "ephemeral" } }]);
  });
});

describe("thinkingOff", () => {
  it("never sends disabled to a model that rejects it", async () => {
    const { thinkingOff, thinkingFields } = await import("./anthropic.ts");
    assert.deepEqual(thinkingOff("claude-haiku-5-5"), { thinking: { type: "disabled" } });
    assert.deepEqual(thinkingOff("claude-haiku-4-5"), { thinking: { type: "disabled" } });
    assert.deepEqual(thinkingOff("claude-sonnet-5"), { thinking: { type: "disabled" } });
    assert.deepEqual(thinkingOff("claude-sonnet-5-5"), { thinking: { type: "between_tools" } });
    assert.deepEqual(thinkingOff("anthropic.claude-sonnet-5-5"), { thinking: { type: "between_tools" } });
    for (const model of ["claude-opus-5-5", "claude-opus-5", "claude-fable-5-2", "claude-mythos-5-2", "some-future-model"]) {
      assert.deepEqual(thinkingOff(model), { output_config: { effort: "low" } }, model);
    }
    assert.deepEqual(thinkingFields({ mode: "off" }, "claude-sonnet-5-5"), { thinking: { type: "between_tools" } });
    assert.deepEqual(thinkingFields({ mode: "light" }, "claude-sonnet-5-5"), { output_config: { effort: "low" } });
    assert.deepEqual(thinkingFields({ mode: "full" }, "claude-sonnet-5-5"), {});
  });
});
