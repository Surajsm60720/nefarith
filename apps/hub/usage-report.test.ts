import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { requestTokens } from "./anthropic.ts";
import { MODEL_PRICES, priceId, priceRequest, priceRequests, PRICES_AS_OF } from "./pricing.ts";
import { eventCost, eventRequests, estimateUsd, tokenColumns, type UsageEventInput } from "./usage.ts";
import { dayKey, eventDetail, usageCsv, usageReport } from "./usage-report.ts";

const near = (actual: number, expected: number, what = "") => assert.ok(Math.abs(actual - expected) < 1e-12, `${what} ${actual} != ${expected}`);

describe("the price table", () => {
  it("is dated, and Haiku 5.5 is at Anthropic's published rates", () => {
    assert.match(PRICES_AS_OF, /^\d{4}-\d{2}-\d{2}$/);
    const haiku = MODEL_PRICES["claude-haiku-5-5"]!;
    assert.deepEqual(haiku.standard, { input: 0.1, output: 0.5, cacheRead: 0.01 });
    assert.deepEqual(haiku.long, { above: 100_000, card: { input: 0.5, output: 2.5, cacheRead: 0.05 } });
  });

  it("finds a model by its platform or dated id", () => {
    assert.equal(priceId("claude-haiku-5-5"), "claude-haiku-5-5");
    assert.equal(priceId("anthropic.claude-haiku-5-5"), "claude-haiku-5-5");
    assert.equal(priceId("anthropic/claude-haiku-5-5"), "claude-haiku-5-5");
    assert.equal(priceId("claude-haiku-4-5-20251001"), "claude-haiku-4-5");
    assert.equal(priceId("gpt-5.5"), null);
    assert.equal(priceId(null), null);
  });
});

describe("pricing a request, part by part", () => {
  it("Haiku 5.5 up to 100K: new input, cache read at 0.1x, 5-minute write at 1.25x, 1-hour write at 2x, output", () => {
    // 2,000 new in, 30,000 read, 1,000 written for 5 min, 4,000 for 1 h, 300 out.
    const cost = priceRequest("claude-haiku-5-5", { input: 2000, output: 300, cacheRead: 30_000, cacheWrite5m: 1000, cacheWrite1h: 4000 })!;
    near(cost.input, (2000 * 0.1) / 1e6, "input");
    near(cost.cacheRead, (30_000 * 0.01) / 1e6, "cache read");
    near(cost.cacheWrite, (1000 * 0.1 * 1.25 + 4000 * 0.1 * 2) / 1e6, "cache write");
    near(cost.cacheWrite5m, (1000 * 0.1 * 1.25) / 1e6, "5-minute write");
    near(cost.cacheWrite1h, (4000 * 0.1 * 2) / 1e6, "1-hour write");
    near(cost.output, (300 * 0.5) / 1e6, "output");
    near(cost.total, 0.0002 + 0.0003 + 0.000925 + 0.00015, "total");
    assert.equal(cost.tier, "standard");
  });

  it("Haiku 5.5 over 100K prompt tokens (new + read + written) uses the long card for every part", () => {
    const at = { input: 1000, output: 100, cacheRead: 99_000, cacheWrite5m: 0, cacheWrite1h: 0 };
    assert.equal(priceRequest("claude-haiku-5-5", at)!.tier, "standard", "exactly 100K is still the standard card");
    const over = priceRequest("claude-haiku-5-5", { ...at, cacheWrite1h: 1 })!;
    assert.equal(over.tier, "long");
    near(over.input, (1000 * 0.5) / 1e6);
    near(over.cacheRead, (99_000 * 0.05) / 1e6);
    near(over.cacheWrite, (1 * 0.5 * 2) / 1e6);
    near(over.output, (100 * 2.5) / 1e6);
  });

  it("each request of a reply is priced on its own card", () => {
    const small = { input: 500, output: 50, cacheRead: 10_000, cacheWrite5m: 0, cacheWrite1h: 0 };
    const big = { input: 500, output: 50, cacheRead: 120_000, cacheWrite5m: 0, cacheWrite1h: 0 };
    const both = priceRequests("claude-haiku-5-5", [small, big])!;
    near(both.total, priceRequest("claude-haiku-5-5", small)!.total + priceRequest("claude-haiku-5-5", big)!.total);
    assert.equal(both.tier, "mixed");
  });

  it("batch requests are half price", () => {
    const request = { input: 1000, output: 1000, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 };
    near(priceRequest("claude-haiku-5-5", { ...request, batch: true })!.total, priceRequest("claude-haiku-5-5", request)!.total / 2);
  });

  it("no price for a model it doesn't know", () => {
    assert.equal(priceRequest("gpt-5.5", { input: 1, output: 1, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 }), null);
    assert.equal(estimateUsd("llama3", [{ input: 1, output: 1, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 }]), null);
  });
});

