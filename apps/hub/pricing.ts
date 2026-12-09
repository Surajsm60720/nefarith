/**
 * What Claude costs, in one place: Anthropic's list prices in USD per million tokens, dated.
 * Every cost the hub shows (Logs on the Mac, web and iPhone, the CSV export) is worked out
 * here from token counts, so a price change is one edit and re-prices the whole history.
 *
 * Billing rules applied (Anthropic pricing, as of PRICES_AS_OF):
 * - `input_tokens` is new (uncached) input at the input rate.
 * - Cache reads at the card's cache-read rate (0.1x input on Haiku 5.5).
 * - Cache writes at 1.25x input for the 5-minute lifetime, 2x for the 1-hour lifetime.
 * - Haiku 5.5 has two rate cards, picked per request by prompt length: up to 100K tokens,
 *   and over. The prompt counted is the whole input: new + cache read + cache write.
 * - Batch requests are half price (the hub sends none today; the column is there for the study).
 */

export const PRICES_AS_OF = "2026-11-03";
export const PRICE_SOURCE = "Anthropic API list prices (platform.claude.com pricing), checked 9 Dec 2026";

/** Multipliers on a card's input rate for cache writes. */
export const CACHE_WRITE_5M = 1.25;
export const CACHE_WRITE_1H = 2;
/** Batch API discount on every part. */
export const BATCH = 0.5;

/** USD per million tokens. */
export type Card = { input: number; output: number; cacheRead: number };

export type ModelPrice = {
  name: string;
  standard: Card;
  /** A second card for long prompts: used when a request's whole input is over `above` tokens. */
  long?: { above: number; card: Card };
  /** False when the cache-read rate is the usual 0.1x input, not a published figure. */
  confirmed: boolean;
};

export const MODEL_PRICES: Record<string, ModelPrice> = {
  "claude-haiku-5-5": {
    name: "Claude Haiku 5.5",
    standard: { input: 0.1, output: 0.5, cacheRead: 0.01 },
    long: { above: 100_000, card: { input: 0.5, output: 2.5, cacheRead: 0.05 } },
    confirmed: true,
  },
  // Kept so replies logged before 9 Dec 2026, or a model typed in by hand, still price.
  "claude-sonnet-5-5": { name: "Claude Sonnet 5.5", standard: { input: 2, output: 10, cacheRead: 0.1 }, confirmed: true },
  "claude-opus-5-5": { name: "Claude Opus 5.5", standard: { input: 4, output: 20, cacheRead: 0.2 }, confirmed: true },
  "claude-sonnet-5": { name: "Claude Sonnet 5", standard: { input: 2, output: 10, cacheRead: 0.2 }, confirmed: false },
  "claude-opus-5": { name: "Claude Opus 5", standard: { input: 5, output: 25, cacheRead: 0.5 }, confirmed: false },
  "claude-sonnet-4-6": { name: "Claude Sonnet 4.6", standard: { input: 3, output: 15, cacheRead: 0.3 }, confirmed: false },
  "claude-sonnet-4-5": { name: "Claude Sonnet 4.5", standard: { input: 3, output: 15, cacheRead: 0.3 }, confirmed: false },
  "claude-haiku-4-5": { name: "Claude Haiku 4.5", standard: { input: 1, output: 5, cacheRead: 0.1 }, confirmed: false },
};

/** "anthropic.claude-haiku-5-5", "anthropic/claude-haiku-5-5", "claude-haiku-4-5-20251001" → the table's id. */
export function priceId(model: string | null | undefined): string | null {
  if (!model) return null;
  const bare = model.trim().toLowerCase().replace(/^.*[./](?=claude-)/, "").replace(/-\d{8}$/, "").replace(/@\d{8}$/, "");
  return MODEL_PRICES[bare] ? bare : null;
}

export function priceFor(model: string | null | undefined): ModelPrice | null {
  const id = priceId(model);
  return id ? MODEL_PRICES[id]! : null;
}

