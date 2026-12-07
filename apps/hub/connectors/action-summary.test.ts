import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { actionSummary } from "./gateway.ts";

describe("actionSummary", () => {
  it("drops parameter notes and what it returns", () => {
    assert.equal(actionSummary('Any weather question. params {"place"?: a town}. Returns `say`.'), "Any weather question.");
    assert.equal(actionSummary("Air quality and pollen: AQI, PM2.5. params {\"place\"?}."), "Air quality and pollen: AQI, PM2.5.");
  });

  it("speaks to the owner as you", () => {
    assert.equal(actionSummary("What needs the owner: PRs where the owner's review is requested."), "What needs you: PRs where your review is requested.");
  });

  it("keeps a plain description as it is", () => {
    assert.equal(actionSummary("What they're watching now: title, progress."), "What they're watching now: title, progress.");
  });
});
