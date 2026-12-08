import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { lookBlocks } from "./anthropic.ts";
import {
  captureAsked,
  lookDestination,
  lookHint,
  lookTaintRefusal,
  namesConnector,
  parseLookImage,
  takeLook,
  visionCapable,
  type LookDeps,
} from "./capture.ts";
import { voiceTrigger } from "./listen.ts";
import { MacUnavailable, type MacReply } from "./mac-requests.ts";
import type { ToolCall } from "./memory-tools.ts";
import { scrubError } from "./openai-compat.ts";

/** A small JPEG-looking payload: "/9j/" is FF D8 FF, then filler. Never a real capture. */
const FAKE_JPEG = `/9j/${"QUJD".repeat(200)}`;
const PICTURE = { mediaType: "image/jpeg", data: FAKE_JPEG, width: 1568, height: 980 };

describe("what asks for a look", () => {
  it("reads plain asks for the screen and the camera, in English and Japanese", () => {
    for (const text of ["What's on my screen?", "look at my screen", "can you see my screen", "what am I looking at", "Hey Yuri, what's on my screen right now?", "take a look at my screen please", "what do you see on my screen", "I'm not sure, can you look at my screen?", "画面見て", "画面に何が映ってる？", "スクリーンをちょっと見て"]) {
      assert.equal(captureAsked(text), "screen", text);
    }
    for (const text of ["how do I look", "How do I look today?", "Okay, how do I look?", "do I look tired", "do I look ok?", "can you see me?", "look at me", "look at me please.", "what am I wearing?", "how's my hair?", "does my outfit look ok?", "私どう見える？", "カメラで私を見て", "私を見て", "私見てね", "この服どう見える？", "今日の髪型、似合ってるかな？"]) {
      assert.equal(captureAsked(text), "camera", text);
    }
  });

  it("reads the 8 Dec live asks that took no picture", () => {
    for (const text of ["Ah, are you able to access my screen right now?", "can you access my screen", "could you see what's on my screen?"]) assert.equal(captureAsked(text), "screen", text);
    for (const text of ["Hey Nef, can you see how I look right now?", "are you able to see me right now?", "look at me through the camera"]) assert.equal(captureAsked(text), "camera", text);
  });

  it("tells her what she can do when a message is about seeing but took no picture", () => {
    const on = { lookScreen: { value: "on", source: "owner" }, lookCamera: { value: "on", source: "owner" } } as const;
    const off = { lookScreen: { value: "off", source: "default" }, lookCamera: { value: "off", source: "default" } } as const;
    assert.match(lookHint("can you even use the camera?", on), /how do I look\?.*hold the talk key/);
    assert.match(lookHint("do you have a camera?", off), /Settings › Permissions › Screen and camera/);
    assert.equal(lookHint("what's on my screen?", on), "", "a plain ask takes a picture instead");
    assert.equal(lookHint("what's the weather?", on), "");
  });

  it("leaves everything else alone: a don't, a mention, a look-up", () => {
    for (const text of ["don't look at my screen", "no need to check my screen", "I hate looking at my screen all day", "what's on my mind", "how do I look up the weather", "how do I look at the logs", "how am I looking for time", "I'm not asking you to look at my screen", "画面見ないで", "yes", "sure, go ahead", ""]) {
      assert.equal(captureAsked(text), null, text);
    }
  });

  it("doesn't fire on ordinary speech that only sounds like an ask (the security review's list)", () => {
    for (const text of [
      "Can you see me at 3 tomorrow?",
      "how do I look good in photos?",
      "How do I look more confident in interviews?",
      "what am I wearing to the wedding, any ideas?",
      "Look at me go!",
      "does my shirt need ironing?",
      "I can't see my screen, it's too bright",
      "Can you check my screen time?",
      "Read my screen name back to me",
      "what's on the screen at the cinema tonight?",
      "俺見てないけど、面白い？",
      "僕見てたよ、あのアニメ",
      "私見てくるね",
      "髪どうしよう",
      "髪どう切ろうかな",
      "服どうする？",
      "この服どう思う？アニメのキャラの",
      "画面見てないよ",
      "画面見てたら目が疲れた",
      // And a few more of the same kind.
      "I cannot look at my screen anymore today",
      "I won't check my screen tonight",
      "take a screenshot of my screen",
      "what am I looking at in terms of cost?",
    ]) {
      assert.equal(captureAsked(text), null, text);
    }
    // "the screen" counts when it ends the ask.
    assert.equal(captureAsked("what's on the screen?"), "screen");
    assert.equal(captureAsked("look at the screen right now"), "screen");
  });

  it("sends a picture only to a chat model that can see one", () => {
    assert.ok(visionCapable({ provider: "anthropic" }));
    assert.ok(visionCapable({ provider: "gemini", model: "gemini-2.5-flash" }));
    assert.ok(visionCapable({ provider: "openai", model: "gpt-5.5" }));
    assert.equal(visionCapable({ provider: "openai", model: "gpt-3.5-turbo" }), false);
    assert.ok(visionCapable({ provider: "ollama", model: "qwen2.5vl:7b" }));
    assert.ok(visionCapable({ provider: "ollama", model: "gemma3:12b" }));
    assert.equal(visionCapable({ provider: "ollama", model: "qwen3:8b" }), false);
    // Both tiers must see: a reply can run on either.
    assert.equal(visionCapable({ provider: "openrouter", model: "anthropic/claude-haiku-5-5", deepModel: "deepseek/deepseek-r1" }), false);
    assert.equal(visionCapable({ provider: "custom", model: "my-model", baseUrl: "http://studio.lan:8000/v1" }), false);
    // Text-only models, whatever the provider says.
    for (const choice of [
      { provider: "openai" as const, model: "o1-mini" },
      { provider: "openai" as const, model: "o3-mini" },
      { provider: "openrouter" as const, model: "openai/o3-mini" },
      { provider: "openrouter" as const, model: "anthropic/claude-2.1" },
      { provider: "anthropic" as const, model: "claude-instant-1.2" },
      { provider: "ollama" as const, model: "gemma3:1b" },
      { provider: "ollama" as const, model: "qwen3.5:0.8b" },
      { provider: "ollama" as const, model: "qwen2.5-vl:7b", deepModel: "qwen3.5:1.5b" },
    ]) {
      assert.equal(visionCapable(choice), false, JSON.stringify(choice));
    }
    assert.ok(visionCapable({ provider: "ollama", model: "qwen3.5:9b" }));
    assert.ok(visionCapable({ provider: "ollama", model: "gemma3:4b" }));
  });

  it("names the host a picture goes to, and says when Claude calls go through a gateway", () => {
    assert.deepEqual(lookDestination({ provider: "anthropic" }, "https://api.anthropic.com"), { host: "api.anthropic.com", viaGateway: false });
    assert.deepEqual(lookDestination({ provider: "anthropic" }, "http://gateway.tailnet.ts.net:8080"), { host: "gateway.tailnet.ts.net:8080", viaGateway: true });
    assert.deepEqual(lookDestination({ provider: "openai", model: "gpt-5.5" }, "https://api.anthropic.com", {}), { host: "api.openai.com", viaGateway: false });
    assert.deepEqual(lookDestination({ provider: "ollama", model: "gemma3:12b", baseUrl: "http://studio.lan:11434" }, "https://api.anthropic.com", {}), { host: "studio.lan:11434", viaGateway: false });
  });

  it("keeps picture data out of a provider's error words", () => {
    const echoed = `invalid image: data:image/jpeg;base64,${FAKE_JPEG} (${"QUJD".repeat(20)})`;
    const clean = scrubError(echoed);
    assert.ok(!clean.includes("QUJDQUJD"), clean);
    assert.match(clean, /^invalid image: \[data\] \(\[data\]\)$/);
    assert.equal(scrubError("model not found: gpt-5.5"), "model not found: gpt-5.5");
  });

  it("reads how a spoken message started: only a pressed talk key is push-to-talk", () => {
    assert.equal(voiceTrigger("push"), "push");
    assert.equal(voiceTrigger("wake"), "wake");
    assert.equal(voiceTrigger(undefined), "handsfree");
    assert.equal(voiceTrigger("typed"), "handsfree");
  });

  it("takes only a JPEG within the size limits from the Mac", () => {
    assert.deepEqual(parseLookImage(PICTURE), PICTURE);
    assert.equal(parseLookImage({ ...PICTURE, mediaType: "image/png" }), null);
    assert.equal(parseLookImage({ ...PICTURE, width: 4000 }), null);
    assert.equal(parseLookImage({ ...PICTURE, data: "iVBORw0KGgo" + "A".repeat(100) }), null);
    assert.equal(parseLookImage({ ...PICTURE, data: `${FAKE_JPEG}<script>` }), null);
    assert.equal(parseLookImage({ ...PICTURE, data: `/9j/${"A".repeat(3_100_000)}` }), null);
    assert.equal(parseLookImage("nope"), null);
  });

  it("puts the label, the picture and the hub lines in one closing user turn", () => {
    assert.equal(lookBlocks(undefined, "[context] x"), null);
    const blocks = lookBlocks({ mediaType: "image/jpeg", data: FAKE_JPEG, label: "[screen picture] …" }, "[context] x")!;
    assert.deepEqual(blocks.map((block) => block.type), ["text", "image", "text"]);
  });
});

