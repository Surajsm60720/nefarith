import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { parseCameraModeEvent, showCameraButton, stopCameraMode } from "./cameraMode.ts";

describe("camera mode on the stage", () => {
  it("reads the hub's camera_mode event", () => {
    assert.equal(parseCameraModeEvent(JSON.stringify({ on: true, since: "2026-12-08T10:00:00.000Z", expiresAt: "2026-12-08T10:10:00.000Z" })), true);
    assert.equal(parseCameraModeEvent(JSON.stringify({ on: false, since: null, expiresAt: null, ended: "idle" })), false);
    assert.equal(parseCameraModeEvent("{}"), null);
    assert.equal(parseCameraModeEvent("nope"), null);
  });

  it("shows the camera button only in the Mac app with the camera switch on", () => {
    assert.equal(showCameraButton("macos", "on"), true);
    assert.equal(showCameraButton("macos", "off"), false);
    assert.equal(showCameraButton("macos", undefined), false);
    assert.equal(showCameraButton(null, "on"), false, "a browser never turns it on");
  });

  it("turns it off with a plain request, and says why when the hub won't", async () => {
    const sent: { url: string; body: string }[] = [];
    const ok = (async (url: string, init: RequestInit) => {
      sent.push({ url, body: String(init.body) });
      return new Response(JSON.stringify({ cameraMode: { on: false } }), { status: 200 });
    }) as typeof fetch;
    await stopCameraMode({}, ok);
    assert.deepEqual(sent, [{ url: "/api/camera-mode", body: JSON.stringify({ on: false, reason: "owner" }) }]);
    const down = (async () => new Response(JSON.stringify({ error: "Hub is restarting" }), { status: 503 })) as typeof fetch;
    await assert.rejects(stopCameraMode({}, down), /Hub is restarting/);
  });
});
