import { useEffect, useRef } from "react";
import { drawMark, energy, STILL_T, type PresencePhase } from "./presenceMark.ts";

/** One animation frame loop for every mark on the page; it stops when none is moving. */
const movers = new Set<(now: number) => void>();
let frame = 0;

function tick(now: number) {
  frame = 0;
  if (document.hidden) return;
  for (const draw of movers) draw(now / 1000);
  if (movers.size) frame = requestAnimationFrame(tick);
}

function wake() {
  if (!frame && movers.size && !document.hidden) frame = requestAnimationFrame(tick);
}

if (typeof document !== "undefined") document.addEventListener("visibilitychange", wake);

function reducedMotion(): boolean {
  return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}

type Props = {
  phase: PresencePhase;
  /** The mark's colour; without it the canvas uses its CSS `color`, so state styles can tint it. */
  tint?: string;
  /** The live mic level (0..1) while listening, read every frame. */
  level?: () => number;
  className?: string;
};

/**
 * The presence mark on a canvas: still (drawn once) when resting or with
 * reduced motion, on the shared frame loop otherwise, and nothing while the
 * page is hidden.
 */
export function PresenceMark({ phase, tint, level, className }: Props) {
  const ref = useRef<HTMLCanvasElement>(null);
  const levelRef = useRef(level);
  levelRef.current = level;

  useEffect(() => {
    const canvas = ref.current;
    const gc = canvas?.getContext("2d");
    if (!canvas || !gc) return;
    let w = 0;
    let h = 0;
    let colour = "";

    const draw = (t: number) => {
      if (!w || !h) return;
      colour = getComputedStyle(canvas).color || colour;
      gc.setTransform(1, 0, 0, 1, 0, 0);
      gc.clearRect(0, 0, canvas.width, canvas.height);
      const dpr = canvas.width / w;
      gc.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawMark(gc, w, h, t, energy(phase, levelRef.current?.() ?? 0, t), phase, colour);
    };

    const resize = () => {
      const box = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 3);
      w = box.width;
      h = box.height;
      canvas.width = Math.max(1, Math.round(w * dpr));
      canvas.height = Math.max(1, Math.round(h * dpr));
      draw(still ? STILL_T : performance.now() / 1000);
    };

    const still = phase === "idle" || reducedMotion();
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    resize();
    if (still) return () => observer.disconnect();
    movers.add(draw);
    wake();
    return () => {
      observer.disconnect();
      movers.delete(draw);
    };
  }, [phase, tint]);

  return <canvas ref={ref} className={className ? `mark ${className}` : "mark"} style={tint ? { color: tint } : undefined} aria-hidden="true" />;
}
