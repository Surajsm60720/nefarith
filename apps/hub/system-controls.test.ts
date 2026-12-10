import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { APP_TOOLS, createAppToolbox, describeAction, needsAccessibility, type AppActionEvent, type MacAction } from "./app-actions.ts";
import { appOf, commandAction, parseMacCommands } from "./mac-commands.ts";
import { macResultBody } from "./mac-results.ts";
import { macReport, resultWords, toolResultReport, toolsFor } from "./speaker-turn.ts";
import { HUB_TOOLS } from "./memory-tools.ts";
import { turnContext } from "./turn-context.ts";
import { aboutMusic, asksAudioOutput, asksSystem, asksSystemNow, claimsSystemChange, createAudioOutputState, createMusicState, ownerSaidLevel, readSystem, SYSTEM_OPS, SYSTEM_TOOL, type SystemAction } from "./system-controls.ts";

const apps = ["Google Chrome", "Safari", "Notes", "Music", "TextEdit", "Spotify", "Orion"];
const parse = (text: string, system = true, music = false) => parseMacCommands(text, apps, { system, music }).flatMap((command) => commandAction(command) ?? []);
const sys = (op: SystemAction["op"], level?: number): SystemAction => ({ type: "system", op, ...(level != null ? { level } : {}) });

describe("reading sound, screen and music commands from the owner's words", () => {
  const fires: [string, SystemAction][] = [
    ["Turn it down.", sys("volume_down")],
    ["Hey Yuri, could you turn it down a bit please?", sys("volume_down")],
    ["turn the music up a little", sys("volume_up")],
    ["Turn down the volume", sys("volume_down")],
    ["Volume to 30", sys("volume_set", 30)],
    ["set the volume to 75 percent", sys("volume_set", 75)],
    ["Can you put the volume at fifty?", sys("volume_set", 50)],
    ["turn it up to 80", sys("volume_set", 80)],
    ["Louder!", sys("volume_up")],
    ["make it a bit quieter", sys("volume_down")],
    ["the song is way too loud", sys("volume_down")],
    ["volume 30", sys("volume_set", 30)],
    ["brightness 50", sys("brightness_set", 50)],
    ["make it darker", sys("brightness_down")],
    ["turn the screen brighter", sys("brightness_up")],
    ["Mute", sys("mute")],
    ["mute the sound", sys("mute")],
    ["Unmute.", sys("unmute")],
    ["Pause the music", sys("pause")],
    ["pause spotify", sys("pause")],
    ["Can you stop the music for a sec?", sys("pause")],
    ["Resume the music", sys("play")],
    ["play the music again", sys("play")],
    ["Next song", sys("next")],
    ["skip this song", sys("next")],
    ["play the next track", sys("next")],
    ["previous track", sys("previous")],
    ["go back a song", sys("previous")],
    ["Brighter", sys("brightness_up")],
    ["a bit brighter please", sys("brightness_up")],
    ["dim the screen", sys("brightness_down")],
    ["make the screen darker", sys("brightness_down")],
    ["brightness to 70", sys("brightness_set", 70)],
    ["turn the brightness down", sys("brightness_down")],
    ["What's playing?", sys("now_playing")],
    ["what song is this", sys("now_playing")],
    ["Who sings this?", sys("now_playing")],
    ["What am I listening to right now?", sys("now_playing")],
    ["turn off the keyboard light", sys("keyboard_set", 0)],
    ["turn the keyboard backlight on", sys("keyboard_set", 50)],
    ["keyboard backlight to 20", sys("keyboard_set", 20)],
    ["turn up the keyboard backlight", sys("keyboard_up")],
    ["Turn on do not disturb", sys("focus_on")],
    ["turn DND off", sys("focus_off")],
    ["put me on do not disturb", sys("focus_on")],
    // 10 Dec, the owner's own words in a hands-free chat with Nef.
    ["Nef, uh, do you know which song is playing right now?", sys("now_playing")],
    ["can you tell me what's playing?", sys("now_playing")],
    ["Anyways, can you try playing the last media that was playing? Like, can you try to do so.", sys("play")],
    ["resume what was playing before", sys("play")],
    ["play whatever I was listening to", sys("play")],
    ["pause the media", sys("pause")],
    ["I asked, \"Could you play the music or pause the music?\"", sys("play")],
    ["play or pause the music", sys("play")],
  ];
  for (const [text, action] of fires) {
    it(`fires: ${text}`, () => assert.deepEqual(parse(text), [action]));
  }

  const never = [
    "turn down the offer",
    "I'm going to turn it down, the job isn't for me",
    "I'll turn down their invitation",
    "I'll pause for a second",
    "let me pause and think",
    "skip it, let's talk about dinner",
    "what's on tonight?",
    "what's playing at the cinema tonight?",
    "the music was loud at the party",
    "I love this song",
    "next time we should go",
    "my screen is so bright it hurts my eyes at night, isn't it weird",
    "turn the heat down",
    "the volume of work is crazy",
    "I muted that group chat",
    "the future's bright",
    "keyboard shortcuts are confusing",
    "can you focus on the essay with me",
    "what's the next step?",
    "play a game with me",
    "stop it",
    "pause",
    // Bare and elliptical forms, with no music playing and no music talk just before.
    "next one please",
    "ok, next one",
    "skip this one, what's the capital of France",
    "bring it down",
    "it's too loud",
    "resume.",
    "keep playing",
    "continue playing",
    "pause it",
    "previous one",
    "turn it up to 11",
    "put it down",
    "make it up to her",
    "Any possible music?",
    "play the last game I was playing",
    "I don't know which song I like",
  ];
  for (const text of never) {
    it(`never fires: ${text}`, () => assert.deepEqual(parse(text), []));
  }

  const withMusic: [string, SystemAction][] = [
    ["next one please", sys("next")],
    ["ok, next one", sys("next")],
    ["skip this one", sys("next")],
    ["pause it", sys("pause")],
    ["Resume.", sys("play")],
    ["keep playing", sys("play")],
    ["it's too loud", sys("volume_down")],
    ["bring it down a bit", sys("volume_down")],
  ];
  for (const [text, action] of withMusic) {
    it(`fires only while music plays: ${text}`, () => {
      assert.deepEqual(parse(text, true, true), [action]);
      assert.deepEqual(parse(text, true, false), []);
    });
  }

  it("plays or pauses by what the Mac last said, for \"play the music or pause the music\"", () => {
    const read = (playing: boolean) => parseMacCommands("Could you play the music or pause the music?", [], { system: true, playing }).flatMap((command) => commandAction(command) ?? []);
    assert.deepEqual(read(true), [sys("pause")]);
    assert.deepEqual(read(false), [sys("play")]);
  });

  it("keeps \"play the last song\" a step back", () => {
    assert.deepEqual(parse("play the last song"), [sys("previous")]);
  });

  it("runs every clause: \"Mute the computer and then turn the screen brighter\"", () => {
    assert.deepEqual(parse("Mute the computer and then turn the screen brighter"), [sys("mute"), sys("brightness_up")]);
  });

  it("reads several in one message, with window commands beside them", () => {
    assert.deepEqual(parse("pause the music and turn the volume down"), [sys("pause"), sys("volume_down")]);
    assert.deepEqual(parse("open Spotify, then volume to 40"), [{ type: "open_app", name: "Spotify" }, sys("volume_set", 40)]);
  });

  it("reads nothing with the switch off, and only these with no apps known", () => {
    assert.deepEqual(parse("turn it down", false), []);
    assert.deepEqual(parseMacCommands("open Safari and turn it down", [], { system: true }).flatMap((command) => commandAction(command) ?? []), [sys("volume_down")]);
    assert.deepEqual(parseMacCommands("turn it down", [], {}), []);
  });

  it("caps levels at 100", () => {
    assert.equal(readSystem("volume to 300"), null);
    assert.deepEqual(readSystem("volume to 100"), sys("volume_set", 100));
  });

  it("names no app and needs no Accessibility", () => {
    const action: MacAction = sys("volume_down");
    assert.equal(appOf(action), undefined);
    assert.equal(needsAccessibility(action), false);
    assert.equal(describeAction(sys("volume_set", 30)), "set the volume to 30%");
    assert.equal(describeAction(sys("keyboard_set", 0)), "turned the keyboard backlight off");
  });
});

