import { useEffect, useRef, useState } from 'react'
import { LiquidGlassView } from 'nitro-ui-glass'
import { Image, ScrollView, ScrollViewContent, Text, View, type ViewRef } from 'nitro-ui-renderer'
import { Face, sfSymbol, useTap } from '../ui'
import { haptic, reduceMotion } from '../../native'
import type { Agent, WorkStatus } from '../../state'
import { hex, night, space } from '../../theme'
import { font, isJapanese } from '../../typeScale'
import { pairLines, statusLabel, stepMarks } from './replyText'

/**
 * Her reply in a see-through pill over the tab bar: up to three lines of it (Japanese with two
 * of English under it), then More. More, or a tap on the words, grows the pill upward in place;
 * a long reply scrolls inside it, and her face stays clear above. Less shrinks it back. Before
 * her reply starts, the pill says what she's doing ("Checking your calendar…"), with your words
 * under it and Stop.
 */

const MOON_DIM = 0xece9f4b8
const MOON_FAINT = 0xece9f49e
/** The tallest the open pill's words get before they scroll (the pill is 440 pt with its padding). */
const OPEN_MAX = 418

type Props = {
  agent: Agent
  /** Her words; empty shows just her and the talk button. */
  text: string
  gloss: string | null
  /** Before her reply: what she's doing, and what you said. */
  working: { status: WorkStatus | null; heard: string } | null
  /** The button is Stop (a conversation is on) instead of the mic. */
  busy: boolean
  disabled: boolean
  onTalk: () => void
  onStop: () => void
}

export function ReplyPill({ agent, text, gloss, working, busy, disabled, onTalk, onStop }: Props) {
  const [open, setOpen] = useState(false)
  // A new reply starts closed.
  useEffect(() => setOpen(false), [text])
  const japanese = isJapanese(text)
  // The glass is a layer behind the words, not their parent: text inside Liquid Glass loses its
  // colour (More would turn white), so the words sit on top of it.
  const glass = (children: React.ReactNode, tall: boolean) => (
    <View layout={{ flexDirection: 'row', alignItems: tall ? 'flex-start' : 'center', gap: 10, paddingVertical: 10, paddingLeft: 10, paddingRight: 8, minHeight: 56 }}>
      <LiquidGlassView
        colorScheme="dark"
        tintColor={open ? 0x1c1a2652 : undefined}
        isUserInteractionEnabled={false}
        style={{ cornerRadius: tall ? 24 : 30, cornerCurve: 'continuous' }}
        layout={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 }}
      />
      {children}
    </View>
  )

  if (working) {
    return glass(
      <>
        <Face agent={agent} size={36} />
        <Working status={working.status} heard={working.heard} japanese={japanese || isJapanese(working.heard)} />
        <RoundButton symbol="stop.fill" label="Stop" size={13} fill={0xece9f424} ink={night.moon} onPress={onStop} />
      </>,
      false,
    )
  }

  const button = busy ? (
    <RoundButton symbol="stop.fill" label="Stop" size={13} fill={0xece9f424} ink={night.moon} onPress={onStop} />
  ) : (
    <RoundButton symbol="mic.fill" label={`Talk to ${agent.displayName}`} size={16} fill={hex(agent.glow)} ink={0x0b2423ff} disabled={disabled} onPress={onTalk} />
  )
  const toggle = () => {
    haptic('tap')
    setOpen((was) => !was)
  }

  if (!text) return glass(<><Face agent={agent} size={36} /><View layout={{ flex: 1 }} />{button}</>, false)

  return glass(
    <>
      <Face agent={agent} size={36} />
      {open ? <OpenWords text={text} gloss={gloss} japanese={japanese} onLess={toggle} /> : <ClosedWords text={text} gloss={gloss} japanese={japanese} onMore={toggle} />}
      <View layout={{ marginTop: open ? 2 : 0 }}>{button}</View>
    </>,
    open || text.length > 40,
  )
}

/**
 * Up to three lines, and More only when there's more to show: a hidden copy at full length, the
 * same width, says whether the clamped lines cut anything.
 */
function ClosedWords({ text, gloss, japanese, onMore }: { text: string; gloss: string | null; japanese: boolean; onMore: () => void }) {
  const shown = useRef<ViewRef>(null)
  const full = useRef<ViewRef>(null)
  const [more, setMore] = useState(false)
  const tap = useTap(more ? onMore : undefined)
  useEffect(() => {
    // Measured after layout, and again over the next second while a new pill settles: once any
    // look finds more than three lines, More stays.
    setMore(false)
    let found = false
    const measure = () => {
      if (found) return
      try {
        const clamped = shown.current?.getFrame().height ?? 0
        const whole = full.current?.getFrame().height ?? 0
        found = clamped > 0 && whole > clamped + 1
      } catch {
        found = text.length > (japanese ? 42 : 96)
      }
      if (found) setMore(true)
    }
    const timers = [0, 120, 400, 1000].map((ms) => setTimeout(measure, ms))
    return () => timers.forEach(clearTimeout)
  }, [text, gloss, japanese])

  const words = (lines: number, ref: React.RefObject<ViewRef | null>, hidden: boolean) => (
    <View ref={ref} layout={{ gap: 2 }}>
      {japanese ? (
        <>
          <Text {...font.japanese} color={night.moon} numberOfLines={lines ? 3 : 0} iosRenderer="label">
            {text}
          </Text>
          {gloss ? (
            <View layout={{ flexDirection: 'row', alignItems: 'flex-end', gap: space.s }}>
              <Text {...font.gloss} color={MOON_DIM} numberOfLines={lines ? 2 : 0} iosRenderer="label" layout={{ flex: 1 }}>
                {gloss}
              </Text>
              {!hidden && more ? <More title="More" /> : null}
            </View>
          ) : null}
        </>
      ) : (
        <Text {...font.body} color={night.moon} numberOfLines={lines ? 3 : 0} iosRenderer="label">
          {text}
        </Text>
      )}
      {!hidden && more && (!japanese || !gloss) ? (
        <View layout={{ alignItems: 'flex-end' }}>
          <More title="More" />
        </View>
      ) : null}
    </View>
  )

  return (
    <View gestureRecognizers={tap} layout={{ flex: 1 }}>
      {words(3, shown, false)}
      {/* The full copy sits in a tall box of its own: placed straight in this one, layout caps it at
          this height, so it could never come out taller than the clamped lines. */}
      <View isUserInteractionEnabled={false} layout={{ position: 'absolute', left: 0, right: 0, top: 0, height: 2000 }} style={{ opacity: 0 }}>
        {words(0, full, true)}
      </View>
    </View>
  )
}

