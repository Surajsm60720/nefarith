import { describe, expect, it } from "vitest";
import {
  addDays,
  MAX_RANGE_DAYS,
  bucketLabel,
  costPartRows,
  rangeDays,
  bucketTitle,
  customDays,
  dayKeyOf,
  eventAudioMs,
  eventTokens,
  formatAudio,
  formatCount,
  formatDay,
  formatDuration,
  formatShare,
  formatTokens,
  formatUsd,
  mergeNewEvents,
  modelName,
  modelShortName,
  rangeFor,
  rangeIsLive,
  rateCardLabel,
  readRangeChoice,
  startOfDay,
  tokensIn,
  usageQuery,
  type UsageEvent,
} from "./logs.ts";

// 9 Dec 2026, 09:53:39 in Kolkata (04:23:39 UTC).
const NOW = Date.parse("2026-12-09T04:23:39.641Z");

describe("ranges in the viewer's time zone", () => {
  it("finds the local day and its start", () => {
    expect(dayKeyOf(NOW, "Asia/Kolkata")).toBe("2026-12-09");
    expect(dayKeyOf(NOW, "America/Los_Angeles")).toBe("2026-12-08");
    expect(new Date(startOfDay("2026-12-09", "Asia/Kolkata")).toISOString()).toBe("2026-12-08T18:30:00.000Z");
    expect(new Date(startOfDay("2026-12-09", "UTC")).toISOString()).toBe("2026-12-09T00:00:00.000Z");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
  });

  it("finds midnight across a daylight-saving change", () => {
    // London goes to summer time on 29 Mar 2026: midnight that day is still GMT, the next is BST.
    expect(new Date(startOfDay("2026-03-29", "Europe/London")).toISOString()).toBe("2026-03-29T00:00:00.000Z");
    expect(new Date(startOfDay("2026-03-30", "Europe/London")).toISOString()).toBe("2026-03-29T23:00:00.000Z");
    expect(new Date(startOfDay("2026-11-02", "America/New_York")).toISOString()).toBe("2026-11-02T05:00:00.000Z");
  });

  it("turns each preset into from/to", () => {
    expect(rangeFor({ preset: "24h" }, NOW, "Asia/Kolkata")).toEqual({ from: "2026-12-08T04:23:39.641Z", to: "2026-12-09T04:23:39.641Z" });
    // 7 days: today and the six before, from local midnight.
    expect(rangeFor({ preset: "7d" }, NOW, "Asia/Kolkata")).toEqual({ from: "2026-12-02T18:30:00.000Z", to: "2026-12-09T04:23:39.641Z" });
    expect(rangeFor({ preset: "30d" }, NOW, "UTC").from).toBe("2026-11-10T00:00:00.000Z");
    expect(rangeFor({ preset: "90d" }, NOW, "UTC").from).toBe("2026-09-11T00:00:00.000Z");
  });

  it("turns custom days into whole local days, end day included", () => {
    expect(rangeFor({ preset: "custom", start: "2026-12-01", end: "2026-12-03" }, NOW, "Asia/Kolkata")).toEqual({
      from: "2026-11-30T18:30:00.000Z",
      to: "2026-12-03T18:30:00.000Z",
    });
    // Reversed days are put in order; missing ones are the last 7 days.
    expect(customDays({ preset: "custom", start: "2026-12-05", end: "2026-12-01" }, NOW, "UTC")).toEqual({ start: "2026-12-01", end: "2026-12-05" });
    expect(customDays({ preset: "custom" }, NOW, "UTC")).toEqual({ start: "2026-12-03", end: "2026-12-09" });
  });

  it("knows whether a range still reaches now", () => {
    expect(rangeIsLive(rangeFor({ preset: "7d" }, NOW, "UTC"), NOW)).toBe(true);
    expect(rangeIsLive({ to: "2026-12-01T00:00:00Z" }, NOW)).toBe(false);
  });

  it("reads a remembered choice and ignores junk", () => {
    expect(readRangeChoice(null)).toEqual({ preset: "24h" });
    expect(readRangeChoice("{bad")).toEqual({ preset: "24h" });
    expect(readRangeChoice(JSON.stringify({ preset: "week" }))).toEqual({ preset: "24h" });
    expect(readRangeChoice(JSON.stringify({ preset: "custom", start: "2026-12-01", end: "x" }))).toEqual({ preset: "custom", start: "2026-12-01" });
  });

  it("builds the query", () => {
    const query = usageQuery({ from: "a", to: "b" }, "Asia/Kolkata", { kind: "llm", before: null, limit: 50 });
    expect(new URLSearchParams(query).get("tz")).toBe("Asia/Kolkata");
    expect(new URLSearchParams(query).get("kind")).toBe("llm");
    expect(new URLSearchParams(query).has("before")).toBe(false);
  });
});

