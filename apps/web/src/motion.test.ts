import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { approach, blinkWeight, GROOVE_BEAT_HZ, musicGroove, nextBlinkIn, profileFor } from "./motion.ts";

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

  it("eases toward a target regardless of frame rate", () => {
    const fast = approach(approach(0, 1, 8, 1 / 120), 1, 8, 1 / 120);
    const slow = approach(0, 1, 8, 1 / 60);
    assert.ok(Math.abs(fast - slow) < 1e-9);
  });

  it("sways and bobs to music only while it plays, gently", () => {
    assert.deepEqual(musicGroove(1.23, 0, 1), { sway: 0, hop: 0, tilt: 0 });
    let maxSway = 0;
    let maxHop = 0;
    for (let t = 0; t < 4; t += 0.01) {
      const g = musicGroove(t, 1, 1.6);
      maxSway = Math.max(maxSway, Math.abs(g.sway));
      maxHop = Math.max(maxHop, g.hop);
      assert.ok(g.hop >= 0, "the bob only lifts her");
    }
    assert.ok(maxSway > 0.5 && maxSway <= 0.72, `sway stays small (${maxSway})`);
    assert.ok(maxHop > 0.4 && maxHop <= 0.55, `bob stays small (${maxHop})`);
    // On the beat she's at the bottom of the bob.
    assert.ok(musicGroove(1 / GROOVE_BEAT_HZ, 1, 1).hop < 1e-9);
    // Half the amount, half the movement.
    assert.ok(Math.abs(musicGroove(0.2, 0.5, 1).sway * 2 - musicGroove(0.2, 1, 1).sway) < 1e-9);
  });
});
