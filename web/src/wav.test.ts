import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { concat, downsample, encodeWav, rms } from "./wav.ts";

describe("encodeWav", () => {
  it("writes a 16 kHz mono 16-bit PCM header the voice server accepts", () => {
    const wav = encodeWav(new Float32Array([0, 0.5, -0.5, 1, -1, 2]));
    const view = new DataView(wav);
    const text = (offset: number) => String.fromCharCode(...new Uint8Array(wav, offset, 4));
    assert.equal(wav.byteLength, 44 + 12);
    assert.equal(text(0), "RIFF");
    assert.equal(view.getUint32(4, true), 36 + 12);
    assert.equal(text(8), "WAVE");
    assert.equal(text(12), "fmt ");
    assert.equal(view.getUint16(20, true), 1);
    assert.equal(view.getUint16(22, true), 1);
    assert.equal(view.getUint32(24, true), 16_000);
    assert.equal(view.getUint32(28, true), 32_000);
    assert.equal(view.getUint16(34, true), 16);
    assert.equal(text(36), "data");
    assert.equal(view.getUint32(40, true), 12);
    const samples = [0, 1, 2, 3, 4, 5].map((i) => view.getInt16(44 + i * 2, true));
    // Full scale both ways, and out-of-range input clipped.
    assert.deepEqual(samples, [0, 16383, -16384, 32767, -32768, 32767]);
  });
});

describe("downsample", () => {
  it("takes 48 kHz to 16 kHz by averaging each span of three", () => {
    const out = downsample(new Float32Array([0.3, 0.3, 0.3, -0.6, 0, 0, 1, 1, 1]), 48_000);
    assert.equal(out.length, 3);
    assert.ok(Math.abs(out[0]! - 0.3) < 1e-6);
    assert.ok(Math.abs(out[1]! + 0.2) < 1e-6);
    assert.ok(Math.abs(out[2]! - 1) < 1e-6);
  });

  it("handles a fractional ratio like 44.1 kHz and keeps the duration", () => {
    const second = new Float32Array(44_100).fill(0.25);
    const out = downsample(second, 44_100);
    assert.equal(out.length, 16_000);
    assert.ok(out.every((s) => Math.abs(s - 0.25) < 1e-6));
  });

  it("filters out a tone above the new Nyquist", () => {
    // 12 kHz at 48 kHz would alias into the speech band; averaging mutes it.
    const tone = Float32Array.from({ length: 4800 }, (_, i) => Math.sin((2 * Math.PI * 12_000 * i) / 48_000));
    assert.ok(rms(downsample(tone, 48_000)) < 0.4 * rms(tone));
  });

  it("passes 16 kHz through unchanged", () => {
    assert.deepEqual([...downsample(new Float32Array([0.1, 0.2]), 16_000)].map((s) => s.toFixed(2)), ["0.10", "0.20"]);
  });
});

describe("concat and rms", () => {
  it("joins chunks in order and measures loudness", () => {
    assert.deepEqual([...concat([new Float32Array([1, 2]), new Float32Array([3])])], [1, 2, 3]);
    assert.equal(rms(new Float32Array([0.5, -0.5])), 0.5);
    assert.equal(rms(new Float32Array()), 0);
  });
});
