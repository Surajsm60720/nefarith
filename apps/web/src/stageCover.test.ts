import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { coveredByWindow, onCoverChange, shouldLoadModel, takeCoverMessage } from "./stageCover.ts";

describe("stage cover", () => {
  it("follows the Mac app's covered messages and tells the stage when it changes", () => {
    let changes = 0;
    const stop = onCoverChange(() => changes++);
    assert.equal(coveredByWindow(), false);
    assert.equal(takeCoverMessage({ type: "covered", on: true }), true);
    assert.equal(coveredByWindow(), true);
    // The same state again, other messages and bad ones change nothing.
    assert.equal(takeCoverMessage({ type: "covered", on: true }), false);
    assert.equal(takeCoverMessage({ type: "talkOver", on: false }), false);
    assert.equal(takeCoverMessage({ type: "covered", on: "no" }), false);
    assert.equal(takeCoverMessage(null), false);
    assert.equal(takeCoverMessage({ type: "covered", on: false }), true);
    assert.equal(coveredByWindow(), false);
    assert.equal(changes, 2);
    stop();
  });
});

describe("loading her model from the frame loop", () => {
  const base = { wantedId: "nef", shownId: null, loadingId: null, failedId: null, outOfSight: false };

  it("loads the wanted model when it isn't shown, loading or failed", () => {
    assert.equal(shouldLoadModel(base), true);
    assert.equal(shouldLoadModel({ ...base, shownId: "nef" }), false);
    assert.equal(shouldLoadModel({ ...base, loadingId: "nef" }), false);
    assert.equal(shouldLoadModel({ ...base, failedId: "nef" }), false);
  });

  it("doesn't load again a model freed while out of sight until the stage is seen", () => {
    // Freed while hidden; a resize draws a frame while still hidden.
    assert.equal(shouldLoadModel({ ...base, outOfSight: true }), false);
    assert.equal(shouldLoadModel({ ...base, outOfSight: false }), true);
  });
});
