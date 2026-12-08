import { Agent as HttpAgent, request as httpRequest, type IncomingMessage } from "node:http";
import { Agent as HttpsAgent, request as httpsRequest } from "node:https";
import { lookup as lookupAll } from "node:dns/promises";
import { isIP, type LookupFunction } from "node:net";
import { networkInterfaces } from "node:os";
import { pipeline, Readable, Transform } from "node:stream";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";

/**
 * Small HTTP helpers the network connectors share: one fetch with the call's abort signal, a cap
 * on how much of a body is read, and plain error text (status and a short reason, never a header).
 * Every real request goes through `guardedFetch` / `createGuardedFetch` (end of this file): where
 * it may go, redirects, a timeout and the cap, for the built-ins and manifest connectors alike.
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
    throw reachError(error, init.signal);
  }
  return { status: response.status, headers: response.headers, text: await cappedText(response) };
}

/**
 * What a fetch that failed before any answer is thrown as: plain words and the error code (node:http
 * puts it on the error, fetch on its cause), never the message, which can name addresses. An abort
 * and the guard's own refusals pass as they are.
 */
export function reachError(error: unknown, signal?: AbortSignal | null): unknown {
  if (signal?.aborted) return error;
  if (error instanceof FetchRefused) return error;
  const raw = error as { code?: unknown; cause?: { code?: unknown } } | null;
  const code = raw?.code ?? raw?.cause?.code;
  return new Error(typeof code === "string" && /^[A-Z0-9_]{2,40}$/.test(code) ? `couldn't reach it (${code})` : "couldn't reach it");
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

// ---------------------------------------------------------------------------
// The fetch guard: every request a connector sends goes through it (built-ins and manifest files).

/**
 * Where a request may go:
 * - `any` (the built-ins): https anywhere; plain http only to a private address (this Mac, the
 *   LAN, the tailnet), as a homelab address the owner typed is.
 * - `public` (a manifest's fixed host): public addresses only, so a file can't point a name at the
 *   owner's router or another machine on their network.
 * - `private` (an address the owner typed for a manifest): private addresses only.
 * Always refused: link-local (169.254/16, fe80::/10, where cloud metadata lives), unspecified,
 * multicast and reserved addresses, and the hub's own port on this machine.
 */
export type FetchReach = "any" | "public" | "private";

export type GuardOptions = {
  reach?: FetchReach;
  /** Per request, headers to body; the gateway's own 10 s still applies around it. */
  timeoutMs?: number;
  /** Same-host redirects followed before giving up. */
  maxRedirects?: number;
  /** The hub's port (NEF_PORT, else 8787): never reached on this machine. */
  hubPort?: number;
  /** Name → addresses (tests); dns.lookup with every address by default. */
  resolve?: (hostname: string) => Promise<{ address: string; family: number }[]>;
  /** This machine's own addresses (tests); os.networkInterfaces() by default. */
  ownAddresses?: () => string[];
  /** How long an idle kept-alive connection stays open (IDLE_MS by default). */
  idleMs?: number;
};

/** A request the guard won't send (or won't follow), in words she can say. */
export class FetchRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FetchRefused";
  }
}

const GUARD_TIMEOUT_MS = 10_000;
/** How long a kept-alive connection may sit idle before it's closed. */
export const IDLE_MS = 15_000;
const MAX_REDIRECTS = 5;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

/** An IPv4 address as a number, or null. */
function v4(address: string): number | null {
  const parts = address.split(".");
  if (parts.length !== 4) return null;
  let out = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n > 255) return null;
    out = out * 256 + n;
  }
  return out;
}

const inV4 = (n: number, base: string, bits: number) => {
  const start = v4(base)!;
  const size = 2 ** (32 - bits);
  return n >= start && n < start + size;
};

