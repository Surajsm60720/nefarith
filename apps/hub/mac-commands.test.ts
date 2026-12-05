import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { matchApp } from "./app-actions.ts";
import { appOf, commandAction, commandCore, parseMacCommand, parseMacCommands, type MacCommand } from "./mac-commands.ts";

const apps = ["Google Chrome", "Safari", "Notes", "Music", "TextEdit", "Reminders", "System Settings", "Visual Studio Code", "Pages", "Finder", "Discord", "Spotify", "Orion"];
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
    ["Could you fire up VS Code", "Visual Studio Code"],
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
    "I love Safari.",
    "Notes are great, open minded people too.",
    "Can you move on to the left side of the story?",
    "Quit it.",
    "Quit yourself.",
    "Close the door.",
    "Safari and Notes are open, close it.",
    "Hey, how was your day? Mine was fine, thanks.",
    "Close it.",
  ];
  for (const text of ordinary) it(`ignores: ${text}`, () => assert.equal(parse(text), null));

  // 4 Dec, thread 607bdbc6: "it" and "my current window" read as nothing, and she claimed it was done.
  const recent = (text: string, recentApp?: string) => parseMacCommand(text, apps, { recentApp });
  const pronouns: [string, string | undefined, MacCommand][] = [
    ["Can you try to maximize it?", "Safari", { kind: "window", op: "maximize", target: app("Safari") }],
    ["Can you minimize it, please?", "Safari", { kind: "window", op: "minimize", target: app("Safari") }],
    ["Can you make it to the left half of the screen?", "Safari", { kind: "window", op: "move", target: app("Safari"), arrangement: "left" }],
    ["Bring it back.", "Safari", { kind: "window", op: "focus", target: app("Safari") }],
    ["Restore that window", "TextEdit", { kind: "window", op: "focus", target: app("TextEdit") }],
    ["Quit it.", "TextEdit", { kind: "window", op: "quit", target: app("TextEdit") }],
    ["Close it.", "TextEdit", { kind: "window", op: "close", target: app("TextEdit") }],
    ["Maximise it", undefined, { kind: "window", op: "maximize", target: { kind: "front" } }],
    ["Put it on the left.", undefined, { kind: "window", op: "move", target: { kind: "front" }, arrangement: "left" }],
    ["Can you try to minimize my current window.", undefined, { kind: "window", op: "minimize", target: { kind: "front" } }],
    ["Can you try to minimize my current window.", "Safari", { kind: "window", op: "minimize", target: { kind: "front" } }],
    ["minimise my window", undefined, { kind: "window", op: "minimize", target: { kind: "front" } }],
    ["maximise the window in front", undefined, { kind: "window", op: "maximize", target: { kind: "front" } }],
    ["put the front window on the right half", undefined, { kind: "window", op: "move", target: { kind: "front" }, arrangement: "right" }],
    ["hide the current app", undefined, { kind: "window", op: "hide", target: { kind: "front" } }],
    ["minimise whatever's in front", undefined, { kind: "window", op: "minimize", target: { kind: "front" } }],
    ["maximise the browser", undefined, { kind: "window", op: "maximize", target: { kind: "front" } }],
  ];
  for (const [text, recentApp, command] of pronouns) {
    it(`resolves: ${text} (recent ${recentApp ?? "none"})`, () => assert.deepEqual(recent(text, recentApp), command));
  }
  it("doesn't close or quit a bare 'it' with nothing to point at", () => {
    assert.equal(recent("Close it."), null);
    assert.equal(recent("Quit it."), null);
  });

  it("reads 'open X and put it on the right half' as two steps on the same app", () => {
    assert.deepEqual(parseMacCommands("Can you open Safari and put it on the right half of my screen?", apps), [
      { kind: "open_app", name: "Safari" },
      { kind: "window", op: "move", target: app("Safari"), arrangement: "right" },
    ]);
    assert.deepEqual(parseMacCommands("open TextEdit, then maximise it", apps, { recentApp: "Notes" }), [
      { kind: "open_app", name: "TextEdit" },
      { kind: "window", op: "maximize", target: app("TextEdit") },
    ]);
  });

  it("says an app isn't installed instead of reading nothing", () => {
    assert.deepEqual(parse("Open Photoshop."), { kind: "missing_app", name: "Photoshop" });
    assert.deepEqual(parse("can you launch Final Cut Pro"), { kind: "missing_app", name: "Final Cut Pro" });
    assert.equal(commandAction({ kind: "missing_app", name: "Photoshop" }), null);
    for (const text of ["I want to open up to you about something.", "Start a story for me.", "Open the reminder page for me, please.", "open it"]) {
      assert.equal(parse(text), null, text);
    }
  });

  it("knows which app an action was about", () => {
    assert.equal(appOf({ type: "open_app", name: "Safari" }), "Safari");
    assert.equal(appOf({ type: "window", op: "minimize", target: "app", app: "TextEdit" }), "TextEdit");
    assert.equal(appOf({ type: "window", op: "minimize", target: "front" }), undefined);
  });

  // 4 Dec round 4, thread 607bdbc6 14:00–14:06.
  const more: [string, MacCommand[]][] = [
    ["Yeah, I think you missed out. It never mind. Now, can you try opening Discord for me, please.", [{ kind: "open_app", name: "Discord" }]],
    ["Fire up VS Code", [{ kind: "open_app", name: "Visual Studio Code" }]],
    ["Can you get Discord up?", [{ kind: "open_app", name: "Discord" }]],
    ["Can you try opening up Spotify", [{ kind: "open_app", name: "Spotify" }]],
    ["I'd like Discord open please", [{ kind: "open_app", name: "Discord" }]],
    ["open vscode", [{ kind: "open_app", name: "Visual Studio Code" }]],
    ["Can you try minimising Safari?", [{ kind: "window", op: "minimize", target: app("Safari") }]],
    ["Ah, can you force quit Chrome?", [{ kind: "window", op: "force_quit", target: app("Google Chrome") }]],
    ["kill Spotify", [{ kind: "window", op: "force_quit", target: app("Spotify") }]],
    ["quit Chrome", [{ kind: "window", op: "quit", target: app("Google Chrome") }]],
    ["Can you minimize my present window?", [{ kind: "window", op: "minimize", target: { kind: "front" } }]],
    [
      "Ah, Chrome was not supposed to be maximized. It was Orion browser, which you minimize right now. Can you maximize the same?",
      [{ kind: "window", op: "maximize", target: app("Orion") }],
    ],
    ["Maximise the Orion browser", [{ kind: "window", op: "maximize", target: app("Orion") }]],
    [
      "Okay, once again, can you open Safari, put it on the right side, maximize it, and then quit it.",
      [
        { kind: "open_app", name: "Safari" },
        { kind: "window", op: "move", target: app("Safari"), arrangement: "right" },
        { kind: "window", op: "maximize", target: app("Safari") },
        { kind: "window", op: "quit", target: app("Safari") },
      ],
    ],
    ["Can you do it again then?", [{ kind: "repeat" }]],
    ["Ah well, it is not. So can you try it again for me, please.", [{ kind: "repeat" }]],
    ["Open Notes, and then do it again", [{ kind: "open_app", name: "Notes" }]],
  ];
  for (const [text, commands] of more) it(`reads: ${text}`, () => assert.deepEqual(parseMacCommands(text, apps, { recentApp: "Google Chrome" }), commands));

  it("'that window' after a front-window command means that same window, wherever the Mac finds it now", () => {
    assert.deepEqual(parseMacCommand("Can you maximize that window now?", apps, { recent: { front: true } }), { kind: "window", op: "maximize", target: { kind: "recent" } });
    assert.deepEqual(commandAction({ kind: "window", op: "maximize", target: { kind: "recent" } }), { type: "window", op: "maximize", target: "recent" });
    // An app named earlier in the message still wins.
    assert.deepEqual(parseMacCommand("Safari's the one. Maximise it.", apps, { recent: { front: true } }), { kind: "window", op: "maximize", target: app("Safari") });
  });

  it("'what about the right side' moves the same window", () => {
    assert.deepEqual(parseMacCommand("What about right side?", apps, { recentApp: "Google Chrome" }), { kind: "window", op: "move", target: app("Google Chrome"), arrangement: "right" });
  });

  it("two apps named together leave 'it' unclear", () => {
    assert.equal(parseMacCommand("Safari and Notes are open, close it.", apps, { recentApp: "TextEdit" }), null);
  });

  it("nicknames match only when one app fits", () => {
    assert.equal(matchApp("vs code", ["Visual Studio Code"]), "Visual Studio Code");
    assert.equal(matchApp("vsc", ["Visual Studio Code", "Video Stream Cutter"]), null);
  });

  it("everyday words with these verbs still do nothing", () => {
    for (const text of ["Let's get this party going", "I'd like the story open-ended", "Run me through it", "Can you try opening up to me?", "kill time with me"]) {
      assert.deepEqual(parseMacCommands(text, apps), [], text);
    }
  });

  // 5 Dec, thread 607bdbc6 03:57: three apps opened, nothing arranged, then "the latter option" ran nothing.
  describe("arranging several windows", () => {
    const group = ["Discord", "Spotify", "Octave"];
    const withOctave = [...apps, "Octave"];
    const arrange = (names: string[], layout?: string) => ({ kind: "arrange", apps: names, ...(layout ? { layout } : {}) });
    it("opens a list of apps and arranges them", () => {
      assert.deepEqual(
        parseMacCommands("can you open discord, spotify and Octave for me please and arrange them such that i can see them all in a single workspace??", withOctave),
        [{ kind: "open_app", name: "Discord" }, { kind: "open_app", name: "Spotify" }, { kind: "open_app", name: "Octave" }, arrange(group)],
      );
    });
    it("names the apps and the layout in one clause", () => {
      assert.deepEqual(parseMacCommands("Arrange Safari and Notes side by side", apps), [arrange(["Safari", "Notes"], "columns")]);
      assert.deepEqual(parseMacCommands("tile TextEdit, Notes and Safari in a grid", apps), [arrange(["TextEdit", "Notes", "Safari"], "grid")]);
      assert.deepEqual(parseMacCommands("Put Notes and Safari side by side", apps), [arrange(["Notes", "Safari"], "columns")]);
    });
    it("'them' is the last group of apps acted on", () => {
      assert.deepEqual(parseMacCommands("They are not tiled yet", withOctave, { recentGroup: group }), [arrange(group)]);
      assert.deepEqual(parseMacCommands("Can you put them side by side?", withOctave, { recentGroup: group }), [arrange(group, "columns")]);
      // With no group known, only words about the screen tile everything on it.
      assert.deepEqual(parseMacCommands("arrange them so I can see them all", withOctave), []);
      assert.deepEqual(parseMacCommands("arrange my windows so I can see them all", withOctave), [arrange([])]);
      assert.deepEqual(parseMacCommands("They're not tiled side by side", withOctave, { recentGroup: group }), [arrange(group, "columns")]);
    });
    // Review, 5 Dec: these all tiled whatever was on screen.
    it("everyday 'them' and 'arrange' with no windows meant do nothing", () => {
      for (const text of [
        "they are not arranged by date",
        "they're not arranged alphabetically",
        "organise them",
        "put the kids to bed so I can see them all",
        "can you arrange a meeting with Mail and Calendar people",
        "set them up later, I'm busy",
        "arrange them tomorrow",
      ]) {
        assert.deepEqual(parseMacCommands(text, [...withOctave, "Mail", "Calendar"]), [], text);
      }
      // A group known still doesn't make a deferral or a meeting a command.
      assert.deepEqual(parseMacCommands("set them up later, I'm busy", withOctave, { recentGroup: group }), []);
      assert.deepEqual(parseMacCommands("they are not arranged by date", withOctave, { recentGroup: group }), []);
    });
    it("a pick is a short whole message, never a question or a no", () => {
      const offer = "Want them side by side, or one on the left and two stacked on the right?";
      for (const text of [
        "what was the first thing you said?",
        "the first one was better",
        "no, not the latter",
        "no, the latter is ugly",
        "the last time I did that it crashed",
        "the last one",
        "Not side by side.",
        "the latter?",
      ]) {
        assert.deepEqual(parseMacCommands(text, withOctave, { recentGroup: group, offer }), [], text);
      }
      for (const [text, layout] of [
        ["the latter", "main_left"],
        ["First one please", "columns"],
        ["the second option", "main_left"],
        ["Let's go with the former.", "columns"],
        ["option b", "main_left"],
        ["Side by side, please.", "columns"],
      ] as const) {
        assert.deepEqual(parseMacCommands(text, withOctave, { recentGroup: group, offer }), [arrange(group, layout)], text);
      }
    });
    it("hears a joined-up name said as two words", () => {
      assert.deepEqual(parseMacCommands("Put text edit, calculator, and notes side by side.", [...apps, "Calculator"]), [arrange(["TextEdit", "Calculator", "Notes"], "columns")]);
    });
    it("a bare app name takes the verb before it; a sentence doesn't name a missing app", () => {
      assert.deepEqual(parseMacCommands("open Notes, I like Music", apps), [{ kind: "open_app", name: "Notes" }]);
      assert.deepEqual(parseMacCommands("open Notes and Photoshop", apps), [{ kind: "open_app", name: "Notes" }, { kind: "missing_app", name: "Photoshop" }]);
      assert.deepEqual(parseMacCommands("open Notes and Final Cut", apps), [{ kind: "open_app", name: "Notes" }, { kind: "missing_app", name: "Final Cut" }]);
      assert.deepEqual(parseMacCommands("open Notes and then my homework", apps), [{ kind: "open_app", name: "Notes" }]);
    });
    it("picks a layout from her offer", () => {
      const offer = "Want them side by side, or one on the left and two stacked on the right?";
      assert.deepEqual(parseMacCommands("the latter option", withOctave, { recentGroup: group, offer }), [arrange(group, "main_left")]);
      assert.deepEqual(parseMacCommands("The first one, please.", withOctave, { recentGroup: group, offer }), [arrange(group, "columns")]);
      assert.deepEqual(parseMacCommands("Yes, do that.", withOctave, { recentGroup: group, offer: "Shall I tile them side by side?" }), [arrange(group, "columns")]);
      // Nothing to arrange, or no layout offered: nothing.
      assert.deepEqual(parseMacCommands("the latter option", withOctave, { offer }), []);
      assert.deepEqual(parseMacCommands("the latter option", withOctave, { recentGroup: group, offer: "Tea or coffee?" }), []);
      assert.deepEqual(parseMacCommands("We grew up side by side.", withOctave, { recentGroup: group, offer: "Tell me about your sister." }), []);
      // A statement isn't an offer, and naming apps is a new ask (5 Dec: "Put Calculator and Chess side by side").
      assert.deepEqual(parseMacCommands("side by side", withOctave, { recentGroup: group, offer: "Done. They're side by side across the screen now." }), []);
      assert.deepEqual(parseMacCommands("Put Calculator and Safari side by side.", [...withOctave, "Calculator"], { recentGroup: group, offer: "Side by side, or stacked on the right?" }), [arrange(["Calculator", "Safari"], "columns")]);
    });
    it("everyday words don't arrange anything", () => {
      for (const text of ["Organise my week for me", "Let's split the bill", "Arrange a meeting with Sam", "Put the past behind us", "I can see them all from here"]) {
        assert.deepEqual(parseMacCommands(text, withOctave, { recentGroup: group }), [], text);
      }
    });
  });

  it("fires on nothing when no apps are known", () => assert.equal(parseMacCommand("open Chrome", []), null));

  it("turns a command into the action the Mac carries out", () => {
    assert.deepEqual(commandAction({ kind: "open_app", name: "TextEdit" }), { type: "open_app", name: "TextEdit" });
    assert.deepEqual(commandAction(parse("Put TextEdit on the left half")!), { type: "window", op: "move", target: "app", app: "TextEdit", arrangement: "left" });
    assert.deepEqual(commandAction(parse("Close this window")!), { type: "window", op: "close", target: "front" });
    assert.deepEqual(commandAction(parse("resize TextEdit to 800 by 600")!), { type: "window", op: "resize", target: "app", app: "TextEdit", width: 800, height: 600 });
  });
});
