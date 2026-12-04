import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { APP_TOOLS, APP_VIEWS, asksToOpen, claimsToOpen, deniesOpening, clientKind, createAppToolbox, type AppActionEvent } from "./app-actions.ts";
import { roundGuidance, roundSettled } from "./memory-tools.ts";

const call = (view: unknown) => ({ id: `toolu_${Math.random()}`, name: "open_view", input: { view } });
function box(ownerText: string, client: "macos" | "web" = "macos") {
  const events: AppActionEvent[] = [];
  return { events, tools: createAppToolbox({ ownerText, client, onOpen: (event) => events.push(event) }) };
}

describe("open_view", () => {
  it("is one closed tool listing every view", () => {
    assert.deepEqual(APP_TOOLS.map((tool) => tool.name), ["open_view"]);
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
