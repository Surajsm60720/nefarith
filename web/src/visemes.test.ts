import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { f1f2, visemesFor, vowelBlend } from "./visemes.ts";

/**
 * A synthetic sung vowel: a glottal pulse train at `pitch` through three
 * formant resonators — the classic source-filter model of the voice.
 */
function vowel(f1: number, f2: number, f3 = 2900, pitch = 220, rate = 48000, ms = 43): Float32Array {
  const n = Math.round((rate * ms) / 1000);
  const source = new Float32Array(n);
  const period = Math.round(rate / pitch);
  for (let i = 0; i < n; i += period) source[i] = 1;
  let out = source;
  for (const [f, bw] of [
    [f1, 80],
    [f2, 110],
    [f3, 160],
  ] as const) {
    const r = Math.exp((-Math.PI * bw) / rate);
    const c = 2 * r * Math.cos((2 * Math.PI * f) / rate);
    const next = new Float32Array(n);
    for (let i = 0; i < n; i += 1) next[i] = out[i]! + c * (next[i - 1] ?? 0) - r * r * (next[i - 2] ?? 0);
    out = next;
  }
  let peak = 0;
  for (const v of out) peak = Math.max(peak, Math.abs(v));
  for (let i = 0; i < n; i += 1) out[i] = (out[i]! / peak) * 0.3;
  return out;
}

const top = (shape: Record<string, number>) => Object.entries(shape).sort((a, b) => b[1] - a[1])[0]![0];

describe("vowel shapes from the voice", () => {
  it("finds the first two formants of a synthetic vowel", () => {
    const found = f1f2(vowel(820, 1500), 48000);
    assert.ok(found, "voiced frame");
    assert.ok(Math.abs(found[0] - 820) < 150, `F1 ${found[0]}`);
    assert.ok(Math.abs(found[1] - 1500) < 250, `F2 ${found[1]}`);
  });

  it("tells the five vowels apart", () => {
    const cases: Array<[number, number, string]> = [
      [850, 1550, "aa"],
      [330, 2700, "ih"],
      [380, 1250, "ou"],
      [520, 2250, "ee"],
      [540, 950, "oh"],
    ];
    for (const [f1, f2, expected] of cases) {
      const { open, shape } = visemesFor(vowel(f1, f2), 48000);
      assert.ok(open > 0.5, `${expected} should open the mouth`);
      assert.equal(top(shape), expected, `F1 ${f1} F2 ${f2} → ${JSON.stringify(shape)}`);
    }
  });

  it("closes the mouth on silence", () => {
    const { open } = visemesFor(new Float32Array(2048), 48000);
    assert.equal(open, 0);
  });

  it("blends neighbouring vowels instead of snapping", () => {
    const between = vowelBlend(680, 1900); // between "aa" and "ee"
    assert.ok(between.aa > 0.15 && between.ee > 0.15, JSON.stringify(between));
  });
});