describe("a clear music ask she answers with control_system first", () => {
  it("reads the 10 Dec asks, and leaves chat about music alone", () => {
    for (const text of ["Anyways, can you try playing the last media that was playing?", "I asked, \"Could you play the music or pause the music?\"", "Nef, uh, do you know which song is playing right now?", "can you turn the volume down?", "could you skip this track"]) {
      assert.ok(asksSystemNow(text), text);
    }
    for (const text of ["I love this song", "Any possible music?", "can you sing me a song?", "can you recommend some music?", "the music was loud at the party", "what's your favourite song?"]) {
      assert.ok(!asksSystemNow(text), text);
    }
  });

  it("tells her the tool does it, and that earlier denials are out of date", () => {
    const context = turnContext({ speakerId: "nef", memories: [], notes: [], systemAsked: true })!;
    assert.match(context, /control_system does it/);
    assert.match(context, /Never say you can't, that no connector covers it, or that you can't send media keys/);
  });

  it("knows a question about the headphones", () => {
    for (const text of ["Do you recognize that I have my earphones on, like my AirPods?", "do I have my AirPods in?", "is the sound on the speakers?"]) assert.ok(asksAudioOutput(text), text);
    for (const text of ["I bought new headphones", "my AirPods died"]) assert.ok(!asksAudioOutput(text), text);
  });
});