describe("reading Anthropic's usage block", () => {
  it("takes the cache lifetime split when the API gives it", () => {
    const tokens = requestTokens(
      { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100, cache_creation_input_tokens: 70, cache_creation: { ephemeral_5m_input_tokens: 20, ephemeral_1h_input_tokens: 50 } },
      true,
    );
    assert.deepEqual(tokens, { input: 10, output: 5, cacheRead: 100, cacheWrite5m: 20, cacheWrite1h: 50 });
  });
  it("without the split: 5 minutes on the hub's own markers, 1 hour through the gateway, and says it assumed", () => {
    const used = { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 70 };
    assert.deepEqual(requestTokens(used, true), { input: 10, output: 5, cacheRead: 0, cacheWrite5m: 70, cacheWrite1h: 0, ttlAssumed: true });
    assert.deepEqual(requestTokens(used, false), { input: 10, output: 5, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 70, ttlAssumed: true });
  });
});

let n = 0;
function ev(fields: Partial<UsageEventInput> & Pick<UsageEventInput, "kind" | "created_at">): UsageEventInput {
  n += 1;
  return {
    id: `e${String(n).padStart(4, "0")}`,
    thread_id: "t1",
    message_id: null,
    agent_id: "nef",
    provider: "anthropic",
    model: "claude-haiku-5-5",
    ok: 1,
    latency_ms: null,
    ttft_ms: null,
    input_tokens: null,
    output_tokens: null,
    chars: null,
    detail: null,
    meta: null,
    ...fields,
  };
}

describe("an event's requests and cost", () => {
  it("a reply logged with columns", () => {
    const reply = ev({ kind: "llm", created_at: "2026-12-09T03:00:00.000Z", ...tokenColumns([{ input: 100, output: 40, cacheRead: 5000, cacheWrite5m: 0, cacheWrite1h: 800 }]) });
    assert.deepEqual(eventRequests(reply), [{ input: 100, output: 40, cacheRead: 5000, cacheWrite5m: 0, cacheWrite1h: 800 }]);
    near(eventCost(reply)!.total, (100 * 0.1 + 5000 * 0.01 + 800 * 0.2 + 40 * 0.5) / 1e6);
  });
  it("a reply from before 9 Dec (cache tokens in meta, no lifetime) prices its writes at 1 hour", () => {
    const old = ev({ kind: "llm", created_at: "2026-12-01T03:00:00.000Z", input_tokens: 100, output_tokens: 40, meta: JSON.stringify({ cacheReadTokens: 5000, cacheWriteTokens: 800 }) });
    assert.deepEqual(eventRequests(old), [{ input: 100, output: 40, cacheRead: 5000, cacheWrite5m: 0, cacheWrite1h: 800 }]);
  });
  it("a failed reply with billed requests costs what they cost; voice and hearing cost nothing", () => {
    const failed = ev({ kind: "error", ok: 0, created_at: "2026-12-09T03:00:00.000Z", ...tokenColumns([{ input: 100, output: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 }]) });
    near(eventCost(failed)!.total, (100 * 0.1) / 1e6);
    assert.equal(eventCost(ev({ kind: "tts", created_at: "2026-12-09T03:00:00.000Z", chars: 40 })), null);
    assert.equal(eventCost(ev({ kind: "error", ok: 0, created_at: "2026-12-09T03:00:00.000Z" })), null);
  });
  it("several requests in meta are each priced on their own", () => {
    const requests = [
      { input: 100, output: 10, cacheRead: 99_000, cacheWrite5m: 0, cacheWrite1h: 0 },
      { input: 100, output: 10, cacheRead: 100_000, cacheWrite5m: 0, cacheWrite1h: 0 },
    ];
    const reply = ev({ kind: "llm", created_at: "2026-12-09T03:00:00.000Z", ...tokenColumns(requests), meta: JSON.stringify({ requests: requests.map((r) => [r.input, r.output, r.cacheRead, r.cacheWrite5m, r.cacheWrite1h]) }) });
    const detail = eventDetail(reply);
    assert.equal(detail.priceTier, "mixed");
    near(detail.cost!.total, priceRequests("claude-haiku-5-5", requests)!.total);
  });
});