describe("numbers as the Logs say them", () => {
  it("formats dollars without rounding a cost away", () => {
    expect(formatUsd(1.3599293)).toBe("$1.36");
    expect(formatUsd(0.004213456)).toBe("$0.004213");
    expect(formatUsd(0.00065628)).toBe("$0.0006563");
    expect(formatUsd(0.0000004)).toBe("$0.0000004");
    expect(formatUsd(0.01)).toBe("$0.01");
    expect(formatUsd(0)).toBe("$0.00");
    expect(formatUsd(99.994)).toBe("$99.99");
    expect(formatUsd(1234.5)).toBe("$1,235");
    expect(formatUsd(null)).toBe("–");
  });

  it("formats tokens", () => {
    expect(formatCount(1234)).toBe("1,234");
    expect(formatCount(12_345)).toBe("12.3K");
    expect(formatCount(85_213)).toBe("85.2K");
    expect(formatCount(150_000)).toBe("150K");
    expect(formatCount(999_999)).toBe("1M");
    expect(formatCount(1_234_567)).toBe("1.2M");
    expect(formatCount(11_889_595)).toBe("11.9M");
  });

  it("formats durations and audio", () => {
    expect(formatDuration(850)).toBe("850 ms");
    expect(formatDuration(1400)).toBe("1.4 s");
    expect(formatDuration(1000)).toBe("1 s");
    expect(formatDuration(12_400)).toBe("12 s");
    expect(formatDuration(125_000)).toBe("2 min 5 s");
    expect(formatDuration(120_000)).toBe("2 min");
    expect(formatDuration(6_934_098)).toBe("1 h 56 min");
    expect(formatAudio(45_000)).toBe("45 s");
    expect(formatAudio(90_000)).toBe("90 s");
    expect(formatAudio(150_000)).toBe("2.5 min");
    expect(formatAudio(2_850_800)).toBe("48 min");
    expect(formatAudio(7_200_000)).toBe("2 h");
  });

  it("formats shares and days", () => {
    expect(formatShare(86, 100)).toBe("86%");
    expect(formatShare(0.1, 100)).toBe("<1%");
    expect(formatShare(0, 100)).toBe("0%");
    expect(formatDay("2026-11-03")).toBe("3 Nov 2026");
    expect(bucketLabel("2026-12-09T14")).toBe("14:00");
    expect(bucketLabel("2026-12-09")).toBe("9 Dec");
    expect(bucketLabel("2026-11")).toBe("Nov 2026");
    expect(bucketTitle("2026-12-09T23")).toBe("9 Dec, 23:00–00:00");
  });

  it("names models and rate cards", () => {
    const models = [{ id: "claude-haiku-5-5", name: "Claude Haiku 5.5", standard: { input: 0.1, output: 0.5, cacheRead: 0.01 }, confirmed: true }];
    expect(modelName("claude-haiku-5-5", models)).toBe("Claude Haiku 5.5");
    expect(modelShortName("claude-haiku-5-5", models)).toBe("Haiku 5.5");
    expect(modelName("qwen3:8b", models)).toBe("qwen3:8b");
    expect(rateCardLabel("standard", 100_000)).toBe("Up to 100K tokens");
    expect(rateCardLabel("long", 100_000)).toBe("Over 100K tokens");
    expect(rateCardLabel(null, 100_000)).toBeNull();
  });
});

