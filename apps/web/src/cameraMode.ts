/**
 * Camera mode on the stage (apps/hub/camera-mode.ts): the camera stays on for a conversation and each
 * message from the Mac brings one fresh frame. The page shows "Camera on" with Turn off whenever it's
 * on (a browser or a phone too: anyone may turn it off), and the camera button by the composer only
 * inside the Mac app with the camera switch on. Turning it on goes through the Mac app (the bridge's
 * `cameraMode`), never straight from the page: the hub takes "on" only from the Mac app itself.
 */

/** `camera_mode` on /api/events: `{on, since, expiresAt, ended?}`. True or false, or null when it isn't one. */
export function parseCameraModeEvent(data: string): boolean | null {
  try {
    const value = JSON.parse(data) as { on?: unknown };
    return typeof value.on === "boolean" ? value.on : null;
  } catch {
    return null;
  }
}

/** The composer's camera button: only in the Mac app, and only while the camera switch is on. */
export function showCameraButton(platform: string | null, lookCamera: "on" | "off" | undefined): boolean {
  return platform === "macos" && lookCamera === "on";
}

/** Ends camera mode from this page (allowed from anywhere). Throws with the hub's words when it can't. */
export async function stopCameraMode(headers: Record<string, string> = {}, send: typeof fetch = fetch): Promise<void> {
  const res = await send("/api/camera-mode", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({ on: false, reason: "owner" }),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: unknown };
    throw new Error(typeof body.error === "string" ? body.error : "The camera couldn't be turned off. Try again.");
  }
}
