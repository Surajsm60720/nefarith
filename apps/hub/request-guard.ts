import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

/**
 * Which pages may talk to the hub: the first check on every request, before
 * device-routes.ts decides who (this machine, or a linked device with a token).
 * The main listener binds 127.0.0.1; phones come in through the phone listener
 * (phone-access.ts) or a proxy (`tailscale serve`), and every request names a
 * Host we can check:
 *
 * - Host must be this machine, a private network name or address, or a
 *   Tailscale name/address. That stops DNS rebinding: a web page on some
 *   other domain resolving to 127.0.0.1 still sends its own domain as Host.
 * - A request that changes something (anything but GET/HEAD/OPTIONS) and
 *   carries an Origin must come from an allowed origin too. That stops a page
 *   you happen to have open from posting to the hub behind your back.
 * - A browser request another site started (`Sec-Fetch-Site: cross-site`) is
 *   refused, reads included, unless it is the owner opening a page by a link.
 *   So is an API request from a page on the same host at another port
 *   (`same-site`: a dev server or a router page on localhost:3000), reads
 *   included, unless its Origin is the development page (Vite on :5173, which
 *   proxies /api, so its own requests arrive same-origin anyway; NEF_DEV_ORIGIN).
 *   Loading the hub into a frame, embed or object is refused from anywhere but
 *   the hub's own pages (`Sec-Fetch-Dest`), and every answer says not to be
 *   framed (registerSecurityHeaders).
 *   An image or script tag on any site could otherwise ask this hub, at
 *   127.0.0.1, for a touch line or a reply's voice: work, and with a paid
 *   voice money, on someone else's say. Native clients send no such header.
 *
 * More names can be allowed with NEF_ALLOWED_HOSTS (comma-separated, e.g.
 * "nefarith.example.com"). Native clients and curl send no Origin and pass.
 *
 * This guard is not authentication: passing it only means the request may go
 * on to the device check, which asks anything not from this machine for a token.
 */

const PRIVATE_V4 = [
  /^127\./,
  /^10\./,
  /^192\.168\./,
  /^172\.(?:1[6-9]|2\d|3[01])\./,
  // Tailscale's CGNAT range, 100.64.0.0/10.
  /^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./,
];

function hostname(hostHeader: string): string {
  const value = hostHeader.trim().toLowerCase();
  if (value.startsWith("[")) return value.slice(1, value.indexOf("]"));
  return value.replace(/:\d+$/, "");
}

export function allowedHost(hostHeader: string | undefined, extra: string[] = []): boolean {
  if (!hostHeader) return false;
  const name = hostname(hostHeader);
  if (!name) return false;
  if (name === "localhost" || name === "::1" || name.endsWith(".localhost")) return true;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(name)) return PRIVATE_V4.some((range) => range.test(name));
  // IPv6 unique-local (fd00::/8) and link-local (fe80::/10), including Tailscale's fd7a:115c:a1e0::/48.
  if (name.includes(":")) return /^f[cd][0-9a-f]{2}:/.test(name) || /^fe[89ab][0-9a-f]:/.test(name);
  if (name.endsWith(".ts.net") || name.endsWith(".local") || name.endsWith(".lan") || name.endsWith(".home.arpa")) return true;
  // A bare machine name on the LAN ("studio"), never a public domain.
  if (!name.includes(".")) return true;
  return extra.includes(name);
}

