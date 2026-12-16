import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { entryScript, lazyPanel, pageIsStale } from "./lazyPanel.tsx";

const page = (hash: string) =>
  `<!doctype html><html><head><script type="module" crossorigin src="/assets/main-${hash}.js"></script></head><body></body></html>`;

describe("lazy panels", () => {
  it("reads the page's entry script", () => {
    assert.equal(entryScript(page("abc")), "/assets/main-abc.js");
    assert.equal(entryScript("<script src='/x.js'></script>"), null);
  });

  it("reloads only when a newer build replaced this page's chunks", async () => {
    assert.equal(await pageIsStale(async () => page("new"), "/assets/main-old.js"), true);
    assert.equal(await pageIsStale(async () => page("old"), "/assets/main-old.js"), false);
    // The hub down: try the import again rather than reloading into an error.
    assert.equal(
      await pageIsStale(async () => {
        throw new Error("offline");
      }, "/assets/main-old.js"),
      false,
    );
  });

  it("imports again after reload, and preloads when asked", async () => {
    let loads = 0;
    const load = async () => {
      loads += 1;
      return () => null;
    };
    const Panel = lazyPanel(load, { preload: true });
    assert.equal(loads, 1);
    Panel.reload();
    assert.equal(loads, 1); // the fresh import starts when it renders
    const Quiet = lazyPanel(load);
    assert.equal(loads, 1);
    assert.equal(typeof Quiet.reload, "function");
  });
});