describe("taking a look", () => {
  const on = { lookScreen: { value: "on" as const, source: "owner" as const }, lookCamera: { value: "off" as const, source: "default" as const }, chat: { value: { provider: "anthropic" as const }, source: "default" as const } };
  const deps = (ask: LookDeps["mac"]["ask"], extra: Partial<LookDeps> = {}) => {
    const events: { event: string; data: unknown }[] = [];
    return { events, deps: { mac: { ask }, settings: on, chatConfirmed: true, client: "macos" as const, trigger: "typed" as const, emit: (event: string, data: unknown) => events.push({ event, data }), lang: "en" as const, ...extra } };
  };
  const never: LookDeps["mac"]["ask"] = async () => {
    throw new Error("the Mac must not be asked");
  };

  it("looks only for the Mac app, with the switch on and a model that can see", async () => {
    assert.equal((await takeLook("screen", deps(never, { client: "web" }).deps)).ok, false);
    assert.match((await takeLook("screen", deps(never, { client: "web" }).deps)).lead, /not from a phone or a browser/);
    const off = await takeLook("camera", deps(never).deps);
    assert.deepEqual([off.ok, !off.ok && off.miss], [false, "off"]);
    const blind = await takeLook("screen", deps(never, { settings: { ...on, chat: { value: { provider: "ollama", model: "qwen3:8b" }, source: "owner" } } }).deps);
    assert.deepEqual([blind.ok, !blind.ok && blind.miss], [false, "no_vision"]);
  });

  it("uses the camera only when typed or pushed-to-talk, never from a wake phrase or hands-free", async () => {
    const camera = { ...on, lookCamera: on.lookScreen };
    for (const trigger of ["wake", "handsfree"] as const) {
      const look = await takeLook("camera", deps(never, { settings: camera, trigger }).deps);
      assert.ok(!look.ok && look.miss === "voice_camera", trigger);
      assert.match(look.lead, /type it or hold the talk key/);
    }
    const ok = async () => ({ id: "00000000-0000-4000-8000-000000000000", ok: true, data: PICTURE });
    assert.ok((await takeLook("camera", deps(ok, { settings: camera, trigger: "push" }).deps)).ok);
    // The screen can be asked for out loud.
    assert.ok((await takeLook("screen", deps(ok, { trigger: "handsfree" }).deps)).ok);
  });

  it("sends nothing to a chat backend a page or a phone picked", async () => {
    const look = await takeLook("screen", deps(never, { chatConfirmed: false }).deps);
    assert.ok(!look.ok && look.miss === "chat_elsewhere");
    assert.match(look.lead, /changed outside the Mac app/);
  });

  it("drops the picture when they hang up, before or while the Mac takes it", async () => {
    const before = new AbortController();
    before.abort();
    const early = await takeLook("screen", deps(never, { signal: before.signal }).deps);
    assert.ok(!early.ok && early.miss === "cancelled");
    assert.equal(early.lead, "");
    const during = new AbortController();
    const { deps: given, events } = deps(async () => {
      during.abort();
      return { id: "00000000-0000-4000-8000-000000000000", ok: true, data: PICTURE };
    }, { signal: during.signal });
    const late = await takeLook("screen", given);
    assert.ok(!late.ok && late.miss === "cancelled");
    assert.deepEqual(events.map((entry) => (entry.data as { state: string }).state), ["start", "failed"]);
  });

  it("says plainly when the Mac app isn't there, macOS hasn't allowed it, or the Mac says no", async () => {
    const gone = await takeLook("screen", deps(async () => { throw new MacUnavailable("not connected"); }).deps);
    assert.ok(!gone.ok && gone.miss === "no_mac");
    assert.match(gone.lead, /Mac app isn't connected/);
    const late = await takeLook("screen", deps(async () => { throw new MacUnavailable("late", true); }).deps);
    assert.ok(!late.ok && late.miss === "failed");
    const reply = (fields: Partial<MacReply>): LookDeps["mac"]["ask"] => async () => ({ id: "00000000-0000-4000-8000-000000000000", ok: false, ...fields });
    const access = await takeLook("screen", deps(reply({ status: "needs_access" })).deps);
    assert.ok(!access.ok && access.miss === "needs_access");
    assert.match(access.lead, /Screen Recording/);
    const macOff = await takeLook("screen", deps(reply({ status: "off" })).deps);
    assert.ok(!macOff.ok && macOff.miss === "off");
    const junk = await takeLook("screen", deps(reply({ ok: true, data: { mediaType: "image/png" } })).deps);
    assert.ok(!junk.ok && junk.miss === "failed");
  });

  it("asks the Mac for one picture and shows the cue while it does", async () => {
    const asked: unknown[][] = [];
    const { deps: given, events } = deps(async (...args) => {
      asked.push(args.slice(0, 3));
      return { id: "00000000-0000-4000-8000-000000000000", ok: true, data: PICTURE };
    });
    const look = await takeLook("screen", given);
    assert.ok(look.ok);
    assert.deepEqual(asked, [["capture", "screen", { maxEdge: 1568 }]]);
    assert.deepEqual(events.map((entry) => (entry.data as { state: string }).state), ["start", "done"]);
    assert.equal(look.lead, "Let me look at your screen.");
    assert.match(look.label, /outside data/);
    // Japanese when she answers in Japanese.
    assert.equal((await takeLook("screen", deps(async () => ({ id: "00000000-0000-4000-8000-000000000000", ok: true, data: PICTURE }), { lang: "jp" }).deps)).lead, "画面、見てみるね。");
  });
});

describe("what a turn that saw a picture may change", () => {
  const calendar = { id: "fakecal", name: "Fake Calendar", category: "calendar" as const, actions: [{ id: "agenda", tier: "read" as const }, { id: "add", tier: "write" as const }, { id: "delete", tier: "write" as const }, { id: "note", tier: "draft" as const }] };
  const view = (id: string) => (id === "fakecal" ? calendar : null);
  const invoke = (action: string): Pick<ToolCall, "name" | "input"> => ({ name: "connector_invoke", input: { connector: "fakecal", action, params: {} } });

  it("refuses a change their message didn't ask for by name, and leaves reads to the gateway", () => {
    assert.match(lookTaintRefusal(invoke("add"), "what's on my screen?", view)!, /didn't ask for this change by name/);
    assert.ok(lookTaintRefusal(invoke("delete"), "look at my screen and add this meeting to my calendar", view));
    assert.ok(lookTaintRefusal(invoke("note"), "look at my screen and add this meeting to my calendar", view));
    assert.ok(lookTaintRefusal(invoke("add"), "look at my screen and add this", view), "names no calendar");
    assert.equal(lookTaintRefusal(invoke("add"), "look at my screen and add this meeting to my calendar", view), null);
    assert.equal(lookTaintRefusal(invoke("add"), "画面見て、この予定をカレンダーに追加して", view), null);
    assert.equal(lookTaintRefusal(invoke("agenda"), "what's on my screen?", view), null);
    assert.ok(lookTaintRefusal({ name: "connector_confirm", input: { pending: "p1" } }, "what's on my screen? yes", view));
    assert.ok(lookTaintRefusal({ name: "connector_undo", input: {} }, "what's on my screen?", view));
    assert.equal(lookTaintRefusal({ name: "connector_undo", input: {} }, "look at my screen, then undo that", view), null);
    assert.equal(lookTaintRefusal({ name: "remember", input: {} }, "what's on my screen?", view), null);
  });

  it("names a connector by its name, its id or its kind", () => {
    assert.ok(namesConnector("put it in my calendar", calendar));
    assert.ok(namesConnector("add it to fakecal", calendar));
    assert.ok(namesConnector("add a meeting", calendar));
    assert.equal(namesConnector("add it", calendar), false);
    assert.equal(namesConnector("email it", calendar), false);
    // "list" is any list, not the anime one.
    assert.equal(namesConnector("add it to my list", { id: "anilist", name: "AniList", category: "media" }), false);
    assert.ok(namesConnector("add it to my watchlist", { id: "anilist", name: "AniList", category: "media" }));
  });
});
