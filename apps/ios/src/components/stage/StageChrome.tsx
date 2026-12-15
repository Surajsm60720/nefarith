import { useEffect } from 'react'
import { LiquidGlassView } from 'nitro-ui-glass'
import { Image, Text, View } from 'nitro-ui-renderer'
import type { AudioRoute } from 'app-talk'
import type { Agent, Notice } from '../../state'
import type { Connection } from '../../hub'
import { night, space } from '../../theme'
import { font } from '../../typeScale'
import { Face } from '../ui'
import { symbol, useTap } from './stageBits'

const amber = 0xffc163ff
const red = 0xff6b6bff

/**
 * The hub link, only when something's wrong: "Offline", "Connecting", or a way to pair again.
 * Online it says nothing (the round trip is in Settings).
 */
export function ConnectionPill({ connection, onPairAgain }: { connection: Connection; onPairAgain: () => void }) {
  const unauthorized = connection.state === 'unauthorized'
  const tap = useTap(unauthorized ? onPairAgain : undefined)
  if (connection.state === 'online' || connection.state === 'unpaired') return null
  const label = connection.state === 'offline' ? 'Offline' : unauthorized ? 'Pair again' : 'Connecting'
  return (
    <LiquidGlassView
      colorScheme="dark"
      interactive={unauthorized}
      gestureRecognizers={unauthorized ? tap : undefined}
      style={{ cornerRadius: 15 }}
      layout={{ height: 30, paddingHorizontal: space.m, justifyContent: 'center' }}
    >
      <Text {...font.button} color={unauthorized || connection.state === 'offline' ? amber : night.moon} numberOfLines={1} iosRenderer="core-text">
        {label}
      </Text>
    </LiquidGlassView>
  )
}

/**
 * A quiet sign at the top right while the phone's sound goes to AirPods or other
 * headphones. Not a button; VoiceOver hears the device's name.
 */
export function HeadphonesSign({ route }: { route: AudioRoute }) {
  if (route.kind === 'none') return null
  const airpods = route.kind === 'airpods'
  const icon = symbol(airpods ? 'airpods' : 'headphones')
  const name = route.name || (airpods ? 'AirPods' : 'Headphones')
  return (
    <View layout={{ width: 30, height: 44, justifyContent: 'center', alignItems: 'center' }}>
      {icon ? <Image image={icon} resizeMode="contain" layout={{ width: 22, height: 20 }} style={{ tintColor: 0xece9f4b3 }} /> : null}
      {/* NitroUI has no accessibility props: a transparent label carries the name for VoiceOver. */}
      <Text fontSize={1} color={0x00000000} numberOfLines={1} iosRenderer="label" layout={{ position: 'absolute', left: 0, top: 0, width: 1, height: 1 }}>
        {`${name} connected`}
      </Text>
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
  const icon = symbol(notice.kind === 'hubDown' ? 'wifi.slash' : notice.kind === 'moved' ? 'speaker.wave.2' : trouble ? 'exclamationmark.triangle.fill' : 'exclamationmark.circle.fill')
  return (
    <LiquidGlassView
      colorScheme="dark"
      gestureRecognizers={tap}
      style={{ cornerRadius: 20 }}
      layout={{ alignSelf: 'center', maxWidth: '100%', minHeight: 40, paddingHorizontal: space.l - 4, paddingVertical: space.s, flexDirection: 'row', alignItems: 'center', gap: space.s }}
    >
      {icon ? <Image image={icon} resizeMode="contain" layout={{ width: 16, height: 16 }} style={{ tintColor: trouble ? red : amber }} /> : null}
      <Text {...font.subtitle} color={night.moon} numberOfLines={2} layout={{ flexShrink: 1 }}>
        {notice.text}
      </Text>
    </LiquidGlassView>
  )
}

/**
 * Her name at the top, on glass: tap it for the five, and pick one to call her in. While you talk
 * it says Listening instead.
 */
export function NameChip({ agent, listening, open, onToggle }: { agent: Agent; listening: boolean; open: boolean; onToggle: () => void }) {
  const tap = useTap(listening ? undefined : onToggle)
  const chevron = symbol(open ? 'chevron.up' : 'chevron.down')
  return (
    <LiquidGlassView interactive={!listening} colorScheme="dark" gestureRecognizers={tap} style={{ cornerRadius: 22 }} layout={{ height: 44, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
      <Text {...font.navTitle} color={night.moon} numberOfLines={1} iosRenderer="core-text">
        {listening ? 'Listening' : agent.displayName}
      </Text>
      {!listening && chevron ? <Image image={chevron} resizeMode="contain" layout={{ width: 11, height: 11 }} style={{ tintColor: 0xece9f4bf }} /> : null}
    </LiquidGlassView>
  )
}

/** The five, under her name: her mark, her name, a check on whoever is here. */
export function CastMenu({ agents, activeId, onPick }: { agents: Agent[]; activeId: string; onPick: (id: string) => void }) {
  return (
    <LiquidGlassView colorScheme="dark" style={{ cornerRadius: 22 }} layout={{ width: 240, paddingVertical: 6 }}>
      {agents.map((agent) => (
        <CastRow key={agent.id} agent={agent} here={agent.id === activeId} onPress={() => onPick(agent.id)} />
      ))}
    </LiquidGlassView>
  )
}

function CastRow({ agent, here, onPress }: { agent: Agent; here: boolean; onPress: () => void }) {
  const tap = useTap(onPress)
  const check = symbol('checkmark')
  return (
    <View gestureRecognizers={tap} layout={{ height: 48, paddingHorizontal: 14, flexDirection: 'row', alignItems: 'center', gap: space.m }}>
      <Face agent={agent} size={28} />
      <Text {...font.row} color={night.moon} numberOfLines={1} iosRenderer="core-text" layout={{ flex: 1 }}>
        {agent.displayName}
      </Text>
      {here && check ? <Image image={check} resizeMode="contain" layout={{ width: 16, height: 16 }} style={{ tintColor: 0x6fc7c1ff }} /> : null}
    </View>
  )
}
