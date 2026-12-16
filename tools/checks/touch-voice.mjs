#!/usr/bin/env node
// Does every touch line play? Fires touches at the real running hub and counts, from the hub's own
// record of each line's fate (GET /api/stage/touch-results), how many played.
//
//   node tools/checks/touch-voice.mjs web [--count 30] [--rapid 15] [--base http://127.0.0.1:8787] [--scenes ...]
//     The Mac main window's page (App.tsx, opened with ?touchtest) in headless Chrome. Her voice path is
//     instrumented: a line counts as played only when the hub was told "played" and a sound really started.
//
//   node tools/checks/touch-voice.mjs ios [--count 30] [--rapid 15] [--udid <simulator>] [--thread <chat id>] [--base <hub>] [--scenes ...]
//     The iPhone app in the simulator (built and installed already: apps/ios, `bun run nitro-ui ios`), launched
//     with -NefDevHub and -NefTouchTest, which touches her through the stage page's own touch path.
//     The simulator is shut down afterwards. -NefDevHub signs in as this machine (loopback, no launch secret), so
//     unless --base names a hub, the check starts a throwaway hub of its own on :8797 with an empty data folder
//     and no NEF_LOCAL_TOKEN, beside the running voice server; the owner's hub and chats are never touched.
//
// Scenes (--scenes, comma-separated; all of them by default):
//   idle                nothing else going on: real presses on each part of her (web), across the cast. Every line plays.
//   conversation        the same while conversation mode listens to a silent mic. Every line plays; the mic listens again.
//   rapid               --rapid touches 400 ms apart, so each lands while a line is coming or playing: the queue.
//                       Each plays, or gives way to a newer touch ("a newer touch came"); nothing else.
//   rapid-conversation  the same while conversation mode listens.
//   talking             conversation mode, and the owner starts talking as the touch lands (web: 100 ms and
//                       250 ms before it, and mid-sentence; ios: a test recording that talks). Each is skipped,
//                       "you were talking", and nothing she hears is cut. Conversation is stopped before
//                       the talking ends, so nothing is sent.
//   reminder            (ios) a reminder goes off while the first touch's clip is coming: that one gives way
//                       ("she's saying a reminder"), and every touch after it plays.
//
// Prints one line per touch and a summary per scene; exits 1 if any touch ended any other way.
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const mode = args[0];
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
let base = opt("base", "http://127.0.0.1:8787");
const repo = fileURLToPath(new URL("../..", import.meta.url));
/** A launch secret the Mac app passed (env), else the 0600 copy its hub or voice server keeps in data/. */
const secret = (env, file) => {
  if (process.env[env]?.trim()) return process.env[env].trim();
  try {
    return readFileSync(join(repo, "data", file), "utf8").trim() || null;
  } catch {
    return null;
  }
};
/** This machine only: the launch secret is never sent to a --base somewhere else. */
const loopback = (url) => {
  try {
    return ["127.0.0.1", "localhost", "[::1]"].includes(new URL(url).hostname);
  } catch {
    return false;
  }
};
// A hub the Mac app started wants its launch secret (apps/hub/devices.ts).
const localToken = loopback(base) ? secret("NEF_LOCAL_TOKEN", "local-token") : null;
let hubHeaders = localToken ? { "x-nef-local-token": localToken } : {};
const count = Number(opt("count", "30"));
const rapidCount = Number(opt("rapid", "15"));
const allScenes = mode === "ios" ? "idle,conversation,rapid,rapid-conversation,talking,reminder" : "idle,conversation,rapid,rapid-conversation,talking";
const scenes = opt("scenes", allScenes).split(",");
const normalScenes = scenes.filter((s) => s === "idle" || s === "conversation");
const perScene = Math.ceil(count / Math.max(1, normalScenes.length));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** Set when the hub was out of reach (the app was reopened): results kept before it are gone, so that batch is done again. */
let restarted = false;

async function results(since) {
  // The hub may be restarting (the app was reopened): wait for it rather than give up.
  for (let i = 0; ; i++) {
    if (i > 0) restarted = true;
    try {
      const res = await fetch(`${base}/api/stage/touch-results?since=${since}`, { headers: hubHeaders });
      if (res.status === 404) throw new Error("touch-results: 404 (is the hub new enough?)");
      if (res.ok) return await res.json();
    } catch (error) {
      if (String(error).includes("404") || i > 150) throw error;
    }
    await wait(2000);
  }
}

