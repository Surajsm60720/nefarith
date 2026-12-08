import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConnectorsView } from "./ConnectorsPanel.tsx";
import { readConnectorList, removeFolder } from "./connectors.ts";

/** Files on the page: the folders picked in the Mac app, each with Remove; never a way to add one. */

const files = {
  id: "files",
  name: "Files",
  blurb: "Reads text files in folders you pick, and writes only in folders you pick for writing.",
  kind: "builtin",
  category: "system",
  enabled: true,
  status: "ready",
  statusText: "On.",
  actions: [{ id: "read", tier: "read", description: "A text file." }],
  secrets: [],
  config: [],
  lastUsedAt: null,
  lastError: null,
  folders: [
    { id: "a1", name: "Notes", path: "/Users/me/Notes", mode: "read", addedAt: "2026-12-08T00:00:00Z", problem: null },
    { id: "b2", name: "Drafts", path: "/Users/me/Drafts", mode: "write", addedAt: "2026-12-08T00:00:01Z", problem: "It isn't there any more." },
  ],
};
const system = { ...files, id: "system", name: "System Analyzer", folders: undefined };
const body = (connectors: unknown[]) => ({ master: { enabled: true, source: "default" }, connectors });
const render = (connectors: unknown[]) => renderToStaticMarkup(createElement(ConnectorsView, { list: readConnectorList(body(connectors)), loadError: "", native: false }));

afterEach(() => vi.unstubAllGlobals());

describe("Files' folders on the page", () => {
  it("reads the folders for Files only", () => {
    const list = readConnectorList(body([files, system]));
    expect(list.connectors[0]!.folders).toEqual([
      { id: "a1", name: "Notes", path: "/Users/me/Notes", mode: "read", problem: null },
      { id: "b2", name: "Drafts", path: "/Users/me/Drafts", mode: "write", problem: "It isn't there any more." },
    ]);
    expect(list.connectors[1]!.folders).toBeNull();
  });

  it("lists each folder with what she may do there and Remove, and sends adding to the Mac app", () => {
    const html = render([files, system]);
    expect(html).toContain("Notes <span class=\"connector-folder-mode\">Read only</span>");
    expect(html).toContain("Drafts <span class=\"connector-folder-mode\">Can write</span>");
    expect(html).toContain("It isn&#x27;t there any more.");
    expect(html.match(/>Remove</g)?.length).toBe(2);
    expect(html).toContain("Folders are added in the Mac app, in Settings › Connections › Files.");
    expect(html).not.toContain("Add a folder");
  });

  it("says plainly when there are none", () => {
    expect(render([{ ...files, folders: [] }])).toContain("No folders yet. Add one in the Mac app");
  });

  it("removes one with DELETE", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ folders: [] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await removeFolder("a1");
    expect(fetchMock).toHaveBeenCalledWith("/api/connectors/files/folders/a1", expect.objectContaining({ method: "DELETE" }));
  });
});
