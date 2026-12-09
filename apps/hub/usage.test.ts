import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { estimateUsd, formatUsageLine, summarizeDaily } from "./usage.ts";

describe("usage helpers", () => {
  it("estimates Haiku cost from token counts", () => {
    const usd = estimateUsd("claude-haiku-5-5", [{ input: 8000, output: 500, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 }]);
    assert.ok(usd != null);
    assert.ok(Math.abs(usd! - 0.00105) < 0.00001);
  });

  it("formats a compact log line", () => {
    const line = formatUsageLine({
      id: "1",
      created_at: new Date().toISOString(),
      kind: "llm",
      thread_id: "t",
      message_id: "m",
      agent_id: "nef",
      provider: "anthropic",
      model: "claude-haiku-5-5",
      ok: 1,
      latency_ms: 420,
      ttft_ms: 180,
      input_tokens: 100,
      output_tokens: 40,
      chars: 12,
      detail: "reply 12 chars",
      meta: null,
    });
    assert.match(line, /\[usage\] llm ok nef/);
    assert.match(line, /420ms/);
    assert.match(line, /tok=100\/40/);
  });

  it("summarizes a day of mixed events", () => {
    const summary = summarizeDaily([
      {
        kind: "llm",
        ok: 1,
        latency_ms: 100,
        input_tokens: 1000,
        output_tokens: 100,
        chars: 20,
        model: "claude-haiku-5-5",
      },
      {
        kind: "tts",
        ok: 1,
        latency_ms: 800,
        input_tokens: null,
        output_tokens: null,
        chars: 40,
        model: "af_heart",
      },
      {
        kind: "handoff",
        ok: 1,
        latency_ms: null,
        input_tokens: null,
        output_tokens: null,
        chars: null,
        model: null,
      },
    ]);
    assert.equal(summary.llmTurns, 1);
    assert.equal(summary.ttsCalls, 1);
    assert.equal(summary.handoffs, 1);
    assert.equal(summary.inputTokens, 1000);
    assert.equal(summary.ttsChars, 40);
  });
});
