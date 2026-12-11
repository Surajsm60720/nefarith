import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { answersArrangeOffer, asksArrange, asksWindowControl, claimsWindowChange, createAppToolbox as makeToolbox, defaultLayout, describeAction, OPEN_NOTE, promisesWindowChange } from "./app-actions.ts";
import { APP_TOOLS, APP_VIEWS, appFolders, asksToOpen, claimsToOpen, cleanAppName, deniesOpening, clientKind, createAppToolbox, installedApps, matchApp, viewNamed, type AppActionEvent } from "./app-actions.ts";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { roundGuidance, roundSettled } from "./memory-tools.ts";

const call = (view: unknown) => ({ id: `toolu_${Math.random()}`, name: "open_view", input: { view } });
function box(ownerText: string, client: "macos" | "web" = "macos") {
  const events: AppActionEvent[] = [];
  return { events, tools: createAppToolbox({ ownerText, client, onOpen: (event) => events.push(event) }) };
}

describe("open_view", () => {
  it("is one closed tool listing every view", () => {
    assert.deepEqual(APP_TOOLS.map((tool) => tool.name), ["open_view", "open_app", "control_window", "arrange_windows", "copy_to_clipboard", "fill_fields", "control_system"]);
    assert.equal(APP_TOOLS[0]!.input_schema.additionalProperties, false);
    assert.deepEqual((APP_TOOLS[0]!.input_schema.properties.view as { enum: string[] }).enum, [...APP_VIEWS]);
    assert.ok(Object.isFrozen(APP_TOOLS));
  });

  it("opens Settings when the owner asked (4 Dec: \"bring up the settings menu\")", () => {
    const { events, tools } = box("Can you bring up the settings menu for me, please?");
    const outcome = tools.apply(call("settings"));
    assert.equal(outcome.status, "opened");
    assert.deepEqual(events, [{ type: "open", view: "settings" }]);
    // The same screen twice in one reply opens once.
    assert.equal(tools.apply(call("settings")).status, "duplicate");
    assert.equal(events.length, 1);
  });

  it("opens nothing the owner didn't ask to see", () => {
    const { events, tools } = box("I'm so tired of these settings.");
    assert.equal(tools.apply(call("settings")).status, "refused");
    assert.equal(tools.apply(call("nonsense")).status, "refused");
    assert.equal(events.length, 0);
  });

  it("in a browser opens the page's own panels, and says where native screens live", () => {
    const { events, tools } = box("show me my reminders and open settings", "web");
    assert.equal(tools.apply(call("reminders")).status, "opened");
    const keys = tools.apply(call("settings.chat"));
    assert.equal(keys.status, "unavailable");
    assert.match(keys.content, /Mac app/);
    assert.equal(tools.apply(call("guide")).status, "unavailable");
    // The page has its own shared Settings (voices).
    assert.equal(tools.apply(call("settings")).status, "opened");
    assert.deepEqual(events, [{ type: "open", view: "reminders" }, { type: "open", view: "settings" }]);
  });

  it("opens the connections in Settings, not a drawer tab (6 Dec)", () => {
    assert.equal((APP_VIEWS as readonly string[]).includes("connectors"), false);
    const mac = box("open my connections");
    assert.equal(mac.tools.apply(call("settings.connectors")).status, "opened");
    assert.equal(mac.tools.apply(call("connectors")).status, "refused");
    assert.deepEqual(mac.events, [{ type: "open", view: "settings.connectors" }]);
    // A browser has them in its own Settings tab.
    const web = box("show me the connectors", "web");
    assert.equal(web.tools.apply(call("settings.connectors")).status, "opened");
    assert.equal(viewNamed("open my connections"), "settings.connectors");
    assert.equal(viewNamed("can you show me the connectors?"), "settings.connectors");
  });

  it("an unavailable screen goes back to her to say so", () => {
    const outcome = { content: "Can't open…", status: "unavailable" as const };
    assert.equal(roundSettled([outcome], "Sure."), false);
    assert.match(roundGuidance([outcome], { spoken: "Sure.", hiddenWords: false, next: "speak" }), /say where it is/);
    assert.equal(roundSettled([{ content: "Opened Settings.", status: "opened" }], "Here you go."), true);
  });

  it("hears asks in English and Japanese", () => {
    for (const text of ["open the voice settings", "pull up my memories", "where's the guide?", "show me the chats", "設定を開いて", "リマインダーを見せて"]) {
      assert.ok(asksToOpen(text), text);
    }
    for (const text of ["I love you", "set a reminder for 6", "the settings are fine"]) assert.equal(asksToOpen(text), false, text);
  });

  it("catches a promise to open with no call (4 Dec live check)", () => {
    for (const text of ["Settings, then the chat section. I'll open it for you.", "Sure, opening it now.", "Let me bring it up.", "Okay, I'm pulling up your reminders."]) {
      assert.ok(claimsToOpen(text), text);
    }
    for (const text of ["I can't open System Settings from here.", "Open it from the menu bar.", "You can find it under Settings."]) {
      assert.equal(claimsToOpen(text), false, text);
    }
    assert.ok(asksToOpen("Where do I change the chat model?"));
  });

  it("takes a short answer to her own offer as the ask (4 Dec: \"general settings\")", () => {
    const offer = "I can open it for you right now. Which one do you want: the general settings, or the voice section specifically?";
    const events: AppActionEvent[] = [];
    const tools = createAppToolbox({ ownerText: "general settings", client: "macos", previousReply: offer, onOpen: (event) => events.push(event) });
    assert.equal(tools.apply(call("settings")).status, "opened");
    // Not after a reply that offered nothing, nor for a long new topic.
    const plain = createAppToolbox({ ownerText: "general settings", client: "macos", previousReply: "Morning. Coffee first?", onOpen: () => {} });
    assert.equal(plain.apply(call("settings")).status, "refused");
    const long = createAppToolbox({ ownerText: "actually never mind, tell me about your day and what you had for breakfast", client: "macos", previousReply: offer, onOpen: () => {} });
    assert.equal(long.apply(call("settings")).status, "refused");
  });

  it("catches her saying she can't, or naming herself as someone else (4 Dec)", () => {
    const ellie = ["capella", "ellie"];
    assert.ok(deniesOpening("I can't open windows from here, though.", ellie));
    assert.ok(deniesOpening("Opening screens is Capella's job, not mine.", ellie));
    assert.equal(deniesOpening("Here you go.", ellie), false);
    assert.ok(deniesOpening("Third time asking: I've already called it, and I can't see your screen.", ellie));
    assert.ok(deniesOpening("I already sent that, and the voice settings should be up on your screen.", ellie));
  });

  it("reads the client header", () => {
    assert.equal(clientKind("macos"), "macos");
    assert.equal(clientKind(" MacOS "), "macos");
    assert.equal(clientKind(undefined), "web");
    assert.equal(clientKind(["macos"]), "web");
  });
});

