/**
 * The small headphones sign in the top bar, beside Script: shown while the Mac's sound goes to
 * AirPods or other headphones, hidden otherwise. Only the Mac app knows: it sends
 *
 *   { type: "audioOutput", name, kind, headphones }   (Services/AudioOutputWatch.swift)
 *
 * at page-ready and on every settled change, with "Notice headphones" and "Sound, screen and
 * music" on. In a plain browser nothing comes and the sign never shows.
 */

import { useSyncExternalStore } from "react";

export type HeadphonesState = {
  /** Sound goes to headphones now. */
  on: boolean;
  /** The last headphones were AirPods (kept while the sign fades out). */
  airpods: boolean;
  /** The last headphones' name, owner's name already taken off by the Mac ("AirPods Pro"). */
  name: string;
};

const OFF: HeadphonesState = { on: false, airpods: false, name: "" };

/** An `audioOutput` message, checked, or null if it isn't one. */
export function parseAudioOutput(detail: unknown): { headphones: boolean; airpods: boolean; name: string } | null {
  if (!detail || typeof detail !== "object") return null;
  const d = detail as Record<string, unknown>;
  if (d.type !== "audioOutput" || typeof d.headphones !== "boolean") return null;
  const name = typeof d.name === "string" ? d.name.trim().slice(0, 60) : "";
  return { headphones: d.headphones, airpods: d.headphones && d.kind === "airpods", name };
}

/** What the sign says to VoiceOver and in its tooltip. */
export function headphonesLabel(state: Pick<HeadphonesState, "airpods" | "name">): { label: string; tip: string } {
  const generic = !state.name || state.name.toLowerCase() === "headphones";
  const tip = generic ? (state.airpods ? "AirPods" : "Headphones") : state.name;
  return { label: `${tip} connected`, tip };
}

function inMacApp(): boolean {
  return typeof window !== "undefined" && window.__NEFARITH_NATIVE__?.platform === "macos";
}

let state: HeadphonesState = OFF;
const listeners = new Set<() => void>();
let listening = false;

function onNative(event: Event) {
  if (!inMacApp()) return;
  const output = parseAudioOutput((event as CustomEvent).detail);
  if (!output) return;
  const next = output.headphones ? { on: true, airpods: output.airpods, name: output.name } : { ...state, on: false };
  if (next.on === state.on && next.airpods === state.airpods && next.name === state.name) return;
  state = next;
  for (const listener of listeners) listener();
}

function listen() {
  if (listening || typeof window === "undefined") return;
  listening = true;
  window.addEventListener("nefarith:native", onNative);
}

function subscribe(listener: () => void) {
  listen();
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Whether sound goes to headphones now, as the Mac last said. */
export function headphonesNow(): HeadphonesState {
  listen();
  return state;
}

export function useHeadphones(): HeadphonesState {
  return useSyncExternalStore(subscribe, headphonesNow, () => OFF);
}

/** Tests only: forget what the host said and listen again on the next read. */
export function resetHeadphones() {
  if (listening && typeof window !== "undefined") window.removeEventListener("nefarith:native", onNative);
  listening = false;
  state = OFF;
}

// Listen from the start, so the output the Mac sends at page-ready is never missed.
listen();
