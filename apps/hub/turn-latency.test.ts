import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { riskElsewhere, type ChatTurn } from "./care.ts";
import { appsNamed } from "./mac-commands.ts";
import { createTurnTrace } from "./turn-trace.ts";
import { warmTurnPath } from "./turn-warm.ts";

describe("turn latency", () => {
  it("marks each phase once, from the turn's start", () => {
    let now = 100;
    const trace = createTurnTrace(100, () => now);
    now = 103;
    trace.mark("context");
    now = 1100;
    trace.mark("firstText");
    now = 1500;
    trace.mark("firstText");
    trace.mark("firstSentence");
    assert.deepEqual(trace.phases(), { context: 3, firstText: 1000, firstSentence: 1400 });
    assert.equal(trace.line(), "context=3 firstText=1000 firstSentence=1400");
  });

  it("reads another chat for risk once per new message there", () => {
    const at = new Date().toISOString();
    const chat: ChatTurn[] = [{ role: "user", text: "I want to end it all tonight", at }];
    let reads = 0;
    const messagesOf = () => {
      reads += 1;
      return chat;
    };
    const id = `risk-${Math.random()}`;
    const first = riskElsewhere([{ id, last_active_at: at }], messagesOf, "here", new Date());
    assert.ok(first);
    assert.equal(riskElsewhere([{ id, last_active_at: at }], messagesOf, "here", new Date()), first);
    assert.equal(reads, 1);
    const later = new Date(Date.parse(at) + 1000).toISOString();
    chat.push({ role: "user", text: "ok", at: later });
    riskElsewhere([{ id, last_active_at: later }], messagesOf, "here", new Date());
    assert.equal(reads, 2);
  });

  it("names the same apps on every call with its patterns kept", () => {
    const apps = ["Google Chrome", "TextEdit", "Visual Studio Code"];
    for (let i = 0; i < 2; i += 1) {
      assert.deepEqual(appsNamed("open chrome and text edit, then vs code", apps), ["Google Chrome", "TextEdit", "Visual Studio Code"]);
      assert.deepEqual(appsNamed("what's for dinner", apps), []);
    }
  });

  it("warms the turn path without touching anything", () => {
    warmTurnPath({ threads: () => [], messagesOf: () => [], apps: () => ["Safari", "Notes"] });
  });
});
