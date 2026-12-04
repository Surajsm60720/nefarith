/**
 * The presence mark: one shape per state, the same for every companion, in her
 * colour. Resting: a still, flat ribbon. Listening: three silk ribbons rising
 * with the mic level. Thinking: six small lights roaming inside a circle.
 * Speaking: five bars in a syllable rhythm.
 *
 * A port of `ListeningStyles` in apps/macos/Sources/NefarithMac/Design/ListeningAnimation.swift.
 * Keep the formulas identical: the Swift file is the reference.
 */

export type PresencePhase = "idle" | "listening" | "thinking" | "speaking";

/** Glow colours for the night UI (DESIGN-SYSTEM.md), so the web and the Mac app match. */
const GLOW: Record<string, string> = {
  nef: "#6FC7C1",
  yuri: "#B9A6E3",
  capella: "#F0899B",
  amethyst: "#9C8CF0",
  sonora: "#FFC163",
};

/** Her glow on the night stage; an unknown companion gets her accent lifted towards white. */
export function glowFor(id: string | undefined, accent: string): string {
  return (id && GLOW[id]) || `color-mix(in oklab, ${accent} 45%, white)`;
}

/** The time a still mark is drawn at (what Swift uses with Reduce Motion on). */
export const STILL_T = 0.6;

/** How lively the mark is: the mic while listening, a speech rhythm while speaking, a hum while thinking. */
export function energy(phase: PresencePhase, level: number, t: number): number {
  switch (phase) {
    case "idle":
      return 0.08;
    case "thinking":
      return 0.18 + 0.06 * Math.sin(t * 2.2);
    case "speaking": {
      const syllables = Math.abs(Math.sin(t * 7.3)) * 0.55 + Math.abs(Math.sin(t * 3.1 + 1.2)) * 0.35;
      return 0.25 + 0.6 * syllables;
    }
    case "listening":
      return 0.16 + 0.84 * Math.min(1, Math.max(0, level));
  }
}

/** The fewest calls a drawing needs, so tests can record them without a real canvas. */
export type MarkContext = Pick<
  CanvasRenderingContext2D,
  "beginPath" | "moveTo" | "lineTo" | "stroke" | "fill" | "arc" | "roundRect" | "globalAlpha" | "fillStyle" | "strokeStyle" | "lineWidth" | "lineCap" | "lineJoin"
>;

export function drawMark(gc: MarkContext, w: number, h: number, t: number, e: number, phase: PresencePhase, tint: string) {
  gc.fillStyle = tint;
  gc.strokeStyle = tint;
  if (phase === "thinking") fireflies(gc, w, h, t, tint);
  else if (phase === "speaking") spark(gc, w, h, t, e);
  else ribbon(gc, w, h, t, e);
  gc.globalAlpha = 1;
}

// Listening (and, still, resting): three silk ribbons, phase-shifted, rising with your voice.
function ribbon(gc: MarkContext, w: number, h: number, t: number, e: number) {
  const mid = h / 2;
  const amp = h * (0.08 + 0.32 * e);
  const speed = 2.0;
  gc.lineWidth = Math.max(1.2, h * 0.05);
  gc.lineCap = "round";
  gc.lineJoin = "round";
  for (let k = 0; k < 3; k++) {
    const offset = k * 0.9;
    const steps = 48;
    gc.beginPath();
    for (let s = 0; s <= steps; s++) {
      const u = s / steps;
      const x = w * u;
      // Taper at both ends so the ribbon looks held, not cut.
      const envelope = Math.sin(u * Math.PI);
      const y = mid + Math.sin(u * Math.PI * 2.4 + t * speed + offset) * envelope * amp * (1 - k * 0.22);
      if (s === 0) gc.moveTo(x, y);
      else gc.lineTo(x, y);
    }
    gc.globalAlpha = 0.9 - k * 0.28;
    gc.stroke();
  }
}

// Speaking: five bars that jump in a syllable rhythm.
function spark(gc: MarkContext, w: number, h: number, t: number, e: number) {
  const count = 5;
  const gap = w * 0.07;
  const barW = ((w - gap * (count - 1)) / count) * 0.7;
  const total = barW * count + gap * (count - 1);
  const x0 = (w - total) / 2;
  const tick = 9.0;
  gc.globalAlpha = 0.95;
  for (let i = 0; i < count; i++) {
    // Stepped, not smooth: each bar jumps to a new height a few times a second.
    const step = Math.floor(t * tick + i * 0.37);
    const jitter = 0.5 + 0.5 * Math.sin(step * 12.9898 + i * 78.233);
    const centreBias = 1 - Math.abs(i - 2) / 3.2;
    const bh = h * (0.16 + 0.78 * e * (0.45 + 0.55 * jitter) * centreBias);
    gc.beginPath();
    gc.roundRect(x0 + i * (barW + gap), (h - bh) / 2, barW, bh, barW / 2);
    gc.fill();
  }
}

// Thinking: small lights roam inside the space, each on its own slow wandering path.
function fireflies(gc: MarkContext, w: number, h: number, t: number, _tint: string) {
  const cx = w / 2;
  const cy = h / 2;
  const maxR = Math.min(w, h) / 2;
  for (let i = 0; i < 6; i++) {
    const k = i;
    // Two unrelated frequencies per light: a path that never quite repeats.
    const x = Math.sin(t * (0.53 + k * 0.07) + k * 2.1) * 0.6 + Math.sin(t * (0.91 + k * 0.05) + k) * 0.25;
    const y = Math.cos(t * (0.47 + k * 0.06) + k * 1.3) * 0.6 + Math.sin(t * (0.77 + k * 0.04) + k * 2.7) * 0.25;
    const px = cx + x * maxR * 0.78;
    const py = cy + y * maxR * 0.78;
    const glow = 0.4 + 0.6 * (0.5 + 0.5 * Math.sin(t * 2.4 + k * 2.1));
    const d = maxR * 0.17;
    gc.globalAlpha = glow * 0.3;
    gc.beginPath();
    gc.arc(px, py, d, 0, Math.PI * 2);
    gc.fill();
    gc.globalAlpha = glow;
    gc.beginPath();
    gc.arc(px, py, d * 0.5, 0, Math.PI * 2);
    gc.fill();
  }
}
