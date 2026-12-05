import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { createMacResults } from "./mac-results.ts";

describe("waiting for the Mac", () => {
  it("gives an action queued behind opens longer before calling it unanswered", async () => {
    const results = createMacResults(40, 40);
    const started = Date.now();
    const alone = results.track();
    const behindTwo = results.track(2);
    assert.equal(await alone.result, null);
    const aloneAt = Date.now() - started;
    // Still waiting when the first gave up: a report now is taken.
    assert.ok(results.report({ id: behindTwo.id, status: "done" }));
    assert.deepEqual(await behindTwo.result, { id: behindTwo.id, status: "done" });
    assert.ok(aloneAt >= 35);
    assert.equal(results.resultOf(behindTwo.id)?.status, "done");
  });
  it("forgets nothing it's waiting for, and nothing it wasn't", async () => {
    const results = createMacResults(20);
    const tracked = results.track();
    assert.equal(results.report({ id: "00000000-0000-4000-8000-000000000000", status: "done" }), false);
    assert.equal(await tracked.result, null);
    assert.equal(results.report({ id: tracked.id, status: "failed" }), false);
  });
});
