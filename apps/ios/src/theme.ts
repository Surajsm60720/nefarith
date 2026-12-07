/**
 * Tokens from docs/apps/DESIGN-SYSTEM.md. The stage is always night; the chrome around it is
 * system iOS (semantic colours, SF Pro, Liquid Glass where the system uses it).
 */
export const night = {
  sky: 0x14121bff,
  raised: 0x1e1b28ff,
  line: 0x322e40ff,
  moon: 0xece9f4ff,
  moonDim: 0xa29db3ff,
}

export const space = { xs: 4, s: 8, m: 12, l: 20, xl: 28, xxl: 40 }
export const radius = { control: 8, card: 12, panel: 18 }

/** "#6FC7C1" → 0x6fc7c1ff, with an optional alpha 0..1. */
export function hex(color: string, alpha = 1): number {
  const value = color.replace('#', '')
  const rgb = parseInt(value.length === 3 ? value.split('').map((c) => c + c).join('') : value.slice(0, 6), 16)
  return ((rgb << 8) | Math.round(alpha * 255)) >>> 0
}
