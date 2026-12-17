/**
 * The glass on the stage (her reply pill, the message box, your words while you talk, the cues
 * over her): how see-through it is, from one setting, Settings › Appearance › Reply box, 40 to 100 %.
 *
 * The Mac app sets that as `--dialogue-glass` ("60%") on the page's root (TheatreWindowController
 * `replyBoxScript`); a browser keeps its own choice on this device. Either way the page turns the
 * percentage into the numbers its CSS uses: the tint's opacity, the blur and a shadow under the
 * words. The look follows the iPhone's dark Liquid Glass: at the default it's light and clear, so
 * her colours and outline read through it; at 100 % it's solid night.
 */

export const GLASS_MIN = 40;
export const GLASS_MAX = 100;
export const GLASS_DEFAULT = 60;
const STORE_KEY = "nef.replyGlass";

export type GlassLook = {
  /** The night tint's opacity, 0..1. */
  alpha: number;
  /** The backdrop blur, in px. */
  blur: number;
  /** The rim's opacity, 0..1: a clear pane keeps a brighter edge so it still reads as a surface. */
  rim: number;
  /** The shadow under the words: deeper over thinner glass. */
  textShadow: string;
};

/** A setting as a whole percent in range; anything unreadable is the default. */
export function clampGlass(value: unknown): number {
  const n = typeof value === "number" ? value : typeof value === "string" ? parseFloat(value) : Number.NaN;
  if (!Number.isFinite(n)) return GLASS_DEFAULT;
  return Math.round(Math.min(GLASS_MAX, Math.max(GLASS_MIN, n)));
}

/**
 * The look at a setting. The tint grows faster near the solid end (t^1.6), so the clear half of the
 * slider stays clear and every step still shows; the blur grows with it, so thin glass isn't frosted.
 */
export function glassLook(percent: number): GlassLook {
  const t = (clampGlass(percent) - GLASS_MIN) / (GLASS_MAX - GLASS_MIN);
  const alpha = 0.1 + 0.82 * Math.pow(t, 1.6);
  const blur = 6 + 24 * t;
  const rim = 0.2 - 0.08 * t;
  // A shadow under the words, deeper the thinner the glass, so they hold over her bright parts
  // (skin, ribbons) at the default too; solid glass needs only the slight one.
  const shade = 1 - t;
  const textShadow = `0 1px 3px rgb(0 0 0 / ${(0.3 + 0.35 * shade).toFixed(2)}), 0 0 14px rgb(0 0 0 / ${(0.32 * shade).toFixed(2)})`;
  const round = (value: number, places: number) => Math.round(value * 10 ** places) / 10 ** places;
  return { alpha: round(alpha, 3), blur: round(blur, 1), rim: round(rim, 3), textShadow };
}

/** This browser's own choice, or null (then the Mac's, or the default). */
export function storedGlass(): number | null {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    return raw === null ? null : clampGlass(raw);
  } catch {
    return null;
  }
}

export function storeGlass(percent: number) {
  try {
    localStorage.setItem(STORE_KEY, String(clampGlass(percent)));
  } catch {
    // Remembering is a convenience only.
  }
  applyGlass(document.documentElement);
}

/** The setting in force: the Mac's `--dialogue-glass`, else this browser's, else the default. */
export function currentGlass(root: HTMLElement): number {
  const native = root.style.getPropertyValue("--dialogue-glass").trim();
  if (native) return clampGlass(native);
  return storedGlass() ?? GLASS_DEFAULT;
}

/** Writes the look onto the root, where every glass surface reads it. */
export function applyGlass(root: HTMLElement) {
  const look = glassLook(currentGlass(root));
  root.style.setProperty("--glass-alpha", String(look.alpha));
  root.style.setProperty("--glass-blur", `${look.blur}px`);
  root.style.setProperty("--glass-rim", String(look.rim));
  root.style.setProperty("--glass-text-shadow", look.textShadow);
}

/**
 * Keeps the look in step: now, whenever the Mac moves its slider (it rewrites the root's style),
 * and when another tab of this browser changes its choice. Returns a stop function.
 */
export function followGlass(root: HTMLElement = document.documentElement): () => void {
  applyGlass(root);
  let last = root.style.getPropertyValue("--dialogue-glass");
  const observer = new MutationObserver(() => {
    const now = root.style.getPropertyValue("--dialogue-glass");
    if (now === last) return;
    last = now;
    applyGlass(root);
  });
  observer.observe(root, { attributes: true, attributeFilter: ["style"] });
  const onStorage = (event: StorageEvent) => {
    if (event.key === STORE_KEY) applyGlass(root);
  };
  window.addEventListener("storage", onStorage);
  return () => {
    observer.disconnect();
    window.removeEventListener("storage", onStorage);
  };
}
