import { useEffect, useState } from 'react'
import { LiquidGlassView } from 'nitro-ui-glass'
import { Image, Text, View } from 'nitro-ui-renderer'
import { reduceMotion } from '../../native'
import type { WorkStatus } from '../../state'
import { hex, night } from '../../theme'
import { font } from '../../typeScale'
import { symbol, useTap } from './stageBits'
import { capsuleParts, workProgress } from './stageText'

/**
 * After you stop and before her reply starts, only on a turn that uses a connector (a plain reply
 * waits in her pill instead; see stageCard): a glass card with her step in a capsule on top
 * ("1 of 2 · Checking your calendar", or Thinking), a thin bar for how far along she is, what
 * you said, and the steps: heard you (done), what she's doing now, then replying. Stop ends it.
 */

const QUOTE = 0xece9f4a8
const DONE = 0xece9f4b3
const NEXT = 0xece9f46b

export function Working({ status, heard, glow, onStop }: { status: WorkStatus | null; heard: string; glow: string; onStop: () => void }) {
  const capsule = capsuleParts(status)
  const now = capsule?.label ?? 'Thinking'
  return (
    <View layout={{ paddingTop: 14, paddingBottom: 12, paddingLeft: 18, paddingRight: 14 }}>
      <LiquidGlassView colorScheme="dark" isUserInteractionEnabled={false} style={{ cornerRadius: 28, cornerCurve: 'continuous' }} layout={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 }} />
      <View layout={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
        <View isUserInteractionEnabled={false} layout={{ height: 34, paddingHorizontal: 14, flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 1 }} style={{ background: hex(glow, 0.2), cornerRadius: 17 }}>
          {capsule?.count ? (
            <>
              <Text {...font.button} color={hex(glow)} numberOfLines={1} iosRenderer="core-text">
                {capsule.count}
              </Text>
              <Text {...font.subtitle} color={night.moon} numberOfLines={1} iosRenderer="core-text" layout={{ flexShrink: 1 }}>
                {`· ${capsule.label}`}
              </Text>
            </>
          ) : capsule ? (
            <Text {...font.subtitle} color={night.moon} numberOfLines={1} iosRenderer="core-text" layout={{ flexShrink: 1 }}>
              {capsule.label}
            </Text>
          ) : (
            <View layout={{ flexDirection: 'row', alignItems: 'flex-end' }}>
              <Text {...font.subtitle} color={night.moon} numberOfLines={1} iosRenderer="core-text">
                Thinking
              </Text>
              <Dots />
            </View>
          )}
        </View>
        <StopButton onPress={onStop} />
      </View>
      <View isUserInteractionEnabled={false}>
        <View layout={{ height: 3, marginTop: 12, overflow: 'hidden' }} style={{ background: 0xece9f42e, cornerRadius: 1.5 }}>
          <View layout={{ height: 3, width: `${Math.round(workProgress(status) * 100)}%` }} style={{ background: hex(glow), cornerRadius: 1.5 }} />
        </View>
        {heard ? (
          <Text {...font.gloss} color={QUOTE} numberOfLines={2} iosRenderer="label" layout={{ marginTop: 10 }}>
            {`“${heard}”`}
          </Text>
        ) : null}
        <View layout={{ marginTop: 6 }}>
          <StepRow mark="done" glow={glow} label="Heard you" />
          <StepRow mark="now" glow={glow} label={now} />
          <StepRow mark="next" glow={glow} label="Replying" />
        </View>
      </View>
    </View>
  )
}

function StepRow({ mark, glow, label }: { mark: 'done' | 'now' | 'next'; glow: string; label: string }) {
  const check = mark === 'done' ? symbol('checkmark.circle.fill') : undefined
  return (
    <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 5 }}>
      <View layout={{ width: 20, height: 20, justifyContent: 'center', alignItems: 'center' }}>
        {mark === 'done' ? (
          check ? <Image image={check} resizeMode="contain" layout={{ width: 20, height: 20 }} style={{ tintColor: hex(glow) }} /> : null
        ) : mark === 'now' ? (
          <Spinner glow={glow} />
        ) : (
          <View layout={{ width: 20, height: 20, borderWidth: 1.5 }} style={{ borderColor: 0xece9f44d, cornerRadius: 10 }} />
        )}
      </View>
      <Text
        {...font.body}
        fontWeight={mark === 'now' ? 'semibold' : 'regular'}
        color={mark === 'done' ? DONE : mark === 'now' ? night.moon : NEXT}
        numberOfLines={1}
        iosRenderer="core-text"
        layout={{ flexShrink: 1 }}
      >
        {label}
      </Text>
    </View>
  )
}

/**
 * The step she's on: the system's eight-spoke spinner symbol turning in eighths, in her colour.
 * With Reduce Motion it stays still; without the symbol, a dot in her colour.
 */
function Spinner({ glow }: { glow: string }) {
  const [still] = useState(reduceMotion)
  const [turn, setTurn] = useState(0)
  useEffect(() => {
    if (still) return
    const timer = setInterval(() => setTurn((now) => (now + 1) % 8), 110)
    return () => clearInterval(timer)
  }, [still])
  const image = symbol('progress.indicator')
  if (!image) return <View layout={{ width: 10, height: 10 }} style={{ background: hex(glow), cornerRadius: 5 }} />
  return <Image image={image} resizeMode="contain" layout={{ width: 20, height: 20 }} style={{ tintColor: hex(glow), rotate: turn * 45 }} />
}

/** Three dots that light in turn while she thinks; still with Reduce Motion. */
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
        <Text key={index} {...font.subtitle} color={night.moon} numberOfLines={1} iosRenderer="core-text" style={{ opacity: still || index === lit ? 1 : 0.3 }}>
          .
        </Text>
      ))}
    </View>
  )
}

function StopButton({ onPress }: { onPress: () => void }) {
  const tap = useTap(onPress)
  const stop = symbol('stop.fill')
  return (
    <View gestureRecognizers={tap} layout={{ width: 40, height: 40, justifyContent: 'center', alignItems: 'center', flexShrink: 0 }} style={{ background: 0xece9f429, cornerRadius: 20 }}>
      {stop ? <Image image={stop} resizeMode="contain" layout={{ width: 13, height: 13 }} style={{ tintColor: night.moon }} /> : null}
      <Text fontSize={1} color={0x00000000} numberOfLines={1} iosRenderer="label" layout={{ position: 'absolute', left: 0, top: 0, width: 1, height: 1 }}>
        Stop
      </Text>
    </View>
  )
}
