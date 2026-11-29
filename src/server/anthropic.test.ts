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
