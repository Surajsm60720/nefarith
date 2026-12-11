import { afterEach, describe, expect, it, vi } from "vitest";
import { headphonesLabel, headphonesNow, parseAudioOutput, resetHeadphones } from "./audioOutput.ts";

describe("headphones sign", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    resetHeadphones();
  });

  it("reads the Mac's audioOutput message, checked", () => {
    expect(parseAudioOutput({ type: "audioOutput", name: "AirPods Pro", kind: "airpods", headphones: true })).toEqual({ headphones: true, airpods: true, name: "AirPods Pro" });
    expect(parseAudioOutput({ type: "audioOutput", name: "WH-1000XM5", kind: "headphones", headphones: true })).toEqual({ headphones: true, airpods: false, name: "WH-1000XM5" });
    expect(parseAudioOutput({ type: "audioOutput", name: "MacBook Air Speakers", kind: "speakers", headphones: false })).toEqual({ headphones: false, airpods: false, name: "MacBook Air Speakers" });
    expect(parseAudioOutput({ type: "audioOutput", name: "AirPods" })).toBeNull();
    expect(parseAudioOutput({ type: "nowPlaying", headphones: true })).toBeNull();
    expect(parseAudioOutput(null)).toBeNull();
  });

  it("names the device for VoiceOver and the tooltip", () => {
    expect(headphonesLabel({ airpods: true, name: "AirPods Pro" })).toEqual({ label: "AirPods Pro connected", tip: "AirPods Pro" });
    expect(headphonesLabel({ airpods: true, name: "" })).toEqual({ label: "AirPods connected", tip: "AirPods" });
    // The headphone jack comes through as "headphones".
    expect(headphonesLabel({ airpods: false, name: "headphones" })).toEqual({ label: "Headphones connected", tip: "Headphones" });
  });

  it("shows while sound goes to headphones in the Mac app, AirPods apart from the rest", () => {
    const target = new EventTarget();
    const fire = (detail: unknown) => target.dispatchEvent(Object.assign(new Event("nefarith:native"), { detail }));
    vi.stubGlobal("window", Object.assign(target, { __NEFARITH_NATIVE__: { platform: "macos", version: "dev" } }));

    expect(headphonesNow().on).toBe(false);
    fire({ type: "audioOutput", name: "AirPods Pro", kind: "airpods", headphones: true });
    expect(headphonesNow()).toEqual({ on: true, airpods: true, name: "AirPods Pro" });
    fire({ type: "audioOutput", name: "Studio Display Speakers", kind: "display", headphones: false });
    // Off, but keeps what it showed so the sign fades out as it was.
    expect(headphonesNow()).toEqual({ on: false, airpods: true, name: "AirPods Pro" });
    fire({ type: "audioOutput", name: "USB Headset", kind: "usb", headphones: true });
    expect(headphonesNow()).toEqual({ on: true, airpods: false, name: "USB Headset" });
    fire({ type: "audioOutput", name: "Jabra Evolve", kind: "bluetooth", headphones: false });
    expect(headphonesNow().on).toBe(false);
  });

  it("never shows in a plain browser", () => {
    const target = new EventTarget();
    const fire = (detail: unknown) => target.dispatchEvent(Object.assign(new Event("nefarith:native"), { detail }));
    vi.stubGlobal("window", target);
    expect(headphonesNow().on).toBe(false);
    fire({ type: "audioOutput", name: "AirPods Pro", kind: "airpods", headphones: true });
    expect(headphonesNow().on).toBe(false);
  });
});