export function allowedOrigin(origin: string | undefined, extra: string[] = []): boolean {
  if (origin === undefined) return true;
  // Sandboxed frames and file: pages send "null": never trusted to change anything.
  if (origin === "null") return false;
  try {
    return allowedHost(new URL(origin).host, extra);
  } catch {
    return false;
  }
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** An API route, however the path was spelt: the route it matched, or the path decoded ("/%61pi/…" is "/api/…"). */
function isApiPath(request: FastifyRequest): boolean {
  if (request.routeOptions.url?.startsWith("/api/")) return true;
  const raw = request.url.split("?")[0] ?? "";
  let path = raw;
  try {
    path = decodeURIComponent(raw);
  } catch {
    // Malformed escapes: judged as written.
  }
  return path.replace(/\/+/g, "/").toLowerCase().startsWith("/api/");
}

/** Where a browser would put the response: never inside another site's page. */
const FRAME_DESTS = new Set(["iframe", "frame", "embed", "object", "fencedframe"]);

/**
 * The page's own rules (dist/web index.html and stage.html, as the hub serves them). Live2D's Cubism
 * core and framework are loaded as blob: scripts (live2d/runtime.ts) and the mic's worklet is a
 * blob: module (mic.ts); fonts come from Google Fonts; account pictures are https images; voice
 * clips play from blob: URLs. React sets inline styles. Nothing is framed, and nothing frames it.
 * connect-src allows data: because Cubism fetches its own wasm2js core from a data: URL; a data: URL
 * is read in the page and never leaves it, so it opens no way out.
 */
export const PAGE_CSP = [
  "default-src 'self'",
  "script-src 'self' blob: 'wasm-unsafe-eval'",
  "worker-src 'self' blob:",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "img-src 'self' data: blob: https:",
  "media-src 'self' data: blob:",
  "connect-src 'self' data:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-src 'none'",
  "frame-ancestors 'none'",
].join("; ");

/**
 * On every answer: never framed (X-Frame-Options, frame-ancestors), types as sent, and no address
 * in the Referer of anything a page links to. HTML pages get PAGE_CSP unless the route set its own
 * (GET /pair has a stricter one).
 */
export function registerSecurityHeaders(app: FastifyInstance): void {
  app.addHook("onSend", async (_request, reply, payload) => {
    reply.header("x-frame-options", "DENY");
    reply.header("x-content-type-options", "nosniff");
    reply.header("referrer-policy", "no-referrer");
    if (!reply.hasHeader("content-security-policy")) {
      const type = String(reply.getHeader("content-type") ?? "");
      reply.header("content-security-policy", type.startsWith("text/html") ? PAGE_CSP : "frame-ancestors 'none'");
    }
    return payload;
  });
}

/** The development page's origins (Vite), or NEF_DEV_ORIGIN's comma-separated list instead. */
export function devOriginsFromEnv(value: string | undefined): string[] {
  const listed = (value ?? "").split(",").map((origin) => origin.trim().toLowerCase().replace(/\/+$/, "")).filter(Boolean);
  return listed.length ? listed : ["http://127.0.0.1:5173", "http://localhost:5173"];
}

export function registerRequestGuard(app: FastifyInstance, extraHosts: string[] = [], devOrigins: string[] = devOriginsFromEnv(process.env.NEF_DEV_ORIGIN)): void {
  const extra = extraHosts.map((host) => host.trim().toLowerCase()).filter(Boolean);
  const dev = new Set(devOrigins);
  registerSecurityHeaders(app);
  app.addHook("onRequest", async (request: FastifyRequest, reply: FastifyReply) => {
    if (!allowedHost(request.headers.host, extra)) {
      return reply.code(403).send({ error: "This hub only answers on this machine, your network or your tailnet." });
    }
    const site = request.headers["sec-fetch-site"];
    if (site === "cross-site" && (request.headers["sec-fetch-mode"] !== "navigate" || isApiPath(request))) {
      return reply.code(403).send({ error: "Blocked a request from another website." });
    }
    // Another page on this host at another port (same-site): its fetch or <img> could otherwise read
    // or start work here, since a site is the same whatever the port. The development page may.
    if (site === "same-site" && isApiPath(request)) {
      const from = typeof request.headers.origin === "string" ? request.headers.origin.trim().toLowerCase() : "";
      if (!dev.has(from)) return reply.code(403).send({ error: "Blocked a request from another page on this machine." });
    }
    // Opened inside another page (a frame, embed or object): only one this hub served may do that,
    // and its own pages never do. Clickjacking needs the frame; refused before it loads.
    const dest = request.headers["sec-fetch-dest"];
    if (typeof dest === "string" && FRAME_DESTS.has(dest) && site !== "same-origin") {
      return reply.code(403).send({ error: "Blocked a request from another website." });
    }
    const origin = typeof request.headers.origin === "string" ? request.headers.origin : undefined;
    if (!SAFE_METHODS.has(request.method) && !allowedOrigin(origin, extra)) {
      return reply.code(403).send({ error: "Blocked a change from another website." });
    }
  });
}

export function extraHostsFromEnv(value: string | undefined): string[] {
  return (value ?? "").split(",").map((host) => host.trim()).filter(Boolean);
}
