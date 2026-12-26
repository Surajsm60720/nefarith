import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  clearedDeviceCookie,
  createPairing,
  createRateLimit,
  DEVICE_PLATFORMS,
  deviceCookie,
  deviceView,
  isLocalRequest,
  requestAddress,
  tokenFrom,
  type Device,
  type DeviceStore,
  type Pairing,
} from "./devices.ts";
import { createTailscaleName, hubAddresses, systemInterfaces } from "./hub-network.ts";
import type { NetworkInterfaceInfo } from "node:os";
import type { AccessStatus, PhoneAccessControl } from "./phone-access.ts";
import type { EventStream } from "./sse.ts";

declare module "fastify" {
  interface FastifyRequest {
    /** The linked device whose token came with this request, or null (this machine, or an open route). */
    device: Device | null;
  }
  interface FastifyInstance {
    /** A fresh pairing code with the hub's addresses, as POST /api/devices/pairing gives (index.ts prints one when loopback isn't trusted). */
    issuePairing: () => Promise<PairingOffer>;
  }
}

export type PairingOffer = {
  code: string;
  secret: string;
  expiresAt: string;
  hub: { id: string; name: string };
  listening: AccessStatus["listening"];
  addresses: ReturnType<typeof hubAddresses>;
  link: string;
};

/**
 * Who may call what (docs/apps/IOS.md, "Hub: pairing and auth"). Runs after the request guard.
 *
 * - Local (devices.ts `isLocalRequest`, which with NEF_LOCAL_TOKEN set wants that token too):
 *   everything, as before. A token, if sent, names the device.
 * - Remote without a valid token: only GET /api/health, POST /api/pair and GET /pair; anything
 *   else is 401 (a browser asking for a page is sent to /pair instead).
 * - Remote with a token: everything except the local-only routes below, which are 403.
 * - Remote requests never speak for the Mac app: `x-nef-client`, `x-nef-ax` and `x-nef-results`
 *   are dropped, and `x-nef-client` is set to the device's platform, so a phone's turn never
 *   reports Mac actions as carried out.
 */
const OPEN_ROUTES = new Set(["GET /api/health", "HEAD /api/health", "GET /api/health/identity", "POST /api/pair", "GET /pair", "HEAD /pair"]);

/** Never from another machine, token or not: pairing, the device list, Mac-only routes, connector tokens. */
const LOCAL_ONLY_ROUTES = new Set([
  "POST /api/devices/pairing",
  "GET /api/devices/access",
  "HEAD /api/devices/access",
  "PUT /api/devices/access",
  "GET /api/devices",
  "HEAD /api/devices",
  "PATCH /api/devices/:id",
  "DELETE /api/devices/:id",
  "PUT /api/connectors/:id/secrets",
  "PUT /api/connectors/:id/accounts/:account/secrets",
  "DELETE /api/connectors/:id/accounts/:account",
  "POST /api/speech-cache/clear",
  "POST /api/voice/check",
  "POST /api/voice/recalibrate",
]);

export function isOpenRoute(method: string, route: string | undefined): boolean {
  return route !== undefined && OPEN_ROUTES.has(`${method} ${route}`);
}

export function isLocalOnlyRoute(method: string, route: string | undefined): boolean {
  if (route === undefined) return false;
  return route.startsWith("/api/mac/") || LOCAL_ONLY_ROUTES.has(`${method} ${route}`);
}

/** What only the Mac app may say about itself (app-actions.ts, mac-results.ts, connectors/routes.ts). */
const CLIENT_HEADERS = ["x-nef-client", "x-nef-ax", "x-nef-results"] as const;

const UNPAIRED = { error: "This device isn't linked to the hub. Pair it from Settings › iPhone on the Mac.", reason: "unpaired" };
const LOCAL_ONLY = { error: "That's done on the Mac running the hub.", reason: "local-only" };

