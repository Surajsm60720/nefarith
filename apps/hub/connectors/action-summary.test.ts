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

  it("means the owner by they and their, but not a thing's own figures", () => {
    assert.equal(actionSummary("What they're watching now, their score. Their list."), "What you're watching now, your score. Your list.");
    assert.equal(actionSummary("Issues assigned to them."), "Issues assigned to you.");
    assert.equal(actionSummary("Top processes, with their CPU use."), "Top processes, with their CPU use.");
    assert.equal(actionSummary("Runs and how long they took."), "Runs and how long they took.");
  });

  it("drops instructions meant for her", () => {
    assert.equal(actionSummary("Add an event (read back, then only after their yes). Give its title now and the day."), "Add an event (asks you first).");
    assert.equal(actionSummary("Busiest processes right now. Inputs: by cpu or memory."), "Busiest processes right now.");
  });

  it("reads naturally after the rewrites", () => {
    assert.equal(actionSummary("The graph the owner sees: panels by title."), "The graph you see: panels by title.");
    assert.equal(actionSummary('Call this first for any number in plain words; no names needed. params {"query"}.'), "Any number in plain words; no names needed.");
    assert.equal(actionSummary("How many monitors are up. `say` is one sentence to say."), "How many monitors are up.");
    assert.equal(actionSummary("Uptime and disk (from node_exporter; `note` says when missing)."), "Uptime and disk.");
  });

  it("keeps a plain description as it is", () => {
    assert.equal(actionSummary("Weather by the hour: rain and wind."), "Weather by the hour: rain and wind.");
  });
});
