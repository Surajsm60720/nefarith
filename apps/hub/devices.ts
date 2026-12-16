import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { hostname } from "node:os";
import type { DatabaseSync } from "node:sqlite";

/**
 * Phones and browsers on other machines that may talk to the hub (docs/apps/IOS.md, "Hub: pairing
 * and auth"). A device is linked once with a short-lived pairing code or secret and gets its own
 * token; the hub keeps only the token's sha256, so the database alone can't be used to sign in.
 *
 * Requests from this machine (`isLocalRequest`) are trusted as before (with NEF_LOCAL_TOKEN set,
 * only when they show it); everything else needs a token (device-routes.ts). Phones reach the hub through a second, filtered listener
 * (phone-access.ts) whose sockets are marked here, so they never count as this machine.
 */

/** Which networks phones may connect from (phone-access.ts). Both off by default. */
export type PhoneAccess = { tailnet: boolean; lan: boolean };

export const DEVICE_PLATFORMS = ["ios", "web"] as const;
type DevicePlatform = (typeof DEVICE_PLATFORMS)[number];

export type Device = {
  id: string;
  name: string;
  platform: DevicePlatform;
  created_at: string;
  last_seen_at: string | null;
  last_address: string | null;
  revoked_at: string | null;
};

/** How a device is shown to the owner: never the token or its hash. */
export type DeviceView = {
  id: string;
  name: string;
  platform: DevicePlatform;
  createdAt: string;
  lastSeenAt: string | null;
  lastAddress: string | null;
};

export const deviceView = (device: Device): DeviceView => ({
  id: device.id,
  name: device.name,
  platform: device.platform,
  createdAt: device.created_at,
  lastSeenAt: device.last_seen_at,
  lastAddress: device.last_address,
});

/** `nef_` + 32 random bytes, base64url (43 characters). */
const TOKEN_SHAPE = /^nef_[A-Za-z0-9_-]{43}$/;
/** last_seen_at is written at most this often per device. */
export const SEEN_EVERY_MS = 60_000;

export function newDeviceToken(): string {
  return `nef_${randomBytes(32).toString("base64url")}`;
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** Equal strings, in time that doesn't depend on where they differ (both are hashed first). */
function sameSecret(a: string, b: string): boolean {
  return timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());
}

const COLUMNS = "id, name, platform, created_at, last_seen_at, last_address, revoked_at";