/** One API request's tokens, as Anthropic reports them in `usage`. */
export type RequestTokens = {
  /** New, uncached input (`input_tokens`). */
  input: number;
  output: number;
  cacheRead: number;
  /** Cache written for 5 minutes and for 1 hour (`cache_creation.ephemeral_5m/1h_input_tokens`). */
  cacheWrite5m: number;
  cacheWrite1h: number;
  /** Sent through the Batch API (half price). */
  batch?: boolean;
};

/** Which rate card a request used: up to the long-prompt line, or over it. */
export type PriceTier = "standard" | "long";

export type CostParts = {
  input: number;
  output: number;
  cacheRead: number;
  /** Both lifetimes together; the two below split it. */
  cacheWrite: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
  total: number;
};

export type Cost = CostParts & {
  /** "mixed" when a reply's requests fell on both sides of the long-prompt line. */
  tier: PriceTier | "mixed";
  batch: boolean;
};

export const ZERO_PARTS: CostParts = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cacheWrite5m: 0, cacheWrite1h: 0, total: 0 };

/** The whole input of a request: what the long-prompt line is measured against. */
export function promptTokens(request: RequestTokens): number {
  return request.input + request.cacheRead + request.cacheWrite5m + request.cacheWrite1h;
}

/** One request's cost, part by part. Null for a model with no price (another provider, or unknown). */
export function priceRequest(model: string | null | undefined, request: RequestTokens): Cost | null {
  const price = priceFor(model);
  if (!price) return null;
  const tier: PriceTier = price.long && promptTokens(request) > price.long.above ? "long" : "standard";
  const card = tier === "long" ? price.long!.card : price.standard;
  const scale = (request.batch ? BATCH : 1) / 1_000_000;
  const input = request.input * card.input * scale;
  const output = request.output * card.output * scale;
  const cacheRead = request.cacheRead * card.cacheRead * scale;
  const cacheWrite5m = request.cacheWrite5m * CACHE_WRITE_5M * card.input * scale;
  const cacheWrite1h = request.cacheWrite1h * CACHE_WRITE_1H * card.input * scale;
  const cacheWrite = cacheWrite5m + cacheWrite1h;
  return { input, output, cacheRead, cacheWrite, cacheWrite5m, cacheWrite1h, total: input + output + cacheRead + cacheWrite, tier, batch: Boolean(request.batch) };
}

/** A reply's cost over all its requests (tool rounds, follow-ups, a retry), each priced on its own card. */
export function priceRequests(model: string | null | undefined, requests: readonly RequestTokens[]): Cost | null {
  if (!priceFor(model)) return null;
  const sum: Cost = { ...ZERO_PARTS, tier: "standard", batch: false };
  const tiers = new Set<PriceTier>();
  for (const request of requests) {
    const cost = priceRequest(model, request)!;
    sum.input += cost.input;
    sum.output += cost.output;
    sum.cacheRead += cost.cacheRead;
    sum.cacheWrite += cost.cacheWrite;
    sum.cacheWrite5m += cost.cacheWrite5m;
    sum.cacheWrite1h += cost.cacheWrite1h;
    sum.total += cost.total;
    sum.batch ||= cost.batch;
    tiers.add(cost.tier as PriceTier);
  }
  sum.tier = tiers.size > 1 ? "mixed" : (tiers.values().next().value ?? "standard");
  return sum;
}

export function addParts(into: CostParts, cost: CostParts): void {
  into.input += cost.input;
  into.output += cost.output;
  into.cacheRead += cost.cacheRead;
  into.cacheWrite += cost.cacheWrite;
  into.cacheWrite5m += cost.cacheWrite5m;
  into.cacheWrite1h += cost.cacheWrite1h;
  into.total += cost.total;
}

/** The price table as the Logs show it. */
export function priceTable() {
  return {
    asOf: PRICES_AS_OF,
    source: PRICE_SOURCE,
    cacheWrite5m: CACHE_WRITE_5M,
    cacheWrite1h: CACHE_WRITE_1H,
    batch: BATCH,
    models: Object.entries(MODEL_PRICES).map(([id, price]) => ({ id, ...price })),
  };
}
