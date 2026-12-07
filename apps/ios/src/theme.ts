/**
 * Tokens from docs/apps/DESIGN-SYSTEM.md. The stage and pairing are always night; the other
 * screens follow the appearance like the Mac's Settings: night sky in dark, moonlight in light.
 */
export const night = {
  sky: 0x14121bff,
  /** Top and bottom of the night gradient (Mac `NightBackdrop`). */
  skyHigh: 0x1a1726ff,
  skyLow: 0x0f0e15ff,
  raised: 0x1e1b28ff,
  line: 0x322e40ff,
  moon: 0xece9f4ff,
  moonDim: 0xa29db3ff,
}

/** The light-mode sky: a pale dawn wash (Mac `NightBackdrop` in light mode). */
export const moonlight = {
  skyHigh: 0xf7f6fbff,
  skyLow: 0xf1f0f5ff,
  ink: 0x1c1a24ff,
  inkDim: 0x5f5a6eff,
}

/** The cooler aurora band across the top of the sky. */
export const aurora = '#6656D8'

/** Nefarith's teal: the control tint when no companion colour applies. */
export const brand = { accent: '#0A5C5C', glow: '#6FC7C1' }

export const space = { xs: 4, s: 8, m: 12, l: 20, xl: 28, xxl: 40 }
export const radius = { control: 8, card: 12, panel: 18, glass: 24 }

/** "#6FC7C1" → 0x6fc7c1ff, with an optional alpha 0..1. */
export function hex(color: string, alpha = 1): number {
  const value = color.replace('#', '')
  const rgb = parseInt(value.length === 3 ? value.split('').map((c) => c + c).join('') : value.slice(0, 6), 16)
  return ((rgb << 8) | Math.round(alpha * 255)) >>> 0
}

/** 0xRRGGBBAA with its alpha replaced (0..1). */
export function withAlpha(color: number, alpha: number): number {
  return ((color & 0xffffff00) | Math.round(alpha * 255)) >>> 0
}
