#!/usr/bin/env node
// Does every touch line play? Fires touches at the real running hub and counts, from the hub's own
// record of each line's fate (GET /api/stage/touch-results), how many played.
//
//   node tools/checks/touch-voice.mjs web [--count 30] [--base http://127.0.0.1:8787] [--scenes idle,conversation]
//     The Mac main window's page (App.tsx) in headless Chrome. Real pointer presses on her (taps on each
//     part, rubs on her head, drags), across the cast. Her voice path is instrumented: a line counts as
//     played only when the hub was told "played" and an audio source really started.
//     Scenes: idle (nothing else going on) and conversation (conversation mode on, listening to a silent mic).
//
//   node tools/checks/touch-voice.mjs ios [--count 30] [--udid <simulator>] [--thread <chat id>] [--scenes idle,conversation]
//     The iPhone app in the simulator (built and installed already: apps/ios, `bun run nitro-ui ios`), launched
//     with -NefDevHub and -NefTouchTest, which touches her through the stage page's own touch path. The
//     conversation scene also starts a hands-free conversation on a silent test recording.
//     The simulator is shut down afterwards.
//
// Prints one line per touch and a summary; exits 1 unless every touch that asked for a line played.
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const args = process.argv.slice(2);
const mode = args[0];
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const base = opt("base", "http://127.0.0.1:8787");
const count = Number(opt("count", "30"));
const scenes = opt("scenes", "idle,conversation").split(",");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** Set when the hub was out of reach (the app was reopened): results kept before it are gone, so that batch is done again. */
let restarted = false;

async function results(since) {
  // The hub may be restarting (the app was reopened): wait for it rather than give up.
  for (let i = 0; ; i++) {
    if (i > 0) restarted = true;
    try {
      const res = await fetch(`${base}/api/stage/touch-results?since=${since}`);
      if (res.status === 404) throw new Error("touch-results: 404 (is the hub new enough?)");
      if (res.ok) return await res.json();
    } catch (error) {
      if (String(error).includes("404") || i > 150) throw error;
    }
    await wait(2000);
  }
}

/** A silent 16-bit mono WAV, for a microphone that hears nothing. */
function silentWav(seconds, rate = 16000) {
  const n = seconds * rate;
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
  const file = join(mkdtempSync(join(tmpdir(), "touch-check-")), "silence.wav");
  writeFileSync(file, buf);
  return file;
}

function summary(label, rows) {
  const asked = rows.filter((r) => r.asked);
  const played = asked.filter((r) => r.played);
  const byDesign = asked.filter((r) => !r.played && r.byDesign);
  console.log(`\n${label}: ${played.length}/${asked.length} touch lines played` + (byDesign.length ? ` (${byDesign.length} skipped by design: she was answering)` : ""));
  const lost = asked.filter((r) => !r.played && !r.byDesign);
  const reasons = new Map();
  for (const r of lost) reasons.set(r.why, (reasons.get(r.why) ?? 0) + 1);
  for (const [why, n] of reasons) console.log(`  not played ×${n}: ${why}`);
  return lost.length === 0 && asked.length > 0;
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
      // A microphone that hears nothing, allowed without asking: conversation mode listens to silence.
      "--use-fake-ui-for-media-stream",
      "--use-fake-device-for-media-stream",
      `--use-file-for-fake-audio-capture=${silentWav(5)}`,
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

/** Counts every sound the page starts (Web Audio sources and media elements), and every line it asks for. */
const INSTRUMENT = `(() => {
  const w = window;
  w.__touchCheck = { sounds: [], asks: [] };
  const start = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function (...a) {
    w.__touchCheck.sounds.push({ at: performance.now(), seconds: this.buffer ? this.buffer.duration : 0, state: this.context.state });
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
})();`;

async function web() {
  const b = await chrome(9363);
  try {
    await b.send("Page.addScriptToEvaluateOnNewDocument", { source: INSTRUMENT });
    await b.send("Page.navigate", { url: `${base}/?moods` });
    let ready = false;
    for (let i = 0; i < 120 && !ready; i++) {
      await wait(500);
      ready = await b.evalJs(`!!window.__moodStage?.zones && document.querySelector('.stage-model')?.dataset.status === 'ready'`).catch(() => false);
    }
    if (!ready) throw new Error("Her model didn't load on the page");
    // The mood audition panel (?moods, for the zones) sits over the stage: out of the way.
    await b.evalJs(`(() => { const s = document.createElement('style'); s.textContent='[aria-label^="Mood audition"]{display:none!important}'; document.head.appendChild(s); return true; })()`);
    const cast = ["nef", "amethyst", "sonora", "yuri", "capella"];
    // Per companion: one of each kind, then the second level of the taps (a touch lands within ten seconds of the last).
    const plan = ["face", "arm", "chest", "belly", "drag", "pat", "face", "chest"];
    const rows = [];
    const perScene = Math.ceil(count / scenes.length);
    for (const scene of scenes) {
      let asked = 0;
      let attempts = 0;
      let agentIndex = 0;
      let step = 0;
      let agent = "nef";
      while (asked < perScene && attempts < perScene * 3) {
        if (step % plan.length === 0) {
          agent = cast[agentIndex++ % cast.length];
          await b.evalJs(`window.dispatchEvent(new CustomEvent("nefarith:native", { detail: { type: "summon", agent: ${JSON.stringify(agent)} } })); true`);
          await wait(1500);
          for (let i = 0; i < 60; i++) {
            if (await b.evalJs(`document.querySelector('.stage-model')?.dataset.status === 'ready' && !!window.__moodStage?.zones`).catch(() => false)) break;
            await wait(500);
          }
          await wait(2500);
        }
        if (scene === "conversation") await conversationOn(b);
        const kind = plan[step++ % plan.length];
        attempts += 1;
        restarted = false;
        const row = { agent, ...(await touchOnce(b, kind, scene)) };
        if (restarted) {
          console.log(`${scene.padEnd(12)} ${agent.padEnd(9)} ${kind.padEnd(6)} (the hub restarted meanwhile: not counted)`);
          attempts -= 1;
          continue;
        }
        rows.push(row);
        if (row.asked) asked += 1;
        console.log(`${scene.padEnd(12)} ${String(row.agent).padEnd(9)} ${kind.padEnd(6)} mic ${String(row.mic ?? "?").padEnd(9)} ${row.asked ? (row.played ? "played" : `NOT played: ${row.why}`) : "no line asked (her face only)"}`);
        await wait(3000);
      }
      if (scene === "conversation") await conversationOff(b);
    }
    await b.evalJs(`window.dispatchEvent(new CustomEvent("nefarith:native", { detail: { type: "summon", agent: "nef" } })); true`);
    await wait(1500);
    if (b.logs.length) console.log("page errors:", b.logs.slice(0, 5).join("\n"));
    return summary("web (Mac main window page)", rows);
  } finally {
    b.close();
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
  if (!z) return { asked: false };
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
      if (asks === mark.asks) return { kind, scene, mic, asked: false };
    }
  }
  const sounds = await b.evalJs(`window.__touchCheck.sounds.slice(${mark.sounds}).filter((s) => s.seconds >= 0.3)`);
  if (!result) return { kind, scene, mic, asked: true, played: false, why: "nothing reported" };
  const heard = sounds.some((s) => s.state === "running" || s.state === "media");
  const played = result.outcome === "played" && heard;
  const why = result.outcome === "played" && !heard ? "reported played but no sound started" : `${result.outcome}${result.reason ? `: ${result.reason}` : ""}`;
  return { kind, scene, mic, asked: true, played, why, byDesign: /answering|reply/.test(result.reason ?? "") };
}