describe("control_system, her tool", () => {
  const call = (input: unknown) => ({ id: `toolu_${Math.random()}`, name: "control_system", input });
  function box(ownerText: string, options: { client?: "macos" | "web"; systemControls?: boolean } = {}) {
    const events: AppActionEvent[] = [];
    const tools = createAppToolbox({ ownerText, client: options.client ?? "macos", onOpen: (event) => events.push(event), systemControls: options.systemControls, apps: () => apps });
    return { events, tools };
  }

  it("is one closed tool, sent with the app tools", () => {
    assert.equal(APP_TOOLS.at(-1), SYSTEM_TOOL);
    assert.equal(SYSTEM_TOOL.input_schema.additionalProperties, false);
    assert.deepEqual((SYSTEM_TOOL.input_schema.properties.op as { enum: string[] }).enum, [...SYSTEM_OPS, "audio_output"]);
    assert.deepEqual(SYSTEM_TOOL.input_schema.required, ["op"]);
  });

  it("goes when its switch is off, and stays when app control is off", () => {
    const names = (bridges: boolean, system: boolean) => toolsFor(bridges, system).map((tool) => tool.name);
    assert.deepEqual(names(true, true), HUB_TOOLS.map((tool) => tool.name));
    assert.ok(!names(true, false).includes("control_system") && names(true, false).includes("control_window"));
    assert.ok(names(false, true).includes("control_system") && !names(false, true).includes("open_app"));
    assert.ok(Object.isFrozen(toolsFor(false, false)));
    // The same list each time: a cached prefix.
    assert.equal(toolsFor(true, false), toolsFor(true, false));
  });

  it("does what they asked about, once", () => {
    const { events, tools } = box("ugh this song is way too loud");
    assert.equal(tools.apply(call({ op: "volume_down" })).status, "opened");
    assert.equal(tools.apply(call({ op: "volume_down" })).status, "duplicate");
    assert.deepEqual(events, [sys("volume_down")]);
  });

  it("refuses what their own words didn't ask about (outside text can't change the Mac)", () => {
    const { events, tools } = box("read me my latest email");
    for (const op of ["volume_set", "focus_on", "pause", "brightness_down"]) {
      const outcome = tools.apply(call({ op, level: 100 }));
      assert.equal(outcome.status, "refused", op);
    }
    // About the music doesn't cover Do Not Disturb.
    assert.equal(box("this song is great, who is it?").tools.apply(call({ op: "focus_on" })).status, "refused");
    assert.equal(box("this song is great, who is it?").tools.apply(call({ op: "now_playing" })).status, "opened");
    assert.deepEqual(events, []);
  });

  it("answers audio_output from the hub, sending nothing to the Mac, from any client", () => {
    const events: AppActionEvent[] = [];
    const tools = createAppToolbox({ ownerText: "do I have my AirPods on?", client: "web", onOpen: (event) => events.push(event), apps: () => apps, audioOutput: () => "their Mac's sound goes to AirPods Pro (headphones)" });
    const outcome = tools.apply(call({ op: "audio_output" }));
    assert.equal(outcome.status, "found");
    assert.match(outcome.content, /AirPods Pro/);
    assert.deepEqual(events, []);
    // Off is off.
    const off = createAppToolbox({ ownerText: "do I have my AirPods on?", client: "macos", onOpen: () => {}, systemControls: false, audioOutput: () => "x" });
    assert.equal(off.apply(call({ op: "audio_output" })).status, "unavailable");
  });

  it("checks the op and the level", () => {
    const { tools } = box("set the volume a bit lower, like 20ish");
    assert.equal(tools.apply(call({ op: "explode" })).status, "refused");
    assert.equal(tools.apply(call({ op: "volume_set" })).status, "refused");
    assert.equal(tools.apply(call({ op: "volume_set", level: 140 })).status, "refused");
    assert.equal(tools.apply(call({ op: "volume_set", level: 20 })).status, "opened");
  });

  it("says it lives on the Mac from a browser or phone, and where to turn it on when off", () => {
    const web = box("turn the volume down a bit", { client: "web" });
    const outcome = web.tools.apply(call({ op: "volume_down" }));
    assert.equal(outcome.status, "unavailable");
    assert.match(outcome.content, /Mac app/);
    assert.deepEqual(web.events, []);
    const off = box("turn the volume down a bit", { systemControls: false });
    assert.match(off.tools.apply(call({ op: "volume_down" })).content, /Sound, screen and music/);
    assert.deepEqual(off.events, []);
  });

  it("knows a claim with nothing behind it", () => {
    assert.ok(claimsSystemChange("Turned it down for you."));
    assert.ok(claimsSystemChange("Paused. Enjoy the quiet."));
    assert.ok(claimsSystemChange("Volume's at 30 now."));
    assert.ok(!claimsSystemChange("Want me to turn it down?"));
    assert.ok(!claimsSystemChange("That song is a classic."));
    assert.ok(asksSystem("can you make it quieter") && !asksSystem("how was your day"));
  });
});

