import { useEffect, useRef, useState } from 'react'
import { LiquidGlassView } from 'nitro-ui-glass'
import { Image, ScrollView, ScrollViewContent, Text, View, type ViewRef } from 'nitro-ui-renderer'
import { Face, sfSymbol, useTap } from '../ui'
import { haptic, reduceMotion } from '../../native'
import type { Agent } from '../../state'
import { hex, night } from '../../theme'
import { font, isJapanese } from '../../typeScale'
import { pairLines } from './replyText'

/**
 * Her words over the tab bar, with the talk button. A short line (a greeting) sits in a
 * see-through pill with her face. A reply that doesn't fit there becomes a card: her Japanese,
 * the English under it, clamped, with More. More grows the same card upward in place, up to
 * `openMax` tall so her face stays clear; a longer reply scrolls inside it. Less shrinks it back.
 *
 * Waiting (you've stopped, her reply hasn't started, no connector step): the same pill with your
 * words, dim, and three soft dots in her colour under them.
 */

const MOON_DIM = 0xece9f4b8
/** Your words while she gets ready to answer: quieter than hers. */
const YOURS = 0xece9f48c
/** The open card's padding and its More/Less row: what's left of `openMax` is for the words. */
const OPEN_CHROME = 16 + 14 + 12 + 48

type Props = {
  agent: Agent
  /** Her words; empty shows just her and the talk button. */
  text: string
  gloss: string | null
  /** You've stopped and her reply hasn't started: your words and the dots instead of hers. */
  waiting?: { heard: string } | null
  /** The button is Stop (a conversation is on) instead of the mic. */
  busy: boolean
  disabled: boolean
  /** The tallest the open card may get, in points. */
  openMax: number
  onTalk: () => void
  onStop: () => void
}

/** The same reply streaming in: it still starts with what was there before. */
const sameReply = (before: string, now: string) => Boolean(before && now && now.startsWith(before.slice(0, 12)))

export function ReplyPill({ agent, text, gloss, waiting, busy, disabled, openMax, onTalk, onStop }: Props) {
  const [open, setOpen] = useState(false)
  // Didn't fit the pill: shown as the card from then on (until the next reply).
  const [long, setLong] = useState(false)
  const before = useRef(text)
  useEffect(() => {
    const same = sameReply(before.current, text)
    before.current = text
    if (same) return
    setOpen(false)
    setLong(false)
  }, [text])
  const japanese = isJapanese(text)

  const button = busy ? (
    <RoundButton symbol="stop.fill" label="Stop" size={13} diameter={40} fill={0xece9f429} ink={night.moon} onPress={onStop} />
  ) : (
    <RoundButton symbol="mic.fill" label={`Talk to ${agent.displayName}`} size={16} diameter={long || open ? 48 : 40} fill={hex(agent.glow)} ink={0x0b2423ff} disabled={disabled} onPress={onTalk} />
  )
  const toggle = () => {
    haptic('tap')
    setOpen((was) => !was)
  }

  if (text && (long || open)) {
    return (
      <View layout={{ paddingTop: 16, paddingBottom: 14, paddingLeft: 18, paddingRight: 16 }}>
        <LiquidGlassView
          colorScheme="dark"
          tintColor={open ? 0x28253470 : undefined}
          isUserInteractionEnabled={false}
          style={{ cornerRadius: 28, cornerCurve: 'continuous' }}
          layout={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 }}
        />
        {open ? (
          <OpenWords text={text} gloss={gloss} japanese={japanese} max={Math.max(120, openMax - OPEN_CHROME)} button={button} onLess={toggle} />
        ) : (
          <CardWords text={text} gloss={gloss} japanese={japanese} button={button} onMore={toggle} />
        )}
      </View>
    )
  }

  // The pill: today's, with her face. The glass is a layer behind the words, not their parent:
  // text inside Liquid Glass loses its colour.
  return (
    <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 10, paddingLeft: 10, paddingRight: 8, minHeight: 56 }}>
      <LiquidGlassView colorScheme="dark" isUserInteractionEnabled={false} style={{ cornerRadius: 30, cornerCurve: 'continuous' }} layout={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 }} />
      <Face agent={agent} size={36} />
      {/* Each shape its own key: a Text never changes renderer in place (stageText.ts). */}
      {waiting ? (
        <Waiting key="waiting" heard={waiting.heard} glow={agent.glow} name={agent.displayName} />
      ) : text ? (
        <PillWords key="words" text={text} gloss={gloss} japanese={japanese} onLong={() => setLong(true)} />
      ) : (
        <View key="empty" layout={{ flex: 1 }} />
      )}
      {button}
    </View>
  )
}

