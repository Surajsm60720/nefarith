import assert from "node:assert/strict";
import type { NetworkInterfaceInfo } from "node:os";
import { describe, it } from "vitest";
import { addressKind, createTailscaleName, dnsNameFrom, hubAddresses } from "./hub-network.ts";

const v4 = (address: string, internal = false): NetworkInterfaceInfo => ({
  address,
  netmask: "255.255.255.0",
  family: "IPv4",
  mac: "00:00:00:00:00:00",
  internal,
  cidr: `${address}/24`,
});

const interfaces = {
  lo0: [v4("127.0.0.1", true), { ...v4("::1", true), family: "IPv6" as const, scopeid: 0 }],
  en0: [v4("192.168.1.20"), { ...v4("fe80::1"), family: "IPv6" as const, scopeid: 4 }],
  utun4: [v4("100.101.102.103")],
  bridge0: [v4("169.254.3.4"), v4("8.8.4.4")],
  en1: [v4("10.0.0.7"), v4("192.168.1.20")],
};

describe("hub addresses", () => {
  const both = { tailnet: true, lan: true };
  it("sorts the tailnet first, then the LAN, then this machine", () => {
    assert.equal(addressKind("100.64.0.1"), "tailscale");
    assert.equal(addressKind("100.127.255.254"), "tailscale");
    assert.equal(addressKind("100.128.0.1"), null);
    assert.equal(addressKind("172.16.0.1"), "lan");
    assert.equal(addressKind("172.32.0.1"), null);
    assert.equal(addressKind("169.254.1.1"), null);
    assert.deepEqual(hubAddresses({ interfaces, dnsName: "studio.tail1234.ts.net", port: 8787, access: both }), [
      { kind: "tailscale", url: "http://studio.tail1234.ts.net:8787" },
      { kind: "tailscale", url: "http://100.101.102.103:8787" },
      { kind: "lan", url: "http://192.168.1.20:8787" },
      { kind: "lan", url: "http://10.0.0.7:8787" },
      { kind: "local", url: "http://127.0.0.1:8787" },
    ]);
    assert.deepEqual(hubAddresses({ interfaces: {}, dnsName: null, port: 8899, access: both }), [{ kind: "local", url: "http://127.0.0.1:8899" }]);
  });

  it("offers only the networks phone access is on for", () => {
    assert.deepEqual(hubAddresses({ interfaces, dnsName: "studio.tail1234.ts.net", port: 8787, access: { tailnet: true, lan: false } }).map((a) => a.kind), ["tailscale", "tailscale", "local"]);
    assert.deepEqual(hubAddresses({ interfaces, dnsName: "studio.tail1234.ts.net", port: 8787, access: { tailnet: false, lan: true } }).map((a) => a.url), [
      "http://192.168.1.20:8787",
      "http://10.0.0.7:8787",
      "http://127.0.0.1:8787",
    ]);
    assert.deepEqual(hubAddresses({ interfaces, dnsName: "studio.tail1234.ts.net", port: 8787, access: { tailnet: false, lan: false } }), [{ kind: "local", url: "http://127.0.0.1:8787" }]);
  });
});

describe("Tailscale name", () => {
  it("reads Self.DNSName without the dot, and nothing else", () => {
    assert.equal(dnsNameFrom(JSON.stringify({ Self: { DNSName: "Studio.tail1234.ts.net." } })), "studio.tail1234.ts.net");
    assert.equal(dnsNameFrom(JSON.stringify({ Self: { DNSName: "" } })), null);
    assert.equal(dnsNameFrom(JSON.stringify({ Self: { DNSName: "evil host/x" } })), null);
    assert.equal(dnsNameFrom("not json"), null);
    assert.equal(dnsNameFrom("{}"), null);
  });

  it("tries each CLI that exists, keeps the answer a minute, and never fails", async () => {
    let t = 0;
    const calls: string[] = [];
    const lookUp = createTailscaleName({
      clis: ["/missing", "/broken", "/ok"],
      exists: (path) => path !== "/missing",
      now: () => t,
      run: async (file, args, timeoutMs) => {
        calls.push(file);
        assert.deepEqual(args, ["status", "--json"]);
        assert.equal(timeoutMs, 1_500);
        if (file === "/broken") throw new Error("timed out");
        return JSON.stringify({ Self: { DNSName: "studio.tail1234.ts.net." } });
      },
    });
    const [a, b] = await Promise.all([lookUp(), lookUp()]);
    assert.equal(a, "studio.tail1234.ts.net");
    assert.equal(b, a);
    assert.deepEqual(calls, ["/broken", "/ok"]);
    t = 59_999;
    await lookUp();
    assert.equal(calls.length, 2);
    t = 60_000;
    await lookUp();
    assert.equal(calls.length, 4);

    const none = createTailscaleName({ clis: ["/nowhere"], exists: () => false });
    assert.equal(await none(), null);
  });
});
