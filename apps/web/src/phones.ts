import qrcode from "qrcode-generator";

/**
 * Settings › iPhone in the browser: phone access, pairing codes and linked devices
 * (apps/hub/device-routes.ts, docs/apps/IOS.md). The Mac app's counterpart is
 * Settings/PhonesPane.swift; keep the words the same. Every route here is local-only,
 * so a browser on another machine gets 403 and is told where to go instead.
 */

/** `GET`/`PUT /api/devices/access` (`AccessStatus` in apps/hub/phone-access.ts). */
export type AccessStatus = {
  tailnet: boolean;
  lan: boolean;
  forced: { tailnet: boolean; lan: boolean };
  listening: "local" | "network";
  port: number;
  error: string | null;
  errorCode: string | null;
  /** Why phones can't get in whatever is chosen (NEF_PHONE_ACCESS=off, or a hub not on 8787); missing on older hubs. */
  blocked?: string | null;
};

export type HubAddress = { kind: "tailscale" | "lan" | "local"; url: string };

/** `POST /api/devices/pairing` (`PairingOffer` in apps/hub/device-routes.ts). */
export type PairingOffer = {
  code: string;
  secret: string;
  expiresAt: string;
  hub: { id: string; name: string };
  listening: "local" | "network";
  addresses: HubAddress[];
  link: string;
};

/** `GET /api/devices` (`DeviceView` in apps/hub/devices.ts). */
export type LinkedDevice = {
  id: string;
  name: string;
  platform: "ios" | "web";
  createdAt: string;
  lastSeenAt: string | null;
  lastAddress: string | null;
};

export const LOCAL_ONLY = "Manage iPhones from the machine Nefarith runs on.";
export const NO_TAILSCALE = "Install Tailscale on this Mac and your iPhone to use Nefarith away from home.";
export const LAN_NOTE = "Traffic on your home Wi‑Fi isn't encrypted the way Tailscale is.";

/** What a failed call should say: the local-only refusal gets its own line. */
export function failureLine(status: number, body: { error?: string; reason?: string } | null, fallback: string): string {
  if (status === 403) return LOCAL_ONLY;
  return body?.error || `${fallback} (${status}).`;
}

/** Time left on a code as m:ss, never below 0:00. */
export function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

/** The 6-digit code in two groups of three, as it is easiest to read out and type. */
export function groupCode(code: string): string {
  return code.length === 6 ? `${code.slice(0, 3)} ${code.slice(3)}` : code;
}

/** When a device was last seen, in words. */
export function lastSeenLine(iso: string | null, now: number): string {
  if (!iso) return "Not seen yet";
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return "Not seen yet";
  const seconds = Math.max(0, Math.round((now - then) / 1000));
  if (seconds < 60) return "Seen just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `Seen ${minutes} ${minutes === 1 ? "minute" : "minutes"} ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `Seen ${hours} ${hours === 1 ? "hour" : "hours"} ago`;
  const days = Math.floor(hours / 24);
  if (days === 1) return "Seen yesterday";
  if (days < 30) return `Seen ${days} days ago`;
  return `Seen ${new Date(then).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}`;
}

/** One line under a device's name: what it is, when it was last seen, and from where. */
export function deviceDetail(device: LinkedDevice, now: number): string {
  const seen = lastSeenLine(device.lastSeenAt, now);
  const parts = [platformName(device.platform), seen.charAt(0).toLowerCase() + seen.slice(1)];
  if (device.lastAddress) parts.push(`from ${device.lastAddress}`);
  return parts.join(", ");
}

export function platformName(platform: LinkedDevice["platform"]): string {
  return platform === "ios" ? "iPhone app" : "Browser";
}

/** Where the phone will look for this hub, Tailscale first; this machine's own address is left out. */
export function phoneAddresses(addresses: readonly HubAddress[]): HubAddress[] {
  const rank = { tailscale: 0, lan: 1, local: 2 } as const;
  return addresses.filter((address) => address.kind !== "local").sort((a, b) => rank[a.kind] - rank[b.kind]);
}

export function addressHost(url: string): string {
  return url.replace(/^[a-z]+:\/\//i, "").replace(/\/$/, "");
}

/** The listener's state in plain words, or null when phone access is off. */
export function accessLine(status: AccessStatus): { text: string; tone: "ok" | "warn" | "busy" } | null {
  if (status.blocked) return { text: status.blocked, tone: "warn" };
  if (!status.tailnet && !status.lan) return null;
  if (status.error) {
    if (status.errorCode === "EADDRINUSE") {
      return { text: `Another app is using port ${status.port}, so your iPhone can't connect. Quit that app, then turn this off and on.`, tone: "warn" };
    }
    return { text: `Your iPhone can't connect: ${status.error}`, tone: "warn" };
  }
  if (status.listening !== "network") return { text: "Opening…", tone: "busy" };
  return { text: `Waiting for your iPhone on port ${status.port}.`, tone: "ok" };
}

/** A code is worth showing while it has time left and the listener is open. */
export function codeIsLive(offer: PairingOffer | null, now: number): boolean {
  return offer !== null && Date.parse(offer.expiresAt) > now;
}

/**
 * The link as a QR code: one SVG path of dark modules, `size` modules square including a
 * 4-module quiet zone (the white margin the iPhone Camera needs, even in dark mode).
 */
export function qrPath(text: string, quiet = 4): { size: number; d: string } {
  const qr = qrcode(0, "M");
  qr.addData(text, "Byte");
  qr.make();
  const count = qr.getModuleCount();
  let d = "";
  for (let row = 0; row < count; row++) {
    let col = 0;
    while (col < count) {
      if (!qr.isDark(row, col)) {
        col++;
        continue;
      }
      const start = col;
      while (col < count && qr.isDark(row, col)) col++;
      d += `M${start + quiet} ${row + quiet}h${col - start}v1h-${col - start}z`;
    }
  }
  return { size: count + quiet * 2, d };
}