describe("open_view written as text", () => {
  it("counts as a claim, so the quiet pass makes the real call", async () => {
    const { claimsToOpen: claims } = await import("./app-actions.ts");
    assert.ok(claims("Open View: settings.voice."));
    assert.ok(claims("open_view(settings)"));
    assert.equal(claims("You can open the view from the menu."), false);
  });
});

describe("open_view, 4 Dec: \"Reminders, opening now.\" opened nothing", () => {
  it("hears that as a promise to open", () => {
    for (const text of ["Reminders, opening now.", "Chats, coming up.", "Here you go.", "Okay, bringing them up."]) assert.ok(claimsToOpen(text), text);
    for (const text of ["Your meeting is at six.", "I can't open that one."]) assert.equal(claimsToOpen(text), false, text);
  });

  it("knows which screen the owner's words name", () => {
    assert.equal(viewNamed("Can you open the reminder page for me, please?"), "reminders");
    assert.equal(viewNamed("Can you show me my, uh, chats."), "chats");
    assert.equal(viewNamed("pull up my memories"), "memory");
    assert.equal(viewNamed("open the settings"), "settings");
    assert.equal(viewNamed("Can you open Google Chrome for me?"), null);
  });
});

describe("open_app", () => {
  const apps = ["Google Chrome", "Safari", "Notes", "Music", "FaceTime", "Visual Studio Code", "Chrome Remote Desktop"];
  const app = (name: unknown) => ({ id: `toolu_${Math.random()}`, name: "open_app", input: { name } });
  function appBox(ownerText: string, client: "macos" | "web" = "macos", installed = apps) {
    const events: AppActionEvent[] = [];
    return { events, tools: createAppToolbox({ ownerText, client, apps: () => installed, onOpen: (event) => events.push(event) }) };
  }

  it("finds an app the way it's said", () => {
    assert.equal(matchApp("Chrome", apps), "Google Chrome");
    assert.equal(matchApp("google chrome", apps), "Google Chrome");
    assert.equal(matchApp("the Chrome browser", apps), "Google Chrome");
    assert.equal(matchApp("SAFARI", apps), "Safari");
    assert.equal(matchApp("the Notes app", apps), "Notes");
    assert.equal(matchApp("face time", apps), "FaceTime");
    assert.equal(matchApp("Visual Studio", apps), "Visual Studio Code");
    assert.equal(matchApp("Photoshop", apps), null);
    assert.equal(matchApp("note", apps), null);
  });

  it("opens an installed app in the Mac app (4 Dec: \"Can you open Google Chrome for me?\")", () => {
    const { events, tools } = appBox("Can you open Google Chrome for me?");
    const outcome = tools.apply(app("Chrome"));
    assert.equal(outcome.status, "opened");
    assert.match(outcome.content, /Opened Google Chrome/);
    assert.deepEqual(events, [{ type: "open_app", name: "Google Chrome" }]);
    assert.equal(tools.apply(app("Google Chrome")).status, "duplicate");
    assert.equal(events.length, 1);
  });

  it("says so when it isn't installed, and guesses nothing", () => {
    const { events, tools } = appBox("open Photoshop");
    const outcome = tools.apply(app("Photoshop"));
    assert.equal(outcome.status, "unavailable");
    assert.match(outcome.content, /No app called "Photoshop" is installed/);
    assert.equal(events.length, 0);
  });

  it("in a browser says it works only in the Mac app", () => {
    const { events, tools } = appBox("Can you open Safari?", "web");
    const outcome = tools.apply(app("Safari"));
    assert.equal(outcome.status, "unavailable");
    assert.match(outcome.content, /only in the Nefarith Mac app/);
    assert.equal(events.length, 0);
  });

  it("takes only a name: never a path, URL or command", () => {
    for (const bad of ["/Applications/Safari.app", "../../bin/sh", "~/x", "https://example.com", "file:///etc/passwd", "Safari; rm -rf /", "$(id)", "`whoami`", "", 42, null]) {
      assert.equal(cleanAppName(bad), null, String(bad));
      const { events, tools } = appBox("open it");
      assert.equal(tools.apply(app(bad)).status, "refused", String(bad));
      assert.equal(events.length, 0);
    }
    assert.equal(cleanAppName(" Safari.app "), "Safari");
  });

  it("opens nothing they didn't ask for", () => {
    const { events, tools } = appBox("I love Safari");
    assert.equal(tools.apply(app("Safari")).status, "refused");
    assert.equal(events.length, 0);
  });

  it("lists only .app bundles in the app folders, and passes the name on when it can't see any", () => {
    const root = mkdtempSync(join(tmpdir(), "nef-apps-"));
    try {
      for (const entry of ["Google Chrome.app", "Notes.app", "notes.txt", ".Hidden.app"]) mkdirSync(join(root, entry));
      const found = installedApps([root, join(root, "missing")]);
      assert.ok(found.includes("Google Chrome") && found.includes("Notes"));
      assert.ok(!found.includes("notes.txt") && !found.includes(".Hidden"));
      assert.deepEqual(installedApps([join(root, "missing")]), []);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
    assert.ok(appFolders("/Users/x").includes("/Users/x/Applications"));
    // A hub that can't see the Mac's apps (not on the Mac): the Mac app looks the name up itself.
    const { events, tools } = appBox("open Notes", "macos", []);
    assert.equal(tools.apply(app("Notes")).status, "opened");
    assert.deepEqual(events, [{ type: "open_app", name: "Notes" }]);
  });
});

describe("control_window", () => {
  const apps = ["TextEdit", "Safari", "Google Chrome"];
  const win = (input: Record<string, unknown>) => ({ id: `toolu_${Math.random()}`, name: "control_window", input });
  function winBox(ownerText: string, client: "macos" | "web" = "macos", extra: { windowControl?: boolean } = {}) {
    const events: AppActionEvent[] = [];
    return { events, tools: createAppToolbox({ ownerText, client, apps: () => apps, onOpen: (event) => events.push(event), ...extra }) };
  }

  it("changes a named app's window, the front one, or Nefarith's own", () => {
    const { events, tools } = winBox("put TextEdit on the left half and minimise Safari");
    assert.equal(tools.apply(win({ op: "move", app: "textedit", arrangement: "left" })).status, "opened");
    assert.equal(tools.apply(win({ op: "minimize", app: "Safari" })).status, "opened");
    assert.equal(tools.apply(win({ op: "minimize", app: "Safari" })).status, "duplicate");
    assert.equal(tools.apply(win({ op: "fullscreen" })).status, "opened");
    assert.equal(tools.apply(win({ op: "maximize", app: "Nefarith" })).status, "opened");
    assert.deepEqual(events, [
      { type: "window", op: "move", target: "app", app: "TextEdit", arrangement: "left" },
      { type: "window", op: "minimize", target: "app", app: "Safari" },
      { type: "window", op: "fullscreen", target: "front" },
      { type: "window", op: "maximize", target: "self" },
    ]);
  });

  it("refuses what isn't a window change, an unknown app, or Nefarith quitting itself", () => {
    const { events, tools } = winBox("quit everything and move it");
    assert.equal(tools.apply(win({ op: "explode" })).status, "refused");
    assert.equal(tools.apply(win({ op: "move", app: "TextEdit" })).status, "refused");
    assert.equal(tools.apply(win({ op: "resize", app: "TextEdit", width: 5, height: 5 })).status, "refused");
    assert.equal(tools.apply(win({ op: "quit", app: "/bin/sh" })).status, "refused");
    assert.equal(tools.apply(win({ op: "quit", app: "Photoshop" })).status, "unavailable");
    assert.equal(tools.apply(win({ op: "quit", app: "Nefarith" })).status, "unavailable");
    assert.equal(events.length, 0);
    assert.equal(winBox("I love you").tools.apply(win({ op: "minimize", app: "Safari" })).status, "refused");
  });

  it("in a browser says it works only in the Mac app", () => {
    const { events, tools } = winBox("minimise Safari", "web");
    const outcome = tools.apply(win({ op: "minimize", app: "Safari" }));
    assert.equal(outcome.status, "unavailable");
    assert.match(outcome.content, /only in the Nefarith Mac app/);
    assert.equal(events.length, 0);
  });

  it("without Accessibility, sends it (the Mac shows its notice) and tells her to say so", () => {
    const { events, tools } = winBox("minimise Safari", "macos", { windowControl: false });
    const outcome = tools.apply(win({ op: "minimize", app: "Safari" }));
    assert.equal(outcome.status, "unavailable");
    assert.match(outcome.content, /Accessibility/);
    assert.equal(events.length, 1);
    // Quitting needs no permission.
    assert.equal(winBox("quit Safari", "macos", { windowControl: false }).tools.apply(win({ op: "quit", app: "Safari" })).status, "opened");
  });
});

// 5 Dec: "Left one for Discord, Spotify and Octave stacked on the right. I'll set that up now." and nothing ran.
describe("claims and promises about the Mac", () => {
  it("catches what she says is done or about to be", () => {
    for (const said of [
      "Left one for Discord, Spotify and Octave stacked on the right. I'll set that up now.",
      "Spotify and Octave are next, and I'll tile them.",
      "Arranging them now.",
      "Safari's open again. I'll put it on the right half.",
      "I'll open it for you.",
    ]) assert.ok(claimsWindowChange(said, true), said);
    assert.ok(claimsWindowChange("Next I'll move it over.", false));
  });
  it("arranging words count only about apps or windows", () => {
    for (const said of ["We arranged the meeting for Tuesday.", "I can see them all side by side in my head.", "The chairs are tiled in blue.", "I'm setting it up for the party."]) {
      assert.ok(!claimsWindowChange(said, false), said);
    }
    assert.ok(claimsWindowChange("Your windows are side by side now.", false));
    assert.ok(claimsWindowChange("Arranged them side by side.", true));
    assert.ok(!promisesWindowChange("I'll arrange a table for us.", false));
    assert.ok(promisesWindowChange("I'll arrange the windows now.", false));
  });
  it("'right' asks for a window change only as a place on screen", () => {
    for (const text of ["You're right", "That's right, I forgot", "you're on the right track"]) assert.ok(!asksWindowControl(text), text);
    for (const text of ["Safari on the right half", "move it to the right", "the left side please"]) assert.ok(asksWindowControl(text), text);
  });
  it("her quiet note names every Mac tool", () => {
    assert.match(OPEN_NOTE, /arrange_windows/);
  });
  it("lets an offer or plain talk through", () => {
    for (const said of ["Want them side by side, or one on the left and two stacked on the right?", "Moving on! My day was lovely.", "I'll tell you tomorrow."]) {
      assert.ok(!claimsWindowChange(said, false), said);
    }
  });
});

describe("arranging windows", () => {
  it("picks a layout by count and says it plainly", () => {
    assert.deepEqual([2, 3, 4, 5].map(defaultLayout), ["columns", "main_left", "grid", "grid"]);
    assert.equal(describeAction({ type: "arrange", apps: ["Discord", "Spotify", "Octave"] }), "arranged Discord, Spotify and Octave Discord on the left half and Spotify and Octave stacked on the right");
    assert.equal(describeAction({ type: "arrange", apps: [], layout: "grid" }), "arranged the windows on screen in a grid");
  });
  it("hears an ask to tile", () => {
    for (const text of ["they are not tiled yet", "arrange them so I can see them all", "put them side by side", "in a single workspace"]) assert.ok(asksArrange(text), text);
    assert.ok(!asksArrange("I'm so tired today"));
  });
  it("the tool sends one arrange action, checks names, and says off when it's off", () => {
    const events: AppActionEvent[] = [];
    const apps = () => ["TextEdit", "Notes", "Calculator"];
    const tools = makeToolbox({ ownerText: "put TextEdit and Notes side by side", client: "macos", onOpen: (event) => events.push(event), apps });
    assert.equal(tools.apply({ id: "1", name: "arrange_windows", input: { apps: ["textedit", "notes"], layout: "columns" } }).status, "opened");
    assert.deepEqual(events, [{ type: "arrange", apps: ["TextEdit", "Notes"], layout: "columns" }]);
    assert.equal(tools.apply({ id: "2", name: "arrange_windows", input: { apps: ["Photoshop", "Notes"] } }).status, "unavailable");
    const off = makeToolbox({ ownerText: "open Notes", client: "macos", onOpen: (event) => events.push(event), apps, bridges: false });
    const outcome = off.apply({ id: "3", name: "open_app", input: { name: "Notes" } });
    assert.match(outcome.content, /turned off[^]*Settings › Permissions/);
    assert.equal(events.length, 1);
  });
  it("arranges only when asked, needs apps named unless the screen is meant, and once per turn", () => {
    const events: AppActionEvent[] = [];
    const apps = () => ["TextEdit", "Notes", "Calculator"];
    const make = (ownerText: string, previousReply?: string) => makeToolbox({ ownerText, client: "macos", onOpen: (event) => events.push(event), apps, previousReply });
    const both = { apps: ["TextEdit", "Notes"] };
    // Not asked: any old previous reply doesn't count.
    assert.equal(make("I'm tired today", "How was your day?").apply({ id: "1", name: "arrange_windows", input: both }).status, "refused");
    assert.equal(make("You're right", "Fair point.").apply({ id: "2", name: "arrange_windows", input: both }).status, "refused");
    // An answer to her offer of layouts does.
    const offer = "Side by side, or TextEdit on the left half and Notes stacked on the right?";
    assert.ok(answersArrangeOffer("the latter", offer));
    assert.ok(!answersArrangeOffer("no, neither", offer));
    assert.ok(!answersArrangeOffer("the latter", "Tea or coffee?"));
    assert.equal(make("the latter", offer).apply({ id: "3", name: "arrange_windows", input: { ...both, layout: "main_left" } }).status, "opened");
    // No apps: only when they said windows or the screen.
    assert.equal(make("tidy them up side by side").apply({ id: "4", name: "arrange_windows", input: {} }).status, "refused");
    assert.equal(make("tile my windows side by side").apply({ id: "5", name: "arrange_windows", input: {} }).status, "opened");
    // The same apps twice in a turn, layout or not: once.
    const tools = make("put TextEdit and Notes side by side");
    assert.equal(tools.apply({ id: "6", name: "arrange_windows", input: { ...both, layout: "columns" } }).status, "opened");
    assert.equal(tools.apply({ id: "7", name: "arrange_windows", input: { apps: ["Notes", "TextEdit"], layout: "rows" } }).status, "duplicate");
    const done = makeToolbox({ ownerText: "arrange TextEdit and Notes", client: "macos", onOpen: (event) => events.push(event), apps, done: [{ type: "arrange", apps: ["TextEdit", "Notes"] }] });
    assert.equal(done.apply({ id: "8", name: "arrange_windows", input: { ...both, layout: "grid" } }).status, "duplicate");
  });
});
