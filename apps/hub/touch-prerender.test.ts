import { describe, expect, it } from "vitest";
import { AGENT_IDS } from "./agents.ts";
import { touchClipId, type TouchClip } from "./stage-touch.ts";
import { createTouchPrerender, modelFor, touchClipsInOrder, type PrerenderDeps } from "./touch-prerender.ts";

function harness(over: Partial<PrerenderDeps> = {}) {
  const cached = new Set<string>();
  const rendered: TouchClip[] = [];
  const listeners = new Set<() => void>();
  const deps: PrerenderDeps = {
    agents: AGENT_IDS,
    houseLocale: () => "en",
    engine: () => "qwen",
    loadedModel: async () => "qwen",
    idle: () => true,
    cached: (clip) => cached.has(touchClipId(clip)),
    render: async (clip) => {
      rendered.push(clip);
      cached.add(touchClipId(clip));
    },
    onLive: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    room: () => ({ used: 0, max: 512 * 1024 * 1024 }),
    ...over,
  };
  return { prerender: createTouchPrerender(deps), rendered, cached, listeners, deps };
}

describe("touch pre-render", () => {
  it("asks the voice server which model is loaded once per pass, not before every clip (16 Dec)", async () => {
    let asked = 0;
    let clock = 0;
    const counted = harness({
      loadedModel: async () => {
        asked += 1;
        return "qwen";
      },
      render: async () => {
        clock += 1_000;
      },
    });
    const { prerender } = { prerender: createTouchPrerender({ ...counted.deps, now: () => clock }) };
    const result = await prerender.pass();
    expect(result.result).toBe("done");
    expect(result.rendered).toBeGreaterThan(30);
    // One second per clip: asked again only every 5 s of rendering.
    expect(asked).toBe(Math.ceil(result.rendered / 5));
  });

  it("asks again after any live render, so a pass never swaps the model the owner is trying", async () => {
    let asked = 0;
    let clips = 0;
    const live = new Set<() => void>();
    const counted = harness({
      loadedModel: async () => {
        asked += 1;
        return "qwen";
      },
      render: async () => {
        clips += 1;
        // Live speech elsewhere that finished between two clips (the pass's own clip isn't aborted by it).
        if (clips === 2) for (const listener of [...live]) listener();
      },
      onLive: (listener) => {
        live.add(listener);
        return () => live.delete(listener);
      },
    });
    const prerender = createTouchPrerender({ ...counted.deps, now: () => 0 });
    await prerender.pass();
    // The clock never moves: without the live render it would ask once.
    expect(asked).toBe(2);
  });

  it("renders every house-language line once, level one first, then has nothing left", async () => {
    const { prerender, rendered } = harness();
    const first = await prerender.pass();
    expect(first.result).toBe("done");
    expect(rendered.length).toBe(touchClipsInOrder(AGENT_IDS, "en").length);
    expect(rendered.every((clip) => clip.locale === "en")).toBe(true);
    const firstLevelTwo = rendered.findIndex((clip) => clip.level === 2);
    expect(rendered.slice(firstLevelTwo).some((clip) => clip.level === 1)).toBe(false);
    expect((await prerender.pass()).rendered).toBe(0);
  });

  it("renders Japanese only when the house speaks Japanese, and only with Irodori loaded or nothing loaded", async () => {
    const qwenLoaded = harness({ houseLocale: () => "jp", loadedModel: async () => "qwen" });
    expect((await qwenLoaded.prerender.pass()).result).toBe("busy");
    expect(qwenLoaded.rendered).toHaveLength(0);
    const irodori = harness({ houseLocale: () => "jp", loadedModel: async () => "irodori" });
    expect((await irodori.prerender.pass()).result).toBe("done");
    expect(irodori.rendered.every((clip) => clip.locale === "jp")).toBe(true);
    const none = harness({ loadedModel: async () => null });
    expect((await none.prerender.pass()).result).toBe("done");
    expect(modelFor("en")).toBe("qwen");
  });

  it("never swaps models, never renders while a turn runs, never on a paid voice, never past a full cache", async () => {
    for (const over of [
      { loadedModel: async () => "design" },
      { loadedModel: async () => undefined },
      { idle: () => false },
    ] satisfies Partial<PrerenderDeps>[]) {
      const { prerender, rendered } = harness(over);
      expect((await prerender.pass()).result).toBe("busy");
      expect(rendered).toHaveLength(0);
    }
    const paid = harness({ engine: () => "elevenlabs" });
    expect((await paid.prerender.pass()).result).toBe("skipped");
    const full = harness({ room: () => ({ used: 95, max: 100 }) });
    expect((await full.prerender.pass()).result).toBe("full");
    expect(full.rendered).toHaveLength(0);
  });

  it("gives way when a live render starts mid-clip", async () => {
    const listeners = new Set<() => void>();
    let calls = 0;
    const { prerender } = harness({
      onLive: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      render: (_clip, signal) =>
        new Promise((_done, fail) => {
          calls += 1;
          signal.addEventListener("abort", () => fail(new Error("stopped")));
          // A reply starts speaking.
          queueMicrotask(() => listeners.forEach((listener) => listener()));
        }),
    });
    const result = await prerender.pass();
    expect(result).toEqual({ result: "busy", rendered: 0 });
    expect(calls).toBe(1);
    expect(listeners.size).toBe(0);
  });

  it("keeps passing until stopped", async () => {
    const waits: number[] = [];
    let passes = 0;
    const h = harness({
      idle: () => passes++ > 0,
      sleep: async (ms) => {
        waits.push(ms);
        if (waits.length > 3) h.prerender.stop();
      },
    });
    h.prerender.start({ firstDelayMs: 1, busyRetryMs: 2, doneRetryMs: 3 });
    await new Promise((r) => setTimeout(r, 30));
    expect(waits.slice(0, 3)).toEqual([1, 2, 3]);
    expect(h.rendered.length).toBeGreaterThan(0);
  });
});