/** A 16-bit mono WAV: `quiet` seconds of silence, then `tone` seconds of a steady voice-loud hum. */
function wav(quiet, tone = 0, rate = 16000) {
  const n = (quiet + tone) * rate;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + n * 2, 4);
  buf.write("WAVEfmt ", 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(n * 2, 40);
  for (let i = quiet * rate; i < n; i++) buf.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 220 * i) / rate) * 0.3 * 32767), 44 + i * 2);
  const file = join(mkdtempSync(join(tmpdir(), "touch-check-")), tone ? "talking.wav" : "silence.wav");
  writeFileSync(file, buf);
  return file;
}

/**
 * What each touch's ending means in its scene: "played", "superseded" (a newer touch took its place in
 * the queue), "expected" (a skip the scene is there to cause), or "lost" (anything else: a bug).
 */
function verdict(scene, outcome, reason = "") {
  if (scene === "talking") return outcome === "skipped" && /you were talking/.test(reason) ? "expected" : "lost";
  if (outcome === "played") return "played";
  if (scene.startsWith("rapid") && outcome === "skipped" && /a newer touch came/.test(reason)) return "superseded";
  if (scene === "reminder" && outcome === "skipped" && /reminder/.test(reason)) return "expected";
  return "lost";
}

function line(row) {
  const what = row.asked ? (row.verdict === "lost" ? `NOT OK: ${row.why}` : `${row.verdict}${row.verdict === "played" ? "" : ` (${row.why})`}`) : "no line asked (her face only)";
  console.log(`${row.scene.padEnd(19)} ${String(row.agent ?? "?").padEnd(9)} ${String(row.kind ?? "?").padEnd(6)}${row.mic ? ` mic ${String(row.mic).padEnd(9)}` : ""} ${what}`);
}

function summary(label, rows) {
  console.log(`\n${label}`);
  let ok = true;
  for (const scene of scenes) {
    const asked = rows.filter((r) => r.scene === scene && r.asked);
    const n = (v) => asked.filter((r) => r.verdict === v).length;
    const lost = asked.filter((r) => r.verdict === "lost");
    const parts = [`${n("played")}/${asked.length} played`];
    if (n("superseded")) parts.push(`${n("superseded")} gave way to a newer touch`);
    if (n("expected")) parts.push(`${n("expected")} skipped as the scene intends`);
    parts.push(`${lost.length} lost`);
    console.log(`  ${scene.padEnd(19)} ${parts.join(", ")}`);
    const reasons = new Map();
    for (const r of lost) reasons.set(r.why, (reasons.get(r.why) ?? 0) + 1);
    for (const [why, k] of reasons) console.log(`    lost ×${k}: ${why}`);
    if (scene === "reminder" && !n("expected")) console.log("    the reminder never went off during a touch");
    if (lost.length || !asked.length || (scene === "reminder" && !n("expected")) || (scene.startsWith("rapid") && !n("superseded") && n("played") < asked.length)) ok = false;
  }
  return ok;
}

// ---------------- web: the Mac main window's page in headless Chrome ----------------