/** A browser opening a page (not an API call): sent to /pair rather than shown JSON. */
function wantsPage(request: FastifyRequest): boolean {
  if (request.method !== "GET") return false;
  if (request.url.startsWith("/api/")) return false;
  const accept = request.headers.accept;
  return typeof accept === "string" && accept.includes("text/html");
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

function sameOrigin(request: FastifyRequest): boolean {
  const origin = request.headers.origin;
  if (typeof origin !== "string") return false;
  try {
    return new URL(origin).host === request.headers.host;
  } catch {
    return false;
  }
}

/**
 * A change from this machine: a native client (no Origin, no Sec-Fetch-Site: the Mac app, curl) or a
 * page this hub served. Any page open in a browser on this Mac also comes from 127.0.0.1, so a page
 * from somewhere else (another local server, a router's page) is refused. The Mac app's header
 * counts too: a page can't add it to another site's request without a preflight the hub never answers.
 * The page in development (vite on :5173, proxied) names its own origin, so Sec-Fetch-Site
 * "same-origin" counts as well.
 */
function localChangeAllowed(request: Pick<FastifyRequest, "method" | "headers">): boolean {
  if (SAFE_METHODS.has(request.method)) return true;
  const origin = request.headers.origin;
  const site = request.headers["sec-fetch-site"];
  if (origin === undefined && site === undefined) return true;
  if (typeof request.headers["x-nef-client"] === "string" && request.headers["x-nef-client"] !== "") return true;
  if (site === "same-origin") return true;
  return sameOrigin(request as FastifyRequest);
}

export function registerDeviceAuth(app: FastifyInstance, deps: { devices: DeviceStore; now?: () => Date }) {
  const now = deps.now ?? (() => new Date());
  app.decorateRequest("device", null);
  app.addHook("onRequest", async (request, reply) => {
    const token = tokenFrom(request);
    const device = token ? (deps.devices.findByToken(token) ?? null) : null;
    if (device) {
      request.device = device;
      deps.devices.touch(device, requestAddress(request), now());
    }
    if (isLocalRequest(request)) {
      if (!localChangeAllowed(request)) return reply.code(403).send({ error: "Blocked a change from another page." });
      return;
    }
    for (const name of CLIENT_HEADERS) delete request.headers[name];
    if (device) request.headers["x-nef-client"] = device.platform;
    const route = request.routeOptions.url;
    if (isOpenRoute(request.method, route)) return;
    if (!device) {
      if (wantsPage(request)) return reply.redirect("/pair", 302);
      return reply.code(401).send(UNPAIRED);
    }
    if (isLocalOnlyRoute(request.method, route)) return reply.code(403).send(LOCAL_ONLY);
    // A cookie rides along on requests other pages start: every machine on a tailnet is the same
    // site to the browser (ts.net is a public suffix). Changes signed in by cookie must come from
    // a page this hub served.
    if (!SAFE_METHODS.has(request.method) && typeof request.headers.authorization !== "string" && !sameOrigin(request)) {
      return reply.code(403).send({ error: "Blocked a change from another page." });
    }
  });
  // Unlinked after its token was checked (while the body was on its way): nothing it sent is acted on.
  // Routes that wait on something before they write check again there (gateway.ts `deviceLinked`).
  app.addHook("preHandler", async (request, reply) => {
    if (request.device && !deps.devices.linked(request.device.id)) return reply.code(401).send(UNPAIRED);
  });
}

const deviceName = z
  .string()
  .transform((value) => value.replace(/[\u0000-\u001f\u007f]/g, "").replace(/\s+/g, " ").trim())
  .pipe(z.string().min(1, "name can't be empty").max(64, "name can be at most 64 characters"));

const pairBody = z
  .object({
    secret: z.string().min(1).max(64).optional(),
    code: z.preprocess((value) => (typeof value === "string" ? value.replace(/\s+/g, "") : value), z.string().regex(/^\d{6}$/, "the code is 6 digits").optional()),
    name: deviceName.optional(),
    platform: z.enum(DEVICE_PLATFORMS),
  })
  .strict()
  .refine((value) => value.secret !== undefined || value.code !== undefined, { message: "secret or code required" });

const renameBody = z.object({ name: deviceName }).strict();
const accessBody = z.object({ tailnet: z.boolean(), lan: z.boolean() }).strict();

const zodError = (error: z.ZodError) =>
  error.issues.map((issue) => (issue.path.length ? `${issue.path.join(".")}: ${issue.message}` : issue.message)).join("; ");

type DeviceRouteDeps = {
  devices: DeviceStore;
  events: Pick<EventStream, "broadcast" | "closeDevice">;
  /** The phone listener (phone-access.ts): its status, and turning it on and off. */
  access: Pick<PhoneAccessControl, "status" | "set">;
  pairing?: Pairing;
  now?: () => Date;
  tailscaleName?: () => Promise<string | null>;
  interfaces?: () => NodeJS.Dict<NetworkInterfaceInfo[]>;
  /** Attempts on POST /api/pair per address per minute; defaults to 10. */
  pairLimit?: number;
  /** A device was unlinked (after its streams closed): the speaker falls back (speaker-routes.ts). */
  onRemoved?: (deviceId: string) => void;
  /** A new phone or browser was linked. */
  onPaired?: (device: Device) => void;
};

export function registerDeviceRoutes(app: FastifyInstance, deps: DeviceRouteDeps) {
  const { devices, events } = deps;
  const now = deps.now ?? (() => new Date());
  const pairing = deps.pairing ?? createPairing({ now: () => now().getTime() });
  const tailscaleName = deps.tailscaleName ?? createTailscaleName();
  const interfaces = deps.interfaces ?? systemInterfaces;
  const pairLimit = createRateLimit({ limit: deps.pairLimit ?? 10, windowMs: 60_000, now: () => now().getTime() });
  const changed = (deviceId: string, change: "paired" | "renamed" | "removed") => events.broadcast("devices", { changed: deviceId, change });
  /** The hook already refuses these from other machines; checked again here so a route never relies on one list. */
  const localOnly = (request: FastifyRequest, reply: FastifyReply) => {
    if (isLocalRequest(request)) return false;
    void reply.code(403).send(LOCAL_ONLY);
    return true;
  };
  const unlink = (id: string) => {
    if (!devices.revoke(id, now())) return false;
    events.closeDevice(id);
    changed(id, "removed");
    deps.onRemoved?.(id);
    return true;
  };

  async function issuePairing(): Promise<PairingOffer> {
    const code = pairing.issue();
    const hub = devices.hub();
    const access = deps.access.status();
    const addresses = hubAddresses({ interfaces: interfaces(), dnsName: access.tailnet ? await tailscaleName() : null, port: access.port, access });
    // A loopback address in the link would point the phone at itself.
    const query = [`h=${encodeURIComponent(hub.id)}`, `n=${encodeURIComponent(hub.name)}`, `s=${encodeURIComponent(code.secret)}`, ...addresses.filter((address) => address.kind !== "local").map((address) => `u=${encodeURIComponent(address.url)}`)];
    return { ...code, hub, listening: access.listening, addresses, link: `nefarith://pair?${query.join("&")}` };
  }
  app.decorate("issuePairing", issuePairing);

  /** The live pairing code (a new one when there is none or it is nearly out), with where the phone can find this hub. */
  app.post("/api/devices/pairing", async (request, reply) => {
    if (localOnly(request, reply)) return reply;
    reply.header("cache-control", "no-store");
    return issuePairing();
  });

  /** Phone access: which networks the phone listener takes connections from. */
  app.get("/api/devices/access", async (request, reply) => {
    if (localOnly(request, reply)) return reply;
    return deps.access.status();
  });

  app.put("/api/devices/access", async (request, reply) => {
    if (localOnly(request, reply)) return reply;
    const parsed = accessBody.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: zodError(parsed.error), reason: "invalid" });
    const status = await deps.access.set(parsed.data);
    events.broadcast("devices", { change: "access" });
    return status;
  });

  /** A phone or browser trades the code or secret for its own token. */
  app.post("/api/pair", async (request, reply) => {
    const limited = pairLimit.hit(request.socket.remoteAddress ?? "unknown");
    if (!limited.ok) {
      return reply.code(429).header("retry-after", String(limited.retryAfterS)).send({ error: "Too many tries. Wait a minute and try again.", reason: "rate-limited" });
    }
    const parsed = pairBody.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: zodError(parsed.error), reason: "invalid" });
    const { secret, code, platform } = parsed.data;
    const result = pairing.redeem(secret !== undefined ? { secret } : { code });
    if (!result.ok) {
      if (result.reason === "wrong") {
        return reply.code(401).send({ error: secret !== undefined ? "That link isn't right." : "That code isn't right.", reason: "wrong", attemptsLeft: result.attemptsLeft });
      }
      const error = result.reason === "burned" ? "Too many wrong codes. Make a new one on the Mac." : "That code has expired or was already used. Make a new one on the Mac.";
      return reply.code(410).send({ error, reason: result.reason });
    }
    const name = parsed.data.name ?? (platform === "ios" ? "iPhone" : "Browser");
    const { device, token } = devices.create({ name, platform, address: requestAddress(request), now: now() });
    changed(device.id, "paired");
    deps.onPaired?.(device);
    reply.header("cache-control", "no-store");
    if (platform === "web") reply.header("set-cookie", deviceCookie(token));
    return { token, deviceId: device.id, hub: devices.hub() };
  });

  app.get("/api/devices", async (request, reply) => {
    if (localOnly(request, reply)) return reply;
    return { devices: devices.list().map(deviceView), hub: devices.hub() };
  });

  app.patch("/api/devices/:id", async (request, reply) => {
    if (localOnly(request, reply)) return reply;
    const parsed = renameBody.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: zodError(parsed.error), reason: "invalid" });
    const device = devices.rename((request.params as { id: string }).id, parsed.data.name);
    if (!device) return reply.code(404).send({ error: "There's no linked device by that id.", reason: "not-found" });
    changed(device.id, "renamed");
    return { device: deviceView(device) };
  });

  app.delete("/api/devices/:id", async (request, reply) => {
    if (localOnly(request, reply)) return reply;
    const id = (request.params as { id: string }).id;
    if (!unlink(id)) return reply.code(404).send({ error: "There's no linked device by that id.", reason: "not-found" });
    return { removed: id };
  });

  /** The calling device (its token says which). */
  app.get("/api/devices/me", async (request, reply) => {
    if (!request.device) return reply.code(404).send({ error: "This isn't a linked device.", reason: "not-linked" });
    return { device: deviceView(request.device), hub: devices.hub() };
  });

  /** A phone unlinks itself. */
  app.delete("/api/devices/me", async (request, reply) => {
    if (!request.device) return reply.code(404).send({ error: "This isn't a linked device.", reason: "not-linked" });
    const id = request.device.id;
    unlink(id);
    reply.header("set-cookie", clearedDeviceCookie());
    return { removed: id };
  });

  app.get("/pair", async (_request, reply) =>
    reply
      .header("content-type", "text/html; charset=utf-8")
      .header("cache-control", "no-store")
      .header("content-security-policy", "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'")
      .header("x-frame-options", "DENY")
      .header("referrer-policy", "no-referrer")
      .send(PAIR_PAGE),
  );
}

