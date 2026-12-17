import { beforeEach, describe, expect, it } from "vitest";
import { hintDue, hintHover, hintPatted, readHint } from "./touchHint.ts";

const store = new Map<string, string>();
beforeEach(() => {
  store.clear();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  };
});

describe("touch hint", () => {
  it("shows on the first three hovers, then never again", () => {
    let state = readHint();
    const shown: boolean[] = [];
    for (let i = 0; i < 5; i += 1) {
      const step = hintHover(state);
      state = step.state;
      shown.push(step.show);
    }
    expect(shown).toEqual([true, true, true, false, false]);
    // Remembered on this device.
    expect(hintDue(readHint())).toBe(false);
  });

  it("stops at the first pat", () => {
    let state = hintHover(readHint()).state;
    state = hintPatted(state);
    expect(hintHover(state).show).toBe(false);
    expect(readHint()).toEqual({ hovers: 1, patted: true });
  });

  it("reads a broken store as new", () => {
    store.set("nef.touchHint", "{not json");
    expect(readHint()).toEqual({ hovers: 0, patted: false });
  });
});