describe("events", () => {
  const base = {
    input_tokens: null,
    output_tokens: null,
    cache_read_tokens: null,
    cache_write_tokens: null,
    cache_write_1h_tokens: null,
    meta: null,
  };

  it("reads a reply's tokens part by part, as the hub prices them", () => {
    // An older row: cache counts only in meta, written for an hour.
    const older = eventTokens({ ...base, input_tokens: 4, output_tokens: 63, meta: JSON.stringify({ cacheReadTokens: 13918, cacheWriteTokens: 2426 }) });
    expect(older).toEqual({ input: 4, output: 63, cacheRead: 13918, cacheWrite5m: 0, cacheWrite1h: 2426 });
    expect(tokensIn(older!)).toBe(4 + 13918 + 2426);
    // Several requests: summed from meta.
    const split = eventTokens({ ...base, input_tokens: 9, meta: JSON.stringify({ requests: [[1, 2, 3, 4, 5], [10, 20, 30, 40, 50]] }) });
    expect(split).toEqual({ input: 11, output: 22, cacheRead: 33, cacheWrite5m: 44, cacheWrite1h: 55 });
    // Columns: the 1-hour part of the writes is its own column.
    expect(eventTokens({ ...base, input_tokens: 1, output_tokens: 2, cache_read_tokens: 3, cache_write_tokens: 10, cache_write_1h_tokens: 4 })).toEqual({
      input: 1,
      output: 2,
      cacheRead: 3,
      cacheWrite5m: 6,
      cacheWrite1h: 4,
    });
    expect(eventTokens(base)).toBeNull();
  });

  it("reads seconds heard from older rows' meta", () => {
    expect(eventAudioMs({ audio_ms: null, meta: JSON.stringify({ seconds: 16.1 }) })).toBe(16100);
    expect(eventAudioMs({ audio_ms: 900, meta: null })).toBe(900);
    expect(eventAudioMs({ audio_ms: null, meta: null })).toBeNull();
  });

  it("puts new events on top once", () => {
    const at = (id: string, created_at: string) => ({ id, created_at }) as UsageEvent;
    const current = [at("b", "2026-12-09T02:00:00Z"), at("a", "2026-12-09T01:00:00Z")];
    const same = mergeNewEvents(current, [at("b", "2026-12-09T02:00:00Z")]);
    expect(same.added).toBe(0);
    expect(same.events).toBe(current);
    const merged = mergeNewEvents(current, [at("c", "2026-12-09T03:00:00Z"), at("b", "2026-12-09T02:00:00Z")]);
    expect(merged.added).toBe(1);
    expect(merged.events.map((event) => event.id)).toEqual(["c", "b", "a"]);
  });
});

describe("money at the $100 line", () => {
  it("rounds to the cent first, so just under $100 reads like $100", () => {
    expect(formatUsd(99.996)).toBe("$100");
    expect(formatUsd(99.995)).toBe("$100");
    expect(formatUsd(99.9949)).toBe("$99.99");
    expect(formatUsd(100)).toBe("$100");
    expect(formatUsd(-99.996)).toBe("-$100");
  });
});

describe("exact tokens", () => {
  it("writes every token with commas", () => {
    expect(formatTokens(1_234_567)).toBe("1,234,567");
    expect(formatTokens(42)).toBe("42");
    expect(formatTokens(null)).toBe("–");
  });
});

describe("cost part by part", () => {
  const tokens = { input: 100, output: 50, cacheRead: 1000, cacheWrite5m: 200, cacheWrite1h: 300 };
  const cost = { input: 1, output: 2, cacheRead: 3, cacheWrite: 9, total: 15 };

  it("gives each cache lifetime a line when the hub prices them apart", () => {
    const rows = costPartRows(tokens, { ...cost, cacheWrite5m: 4, cacheWrite1h: 5 });
    expect(rows.map((row) => [row.key, row.tokens, row.usd])).toEqual([
      ["input", 100, 1],
      ["cacheRead", 1000, 3],
      ["cacheWrite5m", 200, 4],
      ["cacheWrite1h", 300, 5],
      ["output", 50, 2],
    ]);
  });

  it("keeps both lifetimes on one line when an older hub doesn't split the dollars", () => {
    const rows = costPartRows(tokens, cost);
    const writes = rows.filter((row) => row.key.startsWith("cacheWrite"));
    expect(writes).toEqual([{ key: "cacheWrite", name: "Cache write", tokens: 500, usd: 9, split: { fiveMin: 200, oneHour: 300 } }]);
    expect(rows.reduce((sum, row) => sum + row.tokens, 0)).toBe(1650);
  });

  it("names the one lifetime used, and leaves dollars out with no price", () => {
    const rows = costPartRows({ ...tokens, cacheWrite5m: 0 }, null);
    expect(rows[2]).toEqual({ key: "cacheWrite", name: "Cache write (1 h)", tokens: 300, usd: null });
  });
});

describe("the days a report covers", () => {
  it("reads the hub's range back as local days, the end day included", () => {
    const tz = "Asia/Kolkata";
    const range = rangeFor({ preset: "custom", start: "2026-11-01", end: "2026-12-08" }, NOW, tz);
    expect(rangeDays(range, tz)).toEqual({ start: "2026-11-01", end: "2026-12-08" });
  });

  it("shows where the hub cut a long range", () => {
    const tz = "UTC";
    const to = startOfDay("2026-12-09", tz);
    const from = to - MAX_RANGE_DAYS * 86_400_000;
    expect(rangeDays({ from: new Date(from).toISOString(), to: new Date(to).toISOString() }, tz)).toEqual({ start: "2025-11-04", end: "2026-12-08" });
  });
});