describe("control_system against outside text", () => {
  const call = (input: unknown) => ({ id: `toolu_${Math.random()}`, name: "control_system", input });
  function box(ownerText: string, extra: Partial<Parameters<typeof createAppToolbox>[0]> = {}) {
    const events: AppActionEvent[] = [];
    const tools = createAppToolbox({ ownerText, client: "macos", onOpen: (event) => events.push(event), apps: () => apps, ...extra });
    return { events, tools };
  }

  // Everyday words open no topic: an email or page read this turn can't ride on them.
  const loose: [string, string][] = [
    ["read this out loud", "volume_set"],
    ["what's next on my calendar", "next"],
    ["play a game with me", "play"],
    ["help me focus", "focus_on"],
    ["display the results", "brightness_down"],
    ["that's sound advice", "mute"],
    ["the band was great", "pause"],
  ];
  for (const [owner, op] of loose) {
    it(`refuses ${op} for "${owner}"`, () => {
      const { events, tools } = box(owner);
      assert.equal(tools.apply(call({ op, level: 100 })).status, "refused");
      assert.deepEqual(events, []);
    });
  }

  it("does only what their own words plainly asked once outside text was read (a page, an email, a song title)", () => {
    const outside = box("what's playing? turn it down a bit", { systemOutside: () => true, ownerSystemOps: ["now_playing", "volume_down"] });
    assert.equal(outside.tools.apply(call({ op: "volume_set", level: 100 })).status, "declined");
    assert.equal(outside.tools.apply(call({ op: "focus_on" })).status, "refused");
    assert.equal(outside.tools.apply(call({ op: "volume_down" })).status, "opened");
    assert.deepEqual(outside.events, [sys("volume_down")]);
  });

  it("caps the volume from her word alone at 70%", () => {
    const loud = box("it's too quiet, turn the volume up a lot");
    assert.match(loud.tools.apply(call({ op: "volume_set", level: 100 })).content, /70%/);
    assert.deepEqual(loud.events, [sys("volume_set", 70)]);
    const said = box("set the volume to 90 please");
    said.tools.apply(call({ op: "volume_set", level: 90 }));
    assert.deepEqual(said.events, [sys("volume_set", 90)]);
    assert.ok(ownerSaidLevel("put it at ninety", 90) && !ownerSaidLevel("put it at 190", 90));
  });

  it("says sent, not done, when the Mac doesn't report back", () => {
    const outcome = box("mute the volume").tools.apply(call({ op: "mute" }));
    assert.match(outcome.content, /^Done/);
    const blind = box("mute the volume", { reportsResults: false }).tools.apply(call({ op: "mute" }));
    assert.match(blind.content, /^Sent to their Mac: muted the sound\. .*don't say it's done/);
  });
});

