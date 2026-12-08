import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConnectorsView, MAC_CONNECTORS_VIEW, type ConnectorsViewProps } from "./ConnectorsPanel.tsx";
import { COPIED, NOT_COPIED, copyFromAction } from "./clipboard.ts";
import {
  accountDetail,
  accountInitials,
  accountTitle,
  changeActions,
  checkConnector,
  clipboardText,
  groupConnectors,
  ConnectorError,
  connectorErrorText,
  lastErrorLine,
  loadConnectors,
  lockedField,
  parseConnectorsEvent,
  readConnectorList,
  removeConnector,
  wordsSentLines,
  saveConnectorConfig,
  setConnectorEnabled,
  setConnectorsMaster,
  statusLine,
  statusTone,
  tokenState,
  type ConnectorList,
} from "./connectors.ts";
import { parseCommand, viewTarget } from "./nativeBridge.ts";
import { createEventChannel, type EventSourceLike } from "./reminders.ts";

const system = {
  id: "system",
  name: "This Mac",
  blurb: "Disk, memory, battery and uptime.",
  kind: "builtin",
  enabled: true,
  status: "ready",
  statusText: "On.",
  actions: [
    { id: "overview", tier: "read", description: "Disk space, memory, battery and uptime." },
    { id: "tidy", tier: "write-local", description: "Not offered yet." },
  ],
  secrets: [],
  config: [],
  lastUsedAt: "2026-12-06T09:00:00Z",
  lastError: null,
};

const homelab = {
  id: "homelab",
  name: "Homelab",
  blurb: "Your server's health.",
  kind: "builtin",
  enabled: true,
  status: "needs_secret",
  statusText: "Needs a token.",
  actions: [{ id: "health", tier: "read", description: "Services up or down." }],
  secrets: [{ key: "token", label: "API token", help: "Make one under Settings › Tokens.", set: false, source: null, envName: "NEF_CONNECTOR_HOMELAB_TOKEN" }],
  configNativeOnly: true,
  config: [{ key: "url", label: "Address", type: "url", placeholder: "https://lab.local", required: true, value: "", source: null, envName: "NEF_CONNECTOR_HOMELAB_URL" }],
  lastUsedAt: null,
  lastError: "Timed out after 10 s",
};

/** A connector without a token: its address stays editable here. */
const feed = {
  ...system,
  id: "feed",
  name: "Feed",
  blurb: "A public feed.",
  configNativeOnly: false,
  config: [{ key: "url", label: "Feed address", type: "url", placeholder: "https://feed.example", required: true, value: "", source: null, envName: "NEF_CONNECTOR_FEED_URL" }],
};

const body = (master = { enabled: true, source: "default" }) => ({ master, connectors: [system, homelab] });

function json(status: number, value: unknown) {
  return new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
}

