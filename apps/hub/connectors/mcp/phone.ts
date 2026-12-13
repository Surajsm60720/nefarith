import { isIP } from "node:net";
import { addressKind } from "../builtin/http.ts";

/**
 * Why the phone may not save this server, or null: it must be at an https address on the internet. Plain
 * http, this Mac, its network and tailnet (any private, loopback, link-local or reserved address, however
 * it's written), and anything that runs a command stay with the Mac app. A name is checked again at every
 * connection, by the guarded fetch the phone's servers use (`reach: "public"`), so one that resolves to a
 * private address never connects.
 */
export function phoneServerProblem(input: { transport: string; url?: string }): string | null {
  if (input.transport !== "http") return "Servers that run a command on the Mac are added in the Mac app.";
  let url: URL;
  try {
    url = new URL((input.url ?? "").trim());
  } catch {
    return null; // checkServerInput says what's wrong with it
  }
  if (url.protocol !== "https:") return "From the phone, a server's address must start with https://.";
  const ON_NETWORK = "A server on the Mac or your own network is added in the Mac app.";
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  if (!host) return ON_NETWORK;
  if (isIP(host)) return addressKind(host) === "public" ? null : ON_NETWORK;
  // A one-word name, .local, .localhost, .internal, .lan, .home.arpa: names only a local network answers.
  if (!host.includes(".") || /(?:^|\.)(?:localhost|local|internal|intranet|lan|home|corp|home\.arpa|ts\.net)$/.test(host)) return ON_NETWORK;
  return null;
}
