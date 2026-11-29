import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { loadAgents, voiceFor } from "./agents.ts";
import { loadConfig } from "./config.ts";
import { segmentsFor } from "./delivery.ts";

describe("segmentsFor", () => {
  const agents = loadAgents(loadConfig().root);
  const capella = agents.get("capella")!;
  const profile = voiceFor(capella, "en");

  it("groups sentences by mood and carries each mood to the voice", () => {
    const sentences = JSON.stringify([
      { index: 0, emotion: "default", text: "Hmph.", charStart: 0 },
      { index: 1, emotion: "default", text: "Fine.", charStart: 6 },
      { index: 2, emotion: "bright", text: "Thanks, though.", charStart: 12 },
    ]);
    const segments = segmentsFor(capella, "en", profile, "Hmph. Fine. Thanks, though.", sentences);
    assert.equal(segments.length, 2);
    assert.equal(segments[0]?.text, "Hmph. Fine.");
    assert.equal(segments[0]?.speed, profile.speed);
    assert.match(segments[1]?.instruct ?? "", /Flustered and pleased/);
    assert.ok((segments[1]?.speed ?? 0) > profile.speed);
  });

  it("falls back to the whole message when no sentences are stored", () => {
    const segments = segmentsFor(capella, "jp", voiceFor(capella, "jp"), "べ、別に。", null);
    assert.equal(segments.length, 1);
    assert.match(segments[0]?.instruct ?? "", /Japanese/);
  });

  it("gives every companion a distinct voice design", () => {
    const bases = [...agents.values()].map((agent) => agent.design.base);
    assert.equal(new Set(bases).size, bases.length);
  });
});