function render(props: Partial<ConnectorsViewProps> & { list: ConnectorList | null }) {
  return renderToStaticMarkup(createElement(ConnectorsView, { loadError: "", native: false, now: Date.parse("2026-12-06T12:00:00Z"), ...props }));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("connectors from the hub", () => {
  it("reads the list and drops what isn't a connector", () => {
    const list = readConnectorList({ ...body(), connectors: [system, { id: 4 }, homelab] });
    expect(list.connectors.map((c) => c.id)).toEqual(["system", "homelab"]);
    expect(list.master).toEqual({ enabled: true, source: "default" });
    expect(list.connectors[1]!.secrets[0]!.envName).toBe("NEF_CONNECTOR_HOMELAB_TOKEN");
    expect(readConnectorList(null)).toEqual({ master: { enabled: true, source: "default" }, connectors: [] });
  });

  it("loads, toggles, saves config, checks and turns the master on with the right requests", async () => {
    const calls: { url: string; method: string; body: unknown }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : null });
        if (url === "/api/connectors") return json(200, body());
        if (url.endsWith("/check")) return json(200, { ok: true, detail: "3 services up." });
        if (url === "/api/settings") return json(200, { settings: {} });
        return json(200, { ...homelab, enabled: false, status: "off", statusText: "Off." });
      }),
    );
    expect((await loadConnectors()).connectors).toHaveLength(2);
    expect((await setConnectorEnabled("homelab", false))?.status).toBe("off");
    await saveConnectorConfig("homelab", "url", "https://lab.local");
    expect(await checkConnector("homelab")).toEqual({ ok: true, detail: "3 services up." });
    await setConnectorsMaster(true);
    expect(calls.slice(1)).toEqual([
      { url: "/api/connectors/homelab", method: "PATCH", body: { enabled: false } },
      { url: "/api/connectors/homelab", method: "PATCH", body: { config: { url: "https://lab.local" } } },
      { url: "/api/connectors/homelab/check", method: "POST", body: {} },
      { url: "/api/settings", method: "PATCH", body: { connectors: "on" } },
    ]);
  });

  it("carries a 400's words, and says plainly when the hub can't be reached", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json(400, { error: "Address must start with http:// or https://" })));
    await expect(saveConnectorConfig("homelab", "url", "lab")).rejects.toMatchObject({ status: 400 });
    const err = await saveConnectorConfig("homelab", "url", "lab").catch((e: unknown) => e);
    expect(connectorErrorText(err)).toBe("Address must start with http:// or https://.");

    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("Failed to fetch"))));
    await expect(loadConnectors()).rejects.toBeInstanceOf(ConnectorError);
    expect(connectorErrorText(await loadConnectors().catch((e: unknown) => e))).toMatch(/Can't reach Nefarith/);
    expect(await checkConnector("homelab")).toEqual({ ok: false, error: expect.stringMatching(/Can't reach Nefarith/) });

    expect(connectorErrorText(new ConnectorError(404, ""))).toMatch(/doesn't have connectors yet/);
    vi.stubGlobal("fetch", vi.fn(async () => json(200, { ok: false, error: "401 from the server" })));
    expect(await checkConnector("homelab")).toEqual({ ok: false, error: "401 from the server" });
  });

  it("words the status, token and last error lines", () => {
    expect(statusTone("ready")).toBe("on");
    expect(statusTone("needs_config")).toBe("warn");
    expect(statusTone("error")).toBe("bad");
    expect(statusTone("master_off")).toBe("off");
    expect(statusLine({ status: "master_off", statusText: "Connectors are turned off.", enabled: true })).toMatch(/turned back on/);
    expect(statusLine({ status: "needs_config", statusText: "", enabled: true })).toBe("Needs its address.");

    const secret = readConnectorList(body()).connectors[1]!.secrets[0]!;
    expect(tokenState(secret, true)).toEqual({ text: "Not added yet.", action: "add", env: null });
    expect(tokenState(secret, false)).toEqual({ text: "Not added yet.", action: null, env: "NEF_CONNECTOR_HOMELAB_TOKEN" });
    expect(tokenState({ ...secret, set: true, source: "mac" }, false).text).toBe("Added in the Mac app.");
    expect(tokenState({ ...secret, set: true, source: "env" }, true).text).toBe("Added from NEF_CONNECTOR_HOMELAB_TOKEN.");

    expect(lastErrorLine({ status: "error", statusText: "Timed out", lastError: "Timed out" })).toBeNull();
    expect(lastErrorLine({ status: "ready", statusText: "On.", lastError: "Timed out" })).toBe("Timed out");
  });
});

describe("the Connections section", () => {
  it("says it's loading, then offers a retry when the hub can't be reached", () => {
    expect(render({ list: null })).toContain("Loading…");
    const html = render({ list: null, loadError: "Can't reach Nefarith. Check it's running, then try again." });
    expect(html).toContain("Couldn&#x27;t load connectors. Can&#x27;t reach Nefarith");
    expect(html).toContain("Try again");
  });

  it("says when there are none", () => {
    expect(render({ list: { master: { enabled: true, source: "default" }, connectors: [] } })).toContain("No connectors yet.");
  });

  it("shows one row each with a real switch, its status, fields, reads and Check", () => {
    const html = render({ list: readConnectorList(body()) });
    expect(html).toContain('id="settings-connections-title">Connections</h3>');
    expect(html.match(/role="switch"/g)).toHaveLength(2);
    expect(html).toContain('aria-checked="true" aria-labelledby="connector-name-system"');
    expect(html).toContain("This Mac");
    expect(html).toContain("Disk space, memory, battery and uptime.");
    expect(html).not.toContain("Not offered yet.");
    expect(html).toContain("Needs a token.");
    // Homelab has a token: its address is shown, not edited here.
    expect(html).not.toContain('id="connector-homelab-url"');
    expect(html).toContain("Not set yet.");
    expect(html).toContain("Last used");
    expect(html).toContain("Not used yet");
    expect(html).toContain("Last error: Timed out after 10 s");
    expect(html).toContain('aria-label="Check This Mac"');
    expect(html).not.toContain("Connectors are turned off.");
  });

  it("gives the env name in a browser, and Add token in the Mac app", () => {
    const list = readConnectorList(body());
    const browser = render({ list });
    expect(browser).toContain("NEF_CONNECTOR_HOMELAB_TOKEN");
    expect(browser).toContain("restart the hub");
    expect(browser).not.toContain("Add token");
    const mac = render({ list, native: true });
    expect(mac).toContain("Add token");
    expect(mac).not.toContain("NEF_CONNECTOR_HOMELAB_TOKEN");
    expect(MAC_CONNECTORS_VIEW).toBe("settings.connectors");
  });

  it("edits the address of a connector without a token, and only shows one with a token", () => {
    const list = readConnectorList({ ...body(), connectors: [feed, homelab] });
    const browser = render({ list });
    expect(browser).toContain('<label for="connector-feed-url" class="connector-label">Feed address');
    expect(browser).toContain('placeholder="https://feed.example"');
    expect(browser).not.toContain('id="connector-homelab-url"');
    expect(browser).toContain("NEF_CONNECTOR_HOMELAB_URL");
    expect(browser).not.toContain("Change it in the Mac app");
    const mac = render({ list, native: true });
    expect(mac).toContain("Change it in the Mac app");
    expect(mac).toContain('aria-label="Change Homelab Address in Settings"');
    expect(mac).not.toContain("NEF_CONNECTOR_HOMELAB_URL");

    const set = { ...readConnectorList({ connectors: [homelab] }).connectors[0]!.config[0]!, value: "https://lab.local:8443", source: "saved" as const };
    expect(lockedField(set, false)).toEqual({ text: "https://lab.local:8443", action: null, note: "Set in the Mac app.", env: null });
    expect(lockedField({ ...set, source: "env" }, false).note).toBe("From NEF_CONNECTOR_HOMELAB_URL.");
    expect(lockedField({ ...set, source: "env" }, true)).toEqual({ text: "https://lab.local:8443", action: "mac", note: "From NEF_CONNECTOR_HOMELAB_URL on the hub.", env: null });
    expect(lockedField({ ...set, value: "", source: null }, false).env).toBe("NEF_CONNECTOR_HOMELAB_URL");
    // An older hub that doesn't say still locks a connector with a token.
    const { configNativeOnly: _, ...older } = homelab;
    expect(readConnectorList({ ...body(), connectors: [older] }).connectors[0]!.configNativeOnly).toBe(true);
  });

  it("shows the master switch only when it's off, with the way back on", () => {
    const off = render({ list: readConnectorList(body({ enabled: false, source: "setting" })) });
    expect(off).toContain("Connectors are turned off.");
    expect(off).toContain("Turn on connectors");
    const env = render({ list: readConnectorList(body({ enabled: false, source: "env" })) });
    expect(env).toContain("NEF_CONNECTORS=0");
    expect(env).toContain("is set for this hub");
    expect(env).not.toContain("Turn on connectors");
  });

  it("shows a field's 400, a busy Check, and a check's result", () => {
    const list = readConnectorList({ ...body(), connectors: [system, feed, homelab] });
    const html = render({
      list,
      drafts: { "feed.url": "lab" },
      fieldErrors: { "feed.url": "Address must start with http:// or https://." },
      checks: { system: { busy: true, result: null }, homelab: { busy: false, result: { ok: false, error: "401 from the server" } } },
    });
    expect(html).toContain('value="lab"');
    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain("Address must start with http:// or https://.");
    expect(html).toContain("Checking…");
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain("401 from the server");
    // The check's own failure replaces the older last error.
    expect(html).not.toContain("Last error:");
  });
});

describe("connectors events and views", () => {
  it("reads the event and passes it on", () => {
    expect(parseConnectorsEvent('{"changed":"master"}')).toEqual({ changed: "master" });
    expect(parseConnectorsEvent("nope")).toBeNull();
    const listeners = new Map<string, (event: { data: string }) => void>();
    const got: string[] = [];
    createEventChannel({
      url: "/api/events",
      open: () =>
        ({
          readyState: 1,
          onopen: null,
          onerror: null,
          addEventListener: (type: string, listener: (event: { data: string }) => void) => listeners.set(type, listener),
          close: () => undefined,
        }) as EventSourceLike,
      onReminder: () => undefined,
      onConnectors: (data) => got.push(data),
    });
    listeners.get("connectors")?.({ data: '{"changed":"system"}' });
    expect(got).toEqual(['{"changed":"system"}']);
  });

  it("opens the Connections section of Settings, never a drawer tab", () => {
    expect(viewTarget("connectors")).toBeNull();
    // In a browser there's no Mac Settings: its Connections live in the page's Settings tab.
    expect(viewTarget("settings.connectors")).toEqual({ kind: "rail", tab: "settings", section: "connections" });
    expect(parseCommand({ type: "open", view: "connectors" })).toBeNull();
  });
});

describe("version 2: kinds, accounts and changes", () => {
  const gmail = {
    ...system,
    id: "gmail",
    name: "Gmail",
    blurb: "Search and read your mail, and write drafts.",
    category: "mail",
    icon: "envelope.fill",
    docs: "gmail.md",
    auth: { kind: "oauth", provider: "google", flow: "loopback", scopes: ["x"], multiAccount: true },
    allowChanges: false,
    secrets: [{ key: "client_secret", label: "Client secret", help: "", set: true, source: "mac", envName: "NEF_CONNECTOR_GMAIL_CLIENT_SECRET", optional: true }],
    configNativeOnly: true,
    config: [{ key: "client_id", label: "Client ID", type: "text", placeholder: "", required: true, value: "1234.apps", source: "saved", envName: "NEF_CONNECTOR_GMAIL_CLIENT_ID" }],
    actions: [
      { id: "search", tier: "read", description: "Search your mail." },
      { id: "draft", tier: "draft", description: "Write a draft reply." },
    ],
    accounts: [
      { account: "1", name: "Suraj", handle: null, email: "you@gmail.com", avatarUrl: "https://lh3.example/a.png", status: "ready", connectedAt: "2026-12-06T09:00:00Z" },
      { account: "2", name: "", handle: null, email: "work@company.com", avatarUrl: "javascript:alert(1)", status: "needs_refresh", connectedAt: null },
    ],
  };
  const anilist = {
    ...system,
    id: "anilist",
    name: "AniList",
    category: "media",
    auth: { kind: "oauth", provider: "anilist", flow: "implicit", scopes: [], multiAccount: false },
    status: "needs_secret",
    statusText: "Not signed in.",
    secrets: [],
    accounts: [],
  };

  it("reads kinds, sign-in, accounts and keeps only safe pictures", () => {
    const list = readConnectorList({ ...body(), connectors: [gmail, system, { ...system, id: "odd", category: "games" }] });
    const [g, s, odd] = list.connectors;
    expect(g!.category).toBe("mail");
    expect(g!.auth).toEqual({ kind: "oauth", provider: "google", flow: "loopback", multiAccount: true });
    expect(g!.accounts.map((a) => a.avatarUrl)).toEqual(["https://lh3.example/a.png", ""]);
    expect(g!.secrets[0]!.optional).toBe(true);
    expect(s!.category).toBe("system");
    expect(s!.auth).toEqual({ kind: "none" });
    expect(odd!.category).toBe("other");
    expect(groupConnectors(list.connectors).map((group) => group.category)).toEqual(["system", "mail", "other"]);
    expect(changeActions(g!).map((a) => a.id)).toEqual(["draft"]);
  });

  it("names accounts by name, handle or email", () => {
    const [g] = readConnectorList({ connectors: [gmail] }).connectors;
    const [you, work] = g!.accounts;
    expect(accountTitle(you!)).toBe("Suraj");
    expect(accountDetail(you!)).toBe("you@gmail.com");
    expect(accountTitle(work!)).toBe("work@company.com");
    expect(accountDetail(work!)).toBe("");
    expect(accountInitials(work!)).toBe("WC");
    expect(accountTitle({ ...work!, email: "", handle: "mio" })).toBe("@mio");
  });

  it("groups the list, shows accounts with pictures, and sends sign-in to the Mac app", () => {
    const html = render({ list: readConnectorList({ ...body(), connectors: [anilist, system, gmail] }) });
    expect(html.indexOf(">System</h4>")).toBeLessThan(html.indexOf(">Media</h4>"));
    expect(html.indexOf(">Media</h4>")).toBeLessThan(html.indexOf(">Mail</h4>"));
    expect(html).toContain('class="connector-icon connector-logo tile"');
    expect(html).toContain('src="/connectors/gmail.svg"');
    expect(html).toContain('class="connector-icon cat-system"');
    expect(html).toContain('src="https://lh3.example/a.png"');
    expect(html).not.toContain("javascript:");
    expect(html).toContain("Suraj");
    expect(html).toContain("work@company.com");
    expect(html).toContain("Renewing");
    expect(html).toContain("Sign in from the Mac app");
    expect(html).toContain("Add or remove accounts in the Mac app");
    // The client ID and secret belong to the Mac app: not shown or offered here.
    expect(html).not.toContain("NEF_CONNECTOR_GMAIL_CLIENT_SECRET");
    expect(html).not.toContain("NEF_CONNECTOR_GMAIL_CLIENT_ID");
    expect(html).toContain("What she can change");
    expect(html).toContain("Changes are off. Set in the Mac app.");
    expect(html.match(/role="switch"/g)).toHaveLength(3);
  });

  it("shows changes as on, read-only", () => {
    const html = render({ list: readConnectorList({ ...body(), connectors: [{ ...gmail, allowChanges: true }] }) });
    expect(html).toContain("Changes are on.");
    expect(html).not.toMatch(/aria-label="[^"]*[Cc]hanges[^"]*"[^>]*role="switch"/);
  });

  it("says whether changes ask first, and offers only to turn it back on", () => {
    const calendar = { ...gmail, id: "calendar", name: "Calendar", allowChanges: true, actions: [{ id: "add", tier: "write", description: "Add an event." }] };
    const asks = render({ list: readConnectorList({ ...body(), connectors: [calendar] }) });
    expect(asks).toContain("Ask me first is on");
    expect(asks).toContain("· asks first");
    expect(asks).not.toContain("Ask me first again");
    const quick = readConnectorList({ ...body(), connectors: [{ ...calendar, askFirst: false }] });
    expect(quick.connectors[0]?.askFirst).toBe(false);
    const html = render({ list: quick });
    expect(html).toContain("Ask me first is off");
    expect(html).toContain("runs when asked");
    expect(html).toContain("Ask me first again");
    // A hub that doesn't say asks first.
    expect(readConnectorList({ ...body(), connectors: [calendar] }).connectors[0]?.askFirst).toBe(true);
  });
});

describe("the clipboard action", () => {
  it("reads only clipboard actions with text", () => {
    expect(clipboardText({ type: "clipboard", text: "Hi Sam" })).toBe("Hi Sam");
    expect(clipboardText({ type: "clipboard", text: "  " })).toBeNull();
    expect(clipboardText({ type: "open_app", name: "x" })).toBeNull();
  });

  it("hands it to the Mac app inside it", async () => {
    const posted: string[] = [];
    expect(await copyFromAction({ type: "clipboard", text: "Draft" }, { native: true, post: (t) => posted.push(t) })).toBe(COPIED);
    expect(posted).toEqual(["Draft"]);
  });

  it("copies in a browser, falls back, and says when it couldn't", async () => {
    const written: string[] = [];
    const ok = await copyFromAction({ type: "clipboard", text: "Draft" }, { native: false, post: () => undefined, write: async (t) => void written.push(t) });
    expect(ok).toBe(COPIED);
    expect(written).toEqual(["Draft"]);
    const refused = async () => Promise.reject(new Error("NotAllowedError"));
    expect(await copyFromAction({ type: "clipboard", text: "Draft" }, { native: false, post: () => undefined, write: refused, legacy: () => true })).toBe(COPIED);
    expect(await copyFromAction({ type: "clipboard", text: "Draft" }, { native: false, post: () => undefined, write: refused, legacy: () => false })).toBe(NOT_COPIED);
    expect(await copyFromAction({ type: "open", view: "notes" }, { native: false, post: () => undefined })).toBeNull();
  });
});

describe("setup steps and the Day group", () => {
  const weather = {
    ...feed,
    id: "weather",
    name: "Weather",
    category: "day",
    config: [{ key: "places", label: "Saved places", type: "text", placeholder: "Home = Pune, India; Office = Mumbai", required: false, value: "", source: null, envName: "NEF_CONNECTOR_WEATHER_PLACES" }],
  };
  const kuma = { ...homelab, id: "uptimekuma", name: "Uptime Kuma", category: "homelab", configNativeOnly: false };

  it("shows each connector's numbered setup steps on its row, and none for the others", () => {
    const list = readConnectorList({ ...body(), connectors: [system, weather, kuma] });
    const html = render({ list });
    expect(html).toContain('<ol class="connector-steps" aria-label="Setting up Weather">');
    expect(html).toContain("Home = Pune, India; Office = Mumbai.");
    expect(html).toContain('<ol class="connector-steps" aria-label="Setting up Uptime Kuma">');
    expect(html).toContain("Its slug is the end of its address (/status/homelab).");
    expect(html.match(/connector-steps/g)?.length).toBe(2);
    // The places list is a plain text field here, editable from the page (no token).
    expect(html).toContain('id="connector-weather-places"');
  });

  it("groups Weather under Day", () => {
    const list = readConnectorList({ ...body(), connectors: [system, weather] });
    expect(list.connectors[1]!.category).toBe("day");
    expect(groupConnectors(list.connectors).map((group) => group.category)).toEqual(["system", "day"]);
  });
});

describe("connectors added from a file", () => {
  const fromFile = {
    id: "wikipedia",
    name: "Wikipedia",
    blurb: "Short summaries of articles.",
    kind: "plugin",
    category: "other",
    enabled: false,
    status: "off",
    statusText: "Off.",
    actions: [
      { id: "summary", tier: "read", description: "The opening of one article.", sendsWords: ["title"] },
      { id: "random", tier: "read", description: "A random article." },
    ],
    secrets: [{ key: "api_key", label: "API key", help: "", set: false, source: null, envName: "NEF_CONNECTOR_WIKIPEDIA_API_KEY" }],
    configNativeOnly: true,
    config: [],
    lastUsedAt: null,
    lastError: null,
    plugin: { install: "a1b2c3d4e5f6", address: "https://en.wikipedia.org", host: "en.wikipedia.org", ownerTyped: false, installedAt: "2026-12-08T07:00:00Z" },
  };

  it("reads where it goes, and nothing for a built-in", () => {
    const list = readConnectorList({ master: { enabled: true, source: "default" }, connectors: [fromFile, system] });
    expect(list.connectors[0]!.plugin).toEqual({ host: "en.wikipedia.org", ownerTyped: false, installedAt: "2026-12-08T07:00:00Z" });
    expect(list.connectors[1]!.plugin).toBeNull();
  });

  it("says where it connects, offers Remove, and never sends you to the hub's environment for its token", () => {
    const html = render({ list: readConnectorList({ master: { enabled: true, source: "default" }, connectors: [fromFile, system] }) });
    expect(html).toContain("From a file. Connects to");
    expect(html).toContain('<code class="connector-env">en.wikipedia.org</code>');
    expect(html).toContain("Remove?");
    expect(html).toContain("Not added yet. Add it in the Mac app.");
    expect(html).not.toContain("NEF_CONNECTOR_WIKIPEDIA_API_KEY");
    expect(html).toContain("adding connectors from a file happen in the Mac app");
    // Built-ins can't be removed.
    expect(html.match(/Remove\?/g)?.length).toBe(1);
  });

  it("says which reads send words she chooses to its host", () => {
    const list = readConnectorList({ master: { enabled: true, source: "default" }, connectors: [fromFile, system] });
    expect(wordsSentLines(list.connectors[0]!)).toEqual(["summary sends words she chooses (title) to en.wikipedia.org."]);
    expect(wordsSentLines(list.connectors[1]!)).toEqual([]);
    const html = render({ list });
    expect(html).toContain("summary sends words she chooses (title) to en.wikipedia.org. In a reply that has already read your other data, it won&#x27;t send them.");
  });

  it("removes it with DELETE", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ removed: "wikipedia" }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await removeConnector("wikipedia");
    expect(fetchMock).toHaveBeenCalledWith("/api/connectors/wikipedia", expect.objectContaining({ method: "DELETE" }));
  });
});
