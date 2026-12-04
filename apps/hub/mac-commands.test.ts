import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { commandAction, commandCore, parseMacCommand, type MacCommand } from "./mac-commands.ts";

const apps = ["Google Chrome", "Safari", "Notes", "Music", "TextEdit", "Reminders", "System Settings", "Visual Studio Code", "Pages", "Finder"];
const parse = (text: string) => parseMacCommand(text, apps);
const app = (name: string) => ({ kind: "app" as const, name });

describe("reading app and window commands from the owner's words", () => {
  it("strips what's around the command", () => {
    assert.equal(commandCore("Hey Yuri, can you open Google Chrome for me?"), "open google chrome");
    assert.equal(commandCore("Uh, could you please just minimise TextEdit right now, thanks."), "minimise textedit");
  });

  const opens: [string, string][] = [
    ["Hey Yuri, can you open Google Chrome for me?", "Google Chrome"],
    ["Can you open Chrome?", "Google Chrome"],
    ["launch Safari please", "Safari"],
    ["Start Music.", "Music"],
    ["Bring up the Notes app", "Notes"],
    ["Okay. Open TextEdit.", "TextEdit"],
    ["Open the Reminders app", "Reminders"],
    ["open system settings", "System Settings"],
    ["Could you fire up VS Code", ""],
  ];
  for (const [text, name] of opens) {
    it(`opens: ${text}`, () => {
      const command = parse(text);
      if (!name) return assert.equal(command, null);
      assert.deepEqual(command, { kind: "open_app", name });
    });
  }

  const windows: [string, MacCommand][] = [
    ["Minimise TextEdit", { kind: "window", op: "minimize", target: app("TextEdit") }],
    ["can you minimize the Safari window", { kind: "window", op: "minimize", target: app("Safari") }],
    ["Close this window", { kind: "window", op: "close", target: { kind: "front" } }],
    ["close TextEdit completely", { kind: "window", op: "quit", target: app("TextEdit") }],
    ["Quit Chrome.", { kind: "window", op: "quit", target: app("Google Chrome") }],
    ["Maximise Notes", { kind: "window", op: "maximize", target: app("Notes") }],
    ["make Safari full screen", { kind: "window", op: "fullscreen", target: app("Safari") }],
    ["Make this window full-screen", { kind: "window", op: "fullscreen", target: { kind: "front" } }],
    ["Hide Music", { kind: "window", op: "hide", target: app("Music") }],
    ["Put TextEdit on the left half", { kind: "window", op: "move", target: app("TextEdit"), arrangement: "left" }],
    ["move Chrome to the right side of the screen", { kind: "window", op: "move", target: app("Google Chrome"), arrangement: "right" }],
    ["Centre Notes", { kind: "window", op: "move", target: app("Notes"), arrangement: "center" }],
    ["resize TextEdit to 800 by 600", { kind: "window", op: "resize", target: app("TextEdit"), width: 800, height: 600 }],
    ["Switch to Safari", { kind: "window", op: "focus", target: app("Safari") }],
    ["Uh, you can close yourself now.", { kind: "window", op: "close", target: { kind: "self" } }],
    ["put the Nefarith window on the right half", { kind: "window", op: "move", target: { kind: "self" }, arrangement: "right" }],
    ["TextEdit is cluttering my screen, can you shrink it down to the dock?", { kind: "window", op: "minimize", target: app("TextEdit") }],
    ["I've got Safari open. Put it on the right half.", { kind: "window", op: "move", target: app("Safari"), arrangement: "right" }],
  ];
  for (const [text, command] of windows) it(`window: ${text}`, () => assert.deepEqual(parse(text), command));

  const ordinary = [
    "I want to open up to you about something.",
    "Can you open up about your day?",
    "I'll close the deal tomorrow.",
    "Start a story for me.",
    "Close your eyes.",
    "Let's play hide and seek.",
    "Open the reminder page for me, please.",
    "Show me my memories.",
    "Can you open the settings?",
    "Open Photoshop.",
    "I love Safari.",
    "Notes are great, open minded people too.",
    "Can you move on to the left side of the story?",
    "Quit it.",
    "Quit yourself.",
    "Close the door.",
    "Put it on the left.",
    "Safari and Notes are open, close it.",
    "Hey, how was your day? Mine was fine, thanks.",
    "Close it.",
  ];
  for (const text of ordinary) it(`ignores: ${text}`, () => assert.equal(parse(text), null));

  it("fires on nothing when no apps are known", () => assert.equal(parseMacCommand("open Chrome", []), null));

  it("turns a command into the action the Mac carries out", () => {
    assert.deepEqual(commandAction({ kind: "open_app", name: "TextEdit" }), { type: "open_app", name: "TextEdit" });
    assert.deepEqual(commandAction(parse("Put TextEdit on the left half")!), { type: "window", op: "move", target: "app", app: "TextEdit", arrangement: "left" });
    assert.deepEqual(commandAction(parse("Close this window")!), { type: "window", op: "close", target: "front" });
    assert.deepEqual(commandAction(parse("resize TextEdit to 800 by 600")!), { type: "window", op: "resize", target: "app", app: "TextEdit", width: 800, height: 600 });
  });
});
