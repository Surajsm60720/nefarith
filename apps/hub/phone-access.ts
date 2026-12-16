import type { Server as HttpServer } from "node:http";
import { createServer, type Server as NetServer, type Socket } from "node:net";
import { isLoopback, markNetworkSocket, type PhoneAccess } from "./devices.ts";

/**
 * How phones reach the hub. The main listener stays on 127.0.0.1 for this machine. When the owner
 * turns phone access on (Settings › iPhone, or NEF_PHONE_ACCESS), a second listener opens on `::`
 * (both IPv4 and IPv6) on the same port. Each connection is checked by its source address before
 * a byte of HTTP is read: the tailnet when `tailnet` is on, private LAN ranges when `lan` is on;
 * anything else is dropped. Accepted sockets are marked (devices.ts) so their requests are never
 * treated as this machine's, then handed to the hub's own HTTP server.
 */

const NO_ACCESS: PhoneAccess = { tailnet: false, lan: false };

const V4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/** Where a connection comes from, by address alone. */
export function sourceKind(address: string | undefined | null): "tailscale" | "lan" | null {
  if (!address) return null;
  let value = address.trim().toLowerCase();
  const zone = value.indexOf("%");
  if (zone >= 0) value = value.slice(0, zone);
  if (value.startsWith("::ffff:") && V4.test(value.slice(7))) value = value.slice(7);
  const v4 = V4.exec(value);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if ([a, b, Number(v4[3]), Number(v4[4])].some((octet) => octet > 255)) return null;
    if (a === 100 && b >= 64 && b <= 127) return "tailscale";
    if (a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31)) return "lan";
    return null;
  }
  if (!value.includes(":")) return null;
  // Tailscale's IPv6 range, fd7a:115c:a1e0::/48, before the wider unique-local range it sits in.
  if (/^fd7a:115c:a1e0:/.test(value)) return "tailscale";
  // Unique local fc00::/7 and link-local fe80::/10.
  // The first group must be all four digits: "fd::1" is 00fd::1, a public address.
  if (/^f[cd][0-9a-f]{2}:/.test(value) || /^fe[89ab][0-9a-f]:/.test(value)) return "lan";
  return null;
}

export function allowedSource(address: string | undefined | null, access: PhoneAccess): boolean {
  const kind = sourceKind(address);
  return (kind === "tailscale" && access.tailnet) || (kind === "lan" && access.lan);
}

/** The words NEF_PHONE_ACCESS takes. */
const ACCESS_WORDS = new Set(["tailnet", "tailscale", "lan", "off", "0", "none", "no", "false"]);

/** Words in NEF_PHONE_ACCESS it doesn't know ("on", "1"): the hub warns and reads the variable as unset. */
export function unknownAccessWords(value: string | undefined): string[] {
  return (value ?? "").split(",").map((part) => part.trim().toLowerCase()).filter((part) => part && !ACCESS_WORDS.has(part));
}

/**
 * NEF_PHONE_ACCESS="tailnet,lan": set from the environment (a self-hosted or headless hub). When set, it is the
 * access exactly: a saved "lan" in a copied data folder doesn't come back with `tailnet`. Null when unset, or
 * when it holds a word the hub doesn't know (then Settings decides, as if unset).
 */
export function accessFromEnv(value: string | undefined): PhoneAccess | null {
  const parts = new Set((value ?? "").split(",").map((part) => part.trim().toLowerCase()).filter(Boolean));
  if (!parts.size || unknownAccessWords(value).length) return null;
  return { tailnet: parts.has("tailnet") || parts.has("tailscale"), lan: parts.has("lan") };
}

/** The port the Mac app's hub (and a default self-hosted one) runs on. */
export const DEFAULT_PORT = 8787;

/**
 * Why phones can't get in whatever Settings says, or null. NEF_PHONE_ACCESS=off keeps the phone listener
 * shut (a test hub, or a copy of someone's data). A hub on another port than 8787 with NEF_PHONE_ACCESS
 * unset is shut too: a throwaway hub run on a copied data folder would otherwise open the network
 * listener the copy's settings had on. Setting NEF_PHONE_ACCESS (lan, tailnet) opens it on any port.
 */
export function accessBlockFromEnv(value: string | undefined, port: number): string | null {
  const said = unknownAccessWords(value).length ? "" : (value ?? "").trim().toLowerCase();
  if (["off", "0", "none", "no", "false"].includes(said)) return "Turned off where the hub was started (NEF_PHONE_ACCESS=off).";
  if (!said && port !== DEFAULT_PORT) {
    return `This hub runs on port ${port}, not ${DEFAULT_PORT}, so it only answers on this machine. Set NEF_PHONE_ACCESS (lan, tailnet) where it starts to let phones in.`;
  }
  return null;
}

