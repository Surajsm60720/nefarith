/**
 * The type scale: one spec per role on every screen, from the iOS text styles (docs/apps/
 * DESIGN-SYSTEM.md › Type scale). Spread one onto a `Text`: `<Text {...font.body} color={…}>`.
 * Themes change colour and bubbles, never these.
 *
 * The family is the system font (SF Pro). Nitro UI 0.4's `Text` takes the system font by size and
 * weight or a bundled font file, not a family name, so Japanese falls back through the system
 * cascade (Hiragino Sans on a Japanese-region phone, otherwise the system CJK face). `japanese`
 * only gives kana and kanji their taller line.
 */

type Weight = 'regular' | 'medium' | 'semibold' | 'bold'
export type TextStyle = { fontSize: number; lineHeight: number; fontWeight: Weight }

const style = (fontSize: number, lineHeight: number, fontWeight: Weight = 'regular'): TextStyle => ({ fontSize, lineHeight, fontWeight })

export const font = {
  /** Large Title, 34/41 bold: Chats, Library, Settings. */
  largeTitle: style(34, 41, 'bold'),
  /** Headline, 17/22 semibold: the Chat header name, sub-page titles, the Stage name chip, "Thinking…". */
  navTitle: style(17, 22, 'semibold'),
  /** Title 3, 20/25 semibold: Library and Settings sections; your live words on the Stage. */
  section: style(20, 25, 'semibold'),
  /** Body, 17/22: names in lists, Settings rows, reminders, menu items, the search field. */
  row: style(17, 22),
  /** Body, 17/22: chat bubbles, the English pill, memories. */
  body: style(17, 22),
  /** Body, 17/24: Japanese in the pill and in bubbles. */
  japanese: style(17, 24),
  /** Footnote, 13/18: the English under a Japanese line, footers, the quote while she works. */
  gloss: style(13, 18),
  /** Subheadline, 15/20: chat previews and times, Settings subtitles, event card text. */
  subtitle: style(15, 20),
  /** Subheadline, 15/20 semibold: event card titles. */
  cardTitle: style(15, 20, 'semibold'),
  /** Subheadline, 15/20 semibold: More, Less, Undo, All, Keep, Check, Reset. */
  button: style(15, 20, 'semibold'),
  /** Caption 1, 12/16: day labels, mood labels, the legend, timers. */
  caption: style(12, 16),
  /** Caption 1 semibold: today's bar label. */
  captionStrong: style(12, 16, 'semibold'),
} as const

/** Kana or kanji anywhere in the text. */
const CJK = /[぀-ヿ㐀-鿿ｦ-ﾟ]/

export function isJapanese(text: string): boolean {
  return CJK.test(text)
}

/** Body for English, the taller Japanese line for Japanese. */
export function bodyFor(text: string): TextStyle {
  return isJapanese(text) ? font.japanese : font.body
}