/** The browser pairing page: no external assets, nothing from the request in it. */
export const PAIR_PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark">
<title>Link this browser</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 16px; background: #0f0f12; color: #ececf1; font: 16px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
  main { width: 100%; max-width: 360px; }
  h1 { font-size: 22px; font-weight: 600; margin: 0 0 8px; }
  p { margin: 0 0 20px; color: #a3a3ad; }
  input { width: 100%; padding: 14px; font-size: 28px; letter-spacing: 0.3em; text-align: center; font-variant-numeric: tabular-nums; color: inherit; background: #1b1b21; border: 1px solid #33333d; border-radius: 10px; }
  input:focus { outline: 2px solid #8b7cf6; outline-offset: 1px; border-color: transparent; }
  button { width: 100%; margin-top: 12px; padding: 12px; font: inherit; font-weight: 600; color: #0f0f12; background: #ececf1; border: 0; border-radius: 10px; cursor: pointer; }
  button:disabled { opacity: 0.5; cursor: default; }
  #status { min-height: 1.5em; margin: 12px 0 0; color: #f0a0a0; }
</style>
</head>
<body>
<main>
  <h1>Link this browser</h1>
  <p>Type the 6-digit code from Settings › iPhone on the Mac running Nefarith.</p>
  <form id="pair" autocomplete="off">
    <input id="code" name="code" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" placeholder="000000" aria-label="Pairing code" required autofocus>
    <button id="go" type="submit">Link</button>
  </form>
  <p id="status" role="status"></p>
</main>
<script>
(function () {
  var form = document.getElementById("pair");
  var input = document.getElementById("code");
  var go = document.getElementById("go");
  var status = document.getElementById("status");
  function deviceName() {
    var ua = navigator.userAgent;
    if (/iPhone/.test(ua)) return "Browser on iPhone";
    if (/iPad/.test(ua)) return "Browser on iPad";
    if (/Android/.test(ua)) return "Browser on Android";
    if (/Macintosh/.test(ua)) return "Browser on a Mac";
    if (/Windows/.test(ua)) return "Browser on Windows";
    if (/Linux/.test(ua)) return "Browser on Linux";
    return "Browser";
  }
  input.addEventListener("input", function () { input.value = input.value.replace(/\\D/g, "").slice(0, 6); });
  form.addEventListener("submit", function (event) {
    event.preventDefault();
    var code = input.value.replace(/\\D/g, "");
    if (code.length !== 6) { status.textContent = "The code is 6 digits."; return; }
    go.disabled = true;
    status.textContent = "";
    fetch("/api/pair", {
      method: "POST",
      headers: { "content-type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ code: code, name: deviceName(), platform: "web" })
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (body) {
        if (res.ok) { location.replace("/"); return; }
        status.textContent = body.error || "That didn't work. Try again.";
        go.disabled = false;
        input.select();
      });
    }, function () {
      status.textContent = "Couldn't reach the hub. Check the connection and try again.";
      go.disabled = false;
    });
  });
})();
</script>
</body>
</html>
`;