/** The whole reply, line by line with its English, scrolling inside the pill when it's long. */
function OpenWords({ text, gloss, japanese, onLess }: { text: string; gloss: string | null; japanese: boolean; onLess: () => void }) {
  const content = useRef<ViewRef>(null)
  const [tall, setTall] = useState(false)
  const less = useTap(onLess)
  useEffect(() => {
    const timer = setTimeout(() => {
      try {
        setTall((content.current?.getFrame().height ?? 0) > OPEN_MAX)
      } catch {
        setTall(text.length > (japanese ? 160 : 360))
      }
    }, 0)
    return () => clearTimeout(timer)
  }, [text, gloss, japanese])

  const lines = japanese ? pairLines(text, gloss) : [{ line: text, gloss: null }]
  const body = (
    <View ref={content} layout={{ gap: 9 }}>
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
      <View gestureRecognizers={less} layout={{ alignItems: 'flex-end', marginTop: -2 }}>
        <More title="Less" />
      </View>
    </View>
  )
  return (
    <View layout={{ flex: 1 }}>
      {tall ? (
        <ScrollView layout={{ height: OPEN_MAX }} contentInsetAdjustmentBehavior="never">
          <ScrollViewContent>{body}</ScrollViewContent>
        </ScrollView>
      ) : (
        body
      )}
    </View>
  )
}

function More({ title }: { title: string }) {
  return (
    <View layout={{ minHeight: 20, justifyContent: 'flex-end' }}>
      <Text {...font.button} color={0x6fc7c1ff} numberOfLines={1} iosRenderer="core-text">
        {title}
      </Text>
    </View>
  )
}

/** "Checking your calendar…" with dots, your words under it, and the steps when there are several. */
function Working({ status, heard, japanese }: { status: WorkStatus | null; heard: string; japanese: boolean }) {
  const label = statusLabel(status ?? { label: 'Thinking…', labelJa: '考えてる…' }, japanese)
  const marks = status ? stepMarks(status.step, status.total) : []
  return (
    <View layout={{ flex: 1, gap: 2 }}>
      <View layout={{ flexDirection: 'row', alignItems: 'flex-end' }}>
        <Text {...font.navTitle} color={night.moon} numberOfLines={1} iosRenderer="core-text" layout={{ flexShrink: 1 }}>
          {label}
        </Text>
        <Dots />
      </View>
      {heard ? (
        <Text {...font.gloss} color={MOON_FAINT} numberOfLines={1} iosRenderer="core-text">
          {`“${heard}”`}
        </Text>
      ) : null}
      {marks.length ? (
        <View layout={{ flexDirection: 'row', gap: 4, marginTop: 5 }}>
          {marks.map((mark, index) => (
            <View key={index} layout={{ width: 16, height: 3 }} style={{ cornerRadius: 1.5, background: mark === 'done' ? 0x6fc7c1e6 : mark === 'now' ? 0x6fc7c180 : 0xece9f433 }} />
          ))}
        </View>
      ) : null}
    </View>
  )
}

/** Three dots that fade in turn while she works; still with Reduce Motion. Runs only while shown. */
function Dots() {
  const [still] = useState(reduceMotion)
  const [lit, setLit] = useState(0)
  useEffect(() => {
    if (still) return
    const timer = setInterval(() => setLit((now) => (now + 1) % 3), 400)
    return () => clearInterval(timer)
  }, [still])
  return (
    <View layout={{ flexDirection: 'row' }}>
      {[0, 1, 2].map((index) => (
        <Text key={index} {...font.navTitle} color={night.moon} numberOfLines={1} iosRenderer="core-text" style={{ opacity: still || index === lit ? 1 : 0.3 }}>
          .
        </Text>
      ))}
    </View>
  )
}

function RoundButton({ symbol, label, size, fill, ink, disabled, onPress }: { symbol: string; label: string; size: number; fill: number; ink: number; disabled?: boolean; onPress: () => void }) {
  const tap = useTap(disabled ? undefined : onPress)
  const image = sfSymbol(symbol)
  return (
    <View gestureRecognizers={tap} layout={{ width: 40, height: 40, justifyContent: 'center', alignItems: 'center' }} style={{ background: fill, cornerRadius: 20, opacity: disabled ? 0.5 : 1 }}>
      {image ? <Image image={image} resizeMode="contain" layout={{ width: size, height: size }} style={{ tintColor: ink }} /> : null}
      <Text fontSize={1} color={0x00000000} numberOfLines={1} iosRenderer="label" layout={{ position: 'absolute', left: 0, top: 0, width: 1, height: 1 }}>
        {label}
      </Text>
    </View>
  )
}
