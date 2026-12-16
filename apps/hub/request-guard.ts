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

export function registerRequestGuard(app: FastifyInstance, extraHosts: string[] = []): void {
  const extra = extraHosts.map((host) => host.trim().toLowerCase()).filter(Boolean);
  app.addHook("onRequest", async (request: FastifyRequest, reply: FastifyReply) => {
    if (!allowedHost(request.headers.host, extra)) {
      return reply.code(403).send({ error: "This hub only answers on this machine, your network or your tailnet." });
    }
    if (request.headers["sec-fetch-site"] === "cross-site" && (request.headers["sec-fetch-mode"] !== "navigate" || isApiPath(request))) {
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
