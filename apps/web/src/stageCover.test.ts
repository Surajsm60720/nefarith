import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { coveredByWindow, onCoverChange, takeCoverMessage } from "./stageCover.ts";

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
