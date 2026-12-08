import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ConnectorsView } from "./ConnectorsPanel.tsx";
import { readConnectorList, syncLines, type ConnectorSync } from "./connectors.ts";

/** LifeOS on the page: its folder is picked in the Mac app (never typed here); the snapshot and changes show as lines. */

const lifeos = {
  id: "lifeos",
  name: "LifeOS",
  blurb: "Reads your LifeOS events, ongoing windows, pity and reminders, and sends it new events after your yes.",
  kind: "builtin",
  category: "day",
  enabled: true,
  status: "ready",
  statusText: "On.",
  actions: [
    { id: "pity", tier: "read", description: "Pity." },
    { id: "add_event", tier: "write", description: "Adds.", alwaysAsk: true },
  ],
  secrets: [],
  configNativeOnly: true,
  config: [{ key: "folder", label: "LifeOS folder", type: "folder", required: true, value: "/Users/me/Sync", source: "saved", envName: "NEF_CONNECTOR_LIFEOS_FOLDER", macOnly: true }],
  lastUsedAt: null,
  lastError: null,
  sync: {
    state: "ready",
    folderName: "Sync",
    folder: "/Users/me/Sync",
    problem: null,
    exportedAt: "2026-12-08T05:00:00Z",
    stale: false,
    pending: 2,
    lastRejection: { intentId: "A1", status: "rejected", reason: "Title is empty.", at: "2026-12-08T05:10:00Z", change: null },
    receipts: [],
  },
};
const body = (connectors: unknown[]) => ({ master: { enabled: true, source: "default" }, connectors });
const base: ConnectorSync = { state: "ready", folderName: "Sync", problem: null, exportedAt: "2026-12-08T05:00:00Z", stale: false, pending: 0, lastRejection: null, receipts: [] };
const at = () => "Today, 10:30";

describe("LifeOS on the page", () => {
  it("reads the sync status, and the folder as a folder field", () => {
    const connector = readConnectorList(body([lifeos])).connectors[0]!;
    expect(connector.config[0]!.type).toBe("folder");
    const { folder: _folder, ...sync } = lifeos.sync;
    expect(connector.sync).toEqual(sync);
    expect(readConnectorList(body([{ ...lifeos, sync: undefined }])).connectors[0]!.sync).toBeNull();
  });

  it("says what to do with no folder, before the first snapshot, and when it's old or newer", () => {
    expect(syncLines({ ...base, state: "no_folder", folderName: null }, at)).toEqual([{ text: "Pick the folder LifeOS syncs to in the Mac app.", warn: true }]);
    expect(syncLines({ ...base, state: "waiting", exportedAt: null }, at).map((line) => line.text)).toEqual(["Folder: Sync, chosen in the Mac app.", "Waiting for the first snapshot. Open LifeOS with sync on."]);
    expect(syncLines(base, at).map((line) => line.text)).toEqual(["Folder: Sync, chosen in the Mac app.", "Snapshot from Today, 10:30."]);
    expect(syncLines({ ...base, stale: true }, at)[1]).toEqual({ text: "Snapshot from Today, 10:30: over a week old. Open LifeOS to send a fresh one.", warn: true });
    expect(syncLines({ ...base, state: "newer" }, at)[1]!.warn).toBe(true);
    expect(syncLines({ ...base, state: "folder_problem", problem: "LifeOS's folder isn't there any more." }, at)[0]).toEqual({ text: "LifeOS's folder isn't there any more.", warn: true });
  });

  it("shows the folder's name, what's waiting and the last rejection, with no field to type a path", () => {
    const html = renderToStaticMarkup(createElement(ConnectorsView, { list: readConnectorList(body([lifeos])), loadError: "", native: false }));
    expect(html).toContain("Folder: Sync, chosen in the Mac app.");
    expect(html).toContain("2 changes waiting for LifeOS to open.");
    expect(html).toContain("LifeOS rejected the last change: Title is empty.");
    expect(html).toContain("pick the folder LifeOS syncs to");
    expect(html).not.toContain("/Users/me/Sync");
    expect(html).not.toMatch(/<input[^>]*LifeOS folder/);
  });
});