/** An IPv6 address as its eight 16-bit groups (a dotted IPv4 tail counts as two), or null. */
function v6Groups(address: string): number[] | null {
  const lower = address.toLowerCase().split("%")[0]!;
  if (isIP(lower) !== 6) return null;
  let text = lower;
  const tail = /(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (tail) {
    const n = v4(tail[1]!);
    if (n === null) return null;
    text = `${text.slice(0, -tail[1]!.length)}${(n >>> 16).toString(16)}:${(n & 0xffff).toString(16)}`;
  }
  const [head, rest] = text.includes("::") ? text.split("::") : [text, null];
  const left = head ? head.split(":") : [];
  const right = rest === null ? [] : rest ? rest.split(":") : [];
  const fill = rest === null ? 0 : 8 - left.length - right.length;
  const groups = [...left, ...Array<string>(Math.max(0, fill)).fill("0"), ...right].map((group) => parseInt(group, 16));
  return groups.length === 8 && groups.every((group) => Number.isInteger(group) && group >= 0 && group <= 0xffff) ? groups : null;
}

const dottedV4 = (high: number, low: number) => `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;

/**
 * The IPv4 address inside an IPv6 one that carries it, else null: mapped (::ffff:0:0/96), translated
 * (::ffff:0:0:0/96), compatible (::/96), NAT64 (64:ff9b::/96, and the local-use 64:ff9b:1::/48 read
 * with the /96 layout) and 6to4 (2002::/16). Not unwrapped: a local-use NAT64 prefix laid out other
 * than /96, and Teredo (2001::/32, which macOS doesn't route).
 */
export function embeddedV4(address: string): string | null {
  const g = v6Groups(address.replace(/^\[|\]$/g, ""));
  if (!g) return null;
  const zeros = (from: number, to: number) => g.slice(from, to).every((group) => group === 0);
  if (zeros(0, 5) && g[5] === 0xffff) return dottedV4(g[6]!, g[7]!);
  if (zeros(0, 4) && g[4] === 0xffff && g[5] === 0) return dottedV4(g[6]!, g[7]!);
  // ::/96 holds :: and ::1 too; those stay IPv6.
  if (zeros(0, 6) && (g[6] !== 0 || g[7]! > 1)) return dottedV4(g[6]!, g[7]!);
  if (g[0] === 0x64 && g[1] === 0xff9b && zeros(2, 6)) return dottedV4(g[6]!, g[7]!);
  if (g[0] === 0x64 && g[1] === 0xff9b && g[2] === 1) return dottedV4(g[6]!, g[7]!);
  if (g[0] === 0x2002) return dottedV4(g[1]!, g[2]!);
  return null;
}

/** The address as compared with this machine's own: lower case, no zone, IPv4 unwrapped from IPv6. */
function sameAddressForm(address: string): string {
  const raw = address.replace(/^\[|\]$/g, "").split("%")[0]!.toLowerCase();
  return (isIP(raw) === 6 ? embeddedV4(raw) : null) ?? raw;
}

/** The first 16 bits of an IPv6 address, for range checks. */
function v6Head(address: string): number | null {
  return v6Groups(address)?.[0] ?? null;
}

/** 198.18/15: set aside for benchmarking, and what fake-IP proxies (Surge, Clash) answer for every name. */
export function fakeIpAddress(address: string): boolean {
  const n = v4(sameAddressForm(address));
  return n !== null && inV4(n, "198.18.0.0", 15);
}

/** What kind of address this is: where a request may go depends on it. */
export function addressKind(address: string): "blocked" | "loopback" | "private" | "public" {
  const raw = address.replace(/^\[|\]$/g, "");
  const inner = isIP(raw) === 6 ? embeddedV4(raw) : null;
  const ip = inner ?? raw;
  if (isIP(ip) === 4) {
    const n = v4(ip)!;
    if (inV4(n, "127.0.0.0", 8)) return "loopback";
    if (inV4(n, "0.0.0.0", 8) || inV4(n, "169.254.0.0", 16) || inV4(n, "224.0.0.0", 4) || inV4(n, "240.0.0.0", 4)) return "blocked";
    if (inV4(n, "10.0.0.0", 8) || inV4(n, "172.16.0.0", 12) || inV4(n, "192.168.0.0", 16) || inV4(n, "100.64.0.0", 10)) return "private";
    // Benchmarking (198.18/15) and the IETF's own assignments (192.0.0/24) aren't a service; the
    // documentation ranges (192.0.2/24, 198.51.100/24, 203.0.113/24) aren't routed, so they're left
    // as public. The guard lets a name answer 198.18/15 for a public host (fakeIpAddress).
    if (inV4(n, "198.18.0.0", 15) || inV4(n, "192.0.0.0", 24)) return "blocked";
    return "public";
  }
  if (isIP(ip) === 6) {
    const lower = ip.toLowerCase().split("%")[0]!;
    if (lower === "::1") return "loopback";
    if (lower === "::") return "blocked";
    // AWS's IPv6 metadata address sits in the unique-local range.
    if (lower === "fd00:ec2::254") return "blocked";
    const head = v6Head(lower) ?? 0;
    if (head >= 0xfe80 && head <= 0xfebf) return "blocked"; // link-local
    if (head >= 0xff00) return "blocked"; // multicast
    if (head >= 0xfc00 && head <= 0xfdff) return "private"; // unique-local, Tailscale's fd7a:…
    if (head === 0) return "blocked"; // ::/16: other IPv4-compatible and reserved forms
    return "public";
  }
  return "blocked";
}

function hubPortFromEnv(): number {
  const port = Number(process.env.NEF_PORT || 8787);
  return Number.isFinite(port) ? port : 8787;
}

function machineAddresses(): string[] {
  const out: string[] = [];
  for (const list of Object.values(networkInterfaces())) for (const entry of list ?? []) out.push(entry.address.split("%")[0]!.toLowerCase());
  return out;
}

const defaultPort = (url: URL) => Number(url.port || (url.protocol === "https:" ? 443 : 80));

/** Plain http to an address off the owner's network (a typed address whose name answers a public address, too). */
export const HTTP_PUBLIC = "this address is plain http and isn't on your network, so the hub won't send to it. Use https, or an address on your network";

/** Why this address can't be reached for this URL under this reach, or null when it can. */
function refusal(address: string, url: URL, reach: FetchReach, hubPort: number, own: () => string[]): string | null {
  const named = !isIP(url.hostname.replace(/^\[|\]$/g, ""));
  // A fake-IP proxy answers 198.18/15 for every name: for a name that must be public (or a built-in's), that's the internet.
  const kind = named && reach !== "private" && fakeIpAddress(address) ? "public" : addressKind(address);
  if (kind === "blocked") return "that address can't be reached from the hub (link-local, metadata or reserved)";
  const local = kind === "loopback" || kind === "private";
  if (reach === "public" && local) return "its address is on your own network, and this connector may only reach the internet";
  if (reach === "private" && !local) return "its address isn't on your network or tailnet, and an address you type here must be";
  if (url.protocol === "http:" && !local) return HTTP_PUBLIC;
  if (defaultPort(url) === hubPort && (kind === "loopback" || own().map(sameAddressForm).includes(sameAddressForm(address)))) {
    return "that's the hub's own address";
  }
  return null;
}

/** Same host, same port; or the same host moving from http to https on the default ports. */
function sameSite(from: URL, to: URL): boolean {
  if (from.hostname !== to.hostname) return false;
  if (from.protocol === to.protocol) return defaultPort(from) === defaultPort(to);
  return from.protocol === "http:" && to.protocol === "https:" && defaultPort(from) === 80 && defaultPort(to) === 443;
}

/** Stops a body at the cap even when no Content-Length said so (a compressed answer, a stream). */
function capped(max: number): Transform {
  let bytes = 0;
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      bytes += chunk.byteLength;
      if (bytes > max) return done(new Error("the answer was too large to read"));
      done(null, chunk);
    },
  });
}

/** The body, unpacked when it came compressed, and capped: one chain, torn down together on any error. */
function bodyStream(response: IncomingMessage): { stream: Readable; decoded: boolean } {
  const encoding = String(response.headers["content-encoding"] ?? "").trim().toLowerCase();
  const unpack = encoding === "gzip" || encoding === "x-gzip" ? createGunzip() : encoding === "deflate" ? createInflate() : encoding === "br" ? createBrotliDecompress() : null;
  const limit = capped(MAX_BODY_BYTES);
  const done = () => undefined;
  if (unpack) pipeline(response, unpack, limit, done);
  else pipeline(response, limit, done);
  return { stream: limit, decoded: Boolean(unpack) };
}

function bodyBytes(body: RequestInit["body"]): Buffer | undefined {
  if (body === undefined || body === null) return undefined;
  if (typeof body === "string") return Buffer.from(body, "utf8");
  if (body instanceof URLSearchParams) return Buffer.from(body.toString(), "utf8");
  if (body instanceof Uint8Array) return Buffer.from(body);
  if (body instanceof ArrayBuffer) return Buffer.from(new Uint8Array(body));
  throw new FetchRefused("that request body can't be sent");
}

/**
 * A fetch that checks where it's going: the scheme, every address a name resolves to (at connect
 * time, so a name that changes its answer between a check and the connection can't slip past), the
 * hub's own port, redirects (followed only on the same host; anything else is refused), a timeout
 * and the 4 MB body cap. Built on node:http(s), which never follows a redirect by itself.
 */
export function createGuardedFetch(options: GuardOptions = {}): FetchLike {
  const reach = options.reach ?? "any";
  const timeoutMs = options.timeoutMs ?? GUARD_TIMEOUT_MS;
  const maxRedirects = options.maxRedirects ?? MAX_REDIRECTS;
  const resolve = options.resolve ?? ((hostname: string) => lookupAll(hostname, { all: true }));
  const own = options.ownAddresses ?? machineAddresses;
  // Own connection pools: a connection checked under one reach is never reused under another.
  // Idle kept-alive connections close after `idleMs`.
  const idle = options.idleMs ?? IDLE_MS;
  const agents = { http: new HttpAgent({ keepAlive: true, timeout: idle }), https: new HttpsAgent({ keepAlive: true, timeout: idle }) };

  function once(url: URL, method: string, headers: Record<string, string>, body: Buffer | undefined, signal: AbortSignal): Promise<IncomingMessage> {
    const hubPort = options.hubPort ?? hubPortFromEnv();
    const host = url.hostname.replace(/^\[|\]$/g, "");
    // A literal address is never looked up, so it's checked here.
    if (isIP(host)) {
      const why = refusal(host, url, reach, hubPort, own);
      if (why) return Promise.reject(new FetchRefused(why));
    }
    const lookup: LookupFunction = (hostname, lookupOptions, callback) => {
      resolve(hostname).then(
        (found) => {
          const family = typeof lookupOptions.family === "number" && lookupOptions.family ? lookupOptions.family : 0;
          const usable = family ? found.filter((entry) => entry.family === family) : found;
          if (!usable.length) return callback(Object.assign(new Error(`couldn't find ${hostname}`), { code: "ENOTFOUND" }), "", 0);
          // Every address is checked: the ones it may not reach are dropped, and it connects only to
          // what's left. With none left, the first one's reason is the refusal.
          const allowed = usable.filter((entry) => !refusal(entry.address, url, reach, hubPort, own));
          if (!allowed.length) return callback(new FetchRefused(refusal(usable[0]!.address, url, reach, hubPort, own)!), "", 0);
          if (lookupOptions.all) return callback(null, allowed);
          callback(null, allowed[0]!.address, allowed[0]!.family);
        },
        (error: unknown) => callback(error as NodeJS.ErrnoException, "", 0),
      );
    };
    const send = url.protocol === "https:" ? httpsRequest : httpRequest;
    return new Promise((resolveResponse, reject) => {
      const request = send(url, { method, headers, signal, lookup, agent: url.protocol === "https:" ? agents.https : agents.http }, resolveResponse);
      request.on("error", (error) => reject(error));
      request.end(body);
    });
  }

  return async (input: string, init: RequestInit = {}) => {
    let url: URL;
    try {
      url = new URL(input);
    } catch {
      throw new FetchRefused("that isn't a web address");
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") throw new FetchRefused("only http and https addresses can be reached");
    if (url.username || url.password) throw new FetchRefused("an address can't carry a name and password");
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
    const headers: Record<string, string> = {};
    new Headers(init.headers).forEach((value, key) => {
      headers[key] = value;
    });
    headers["user-agent"] ??= "nefarith-hub";
    headers["accept-encoding"] = "gzip, deflate, br";
    let method = (init.method ?? "GET").toUpperCase();
    let body = bodyBytes(init.body);
    for (let hop = 0; ; hop++) {
      let response: IncomingMessage;
      try {
        response = await once(url, method, headers, body, signal);
      } catch (error) {
        if (timeout.aborted && !init.signal?.aborted) throw new FetchRefused("it didn't answer in time");
        throw error;
      }
      const status = response.statusCode ?? 0;
      const location = response.headers.location;
      if (REDIRECTS.has(status) && location) {
        response.resume();
        let next: URL;
        try {
          next = new URL(location, url);
        } catch {
          throw new FetchRefused("it redirected to an address that doesn't read");
        }
        if (!sameSite(url, next)) throw new FetchRefused(`it redirected to another address (${clip(next.host, 80)}), which isn't followed`);
        if (hop >= maxRedirects) throw new FetchRefused("it redirected too many times");
        if (status === 303 || ((status === 301 || status === 302) && method === "POST")) {
          method = "GET";
          body = undefined;
          delete headers["content-type"];
          delete headers["content-length"];
        }
        url = next;
        continue;
      }
      const empty = status === 204 || status === 205 || status === 304 || method === "HEAD";
      if (empty) response.resume();
      const { stream, decoded: wasDecoded } = empty ? { stream: null, decoded: false } : bodyStream(response);
      const out = new Headers();
      for (const [key, value] of Object.entries(response.headers)) {
        if (value === undefined) continue;
        if (wasDecoded && (key === "content-encoding" || key === "content-length")) continue;
        for (const item of Array.isArray(value) ? value : [value]) out.append(key, item);
      }
      const limited = stream ? (Readable.toWeb(stream) as ReadableStream<Uint8Array>) : null;
      // A status fetch can't hold (1xx, or past 599) is passed on as a failure.
      const shown = status >= 200 && status <= 599 ? status : 502;
      return new Response(limited, { status: shown, headers: out });
    }
  };
}

/** What the built-ins send through: https anywhere, plain http to the owner's own network only. */
export const guardedFetch: FetchLike = createGuardedFetch();