/** Your words (two lines at most) over three dots in her colour that light in turn; still with Reduce Motion. */
function Waiting({ heard, glow, name }: { heard: string; glow: string; name: string }) {
  const [still] = useState(reduceMotion)
  const [lit, setLit] = useState(0)
  useEffect(() => {
    if (still) return
    const timer = setInterval(() => setLit((now) => (now + 1) % 3), 380)
    return () => clearInterval(timer)
  }, [still])
  const line = heard.replace(/\s+/g, ' ').trim()
  return (
    <View isUserInteractionEnabled={false} layout={{ flex: 1, gap: 6, justifyContent: 'center' }}>
      {line ? (
        <Text {...(isJapanese(line) ? font.japanese : font.body)} color={YOURS} numberOfLines={2} iosRenderer="label">
          {`“${line}”`}
        </Text>
      ) : null}
      <View layout={{ flexDirection: 'row', gap: 5, height: 8, alignItems: 'center' }}>
        {[0, 1, 2].map((index) => (
          <View key={index} layout={{ width: 7, height: 7 }} style={{ background: hex(glow), cornerRadius: 3.5, opacity: still ? 0.7 : index === lit ? 1 : 0.3 }} />
        ))}
      </View>
      <Text fontSize={1} color={0x00000000} numberOfLines={1} iosRenderer="label" layout={{ position: 'absolute', left: 0, top: 0, width: 1, height: 1 }}>
        {`${name} is thinking`}
      </Text>
    </View>
  )
}

/**
 * Whether the words run past their clamp: a hidden copy at full length, the same width, is
 * measured against the clamped one after layout, and again over the next second while a new
 * reply settles. Once any look finds more, it stays.
 */
function useCut(text: string, gloss: string | null, japanese: boolean, guess: number) {
  const shown = useRef<ViewRef>(null)
  const full = useRef<ViewRef>(null)
  const [cut, setCut] = useState(false)
  useEffect(() => {
    setCut(false)
    let found = false
    const measure = () => {
      if (found) return
      try {
        const clamped = shown.current?.getFrame().height ?? 0
        const whole = full.current?.getFrame().height ?? 0
        found = clamped > 0 && whole > clamped + 1
      } catch {
        found = text.length > (japanese ? guess : guess * 2.2)
      }
      if (found) setCut(true)
    }
    const timers = [0, 120, 400, 1000].map((ms) => setTimeout(measure, ms))
    return () => timers.forEach(clearTimeout)
  }, [text, gloss, japanese, guess])
  return { shown, full, cut }
}

/** Her words at most `lines` (and the English at most two), or in full when `lines` is 0. */
function Words({ text, gloss, japanese, lines }: { text: string; gloss: string | null; japanese: boolean; lines: number }) {
  return (
    <>
      <Text {...(japanese ? font.japanese : font.body)} color={night.moon} numberOfLines={lines} iosRenderer="label">
        {text}
      </Text>
      {japanese && gloss ? (
        <Text {...font.gloss} color={MOON_DIM} numberOfLines={lines ? 2 : 0} iosRenderer="label" layout={{ marginTop: 2 }}>
          {gloss}
        </Text>
      ) : null}
    </>
  )
}

/** The clamped copy, and the full one in a tall box of its own (placed straight in the same box, layout would cap it at the clamped height). */
function Measured({ text, gloss, japanese, lines, shown, full }: { text: string; gloss: string | null; japanese: boolean; lines: number; shown: React.RefObject<ViewRef | null>; full: React.RefObject<ViewRef | null> }) {
  return (
    <>
      <View ref={shown}>
        <Words text={text} gloss={gloss} japanese={japanese} lines={lines} />
      </View>
      <View isUserInteractionEnabled={false} layout={{ position: 'absolute', left: 0, right: 0, top: 0, height: 2000 }} style={{ opacity: 0 }}>
        <View ref={full}>
          <Words text={text} gloss={gloss} japanese={japanese} lines={0} />
        </View>
      </View>
    </>
  )
}

/** In the pill: up to three lines. If they cut anything, the reply moves to the card. */
function PillWords({ text, gloss, japanese, onLong }: { text: string; gloss: string | null; japanese: boolean; onLong: () => void }) {
  const { shown, full, cut } = useCut(text, gloss, japanese, 42)
  const latest = useRef(onLong)
  latest.current = onLong
  useEffect(() => {
    if (cut) latest.current()
  }, [cut])
  return (
    <View isUserInteractionEnabled={false} layout={{ flex: 1 }}>
      <Measured text={text} gloss={gloss} japanese={japanese} lines={3} shown={shown} full={full} />
    </View>
  )
}

