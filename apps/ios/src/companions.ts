import { hex } from './theme'

/**
 * Per-companion chat themes and the mood words and colours, in one place
 * (docs/apps/DESIGN-SYSTEM.md › Chat themes, Moods). A theme sets colours only; type comes from
 * typeScale.ts. Themes are always night, so each one's contrast is checked once.
 */

export type ChatTheme = {
  /** The page, top to bottom. */
  sky: [string, string, string]
  /** Her bubble, the text on it and the English under Japanese. */
  bubble: string
  ink: string
  glossInk: string
  /** Her colour on this sky: event card titles and edges, the send button. */
  accent: string
  /** The icon on the send button. */
  accentInk: string
}

export const CHAT_THEMES: Record<string, ChatTheme> = {
  nef: { sky: ['#12302F', '#0F1D22', '#13121A'], bubble: '#DCF2EF', ink: '#0E2423', glossInk: '#3F5E5B', accent: '#6FC7C1', accentInk: '#0B2423' },
  yuri: { sky: ['#2C2342', '#1C1729', '#141120'], bubble: '#EEE8FB', ink: '#221A3A', glossInk: '#5B4F73', accent: '#B9A6E3', accentInk: '#221A3A' },
  capella: { sky: ['#4A1622', '#2E1018', '#24101C'], bubble: '#FCE3E8', ink: '#3A1020', glossInk: '#6B4A52', accent: '#F0899B', accentInk: '#3A1020' },
  amethyst: { sky: ['#272050', '#1A1636', '#13111F'], bubble: '#E7E3FC', ink: '#1E1840', glossInk: '#554C7E', accent: '#9C8CF0', accentInk: '#1E1840' },
  sonora: { sky: ['#5A2C12', '#3B1C10', '#3A1626'], bubble: '#FFF0C4', ink: '#2A1A10', glossInk: '#6E5322', accent: '#FFC163', accentInk: '#3A2008' },
}

export function chatTheme(agentId: string | null | undefined): ChatTheme {
  return CHAT_THEMES[agentId ?? ''] ?? CHAT_THEMES.nef!
}

// MARK: Moods

/** The hub's moods (apps/hub/mood.ts) fold into five families for the strip and its legend. */
export type MoodFamily = 'happy' | 'flustered' | 'hurt' | 'whisper' | 'calm'

type MoodInfo = { family: MoodFamily; en: string; ja: string; caption: string }

/** `caption`: the mood word's colour on a chat theme's night sky. */
const MOODS: Record<string, MoodInfo> = {
  neutral: { family: 'calm', en: 'Calm', ja: '落ち着いてる', caption: '#C9C4D6' },
  happy: { family: 'happy', en: 'Happy', ja: 'ご機嫌', caption: '#FFE08A' },
  laughing: { family: 'happy', en: 'Laughing', ja: '大笑い', caption: '#FFE08A' },
  tsundere: { family: 'flustered', en: 'Sulking a little', ja: 'ちょっと拗ねてる', caption: '#F0B0BC' },
  flustered: { family: 'flustered', en: 'Flustered', ja: '照れてる', caption: '#FFC4D3' },
  jealous: { family: 'hurt', en: 'A bit jealous', ja: 'ちょっと妬いてる', caption: '#C8CEDB' },
  angry: { family: 'hurt', en: 'Cross', ja: '怒ってる', caption: '#C8CEDB' },
  heartbroken: { family: 'hurt', en: 'Hurt', ja: 'しょんぼり', caption: '#C8CEDB' },
  scared: { family: 'hurt', en: 'Worried', ja: '不安そう', caption: '#C8CEDB' },
  whisper: { family: 'whisper', en: 'Whispering', ja: 'ひそひそ', caption: '#CFC2F2' },
}

export function moodInfo(mood: string | null | undefined): MoodInfo {
  return MOODS[mood ?? ''] ?? MOODS.neutral!
}

/** Her bubble shifts a little with her mood; the page doesn't. */
export function moodBubble(theme: ChatTheme, mood: string | null | undefined): string {
  switch (moodInfo(mood).family) {
    case 'flustered':
      return '#FFE1EA'
    case 'hurt':
      return '#E3E6EE'
    case 'whisper':
      return '#EEE8FB'
    default:
      return theme.bubble
  }
}

/** The strip's colours in Chats, on the app's own background. */
export function familyColor(family: MoodFamily, dark: boolean): number {
  switch (family) {
    case 'happy':
      return hex(dark ? '#E3B75A' : '#B9860F')
    case 'flustered':
      return hex(dark ? '#E58FA8' : '#C4567A')
    case 'hurt':
      return hex(dark ? '#8A93A6' : '#6B7486')
    case 'whisper':
      return hex(dark ? '#A193E8' : '#7463C9')
    case 'calm':
      return dark ? 0xece9f42e : 0x1c1a2424
  }
}

export const LEGEND: { family: MoodFamily; label: string }[] = [
  { family: 'happy', label: 'Happy' },
  { family: 'flustered', label: 'Flustered' },
  { family: 'hurt', label: 'Hurt' },
  { family: 'whisper', label: 'Whispering' },
  { family: 'calm', label: 'Calm' },
]

export type MoodRun = { family: MoodFamily; weight: number }

/**
 * A chat's moods as runs for the strip: consecutive replies in one family merge, so "calm,
 * calm, happy" is two segments weighted 2 and 1. Null (older replies) counts as calm.
 */
export function moodRuns(moods: (string | null)[]): MoodRun[] {
  const runs: MoodRun[] = []
  for (const mood of moods) {
    const family = moodInfo(mood).family
    const last = runs[runs.length - 1]
    if (last && last.family === family) last.weight += 1
    else runs.push({ family, weight: 1 })
  }
  return runs
}

/** "Calm, then happy, then flustered", for VoiceOver. */
export function moodRunsLabel(runs: { family: MoodFamily }[]): string {
  const words = runs.map((run) => LEGEND.find((entry) => entry.family === run.family)?.label.toLowerCase() ?? 'calm')
  if (!words.length) return ''
  const [first, ...rest] = words
  return [first!.charAt(0).toUpperCase() + first!.slice(1), ...rest].join(', then ')
}
