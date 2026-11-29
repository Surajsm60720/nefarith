import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { approach, blinkWeight, moodPosture, nextBlinkIn, profileFor } from "./motion.ts";

describe("motion", () => {
  it("gives each companion a distinct bearing", () => {
    assert.ok(profileFor("sonora").energy > profileFor("amethyst").energy);
    assert.ok(profileFor("amethyst").chin < 0, "Amy holds her chin down");
    assert.ok(profileFor("capella").chin > 0, "Ellie keeps her chin up");
    assert.ok(profileFor("yuri").glance < profileFor("amethyst").glance, "Yuri's gaze is steadier");
    assert.equal(profileFor("unknown").energy, 1);
  });

  it("blinks fast and fully", () => {
    assert.equal(blinkWeight(0, 0), 0);
    assert.equal(blinkWeight(0.06, 0), 1);
    assert.ok(blinkWeight(0.1, 0) > 0 && blinkWeight(0.1, 0) < 1);
    assert.equal(blinkWeight(0.2, 0), 0);
    assert.equal(nextBlinkIn(4, () => 0.05), 0.22);
    assert.equal(nextBlinkIn(4, () => 0.5), 4);
  });

  it("shifts posture with mood", () => {
    assert.ok(moodPosture("concerned").chin < 0);
    assert.ok(moodPosture("bright").energy > 1);
  });

  it("eases toward a target regardless of frame rate", () => {
    const fast = approach(approach(0, 1, 8, 1 / 120), 1, 8, 1 / 120);
    const slow = approach(0, 1, 8, 1 / 60);
    assert.ok(Math.abs(fast - slow) < 1e-9);
  });
});
