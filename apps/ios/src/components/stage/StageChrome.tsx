import { useEffect } from 'react'
import { LiquidGlassView } from 'nitro-ui-glass'
import { Image, Text, View } from 'nitro-ui-renderer'
import type { AudioRoute } from 'app-talk'
import type { Agent, Notice } from '../../state'
import type { Connection } from '../../hub'
import { hex, night, space } from '../../theme'
import { symbol, useTap } from './stageBits'

const amber = 0xffc163ff
const red = 0xff6b6bff
const green = 0x5fd39aff

/** The hub link at a glance: a dot and the round trip, "Offline", or a way to pair again. */
export function ConnectionPill({ connection, onPairAgain }: { connection: Connection; onPairAgain: () => void }) {
  const unauthorized = connection.state === 'unauthorized'
  const tap = useTap(unauthorized ? onPairAgain : undefined)
  let color = night.moonDim
  let label = 'Connecting'
  if (connection.state === 'online') {
    color = green
    label = connection.ms >= 0 ? `${connection.ms} ms` : 'Online'
  } else if (connection.state === 'offline') {
    color = red
    label = 'Offline'
  } else if (unauthorized) {
    color = amber
    label = 'Pair again'
  }
  return (
    <LiquidGlassView
      colorScheme="dark"
      interactive={unauthorized}
      gestureRecognizers={unauthorized ? tap : undefined}
      style={{ cornerRadius: 15 }}
      layout={{ height: 30, paddingHorizontal: space.m, flexDirection: 'row', alignItems: 'center', gap: 6 }}
    >
      <View layout={{ width: 8, height: 8 }} style={{ background: color, cornerRadius: 4 }} />
      <Text fontSize={13} fontWeight="medium" color={unauthorized ? amber : night.moon} numberOfLines={1} iosRenderer="core-text">
        {label}
      </Text>
    </LiquidGlassView>
  )
}

/**
 * A quiet sign beside the connection pill while the phone's sound goes to AirPods or other
 * headphones. Not a button; VoiceOver hears the device's name.
 */
export function HeadphonesSign({ route }: { route: AudioRoute }) {
  if (route.kind === 'none') return null
  const airpods = route.kind === 'airpods'
  const icon = symbol(airpods ? 'airpods' : 'headphones')
  const name = route.name || (airpods ? 'AirPods' : 'Headphones')
  return (
    <LiquidGlassView colorScheme="dark" style={{ cornerRadius: 15 }} layout={{ width: 30, height: 30, justifyContent: 'center', alignItems: 'center' }}>
      {icon ? <Image image={icon} resizeMode="contain" layout={{ width: 16, height: 16 }} style={{ tintColor: night.moonDim }} /> : null}
      {/* NitroUI has no accessibility props: a transparent label carries the name for VoiceOver. */}
      <Text fontSize={1} color={0x00000000} numberOfLines={1} iosRenderer="label" layout={{ position: 'absolute', left: 0, top: 0, width: 1, height: 1 }}>
        {`${name} connected`}
      </Text>
    </LiquidGlassView>
  )
}

/**
 * The lock, beside the connection pill while it's on: a closed lock while private things are
 * hidden here (tap to unlock), an open one while unlocked (tap to lock again now).
 */
export function LockSign({ locked, onPress }: { locked: boolean; onPress: () => void }) {
  const tap = useTap(onPress)
  const icon = symbol(locked ? 'lock.fill' : 'lock.open.fill')
  return (
    <View gestureRecognizers={tap} layout={{ width: 44, height: 44, marginHorizontal: -7, justifyContent: 'center', alignItems: 'center' }}>
      <LiquidGlassView colorScheme="dark" interactive style={{ cornerRadius: 15 }} layout={{ width: 30, height: 30, justifyContent: 'center', alignItems: 'center' }}>
        {icon ? <Image image={icon} resizeMode="contain" layout={{ width: 14, height: 14 }} style={{ tintColor: locked ? night.moon : night.moonDim }} /> : null}
        {/* NitroUI has no accessibility props: a transparent label carries the name for VoiceOver. */}
        <Text fontSize={1} color={0x00000000} numberOfLines={1} iosRenderer="label" layout={{ position: 'absolute', left: 0, top: 0, width: 1, height: 1 }}>
          {locked ? 'Locked. Unlock' : 'Unlocked. Lock now'}
        </Text>
      </LiquidGlassView>
    </View>
  )
}

const TROUBLE = new Set(['hubDown', 'unauthorized', 'micDenied', 'notPaired'])

/** A short note from the voice engine ("Didn't catch that"); clears itself after a few seconds. */
export function NoticeBanner({ notice, onDismiss }: { notice: Notice | null; onDismiss: () => void }) {
  const tap = useTap(onDismiss)
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(onDismiss, notice.kind === 'unauthorized' ? 8000 : 4000)
    return () => clearTimeout(timer)
  }, [notice, onDismiss])
  if (!notice || !notice.text) return null
  const trouble = TROUBLE.has(notice.kind)
  const icon = symbol(
    notice.kind === 'hubDown'
      ? 'wifi.slash'
      : notice.kind === 'moved'
        ? 'speaker.wave.2'
        : notice.kind === 'locked' || notice.kind === 'unlocked'
          ? notice.kind === 'locked'
            ? 'lock.fill'
            : 'lock.open.fill'
          : trouble
            ? 'exclamationmark.triangle.fill'
            : 'exclamationmark.circle.fill',
  )
  return (
    <LiquidGlassView
      colorScheme="dark"
      gestureRecognizers={tap}
      style={{ cornerRadius: 20 }}
      layout={{ alignSelf: 'center', maxWidth: '100%', minHeight: 40, paddingHorizontal: space.l - 4, paddingVertical: space.s, flexDirection: 'row', alignItems: 'center', gap: space.s }}
    >
      {icon ? <Image image={icon} resizeMode="contain" layout={{ width: 16, height: 16 }} style={{ tintColor: trouble ? red : amber }} /> : null}
      <Text fontSize={15} fontWeight="medium" color={night.moon} numberOfLines={2} layout={{ flexShrink: 1 }}>
        {notice.text}
      </Text>
    </LiquidGlassView>
  )
}

/** The cast as five small marks in their colours; tap one to call her in. */
export function CastMarks({ agents, activeId, onSummon }: { agents: Agent[]; activeId: string; onSummon: (id: string) => void }) {
  return (
    <View layout={{ flexDirection: 'row', justifyContent: 'center', gap: space.m }}>
      {agents.map((agent) => (
        <CastMark key={agent.id} agent={agent} active={agent.id === activeId} onPress={() => onSummon(agent.id)} />
      ))}
    </View>
  )
}

function CastMark({ agent, active, onPress }: { agent: Agent; active: boolean; onPress: () => void }) {
  const tap = useTap(onPress)
  return (
    // 44 pt touch target around a 32 pt mark.
    <View gestureRecognizers={tap} layout={{ width: 44, height: 44, justifyContent: 'center', alignItems: 'center' }}>
      <View
        layout={{ width: 32, height: 32, borderWidth: active ? 2 : 1, justifyContent: 'center', alignItems: 'center' }}
        style={{
          cornerRadius: 16,
          background: hex(agent.glow, active ? 0.32 : 0.12),
          borderColor: hex(agent.glow, active ? 1 : 0.45),
        }}
      >
        <Text fontSize={14} fontWeight="bold" color={active ? night.moon : hex(agent.glow, 0.9)} numberOfLines={1} iosRenderer="core-text">
          {agent.displayName.charAt(0)}
        </Text>
      </View>
    </View>
  )
}
