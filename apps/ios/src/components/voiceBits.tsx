import { useMemo } from 'react'
import { LiquidGlassView } from 'nitro-ui-glass'
import { Text, View } from 'nitro-ui-renderer'
import { space, withAlpha } from '../theme'
import { Icon, usePalette, useTap } from './ui'

/**
 * Pieces the unlock sheet and the voice set-up share: a live mic meter, the passcode dots and a
 * number pad (NitroUI has no secure field that shows dots for a passcode, and a pad needs no keyboard).
 */

/** The mic level as a row of bars, filled up to `level` (0...1), in `color`. */
export function LevelMeter({ level, color, active }: { level: number; color: number; active: boolean }) {
  const palette = usePalette()
  const bars = 24
  const lit = Math.round(Math.min(1, Math.max(0, level)) * bars)
  return (
    <View layout={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 3, height: 28 }}>
      {Array.from({ length: bars }, (_, index) => {
        // Taller in the middle, like a voice.
        const shape = 0.35 + 0.65 * Math.sin(((index + 0.5) / bars) * Math.PI)
        const on = active && index < lit
        return (
          <View
            key={index}
            layout={{ width: 4, height: Math.max(4, Math.round(28 * shape)) }}
            style={{ background: on ? color : withAlpha(palette.secondary, active ? 0.28 : 0.16), cornerRadius: 2 }}
          />
        )
      })}
    </View>
  )
}

/** The digits typed so far, as dots: filled for each typed, hollow up to four. */
export function PasscodeDots({ count, tint }: { count: number; tint: number }) {
  const palette = usePalette()
  const shown = Math.max(4, count)
  return (
    <View layout={{ flexDirection: 'row', justifyContent: 'center', gap: 14, height: 16, alignItems: 'center' }}>
      {Array.from({ length: shown }, (_, index) => (
        <View
          key={index}
          layout={{ width: 13, height: 13, borderWidth: 1.5 }}
          style={{ cornerRadius: 6.5, borderColor: index < count ? tint : palette.secondary, background: index < count ? tint : 0x00000000 }}
        />
      ))}
    </View>
  )
}

/** A phone-style number pad. `extra` sits left of 0 (Face ID); delete sits right of it. */
export function Keypad({
  onDigit,
  onDelete,
  disabled,
  extra,
}: {
  onDigit: (digit: string) => void
  onDelete: () => void
  disabled?: boolean
  extra?: { symbol: string; label: string; onPress: () => void }
}) {
  const rows = useMemo(
    () => [
      ['1', '2', '3'],
      ['4', '5', '6'],
      ['7', '8', '9'],
    ],
    [],
  )
  return (
    <View layout={{ gap: space.m, alignItems: 'center' }}>
      {rows.map((row) => (
        <View key={row[0]} layout={{ flexDirection: 'row', gap: space.l }}>
          {row.map((digit) => (
            <Key key={digit} label={digit} disabled={disabled} onPress={() => onDigit(digit)} />
          ))}
        </View>
      ))}
      <View layout={{ flexDirection: 'row', gap: space.l }}>
        {extra ? <Key symbol={extra.symbol} label={extra.label} plain onPress={extra.onPress} /> : <View layout={{ width: 72, height: 72 }} />}
        <Key label="0" disabled={disabled} onPress={() => onDigit('0')} />
        <Key symbol="delete.left" label="Delete" plain disabled={disabled} onPress={onDelete} />
      </View>
    </View>
  )
}

function Key({ label, symbol, onPress, disabled, plain }: { label: string; symbol?: string; onPress: () => void; disabled?: boolean; plain?: boolean }) {
  const palette = usePalette()
  const tap = useTap(disabled ? undefined : onPress)
  const content = symbol ? (
    <>
      <Icon name={symbol} size={26} color={palette.label} />
      {/* NitroUI has no accessibility props: a transparent label carries the name for VoiceOver. */}
      <Text fontSize={1} color={0x00000000} numberOfLines={1} iosRenderer="label" layout={{ position: 'absolute', left: 0, top: 0, width: 1, height: 1 }}>
        {label}
      </Text>
    </>
  ) : (
    <Text fontSize={32} fontWeight="regular" color={palette.label} numberOfLines={1} iosRenderer="core-text">
      {label}
    </Text>
  )
  if (plain) {
    return (
      <View gestureRecognizers={tap} layout={{ width: 72, height: 72, justifyContent: 'center', alignItems: 'center' }} style={{ opacity: disabled ? 0.35 : 1 }}>
        {content}
      </View>
    )
  }
  return (
    <LiquidGlassView
      interactive={!disabled}
      colorScheme={palette.glass}
      tintColor={palette.dark ? undefined : 0xffffff73}
      gestureRecognizers={tap}
      style={{ cornerRadius: 36, opacity: disabled ? 0.35 : 1 }}
      layout={{ width: 72, height: 72, justifyContent: 'center', alignItems: 'center' }}
    >
      {content}
    </LiquidGlassView>
  )
}