describe("the report for a range", () => {
  const tz = "Asia/Kolkata";
  const range = { from: "2026-12-07T18:30:00.000Z", to: "2026-12-09T18:30:00.000Z", timeZone: tz };
  const names = { agent: (id: string) => ({ nef: "Nefarith", amethyst: "Amethyst" })[id] ?? id, chat: (id: string) => (id === "t1" ? "Morning" : null) };
  const r1 = { input: 1000, output: 200, cacheRead: 20_000, cacheWrite5m: 0, cacheWrite1h: 3000 };
  const r2 = { input: 500, output: 100, cacheRead: 25_000, cacheWrite5m: 0, cacheWrite1h: 0 };
  const events = [
    ev({ kind: "llm", created_at: "2026-12-08T03:00:00.000Z", agent_id: "nef", ...tokenColumns([r1]), chars: 120, chars_in: 40, ttft_ms: 900, latency_ms: 2000, meta: JSON.stringify({ connectorCalls: 1, toolCalls: 2, picture: "camera" }) }),
    ev({ kind: "llm", created_at: "2026-12-09T04:00:00.000Z", agent_id: "amethyst", thread_id: "t2", ...tokenColumns([r2]), chars: 80, chars_in: 20, ttft_ms: 700, latency_ms: 1500 }),
    ev({ kind: "llm", created_at: "2026-12-09T05:00:00.000Z", agent_id: "nef", ...tokenColumns([{ input: 50, output: 30, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 }]), chars: 60, chars_in: 60, meta: JSON.stringify({ gloss: true }) }),
    ev({ kind: "tts", created_at: "2026-12-09T04:00:01.000Z", agent_id: "amethyst", model: "qwen3-tts", provider: "qwen", chars: 80, audio_ms: 5200, latency_ms: 2600, meta: JSON.stringify({ billable: true }) }),
    ev({ kind: "tts", created_at: "2026-12-09T04:00:02.000Z", agent_id: "amethyst", model: "qwen3-tts", chars: 80, meta: JSON.stringify({ billable: false, cache: "hit" }) }),
    ev({ kind: "stt", created_at: "2026-12-09T03:59:00.000Z", agent_id: null, model: "qwen3-asr", provider: "local", chars: 20, audio_ms: 2400, latency_ms: 300 }),
    ev({ kind: "handoff", created_at: "2026-12-09T03:59:30.000Z" }),
  ];
  const report = usageReport(events, range, names);

  it("totals add up to the sum of the parts", () => {
    const c1 = priceRequest("claude-haiku-5-5", r1)!.total;
    const c2 = priceRequest("claude-haiku-5-5", r2)!.total;
    const c3 = priceRequest("claude-haiku-5-5", { input: 50, output: 30, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 })!.total;
    near(report.totals.cost.total, c1 + c2 + c3);
    near(report.totals.cost.total, report.totals.cost.input + report.totals.cost.output + report.totals.cost.cacheRead + report.totals.cost.cacheWrite);
    assert.equal(report.totals.calls, 3);
    assert.equal(report.totals.replies, 2, "a gloss is a call, not a reply");
    assert.deepEqual(report.totals.tokens, { input: 1550, output: 330, cacheRead: 45_000, cacheWrite5m: 0, cacheWrite1h: 3000 });
    assert.equal(report.totals.charsIn, 120);
    assert.equal(report.totals.charsOut, 260);
    assert.deepEqual(report.totals.requestsByTier, { standard: 3, long: 0 });
    assert.deepEqual([report.totals.connectorCalls, report.totals.toolCalls, report.totals.pictures.camera], [1, 2, 1]);
    assert.equal(report.totals.ttftMs.avg, 800);
    assert.equal(report.totals.handoffs, 1);
  });

  it("voice counts renders, not plays from the cache; hearing counts seconds heard", () => {
    assert.deepEqual([report.totals.voice.clips, report.totals.voice.plays, report.totals.voice.audioMs, report.totals.voice.renderMs], [1, 1, 5200, 2600]);
    assert.deepEqual(report.totals.voice.byEngine["qwen3-tts"], { clips: 1, chars: 80, audioMs: 5200, renderMs: 2600 });
    assert.deepEqual([report.totals.hearing.clips, report.totals.hearing.audioMs], [1, 2400]);
  });

  it("days are the viewer's days, every one in the range, and each breakdown adds up to the total", () => {
    assert.equal(dayKey("2026-12-08T19:00:00.000Z", tz), "2026-12-09", "00:30 in Kolkata is the next day");
    assert.deepEqual(report.byDay.map((day) => day.key), ["2026-12-08", "2026-12-09"]);
    for (const breakdown of [report.byDay, report.byMonth, report.byCompanion, report.byModel, report.byPurpose, report.series]) {
      near(breakdown.reduce((sum, bucket) => sum + bucket.cost.total, 0), report.totals.cost.total);
    }
    assert.equal(report.granularity, "hour");
    assert.equal(report.series.length, 48);
    assert.deepEqual(report.byCompanion.map((b) => b.label), ["Nefarith", "Amethyst"]);
    assert.deepEqual(report.byPurpose.map((b) => b.key).sort(), ["gloss", "reply"]);
    assert.equal(report.byChat.find((b) => b.key === "t2")!.label, "Deleted chat");
  });

  it("a range longer than two days charts by day", () => {
    const week = usageReport(events, { from: "2026-12-02T18:30:00.000Z", to: "2026-12-09T18:30:00.000Z", timeZone: tz }, names);
    assert.equal(week.granularity, "day");
    assert.equal(week.series.length, 7);
  });

  it("a range that doesn't start on the hour still charts the hour holding its last moment", () => {
    const day = usageReport(
      [ev({ kind: "llm", created_at: "2026-12-09T09:30:00.000Z", ...tokenColumns([r2]) })],
      { from: "2026-12-08T09:57:13.000Z", to: "2026-12-09T09:57:13.000Z", timeZone: "UTC" },
      names,
    );
    assert.equal(day.series.length, 25);
    assert.equal(day.series.at(-1)!.key, "2026-12-09T09");
    assert.equal(day.series.at(-1)!.label, day.series.at(-1)!.key);
    assert.equal(day.series.at(-1)!.calls, 1);
  });

  it("exports every event as CSV with the same costs", () => {
    const csv = usageCsv(events, tz, names).trim().split("\r\n");
    assert.equal(csv.length, events.length + 1);
    const header = csv[0]!.split(",");
    const first = csv[1]!.split(",");
    const at = (name: string) => first[header.indexOf(name)];
    assert.equal(at("time_local"), "2026-12-08 08:30:00");
    assert.equal(at("companion"), "Nefarith");
    assert.equal(at("cache_write_1h_tokens"), "3000");
    near(Number(at("cost_total_usd")), priceRequest("claude-haiku-5-5", r1)!.total);
  });

  it("CSV cells can't start a spreadsheet formula and keep commas and quotes", () => {
    const csv = usageCsv([ev({ kind: "info", created_at: "2026-12-09T03:00:00.000Z", detail: '=HYPERLINK("x"), said "hi"' })], tz, names);
    assert.match(csv, /"'=HYPERLINK\(""x""\), said ""hi"""/);
    const tab = usageCsv([ev({ kind: "info", created_at: "2026-12-09T03:00:00.000Z", detail: "\t=1+1" })], tz, names);
    assert.match(tab, /'\t=1\+1/);
  });
});