async function chrome(port) {
  const proc = spawn(
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    [
      "--headless=new",
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${mkdtempSync(join(tmpdir(), "touch-cdp-"))}`,
      "--no-first-run",
      "--hide-scrollbars",
      "--mute-audio",
      "--enable-unsafe-swiftshader",
      // Like the app's web view, which lets sound start without a tap.
      "--autoplay-policy=no-user-gesture-required",
      // The mic is allowed without asking (the page's mic is the check's own, below).
      "--use-fake-ui-for-media-stream",
      "--use-fake-device-for-media-stream",
      "about:blank",
    ],
    { stdio: "ignore" },
  );
  process.on("exit", () => {
    try {
      proc.kill();
    } catch {}
  });
  let target;
  for (let i = 0; i < 80 && !target; i++) {
    await wait(200);
    try {
      target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === "page");
    } catch {}
  }
  if (!target) throw new Error("Chrome didn't start");
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener("open", r));
  let id = 0;
  const pending = new Map();
  const logs = [];
  ws.addEventListener("message", (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) {
      pending.get(m.id)(m);
      pending.delete(m.id);
    } else if (m.method === "Runtime.exceptionThrown") logs.push("EXC " + (m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text));
  });
  const send = (method, params = {}) =>
    new Promise((r) => {
      pending.set(++id, r);
      ws.send(JSON.stringify({ id, method, params }));
    });
  const evalJs = async (expression) => {
    const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 300));
    return r.result?.result?.value;
  };
  await send("Runtime.enable");
  await send("Page.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: 1100, height: 900, deviceScaleFactor: 1, mobile: false });
  const mouse = (type, x, y, buttons = 0) =>
    send("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" && !buttons ? "none" : "left", buttons, clickCount: type === "mouseMoved" ? 0 : 1 });
  return { send, evalJs, mouse, logs, close: () => (ws.close(), proc.kill()) };
}

/**
 * Counts every sound the page starts (Web Audio sources and media elements), and every line it asks for.
 * The page's mic is a hum the check turns on and off (`__micTalk(true)`: the owner starts talking), silent otherwise.
 */
const INSTRUMENT = `(() => {
  const w = window;
  w.__touchCheck = { sounds: [], asks: [] };
  const start = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function (...a) {
    if (!this.__micHum) w.__touchCheck.sounds.push({ at: performance.now(), seconds: this.buffer ? this.buffer.duration : 0, state: this.context.state });
    return start.apply(this, a);
  };
  const play = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function (...a) {
    const p = play.apply(this, a);
    const at = performance.now();
    Promise.resolve(p).then(() => w.__touchCheck.sounds.push({ at, seconds: this.duration || 1, state: "media" }), () => undefined);
    return p;
  };
  const f = w.fetch;
  w.fetch = function (input, init) {
    const url = typeof input === "string" ? input : input.url;
    if (url.includes("/api/stage/touch/")) w.__touchCheck.asks.push({ at: performance.now(), url });
    return f.call(this, input, init);
  };
  let hum = null;
  const micHum = () => {
    if (hum) return hum;
    const ctx = new AudioContext();
    const osc = ctx.createOscillator();
    osc.frequency.value = 220;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    const out = ctx.createMediaStreamDestination();
    osc.connect(gain).connect(out);
    osc.start();
    hum = { ctx, gain, out };
    return hum;
  };
  w.__micTalk = (on) => {
    const h = micHum();
    void h.ctx.resume();
    h.gain.gain.setValueAtTime(on ? 0.3 : 0, h.ctx.currentTime);
    return true;
  };
  navigator.mediaDevices.getUserMedia = async () => {
    const h = micHum();
    await h.ctx.resume().catch(() => undefined);
    return new MediaStream(h.out.stream.getAudioTracks().map((t) => t.clone()));
  };
})();`;

async function web() {
  const b = await chrome(9363);
  const rows = [];
  try {
    await b.send("Page.addScriptToEvaluateOnNewDocument", { source: INSTRUMENT });
    // The page carries the secret as the Mac app's stage does: an HttpOnly cookie.
    if (localToken) await b.send("Network.setCookie", { name: "nef_local", value: localToken, url: base, httpOnly: true, sameSite: "Strict" });
    await b.send("Page.navigate", { url: `${base}/?moods&touchtest` });
    let ready = false;
    for (let i = 0; i < 120 && !ready; i++) {
      await wait(500);
      ready = await b.evalJs(`!!window.__moodStage?.zones && document.querySelector('.stage-model')?.dataset.status === 'ready' && !!window.nefTouchTest`).catch(() => false);
    }
    if (!ready) throw new Error("Her model didn't load on the page (or it has no touch test hook: is it a build from before ?touchtest?)");
    // The mood audition panel (?moods, for the zones) sits over the stage: out of the way.
    await b.evalJs(`(() => { const s = document.createElement('style'); s.textContent='[aria-label^="Mood audition"]{display:none!important}'; document.head.appendChild(s); return true; })()`);
    for (const scene of scenes) {
      if (scene === "idle" || scene === "conversation") await webPresses(b, scene, rows);
      else if (scene === "rapid" || scene === "rapid-conversation") await webRapid(b, scene, rows);
      else if (scene === "talking") await webTalking(b, rows);
      else console.log(`${scene}: not a web scene`);
    }
    await summon(b, "nef");
    if (b.logs.length) console.log("page errors:", b.logs.slice(0, 5).join("\n"));
    return summary("web (Mac main window page)", rows);
  } finally {
    b.close();
  }
}

const cast = ["nef", "amethyst", "sonora", "yuri", "capella"];

async function summon(b, agent) {
  await b.evalJs(`window.dispatchEvent(new CustomEvent("nefarith:native", { detail: { type: "summon", agent: ${JSON.stringify(agent)} } })); true`);
  await wait(1500);
  for (let i = 0; i < 60; i++) {
    if (await b.evalJs(`document.querySelector('.stage-model')?.dataset.status === 'ready' && !!window.__moodStage?.zones`).catch(() => false)) break;
    await wait(500);
  }
  await wait(2500);
}

/** Real presses on her, one at a time, across the cast. */
async function webPresses(b, scene, rows) {
  // Per companion: one of each kind, then the second level of the taps (a touch lands within ten seconds of the last).
  const plan = ["face", "arm", "chest", "belly", "drag", "pat", "face", "chest"];
  let asked = 0;
  let attempts = 0;
  let agentIndex = 0;
  let step = 0;
  let agent = "nef";
  while (asked < perScene && attempts < perScene * 3) {
    if (step % plan.length === 0) {
      agent = cast[agentIndex++ % cast.length];
      await summon(b, agent);
    }
    if (scene === "conversation") await conversationOn(b);
    const kind = plan[step++ % plan.length];
    attempts += 1;
    restarted = false;
    const row = { scene, agent, ...(await touchOnce(b, kind, scene)) };
    if (restarted) {
      console.log(`${scene.padEnd(19)} ${agent.padEnd(9)} ${kind.padEnd(6)} (the hub restarted meanwhile: not counted)`);
      attempts -= 1;
      continue;
    }
    rows.push(row);
    if (row.asked) asked += 1;
    line(row);
    await wait(3000);
  }
  if (scene === "conversation") await conversationOff(b);
}

/** Touches 400 ms apart through the page's own touch path: each lands while the last line is coming or playing. */
async function webRapid(b, scene, rows) {
  for (let tries = 0; tries < 3; tries++) {
    const agent = cast[tries % cast.length];
    await summon(b, agent);
    if (scene === "rapid-conversation") await conversationOn(b);
    const mark = await b.evalJs(`window.__touchCheck.sounds.length`);
    const since = Date.now();
    restarted = false;
    await b.evalJs(`window.nefTouchTest(${rapidCount}, 400).then(() => true)`);
    let got = { results: [] };
    for (let i = 0; i < 120; i++) {
      got = await results(since);
      if (got.results.filter((r) => r.from === "mac").length >= rapidCount) break;
      await wait(500);
    }
    if (restarted) {
      console.log(`${scene.padEnd(19)} (the hub restarted meanwhile: again)`);
      continue;
    }
    const mine = got.results.filter((r) => r.from === "mac").slice(0, rapidCount);
    // Every line reported played must have made a sound.
    const sounds = (await b.evalJs(`window.__touchCheck.sounds.slice(${mark}).filter((s) => s.seconds >= 0.3).length`)) ?? 0;
    let silent = Math.max(0, mine.filter((r) => r.outcome === "played").length - sounds);
    for (const r of mine) {
      const row = { scene, agent, kind: r.clip?.split(".")[1] ?? "-", asked: true, why: `${r.outcome}${r.reason ? `: ${r.reason}` : ""}`, verdict: verdict(scene, r.outcome, r.reason) };
      if (row.verdict === "played" && silent > 0) {
        silent -= 1;
        row.verdict = "lost";
        row.why = "reported played but no sound started";
      }
      rows.push(row);
      line(row);
    }
    for (let i = mine.length; i < rapidCount; i++) {
      const row = { scene, agent, asked: true, why: "nothing reported", verdict: "lost" };
      rows.push(row);
      line(row);
    }
    if (scene === "rapid-conversation") {
      const mic = await micState(b);
      console.log(`${scene.padEnd(19)} after the last line: mic ${mic?.on ? `on, ${mic.phase}` : "off"}`);
      await conversationOff(b);
    }
    return;
  }
}

/** Conversation mode listens; the owner starts talking as a touch lands (100 ms or 250 ms before it), or mid-sentence. */
async function webTalking(b, rows) {
  await summon(b, "nef");
  const offsets = [100, 250, 1500, 100];
  for (const offset of offsets) {
    await b.evalJs(`window.__micTalk(false)`);
    await conversationOn(b);
    // Long enough to have heard the quiet room.
    await wait(1200);
    const mic = (await micState(b))?.phase ?? "?";
    const since = Date.now();
    restarted = false;
    await b.evalJs(`(async () => { window.__micTalk(true); ${offset ? `await new Promise((r) => setTimeout(r, ${offset}));` : ""} void window.nefTouchTest(1, 0); return true; })()`);
    let result = null;
    for (let i = 0; i < 40 && !result; i++) {
      await wait(250);
      result = (await results(since)).results.find((r) => r.from === "mac") ?? null;
    }
    // Still talking: was the owner still being heard? Then stop, before the talking ends, so nothing is sent.
    const after = await micState(b);
    await b.evalJs(`window.dispatchEvent(new CustomEvent("nefarith:native", { detail: { type: "stop" } })); true`);
    await wait(300);
    await b.evalJs(`window.__micTalk(false)`);
    if (restarted) continue;
    const row = { scene: "talking", agent: "nef", kind: `+${offset}ms`, mic, asked: true };
    if (!result) Object.assign(row, { why: "nothing reported", verdict: "lost" });
    else Object.assign(row, { why: `${result.outcome}${result.reason ? `: ${result.reason}` : ""}`, verdict: verdict("talking", result.outcome, result.reason) });
    if (row.verdict === "expected" && !(after?.on && after.phase === "listening")) Object.assign(row, { verdict: "lost", why: `${row.why}, but the mic stopped hearing them (${after?.phase ?? "off"})` });
    rows.push(row);
    line(row);
    await wait(1500);
  }
}

async function micState(b) {
  return b.evalJs(`(() => { const m = document.querySelector('button.mic'); return m ? { phase: m.dataset.phase, on: m.getAttribute('aria-pressed') === 'true' } : null; })()`);
}

async function conversationOn(b) {
  for (let i = 0; i < 3; i++) {
    const mic = await micState(b);
    if (mic?.on && mic.phase === "listening") return;
    if (!mic?.on) await b.evalJs(`window.dispatchEvent(new CustomEvent("nefarith:native", { detail: { type: "talk" } })); true`);
    for (let j = 0; j < 20; j++) {
      await wait(250);
      const now = await micState(b);
      if (now?.on && now.phase === "listening") return;
    }
  }
}

async function conversationOff(b) {
  const mic = await micState(b);
  if (mic?.on) await b.evalJs(`window.dispatchEvent(new CustomEvent("nefarith:native", { detail: { type: "stop" } })); true`);
}

/** One touch: a real press on her, then wait for what the page told the hub about it. */
async function touchOnce(b, kind, scene) {
  const z = await b.evalJs(`JSON.parse(JSON.stringify(window.__moodStage?.zones ?? null))`);
  if (!z) return { kind, asked: false };
  const mark = await b.evalJs(`({ t: performance.now(), sounds: window.__touchCheck.sounds.length, asks: window.__touchCheck.asks.length })`);
  // What the mic was doing as she was touched: the conversation scene's touches land while it listens.
  const mic = (await micState(b))?.phase ?? "?";
  const since = Date.now();
  const mid = (box) => ({ x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 });
  const tap = async ({ x, y }) => {
    await b.mouse("mouseMoved", x, y);
    await wait(60);
    await b.mouse("mousePressed", x, y, 1);
    await wait(90);
    await b.mouse("mouseReleased", x, y);
  };
  if (kind === "face") await tap(mid(z.face));
  else if (kind === "chest") await tap(mid(z.chest));
  // High on her stomach: the box runs off the bottom of the window.
  else if (kind === "belly") await tap({ x: (z.belly.left + z.belly.right) / 2, y: z.belly.top + (z.belly.bottom - z.belly.top) * 0.15 });
  // Her arm: just beside her body, at chest height (further out misses the slimmer models).
  else if (kind === "arm") await tap({ x: z.arm.left + (z.chest.left - z.arm.left) * 0.95, y: (z.chest.top + z.chest.bottom) / 2 });
  // A tap on her head is a short pat: low on the head box, on her hair (its middle is above some of them).
  else if (kind === "pat") await tap({ x: (z.head.left + z.head.right) / 2, y: z.head.top + (z.head.bottom - z.head.top) * 0.8 });
  else if (kind === "drag") {
    const { x, y } = mid(z.chest);
    await b.mouse("mouseMoved", x, y);
    await b.mouse("mousePressed", x, y, 1);
    for (let i = 1; i <= 15; i++) {
      await b.mouse("mouseMoved", x + i * 4, y - i * 2, 1);
      await wait(20);
    }
    await wait(400);
    await b.mouse("mouseReleased", x + 60, y - 30);
  }
  // Wait for the page's report (it comes when her line has finished, or at once if it was skipped).
  let result = null;
  for (let i = 0; i < 140 && !result; i++) {
    await wait(250);
    const got = await results(since);
    result = got.results.find((r) => r.from === "mac") ?? null;
    if (!result && i === 12) {
      const asks = await b.evalJs(`window.__touchCheck.asks.length`);
      if (asks === mark.asks) return { kind, mic, asked: false };
    }
  }
  const sounds = await b.evalJs(`window.__touchCheck.sounds.slice(${mark.sounds}).filter((s) => s.seconds >= 0.3)`);
  if (!result) return { kind, mic, asked: true, verdict: "lost", why: "nothing reported" };
  const heard = sounds.some((s) => s.state === "running" || s.state === "media");
  const why = `${result.outcome}${result.reason ? `: ${result.reason}` : ""}`;
  if (result.outcome === "played" && !heard) return { kind, mic, asked: true, verdict: "lost", why: "reported played but no sound started" };
  return { kind, mic, asked: true, verdict: verdict(scene, result.outcome, result.reason), why };
}

// ---------------- ios: the iPhone app in the simulator ----------------

const sim = (...a) => execFileSync("xcrun", ["simctl", ...a], { encoding: "utf8" }).trim();

/**
 * Each iOS scene: how many touches, in launches of `batch`, `gap` ms apart, starting `delay` s after the stage
 * loads. `talk` is the recording a hands-free conversation hears in place of the mic (it starts 5 s after launch).
 */
function iosScene(scene) {
  switch (scene) {
    case "idle":
      return { touches: perScene, batch: perScene, gap: 1500, delay: 10 };
    // A conversation's first listen waits 30 s for the owner to start, then ends: touches in launches of five.
    case "conversation":
      return { touches: perScene, batch: 5, gap: 1500, delay: 4, talk: () => wav(600) };
    case "rapid":
      return { touches: rapidCount, batch: rapidCount, gap: 400, delay: 10 };
    case "rapid-conversation":
      return { touches: rapidCount, batch: rapidCount, gap: 400, delay: 4, talk: () => wav(600) };
    // Talking from 2 s into the listen (7 s after launch), for 40 s; the touches land while it talks. The app is
    // stopped 26 s after launch, long before 30 s of talking would end the turn and send it.
    case "talking":
      return { touches: 4, batch: 4, gap: 1500, delay: 8, talk: () => wav(2, 40), stopAfterMs: 26_000 };
    case "reminder":
      return { touches: 4, batch: 4, gap: 1500, delay: 10, reminder: true };
    default:
      return null;
  }
}

/**
 * A hub for the simulator alone: :8797, an empty data folder in /tmp, no NEF_LOCAL_TOKEN (so -NefDevHub's loopback
 * sign-in works), the voice server's token so it can speak, and NEF_PARENT_PID so it ends with this check.
 */
async function throwawayHub() {
  const port = Number(opt("hub-port", "8797"));
  const dataDir = mkdtempSync(join(tmpdir(), "nef-touch-hub-"));
  execFileSync(process.execPath, ["tools/hub/build.mjs"], { cwd: repo, stdio: "ignore" });
  // NEF_PHONE_ACCESS=off: the simulator signs in over loopback, so no network listener opens.
  const env = { ...process.env, NEF_PORT: String(port), NEF_DATA_DIR: dataDir, NEF_LAUNCHER: "touch-voice", NEF_PARENT_PID: String(process.pid), NEF_PHONE_ACCESS: "off" };
  delete env.NEF_LOCAL_TOKEN;
  const voiceToken = secret("NEF_VOICE_TOKEN", "voice-token");
  if (voiceToken) env.NEF_VOICE_TOKEN = voiceToken;
  else delete env.NEF_VOICE_TOKEN;
  const proc = spawn(process.execPath, ["dist/hub/index.mjs"], { cwd: repo, env, stdio: ["ignore", "ignore", "inherit"] });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 60; i++) {
    if (proc.exitCode !== null) throw new Error(`The throwaway hub quit (exit ${proc.exitCode}); is :${port} free?`);
    try {
      if ((await fetch(`${url}/api/agents`)).ok) break;
    } catch {}
    await wait(500);
  }
  // The talk scenes need a chat to talk in.
  const threads = await (await fetch(`${url}/api/threads`)).json();
  if (!(Array.isArray(threads) ? threads : (threads.threads ?? [])).length) {
    await fetch(`${url}/api/threads`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "Touch check" }) });
  }
  console.log(`throwaway hub on ${url} (data in ${dataDir})`);
  return {
    url,
    stop() {
      proc.kill("SIGTERM");
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

async function ios() {
  const own = args.includes("--base") ? null : await throwawayHub();
  if (own) {
    base = own.url;
    hubHeaders = {};
  }
  try {
    return await iosRun();
  } finally {
    own?.stop();
  }
}

async function iosRun() {
  const udid =
    opt("udid", null) ??
    Object.values(JSON.parse(sim("list", "devices", "available", "-j")).devices)
      .flat()
      .find((d) => /iPhone/.test(d.name))?.udid;
  if (!udid) throw new Error("No iPhone simulator");
  const app = "com.nefarith.ios";
  try {
    sim("boot", udid);
  } catch {}
  execFileSync("xcrun", ["simctl", "bootstatus", udid, "-b"], { stdio: "ignore" });
  const rows = [];
  try {
    for (const [sceneIndex, scene] of scenes.entries()) {
      const plan = iosScene(scene);
      if (!plan) {
        console.log(`${scene}: not an ios scene`);
        continue;
      }
      for (let done = 0, tries = 0; done < plan.touches; done += plan.batch) {
        const n = Math.min(plan.batch, plan.touches - done);
        restarted = false;
        try {
          sim("terminate", udid, app);
        } catch {}
        const launch = ["launch", udid, app, "-NefDevHub", base, "-NefTouchTest", String(n), "-NefTouchTestGapMs", String(plan.gap), "-NefTouchTestDelay", String(plan.delay)];
        launch.push("-NefTouchTestStart", String(sceneIndex * 7 + done), "-NefTouchTestReminder", plan.reminder ? "YES" : "NO");
        if (plan.talk) launch.push("-NefTalkThread", opt("thread", null) ?? (await firstThread()), "-NefTalkTestWav", plan.talk());
        const since = Date.now();
        sim(...launch);
        // Each touch: the line, her voice (a few seconds), the gap.
        const deadline = Date.now() + (plan.stopAfterMs ?? 45_000 + n * 15_000);
        let got = { results: [] };
        while (Date.now() < deadline) {
          await wait(1000);
          got = await results(since);
          if (got.results.length >= n) break;
        }
        // The talking scene: stopped as soon as every touch is in (never later than stopAfterMs), mid-talk.
        if (plan.stopAfterMs) {
          try {
            sim("terminate", udid, app);
          } catch {}
        }
        if (restarted && tries++ < 4) {
          console.log(`${scene.padEnd(19)} (the hub restarted meanwhile: this batch again)`);
          done -= plan.batch;
          continue;
        }
        for (const r of got.results.slice(0, n)) {
          const row = { scene, agent: r.clip?.split(".")[0] ?? "?", kind: r.clip?.split(".")[1] ?? "?", asked: true, why: `${r.outcome}${r.reason ? `: ${r.reason}` : ""} (via ${r.via ?? "page"})`, verdict: verdict(scene, r.outcome, r.reason) };
          rows.push(row);
          line(row);
        }
        for (let i = got.results.length; i < n; i++) {
          const row = { scene, asked: true, why: "nothing reported", verdict: "lost" };
          rows.push(row);
          line(row);
        }
      }
    }
  } finally {
    try {
      sim("terminate", udid, app);
    } catch {}
    try {
      sim("shutdown", udid);
    } catch {}
  }
  return summary("ios (simulator)", rows);
}

async function firstThread() {
  const res = await fetch(`${base}/api/threads`, { headers: hubHeaders });
  const body = await res.json();
  const list = Array.isArray(body) ? body : (body.threads ?? []);
  if (!list[0]?.id) throw new Error("No chat to talk in (pass --thread)");
  return list[0].id;
}

const ok = mode === "web" ? await web() : mode === "ios" ? await ios() : (console.error("usage: touch-voice.mjs web|ios [--count 30] [--rapid 15] [--scenes ...]"), false);
process.exit(ok ? 0 : 1);