export type AccessStatus = PhoneAccess & {
  /** Turned on by NEF_PHONE_ACCESS; the owner can't turn these off from Settings. */
  forced: PhoneAccess;
  /** "network" once the phone listener is open; "local" when only this machine can connect. */
  listening: "local" | "network";
  port: number;
  /** Why the phone listener couldn't open (another app has the port), in words. */
  error: string | null;
  errorCode: string | null;
  /** Why phones can't get in whatever is chosen (accessBlockFromEnv), or null. */
  blocked: string | null;
};

function describe(error: unknown, port: number): { message: string; code: string | null } {
  const code = typeof (error as { code?: unknown })?.code === "string" ? (error as { code: string }).code : null;
  if (code === "EADDRINUSE") return { code, message: `Something else is using port ${port} on this machine's network addresses.` };
  if (code === "EACCES") return { code, message: `This machine won't let the hub listen on port ${port}.` };
  return { code, message: error instanceof Error ? error.message : String(error) };
}

export function createPhoneAccess(deps: {
  /** The hub's HTTP server: accepted sockets are handed to it. */
  server: HttpServer;
  port: number;
  load: () => PhoneAccess;
  save: (access: PhoneAccess) => void;
  /** From NEF_PHONE_ACCESS: when set, the access exactly, whatever is saved. */
  forced?: PhoneAccess | null;
  /** Keeps the phone listener shut whatever is saved (accessBlockFromEnv): the reason, or null. */
  blocked?: string | null;
  /** Defaults to `allowedSource`; tests let loopback through to prove it still isn't "local". */
  allowSource?: (address: string | undefined, access: PhoneAccess) => boolean;
}) {
  const fromEnv = deps.forced ?? null;
  const forced = fromEnv ?? NO_ACCESS;
  const allow = deps.allowSource ?? allowedSource;
  const blocked = deps.blocked ?? null;
  const effective = (): PhoneAccess => {
    if (blocked) return { ...NO_ACCESS };
    if (fromEnv) return { ...fromEnv };
    const saved = deps.load();
    return { tailnet: saved.tailnet || forced.tailnet, lan: saved.lan || forced.lan };
  };
  let access = effective();
  let listener: NetServer | null = null;
  let error: { message: string; code: string | null } | null = null;
  const open = new Set<Socket>();
  // One change at a time, so two quick toggles never open two listeners.
  let queue: Promise<unknown> = Promise.resolve();

  function onConnection(socket: Socket) {
    // `localhost` can resolve to ::1, which only this listener answers while it is open: that's
    // this machine, so it is handled exactly as on the loopback listener (still judged by Host).
    if (!deps.allowSource && isLoopback(socket.remoteAddress)) {
      deps.server.emit("connection", socket);
      return;
    }
    if (!allow(socket.remoteAddress, access)) {
      socket.destroy();
      return;
    }
    markNetworkSocket(socket);
    open.add(socket);
    socket.once("close", () => open.delete(socket));
    deps.server.emit("connection", socket);
  }

  function listen(host: string): Promise<NetServer> {
    return new Promise((resolve, reject) => {
      const server = createServer(onConnection);
      server.once("error", reject);
      server.listen({ port: deps.port, host, ipv6Only: false }, () => {
        server.off("error", reject);
        server.on("error", (late) => {
          error = describe(late, deps.port);
        });
        resolve(server);
      });
    });
  }

  async function start() {
    try {
      listener = await listen("::");
    } catch (first) {
      // No IPv6 on this machine: IPv4 only.
      const code = (first as { code?: string }).code;
      if (code !== "EAFNOSUPPORT" && code !== "EADDRNOTAVAIL") throw first;
      listener = await listen("0.0.0.0");
    }
  }

  async function stop() {
    const server = listener;
    listener = null;
    if (!server) return;
    for (const socket of open) socket.destroy();
    open.clear();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  function status(): AccessStatus {
    const bound = listener?.address();
    return {
      ...access,
      forced: { ...forced },
      listening: listener ? "network" : "local",
      port: bound && typeof bound === "object" ? bound.port : deps.port,
      error: error?.message ?? null,
      errorCode: error?.code ?? null,
      blocked,
    };
  }

  /** Opens or closes the phone listener to match the setting, and drops connections it no longer allows. */
  function apply(): Promise<AccessStatus> {
    const run = queue.then(async () => {
      access = effective();
      const on = access.tailnet || access.lan;
      if (on && !listener) {
        try {
          await start();
          error = null;
        } catch (failure) {
          error = describe(failure, deps.port);
        }
      } else if (!on) {
        await stop();
        error = null;
      }
      for (const socket of open) if (!allow(socket.remoteAddress, access)) socket.destroy();
      return status();
    });
    queue = run.catch(() => undefined);
    return run;
  }

  return {
    status,
    apply,
    /** Saves the owner's choice and applies it at once. */
    set(next: PhoneAccess): Promise<AccessStatus> {
      deps.save({ tailnet: next.tailnet, lan: next.lan });
      return apply();
    },
    /** Closes the phone listener (the hub is closing). */
    close(): Promise<void> {
      const run = queue.then(stop);
      queue = run.catch(() => undefined);
      return run;
    },
  };
}

export type PhoneAccessControl = ReturnType<typeof createPhoneAccess>;