// ---------------- ios: the iPhone app in the simulator ----------------

const sim = (...a) => execFileSync("xcrun", ["simctl", ...a], { encoding: "utf8" }).trim();

async function ios() {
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
  const perScene = Math.ceil(count / scenes.length);
  try {
    for (const scene of scenes) {
      // A conversation's first listen waits 30 s for the owner to start, then ends: its touches come in
      // launches of five, each starting right after the conversation does.
      const batch = scene === "conversation" ? 5 : perScene;
      for (let done = 0, tries = 0; done < perScene; done += batch) {
        const n = Math.min(batch, perScene - done);
        restarted = false;
        try {
          sim("terminate", udid, app);
        } catch {}
        const launch = ["launch", udid, app, "-NefDevHub", base, "-NefTouchTest", String(n), "-NefTouchTestGapMs", "1500", "-NefTouchTestStart", String(scenes.indexOf(scene) * 7 + done)];
        if (scene === "conversation") {
          const thread = opt("thread", null) ?? (await firstThread());
          launch.push("-NefTouchTestDelay", "4", "-NefTalkThread", thread, "-NefTalkTestWav", silentWav(600));
        } else {
          launch.push("-NefTouchTestDelay", "10");
        }
        const since = Date.now();
        sim(...launch);
        // Each touch: the line, her voice (a few seconds), the gap.
        const deadline = Date.now() + 45_000 + n * 15_000;
        let got = { results: [] };
        while (Date.now() < deadline) {
          await wait(1500);
          got = await results(since);
          if (got.results.length >= n) break;
        }
        if (restarted && tries++ < 4) {
          console.log(`${scene.padEnd(12)} (the hub restarted meanwhile: this batch again)`);
          done -= batch;
          continue;
        }
        for (const r of got.results.slice(0, n)) {
          const row = { scene, agent: r.clip?.split(".")[0] ?? "?", kind: r.clip?.split(".")[1] ?? "?", asked: true, played: r.outcome === "played", why: `${r.outcome}${r.reason ? `: ${r.reason}` : ""} (via ${r.via ?? "page"})`, byDesign: /answering|reply/.test(r.reason ?? "") };
          rows.push(row);
          console.log(`${scene.padEnd(12)} ${row.agent.padEnd(9)} ${row.kind.padEnd(6)} ${row.played ? "played" : `NOT played: ${row.why}`}`);
        }
        for (let i = got.results.length; i < n; i++) {
          rows.push({ scene, asked: true, played: false, why: "nothing reported" });
          console.log(`${scene.padEnd(12)} ?         ?      NOT played: nothing reported`);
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
  const res = await fetch(`${base}/api/threads`);
  const body = await res.json();
  const list = Array.isArray(body) ? body : (body.threads ?? []);
  if (!list[0]?.id) throw new Error("No chat to talk in (pass --thread)");
  return list[0].id;
}

const ok = mode === "web" ? await web() : mode === "ios" ? await ios() : (console.error("usage: touch-voice.mjs web|ios [--count 30]"), false);
process.exit(ok ? 0 : 1);