/** In the card, closed: two lines of Japanese and two of English (three of English alone), then More. */
function CardWords({ text, gloss, japanese, button, onMore }: { text: string; gloss: string | null; japanese: boolean; button: React.ReactNode; onMore: () => void }) {
  const lines = japanese && gloss ? 2 : 3
  const { shown, full, cut } = useCut(text, gloss, japanese, 30)
  const tap = useTap(cut ? onMore : undefined)
  return (
    <>
      <View gestureRecognizers={tap}>
        <Measured text={text} gloss={gloss} japanese={japanese} lines={lines} shown={shown} full={full} />
      </View>
      <Footer toggle={cut ? <Toggle title="More" up={false} onPress={onMore} /> : null} button={button} />
    </>
  )
}

/** The whole reply, line by line with its English, scrolling inside the card past `max`. */
function OpenWords({ text, gloss, japanese, max, button, onLess }: { text: string; gloss: string | null; japanese: boolean; max: number; button: React.ReactNode; onLess: () => void }) {
  const content = useRef<ViewRef>(null)
  const [tall, setTall] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => {
      try {
        setTall((content.current?.getFrame().height ?? 0) > max)
      } catch {
        setTall(text.length > (japanese ? 160 : 360))
      }
    }, 0)
    return () => clearTimeout(timer)
  }, [text, gloss, japanese, max])

  const lines = japanese ? pairLines(text, gloss) : [{ line: text, gloss: null }]
  const body = (
    <View ref={content} layout={{ gap: 10 }}>
      {lines.map((line, index) => (
        <View key={index} layout={{ gap: 1 }}>
          <Text {...(japanese ? font.japanese : font.body)} color={night.moon} iosRenderer="label">
            {line.line}
          </Text>
          {line.gloss ? (
            <Text {...font.gloss} color={MOON_DIM} iosRenderer="label">
              {line.gloss}
            </Text>
          ) : null}
        </View>
      ))}
    </View>
  )
  return (
    <>
      {tall ? (
        <ScrollView layout={{ height: max }} contentInsetAdjustmentBehavior="never">
          <ScrollViewContent>{body}</ScrollViewContent>
        </ScrollView>
      ) : (
        body
      )}
      <Footer toggle={<Toggle title="Less" up onPress={onLess} />} button={button} />
    </>
  )
}

function Footer({ toggle, button }: { toggle: React.ReactNode; button: React.ReactNode }) {
  return (
    <View layout={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginTop: 12 }}>
      {toggle ?? <View />}
      {button}
    </View>
  )
}

/** More ⌄ / Less ⌃, a soft capsule in the brand teal. */
function Toggle({ title, up, onPress }: { title: string; up: boolean; onPress: () => void }) {
  const tap = useTap(onPress)
  const chevron = sfSymbol(up ? 'chevron.up' : 'chevron.down')
  return (
    <View gestureRecognizers={tap} layout={{ height: 36, paddingHorizontal: 14, flexDirection: 'row', alignItems: 'center', gap: 6 }} style={{ background: 0x6fc7c133, cornerRadius: 18 }}>
      <Text {...font.button} color={0x8fdad4ff} numberOfLines={1} iosRenderer="core-text">
        {title}
      </Text>
      {chevron ? <Image image={chevron} resizeMode="contain" layout={{ width: 11, height: 11 }} style={{ tintColor: 0x8fdad4ff }} /> : null}
    </View>
  )
}

function RoundButton({ symbol, label, size, diameter, fill, ink, disabled, onPress }: { symbol: string; label: string; size: number; diameter: number; fill: number; ink: number; disabled?: boolean; onPress: () => void }) {
  const tap = useTap(disabled ? undefined : onPress)
  const image = sfSymbol(symbol)
  return (
    <View gestureRecognizers={tap} layout={{ width: diameter, height: diameter, justifyContent: 'center', alignItems: 'center', flexShrink: 0 }} style={{ background: fill, cornerRadius: diameter / 2, opacity: disabled ? 0.5 : 1 }}>
      {image ? <Image image={image} resizeMode="contain" layout={{ width: size, height: size }} style={{ tintColor: ink }} /> : null}
      <Text fontSize={1} color={0x00000000} numberOfLines={1} iosRenderer="label" layout={{ position: 'absolute', left: 0, top: 0, width: 1, height: 1 }}>
        {label}
      </Text>
    </View>
  )
}
