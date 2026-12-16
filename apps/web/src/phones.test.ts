import { describe, expect, it } from "vitest";
import {
  LOCAL_ONLY,
  accessLine,
  addressHost,
  codeIsLive,
  deviceDetail,
  failureLine,
  formatCountdown,
  groupCode,
  lastSeenLine,
  phoneAddresses,
  qrPath,
  type AccessStatus,
  type PairingOffer,
} from "./phones.ts";

const base: AccessStatus = { tailnet: true, lan: false, forced: { tailnet: false, lan: false }, listening: "network", port: 8787, error: null, errorCode: null };

describe("phones", () => {
  it("counts down as m:ss and stops at 0:00", () => {
    expect(formatCountdown(600_000)).toBe("10:00");
    expect(formatCountdown(59_001)).toBe("1:00");
    expect(formatCountdown(9_000)).toBe("0:09");
    expect(formatCountdown(-5)).toBe("0:00");
  });

  it("groups the code in threes", () => {
    expect(groupCode("123456")).toBe("123 456");
    expect(groupCode("12")).toBe("12");
  });

  it("says a local-only refusal in the owner's words", () => {
    expect(failureLine(403, { error: "That's done on the Mac running the hub.", reason: "local-only" }, "x")).toBe(LOCAL_ONLY);
    expect(failureLine(500, { error: "Boom" }, "x")).toBe("Boom");
    expect(failureLine(502, null, "Didn't load")).toBe("Didn't load (502).");
  });

  it("puts Tailscale first and leaves this machine out", () => {
    const list = phoneAddresses([
      { kind: "lan", url: "http://192.168.1.4:8787" },
      { kind: "local", url: "http://127.0.0.1:8787" },
      { kind: "tailscale", url: "http://mac.tail1.ts.net:8787" },
    ]);
    expect(list.map((address) => address.kind)).toEqual(["tailscale", "lan"]);
    expect(addressHost(list[0]!.url)).toBe("mac.tail1.ts.net:8787");
  });

  it("describes the listener", () => {
    expect(accessLine({ ...base, tailnet: false })).toBeNull();
    expect(accessLine({ ...base, tailnet: false, blocked: "Turned off where the hub was started (NEF_PHONE_ACCESS=off)." })).toEqual({ text: "Turned off where the hub was started (NEF_PHONE_ACCESS=off).", tone: "warn" });
    expect(accessLine(base)).toEqual({ text: "Waiting for your iPhone on port 8787.", tone: "ok" });
    expect(accessLine({ ...base, listening: "local", error: "x", errorCode: "EADDRINUSE" })?.text).toContain("Another app is using port 8787");
  });

  it("reads last seen in words", () => {
    const now = Date.parse("2026-12-07T12:00:00Z");
    expect(lastSeenLine(null, now)).toBe("Not seen yet");
    expect(lastSeenLine("2026-12-07T11:59:30Z", now)).toBe("Seen just now");
    expect(lastSeenLine("2026-12-07T11:59:00Z", now)).toBe("Seen 1 minute ago");
    expect(lastSeenLine("2026-12-07T09:00:00Z", now)).toBe("Seen 3 hours ago");
    expect(lastSeenLine("2026-12-06T09:00:00Z", now)).toBe("Seen yesterday");
    expect(lastSeenLine("2026-12-01T09:00:00Z", now)).toBe("Seen 6 days ago");
    expect(deviceDetail({ id: "d", name: "Phone", platform: "ios", createdAt: "", lastSeenAt: null, lastAddress: "100.70.1.9" }, now)).toBe(
      "iPhone app, not seen yet, from 100.70.1.9",
    );
  });

  it("knows when a code has run out", () => {
    const offer = { expiresAt: "2026-12-07T12:10:00Z" } as PairingOffer;
    expect(codeIsLive(offer, Date.parse("2026-12-07T12:09:59Z"))).toBe(true);
    expect(codeIsLive(offer, Date.parse("2026-12-07T12:10:00Z"))).toBe(false);
    expect(codeIsLive(null, 0)).toBe(false);
  });

  it("draws the QR code with a quiet zone", () => {
    const { size, d } = qrPath("nefarith://pair?h=abc&s=def&u=http%3A%2F%2F100.64.0.1%3A8787");
    // Version 3+ at level M is 29+ modules, plus 4 on each side.
    expect(size).toBeGreaterThanOrEqual(29 + 8);
    // The top-left finder starts right after the quiet zone.
    expect(d.startsWith("M4 4h7")).toBe(true);
  });
});
