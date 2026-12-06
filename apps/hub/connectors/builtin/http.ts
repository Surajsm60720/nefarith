/**
 * Small HTTP helpers the network connectors share: one fetch with the call's abort signal, a cap
 * on how much of a body is read, and plain error text (status and a short reason, never a header).
 */

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

/** Bodies past this are refused rather than parsed: results are trimmed to a few fields anyway. */
export const MAX_BODY_BYTES = 4 * 1024 * 1024;

export class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "HttpError";
    this.status = status;
  }
}

export type JsonResponse = { status: number; headers: Headers; body: unknown };

/** Reads the body as text up to the cap; past it, the read stops and the call fails plainly. */
async function cappedText(response: Response): Promise<string> {
  const length = Number(response.headers.get("content-length"));
  if (Number.isFinite(length) && length > MAX_BODY_BYTES) throw new Error("the answer was too large to read");
  if (!response.body) return response.text();
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw new Error("the answer was too large to read");
    }
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

/** GET (or POST) and parse JSON. Doesn't throw on HTTP errors: callers turn statuses into their own words. */
export async function requestJson(fetchImpl: FetchLike, url: string, init: RequestInit): Promise<JsonResponse> {
  const { status, headers, text } = await requestText(fetchImpl, url, init);
  let body: unknown = null;
  if (text.trim()) {
    try {
      body = JSON.parse(text);
    } catch {
      body = { text: text.slice(0, 200) };
    }
  }
  return { status, headers, body };
}

export type TextResponse = { status: number; headers: Headers; text: string };

/** GET (or POST) and read the body as text (a metrics page, not JSON), under the same cap and error words. */
export async function requestText(fetchImpl: FetchLike, url: string, init: RequestInit): Promise<TextResponse> {
  let response: Response;
  try {
    response = await fetchImpl(url, init);
  } catch (error) {
    if (init.signal?.aborted) throw error;
    const cause = (error as { cause?: { code?: string } })?.cause?.code;
    throw new Error(cause ? `couldn't reach it (${cause})` : "couldn't reach it");
  }
  return { status: response.status, headers: response.headers, text: await cappedText(response) };
}

/** "user:pass" as a Basic header value. */
export function basicAuth(username: string, password: string): string {
  return `Basic ${Buffer.from(`${username}:${password}`, "utf8").toString("base64")}`;
}

/** The base address without a trailing slash; a path prefix (behind a proxy) is kept. */
export function baseUrl(raw: string | undefined): string {
  const value = (raw ?? "").trim();
  if (!value) throw new Error("it has no address yet");
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("its address isn't a web address");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("its address must start with http:// or https://");
  url.search = "";
  url.hash = "";
  url.username = "";
  url.password = "";
  return url.toString().replace(/\/+$/, "");
}

/** A short reason from a service's error body (`error`, `message`), one line, capped. */
export function bodyReason(body: unknown): string {
  if (!body || typeof body !== "object") return "";
  const record = body as Record<string, unknown>;
  const text = [record.error, record.message, record.text].find((value) => typeof value === "string" && value.trim()) as string | undefined;
  return text ? text.replace(/\s+/g, " ").trim().slice(0, 160) : "";
}

/** "20 minutes ago", "3 hours ago", "2 days ago"; "just now" under a minute; null for an unreadable time. */
export function ago(iso: string | number | null | undefined, now: number): string | null {
  if (iso === null || iso === undefined || iso === "") return null;
  const at = typeof iso === "number" ? iso : Date.parse(iso);
  if (!Number.isFinite(at)) return null;
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 60) return "just now";
  return `${duration(seconds)} ago`;
}

/** "3 days, 4 hours" / "2 hours, 5 minutes" / "12 minutes" / "40 seconds". */
export function duration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const days = Math.floor(total / 86_400);
  const hours = Math.floor((total % 86_400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const unit = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
  if (days) return hours ? `${unit(days, "day")}, ${unit(hours, "hour")}` : unit(days, "day");
  if (hours) return minutes ? `${unit(hours, "hour")}, ${unit(minutes, "minute")}` : unit(hours, "hour");
  if (minutes) return unit(minutes, "minute");
  return unit(total, "second");
}

/** Someone else's text (titles, messages, labels): one line, no control or invisible characters, capped. */
export function clip(text: unknown, max = 120): string {
  if (typeof text !== "string") return "";
  const line = text.replace(/[\u0000-\u001f\u007f\p{Cf}]/gu, " ").replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}
