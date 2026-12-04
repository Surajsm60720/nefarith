import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { drawMark, energy, glowFor, type MarkContext } from "./presenceMark.ts";

/** Records which drawing calls a mark makes, so the shape per state can be checked without a canvas. */
function recorder() {
  const calls: string[] = [];
  const gc = {
    globalAlpha: 1,
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    lineCap: "butt",
    lineJoin: "miter",
    beginPath: () => calls.push("begin"),
    moveTo: () => calls.push("move"),
    lineTo: () => calls.push("line"),
    stroke: () => calls.push("stroke"),
    fill: () => calls.push("fill"),
    arc: () => calls.push("arc"),
    roundRect: () => calls.push("rect"),
  } as unknown as MarkContext;
  return { gc, calls };
}

const count = (calls: string[], name: string) => calls.filter((c) => c === name).length;

describe("the presence mark (port of ListeningStyles)", () => {
  it("keeps the Swift energy formulas", () => {
    assert.equal(energy("idle", 1, 3), 0.08);
    assert.equal(energy("listening", 0, 0), 0.16);
    assert.equal(energy("listening", 1, 0), 1);
    assert.equal(energy("listening", 4, 0), 1);
    assert.ok(Math.abs(energy("thinking", 0, 0) - 0.18) < 1e-9);
    const speaking = energy("speaking", 0, 0);
    assert.ok(Math.abs(speaking - (0.25 + 0.6 * Math.abs(Math.sin(1.2)) * 0.35)) < 1e-9);
  });

  it("draws three ribbons resting and listening, five bars speaking, six lights thinking", () => {
    for (const phase of ["idle", "listening"] as const) {
      const { gc, calls } = recorder();
      drawMark(gc, 26, 18, 0.6, energy(phase, 0.5, 0.6), phase, "#6FC7C1");
      assert.equal(count(calls, "stroke"), 3);
      assert.equal(count(calls, "line"), 3 * 48);
    }
    const bars = recorder();
    drawMark(bars.gc, 26, 18, 1, 0.5, "speaking", "#6FC7C1");
    assert.equal(count(bars.calls, "rect"), 5);
    const lights = recorder();
    drawMark(lights.gc, 26, 18, 1, 0.2, "thinking", "#6FC7C1");
    assert.equal(count(lights.calls, "arc"), 12);
  });

  it("uses each companion's glow from the design system", () => {
    assert.equal(glowFor("nef", "#0a5c5c"), "#6FC7C1");
    assert.equal(glowFor("sonora", "#c47820"), "#FFC163");
    assert.match(glowFor("someone", "#123456"), /color-mix/);
  });
});
