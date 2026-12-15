import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { HUB_TOOL_NAMES } from "./reply-filter.ts";
import { BUILTIN_CONNECTORS } from "./connectors/registry.ts";
import { CAPTURE_LABELS, CONNECTOR_LABELS, createStatusTrack, labelForTool, THINKING, TOOL_LABELS, toolTag, WORKING, type StatusLabel } from "./status-labels.ts";

const everyLabel = (): StatusLabel[] => [
  THINKING,
  WORKING,
  ...Object.values(TOOL_LABELS),
  ...Object.values(CAPTURE_LABELS),
  ...Object.values(CONNECTOR_LABELS).flatMap((entry) => [entry.read, ...(entry.change ? [entry.change] : []), ...Object.values(entry.actions ?? {})]),
];

describe("status labels", () => {
  it("has words for every tool she has, except connector_invoke, which goes by connector", () => {
    for (const name of HUB_TOOL_NAMES) {
      if (name === "connector_invoke") continue;
      assert.ok(TOOL_LABELS[name], `no label for ${name}`);
    }
    assert.deepEqual(Object.keys(TOOL_LABELS).filter((name) => !(HUB_TOOL_NAMES as readonly string[]).includes(name)), []);
  });

  it("has words for every built-in connector", () => {
    const ids = BUILTIN_CONNECTORS.map((adapter) => adapter.manifest.id);
    for (const id of ids) assert.ok(CONNECTOR_LABELS[id], `no label for connector ${id}`);
  });

  it("every label is short, ends in an ellipsis, has Japanese, and never shows a tool id", () => {
    for (const { label, labelJa } of everyLabel()) {
      assert.match(label, /^[A-Z][^_]*…$/, label);
      assert.ok(label.length <= 32, label);
      assert.match(labelJa, /…$/, label);
      assert.doesNotMatch(labelJa, /_/);
    }
  });

  it("reads a connector call by connector and tier", () => {
    const about = (id: string, action?: string) => ({ name: id, tier: action === "add" ? ("write" as const) : ("read" as const) });
    assert.equal(labelForTool("connector_invoke", { connector: "googlecalendar", action: "agenda" }, about).label, "Checking your calendar…");
    assert.equal(labelForTool("connector_invoke", { connector: "googlecalendar", action: "add" }, about).label, "Updating your calendar…");
    assert.equal(labelForTool("connector_invoke", { connector: "github", action: "pr" }, about).label, "Checking GitHub…");
    assert.equal(labelForTool("connector_invoke", { connector: "gmail", action: "search" }, about).label, "Searching your email…");
    assert.equal(labelForTool("connector_invoke", { connector: "anilist", action: "search" }, about).label, "Looking that up…");
  });

  it("names a connector it doesn't know by its manifest name, never its id", () => {
    const about = (id: string, action?: string) => (id === "my_notion" ? { name: "Notion", tier: action === "create" ? ("write" as const) : ("read" as const) } : null);
    assert.deepEqual(labelForTool("connector_invoke", { connector: "my_notion", action: "search" }, about), { label: "Checking Notion…", labelJa: "Notionを見てる…" });
    assert.equal(labelForTool("connector_invoke", { connector: "my_notion", action: "create" }, about).label, "Updating Notion…");
    assert.equal(labelForTool("connector_invoke", { connector: "gone_one", action: "x" }, about).label, "Looking that up…");
    assert.equal(labelForTool("connector_invoke", {}, () => {
      throw new Error("boom");
    }).label, "Looking that up…");
  });

  it("gives an unknown tool the generic words", () => {
    assert.deepEqual(labelForTool("something_new", {}), WORKING);
    assert.equal(WORKING.label, "Working on it…");
  });

  it("tags the tool, or the connector it reached", () => {
    assert.equal(toolTag("set_reminder", {}), "set_reminder");
    assert.equal(toolTag("connector_invoke", { connector: "github", action: "pr" }), "connector:github");
    assert.equal(toolTag("connector_invoke", {}), "connector_invoke");
  });
});

describe("createStatusTrack", () => {
  it("counts steps per speaker, skips the same words twice running, and says Thinking once per speaker", () => {
    const sent: { event: string; data: Record<string, unknown> }[] = [];
    const track = createStatusTrack("t1", (event, data) => sent.push({ event, data: data as Record<string, unknown> }));
    track.thinking("nef");
    track.thinking("nef");
    track.say("nef", TOOL_LABELS.add_note!, "add_note");
    track.say("nef", CONNECTOR_LABELS.googlecalendar!.read, "connector:googlecalendar");
    track.say("nef", CONNECTOR_LABELS.googlecalendar!.read, "connector:googlecalendar");
    track.thinking("yuri");
    assert.ok(sent.every((entry) => entry.event === "status"));
    assert.deepEqual(
      sent.map((entry) => [entry.data.agentId, entry.data.step, entry.data.label, entry.data.tool]),
      [
        ["nef", 1, "Thinking…", undefined],
        ["nef", 2, "Writing it down…", "add_note"],
        ["nef", 3, "Checking your calendar…", "connector:googlecalendar"],
        ["yuri", 1, "Thinking…", undefined],
      ],
    );
    assert.equal(sent[0]!.data.threadId, "t1");
    assert.equal(sent[0]!.data.labelJa, "考えてる…");
    assert.ok(!("tool" in sent[0]!.data));
  });
});