export function createDeviceStore(db: DatabaseSync, opts: { hubName?: () => string } = {}) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS devices (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      platform TEXT NOT NULL CHECK (platform IN ('ios', 'web')),
      token_hash TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL,
      last_seen_at TEXT,
      last_address TEXT,
      revoked_at TEXT
    );
    CREATE TABLE IF NOT EXISTS hub_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);

  const findByHash = db.prepare(`SELECT ${COLUMNS}, token_hash FROM devices WHERE token_hash = ? AND revoked_at IS NULL`);
  const byId = db.prepare(`SELECT ${COLUMNS} FROM devices WHERE id = ?`);

  /** This hub's id, made once and kept: the phone checks it so it never sends its token to another hub. */
  function hubId(): string {
    const row = db.prepare(`SELECT value FROM hub_meta WHERE key = 'hub_id'`).get() as { value: string } | undefined;
    if (row) return row.value;
    const id = randomUUID();
    db.prepare(`INSERT OR IGNORE INTO hub_meta (key, value) VALUES ('hub_id', ?)`).run(id);
    return (db.prepare(`SELECT value FROM hub_meta WHERE key = 'hub_id'`).get() as { value: string }).value;
  }

  return {
    /** What the owner chose in Settings › iPhone; both off until they turn one on. */
    phoneAccess(): PhoneAccess {
      const row = db.prepare(`SELECT value FROM hub_meta WHERE key = 'phone_access'`).get() as { value: string } | undefined;
      try {
        const saved = row ? (JSON.parse(row.value) as Partial<PhoneAccess>) : {};
        return { tailnet: saved.tailnet === true, lan: saved.lan === true };
      } catch {
        return { tailnet: false, lan: false };
      }
    },

    setPhoneAccess(access: PhoneAccess): void {
      db.prepare(`INSERT INTO hub_meta (key, value) VALUES ('phone_access', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(
        JSON.stringify({ tailnet: access.tailnet === true, lan: access.lan === true }),
      );
    },

    /** A small piece of hub state kept across restarts (JSON text), or null. */
    meta(key: string): string | null {
      const row = db.prepare(`SELECT value FROM hub_meta WHERE key = ?`).get(key) as { value: string } | undefined;
      return row?.value ?? null;
    },

    setMeta(key: string, value: string): void {
      db.prepare(`INSERT INTO hub_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(key, value);
    },

    hub(): { id: string; name: string } {
      return { id: hubId(), name: opts.hubName?.() ?? hubNameFrom(hostname()) };
    },

    /** A new linked device; the token is returned once and never stored. */
    create(input: { name: string; platform: DevicePlatform; address?: string | null; now: Date }): { device: Device; token: string } {
      const token = newDeviceToken();
      const id = randomUUID();
      const at = input.now.toISOString();
      db.prepare(
        `INSERT INTO devices (id, name, platform, token_hash, created_at, last_seen_at, last_address) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(id, input.name, input.platform, hashToken(token), at, at, input.address ?? null);
      return { device: byId.get(id) as Device, token };
    },

    /** The live device holding `token`, or undefined. Revoked devices never match. */
    findByToken(token: string): Device | undefined {
      if (!TOKEN_SHAPE.test(token)) return undefined;
      const hash = hashToken(token);
      const row = findByHash.get(hash) as (Device & { token_hash: string }) | undefined;
      if (!row) return undefined;
      // The row was found by its hash; compare again in constant time all the same.
      if (!timingSafeEqual(Buffer.from(row.token_hash, "hex"), Buffer.from(hash, "hex"))) return undefined;
      const { token_hash: _hash, ...device } = row;
      return device;
    },

    get(id: string): Device | undefined {
      return byId.get(id) as Device | undefined;
    },

    /** Still linked (not removed): checked again where a device's request writes, after its token was. */
    linked(id: string): boolean {
      const device = byId.get(id) as Device | undefined;
      return device !== undefined && device.revoked_at === null;
    },

    /** Linked devices, newest first. Removed ones aren't listed. */
    list(): Device[] {
      return db.prepare(`SELECT ${COLUMNS} FROM devices WHERE revoked_at IS NULL ORDER BY created_at DESC`).all() as Device[];
    },

    /** Notes that the device was here, at most once a minute. True when it wrote. */
    touch(device: Device, address: string | null, now: Date): boolean {
      const last = device.last_seen_at ? Date.parse(device.last_seen_at) : 0;
      if (now.getTime() - last < SEEN_EVERY_MS) return false;
      db.prepare(`UPDATE devices SET last_seen_at = ?, last_address = ? WHERE id = ? AND revoked_at IS NULL`).run(
        now.toISOString(),
        address,
        device.id,
      );
      return true;
    },

    rename(id: string, name: string): Device | undefined {
      const result = db.prepare(`UPDATE devices SET name = ? WHERE id = ? AND revoked_at IS NULL`).run(name, id);
      return result.changes ? (byId.get(id) as Device) : undefined;
    },

    /** Unlinks a device: its token stops working at once. False when it wasn't linked. */
    revoke(id: string, now: Date): boolean {
      return db.prepare(`UPDATE devices SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL`).run(now.toISOString(), id).changes > 0;
    },
  };
}

export type DeviceStore = ReturnType<typeof createDeviceStore>;

/** "Studio.local" → "Studio". */
export function hubNameFrom(host: string): string {
  return host.replace(/\.local\.?$/i, "").trim() || "Nefarith";
}

// ---- Pairing codes ----

export const PAIRING_TTL_MS = 10 * 60_000;
const PAIRING_MAX_WRONG = 5;
const REUSE_MIN_LEFT_MS = 2 * 60_000;

type PairingCode = { code: string; secret: string; expiresAt: string };
type PairingResult = { ok: true } | { ok: false; reason: "none" | "expired" | "wrong" | "burned"; attemptsLeft?: number };

/**
 * The one live pairing code, in memory only (a restart forgets it). Asking again returns the
 * live code while it has over two minutes left, then a new one replaces it; a code works once; five wrong guesses burn it. The 6-digit code is for typing, the
 * 128-bit secret rides in the QR / link.
 */
export function createPairing(opts: { now?: () => number; ttlMs?: number; maxWrong?: number } = {}) {
  const now = opts.now ?? Date.now;
  const ttlMs = opts.ttlMs ?? PAIRING_TTL_MS;
  const maxWrong = opts.maxWrong ?? PAIRING_MAX_WRONG;
  let live: { code: string; secret: string; expiresAt: number; wrong: number; codeBurned: boolean } | null = null;

  return {
    issue(): PairingCode {
      // Several Settings screens open at once (the Mac pane, a browser) share the live code, so
      // none of them shows one that another made dead. Near its end it's replaced as before.
      if (live && !live.codeBurned && live.expiresAt - now() > REUSE_MIN_LEFT_MS) {
        return { code: live.code, secret: live.secret, expiresAt: new Date(live.expiresAt).toISOString() };
      }
      const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
      const secret = randomBytes(16).toString("base64url");
      live = { code, secret, expiresAt: now() + ttlMs, wrong: 0, codeBurned: false };
      return { code, secret, expiresAt: new Date(live.expiresAt).toISOString() };
    },

    /** Uses the live code up when `secret` (or, without one, `code`) matches it. */
    redeem(input: { code?: string; secret?: string }): PairingResult {
      if (!live) return { ok: false, reason: "none" };
      if (now() >= live.expiresAt) {
        live = null;
        return { ok: false, reason: "expired" };
      }
      // The 128-bit secret can't be guessed, so wrong tries only count against the typed code:
      // someone burning the code by guessing doesn't stop the QR code from working.
      if (input.secret !== undefined) {
        if (sameSecret(input.secret, live.secret)) {
          live = null;
          return { ok: true };
        }
        return { ok: false, reason: "wrong" };
      }
      if (live.codeBurned) return { ok: false, reason: "burned" };
      if (input.code !== undefined && sameSecret(input.code, live.code)) {
        live = null;
        return { ok: true };
      }
      live.wrong += 1;
      if (live.wrong >= maxWrong) {
        live.codeBurned = true;
        return { ok: false, reason: "burned" };
      }
      return { ok: false, reason: "wrong", attemptsLeft: maxWrong - live.wrong };
    },

    /** Whether a code is waiting (and not yet expired). */
    active(): boolean {
      return Boolean(live && now() < live.expiresAt);
    },

    cancel(): void {
      live = null;
    },
  };
}

export type Pairing = ReturnType<typeof createPairing>;

// ---- A small fixed-window rate limit (POST /api/pair) ----

export function createRateLimit(opts: { limit: number; windowMs: number; now?: () => number }) {
  const now = opts.now ?? Date.now;
  const hits = new Map<string, { count: number; start: number }>();
  return {
    /** Counts one attempt from `key`. `retryAfterS` when over the limit. */
    hit(key: string): { ok: true } | { ok: false; retryAfterS: number } {
      const at = now();
      if (hits.size > 1000) {
        for (const [k, entry] of hits) if (at - entry.start >= opts.windowMs) hits.delete(k);
      }
      const entry = hits.get(key);
      if (!entry || at - entry.start >= opts.windowMs) {
        hits.set(key, { count: 1, start: at });
        return { ok: true };
      }
      entry.count += 1;
      if (entry.count > opts.limit) return { ok: false, retryAfterS: Math.max(1, Math.ceil((entry.start + opts.windowMs - at) / 1000)) };
      return { ok: true };
    },
  };
}

// ---- Who is asking ----

type RequestLike = {
  headers: Record<string, string | string[] | undefined>;
  socket?: { remoteAddress?: string | undefined } | null;
};

/** Sockets accepted by the phone listener (phone-access.ts): never this machine, whatever their address. */
const networkSockets = new WeakSet<object>();

export function markNetworkSocket(socket: object): void {
  networkSockets.add(socket);
}

export function isNetworkSocket(socket: object | null | undefined): boolean {
  return Boolean(socket && networkSockets.has(socket));
}

/**
 * NEF_TRUST_LOOPBACK=0: even this machine needs a token (a self-hosted hub behind userspace Tailscale or `ssh -L`).
 * With NEF_LOCAL_TOKEN set as well, a direct loopback request that shows that token still counts as this
 * machine (`isLocalRequest`): the owner's way to list and unlink devices and confirm held changes.
 */
export function trustsLoopback(): boolean {
  return process.env.NEF_TRUST_LOOPBACK?.trim() !== "0";
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

/** The Host header's name, without the port or IPv6 brackets. */
function hostName(header: string | string[] | undefined): string | null {
  if (typeof header !== "string") return null;
  const value = header.trim().toLowerCase();
  if (value.startsWith("[")) {
    const end = value.indexOf("]");
    return end > 0 && (end === value.length - 1 || /^:\d+$/.test(value.slice(end + 1))) ? value.slice(1, end) : null;
  }
  return value.replace(/:\d+$/, "");
}

/** 127.0.0.0/8, ::1, and IPv4-mapped loopback. */
export function isLoopback(address: string | undefined | null): boolean {
  if (!address) return false;
  const value = address.trim().toLowerCase();
  if (value === "::1" || value === "0:0:0:0:0:0:0:1") return true;
  const v4 = value.startsWith("::ffff:") ? value.slice(7) : value;
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(v4);
}

const PROXY_HEADERS = ["x-forwarded-for", "forwarded", "x-real-ip"] as const;

/** The header the Mac app's native requests carry the launch secret in, and the cookie its stage page carries it in. */
export const LOCAL_TOKEN_HEADER = "x-nef-local-token";
export const LOCAL_TOKEN_COOKIE = "nef_local";

/**
 * NEF_LOCAL_TOKEN: the secret the Mac app makes at each launch and hands the hub it starts. When
 * set, "this machine" also has to show it, so another process or another macOS user on the Mac
 * can't read memories and chats just by connecting to 127.0.0.1. Unset (`npm run dev`, a
 * self-hosted hub without the Mac app), loopback is trusted as before.
 */
export function localToken(): string | null {
  const value = process.env.NEF_LOCAL_TOKEN?.trim();
  return value ? value : null;
}

/** A cookie's value from the Cookie header, or null. */
export function cookieValue(header: string | string[] | undefined, name: string): string | null {
  if (typeof header !== "string") return null;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return null;
}

/** Whether the request shows this launch's local token (header or cookie). True when none is set. */
export function hasLocalToken(request: Pick<RequestLike, "headers">): boolean {
  const expected = localToken();
  if (!expected) return true;
  const header = request.headers[LOCAL_TOKEN_HEADER];
  const shown = typeof header === "string" ? header.trim() : cookieValue(request.headers.cookie, LOCAL_TOKEN_COOKIE);
  return typeof shown === "string" && shown !== "" && sameSecret(shown, expected);
}

/**
 * This machine, directly: not a phone-listener socket, a loopback address, a Host of exactly
 * localhost / 127.0.0.1 / ::1, nothing saying a proxy passed it on (`tailscale serve`, a
 * reverse proxy would make every phone look local), and, when NEF_LOCAL_TOKEN is set, that
 * token. With NEF_TRUST_LOOPBACK=0 only with NEF_LOCAL_TOKEN set and shown; never without it.
 */
export function isLocalRequest(request: RequestLike): boolean {
  if (!trustsLoopback() && !localToken()) return false;
  if (isNetworkSocket(request.socket)) return false;
  if (!isLoopback(request.socket?.remoteAddress)) return false;
  const host = hostName(request.headers.host);
  if (!host || !LOCAL_HOSTS.has(host)) return false;
  if (!PROXY_HEADERS.every((name) => request.headers[name] === undefined)) return false;
  return hasLocalToken(request);
}

/** A direct loopback connection (not the phone listener), token or not: for the Mac app's "is that hub mine?" check. */
export function isLoopbackSocket(request: RequestLike): boolean {
  return !isNetworkSocket(request.socket) && isLoopback(request.socket?.remoteAddress);
}

/** Where a request came from, for the device list: the proxy's first hop when it came through one on this machine. */
export function requestAddress(request: RequestLike): string | null {
  const socket = request.socket?.remoteAddress ?? null;
  if (isLoopback(socket)) {
    const forwarded = request.headers["x-forwarded-for"] ?? request.headers["x-real-ip"];
    const first = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(",")[0]?.trim();
    if (first) return first.slice(0, 64);
  }
  return socket?.replace(/^::ffff:/, "") ?? null;
}

/** The token a request carries: `Authorization: Bearer …`, else the `nef_device` cookie. Never the query string. */
export function tokenFrom(request: RequestLike): string | null {
  const auth = request.headers.authorization;
  if (typeof auth === "string") {
    const match = /^Bearer\s+(\S+)\s*$/i.exec(auth);
    return match ? match[1]! : "";
  }
  return cookieValue(request.headers.cookie, DEVICE_COOKIE);
}

const DEVICE_COOKIE = "nef_device";
const YEAR_S = 31_536_000;

export function deviceCookie(token: string): string {
  return `${DEVICE_COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${YEAR_S}`;
}

export function clearedDeviceCookie(): string {
  return `${DEVICE_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`;
}