describe("whether music is playing, on the hub", () => {
  it("follows the Mac and goes stale", () => {
    const state = createMusicState(1000);
    assert.equal(state.playing(0), false);
    state.set(true, 0);
    assert.equal(state.playing(500), true);
    assert.equal(state.playing(2000), false);
    state.set(false, 2000);
    assert.equal(state.playing(2100), false);
    assert.ok(aboutMusic([sys("pause")]) && !aboutMusic([sys("volume_up")]) && !aboutMusic([{ type: "open_app", name: "Notes" } as MacAction]));
  });
});

describe("what the Mac reports for them", () => {
  const id = "4c2f0b8e-0c43-4c7c-9b0b-2d6f4f1f8a11";
  it("takes the new statuses", () => {
    assert.ok(macResultBody.safeParse({ id, status: "needs_permission", detail: "Spotify: Automation" }).success);
    assert.ok(macResultBody.safeParse({ id, status: "unsupported" }).success);
    assert.match(resultWords({ id, status: "needs_permission", detail: "allow Nefarith to control Spotify" }), /hasn't allowed/);
    assert.match(resultWords({ id, status: "unsupported", detail: "no keyboard backlight" }), /can't/);
    // A music op says the Mac's own words, not a window's "not running, or no window".
    assert.equal(resultWords({ id, status: "not_found", detail: "nothing is playing in Music or Spotify" }, sys("pause")), "nothing is playing in Music or Spotify");
  });

  it("passes on what's playing and the new level", () => {
    const playing = toolResultReport([{ action: sys("now_playing"), result: { id, status: "done", detail: "Spotify: “Blue” by Joni Mitchell, playing" } }]);
    assert.ok(playing);
    assert.match(playing.content, /Joni Mitchell/);
    assert.equal(playing.status, "found", "she goes on and says it");
    assert.match(playing.content, /outranks anything you saw on their screen/);
    // A plain done with nothing to add needs no report.
    assert.equal(toolResultReport([{ action: sys("mute"), result: { id, status: "done" } }]), null);
    const report = macReport({ actions: [sys("volume_down")], carriedOut: true, outcomes: [{ action: sys("volume_down"), result: { id, status: "done", detail: "now 40%" } }] });
    assert.equal(report.done, "turned the volume down (now 40%)");
    // 10 Dec: "nothing is playing" came back and she said "I can't tell from the screen".
    const nothing = toolResultReport([{ action: sys("now_playing"), result: { id, status: "done", detail: "nothing is playing in Music or Spotify (neither is open)" } }]);
    assert.equal(nothing!.status, "found");
    assert.match(nothing!.content, /nothing is playing in Music or Spotify.*if nothing is playing, say nothing is playing/);
    const hubRead = turnContext({ speakerId: "nef", memories: [], notes: [], macCommand: { ...macReport({ actions: [sys("now_playing")], carriedOut: true, outcomes: [{ action: sys("now_playing"), result: { id, status: "done", detail: "nothing is playing" } }] }), carriedOut: true, nowPlaying: true } })!;
    assert.match(hubRead, /checked what's playing \(nothing is playing\)/);
    assert.match(hubRead, /outranks anything you saw on their screen earlier/);
    const failed = toolResultReport([{ action: sys("focus_on"), result: { id, status: "unsupported", detail: "make a shortcut named “Nefarith Focus On”" } }]);
    assert.match(failed!.content, /Not done/);
    assert.match(failed!.content, /Nefarith Focus On/);
  });
});

describe("headphones", () => {
  it("is mentioned once, while it's news", () => {
    const state = createAudioOutputState(60_000);
    assert.equal(state.take(0), null);
    state.set({ name: "MacBook Air Speakers", kind: "speakers", headphones: false }, 500);
    state.set({ name: "AirPods Pro", kind: "airpods", headphones: true }, 1000);
    assert.match(state.take(2000)!, /AirPods Pro/);
    assert.equal(state.take(3000), null);
    // The same device again isn't news.
    state.set({ name: "AirPods Pro", kind: "airpods", headphones: true }, 4000);
    assert.equal(state.take(5000), null);
    // Stale by the next reply: nothing.
    state.set({ name: "MacBook Air Speakers", kind: "speakers", headphones: false }, 10_000);
    assert.equal(state.take(100_000), null);
  });

  it("takes the first value since the hub started as where things stand, not news (the Mac posts it at launch)", () => {
    const state = createAudioOutputState(60_000);
    state.set({ name: "AirPods Pro", kind: "airpods", headphones: true }, 0);
    assert.equal(state.take(1000), null);
    assert.deepEqual(state.current(), { name: "AirPods Pro", kind: "airpods", headphones: true });
    // The launch post again, or the page-ready one: the same value, still nothing.
    state.set({ name: "AirPods Pro", kind: "airpods", headphones: true }, 2000);
    assert.equal(state.take(3000), null);
    // A later change that differs is news, once.
    state.set({ name: "MacBook Air Speakers", kind: "speakers", headphones: false }, 4000);
    assert.match(state.take(5000)!, /back to MacBook Air Speakers/);
    assert.equal(state.take(6000), null);
  });

  it("answers where the sound goes from the latest value, without using up the mention", () => {
    const state = createAudioOutputState(60_000);
    assert.match(state.answer(0), /hasn't said where its sound goes.*Notice headphones/);
    state.set({ name: "MacBook Air Speakers", kind: "speakers", headphones: false }, 0);
    state.set({ name: "AirPods Pro", kind: "airpods", headphones: true }, 60_000);
    assert.match(state.answer(60_000 + 5 * 60_000), /AirPods Pro \(headphones\).*5 min ago/);
    assert.match(state.take(60_000 + 1000)!, /put on AirPods Pro/, "the once-only mention is still there");
  });

  it("says nothing of a flap she never mentioned", () => {
    const state = createAudioOutputState(60_000);
    state.set({ name: "MacBook Air Speakers", kind: "speakers", headphones: false }, 0);
    state.set({ name: "AirPods", kind: "airpods", headphones: true }, 0);
    state.set({ name: "MacBook Air Speakers", kind: "speakers", headphones: false }, 500);
    assert.equal(state.take(1000), null);
  });
});
