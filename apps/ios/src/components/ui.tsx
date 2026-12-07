import { useMemo, useRef, type ReactNode } from 'react'
import { LiquidGlassView } from 'nitro-ui-glass'
import { ScrollView, ScrollViewContent, TapGestureRecognizer, Text, useColorScheme, useSafeAreaInsets, View } from 'nitro-ui-renderer'
import { radius, space } from '../theme'

/**
 * The pieces the settings-style screens share, drawn like iOS Settings: grouped inset
 * sections with hairline rows, system colours that follow light and dark.
 */

export type Palette = {
  background: number
  card: number
  line: number
  label: number
  secondary: number
  tertiary: number
  accent: number
  danger: number
  good: number
  warn: number
}

const light: Palette = {
  background: 0xf2f2f7ff,
  card: 0xffffffff,
  line: 0x3c3c4333,
  label: 0x000000ff,
  secondary: 0x3c3c4399,
  tertiary: 0x3c3c434d,
  accent: 0x007affff,
  danger: 0xff3b30ff,
  good: 0x34c759ff,
  warn: 0xff9500ff,
}

const dark: Palette = {
  background: 0x000000ff,
  card: 0x1c1c1eff,
  line: 0x54545899,
  label: 0xffffffff,
  secondary: 0xebebf599,
  tertiary: 0xebebf54d,
  accent: 0x0a84ffff,
  danger: 0xff453aff,
  good: 0x30d158ff,
  warn: 0xff9f0aff,
}

export function usePalette(): Palette {
  return useColorScheme() === 'dark' ? dark : light
}

/** A tap handler for `gestureRecognizers`, kept stable while `onTap` changes. */
export function useTap(onTap: (() => void) | undefined) {
  const latest = useRef(onTap)
  latest.current = onTap
  return useMemo(() => {
    const recognizer = new TapGestureRecognizer()
    recognizer.onTap = () => latest.current?.()
    return [recognizer]
  }, [])
}

/** A scrolling settings page under a large title. */
export function Page({ title, children }: { title?: string; children: ReactNode }) {
  const palette = usePalette()
  const insets = useSafeAreaInsets()
  return (
    <ScrollView layout={{ flex: 1 }} style={{ background: palette.background }} contentInsetAdjustmentBehavior="never">
      <ScrollViewContent layout={{ paddingTop: insets.top + space.s, paddingBottom: insets.bottom + space.xxl, paddingHorizontal: space.l, gap: space.xl }}>
        {title ? (
          <Text fontSize={34} fontWeight="bold" color={palette.label} numberOfLines={1} iosRenderer="core-text" layout={{ marginTop: space.s }}>
            {title}
          </Text>
        ) : null}
        {children}
      </ScrollViewContent>
    </ScrollView>
  )
}

export function Section({ header, footer, children }: { header?: string; footer?: string; children: ReactNode }) {
  const palette = usePalette()
  return (
    <View layout={{ gap: 6 }}>
      {header ? (
        <Text fontSize={13} color={palette.secondary} layout={{ paddingHorizontal: space.l }} iosRenderer="label">
          {header.toUpperCase()}
        </Text>
      ) : null}
      <View style={{ background: palette.card, cornerRadius: radius.panel - 8, cornerCurve: 'continuous' }} layout={{ overflow: 'hidden' }}>
        {children}
      </View>
      {footer ? (
        <Text fontSize={13} color={palette.secondary} layout={{ paddingHorizontal: space.l }} iosRenderer="label">
          {footer}
        </Text>
      ) : null}
    </View>
  )
}

/** One row: a title, an optional line under it, and something on the right. */
export function Row({
  title,
  detail,
  value,
  right,
  onPress,
  destructive,
  last,
}: {
  title: string
  detail?: string
  value?: string
  right?: ReactNode
  onPress?: () => void
  destructive?: boolean
  last?: boolean
}) {
  const palette = usePalette()
  const tap = useTap(onPress)
  return (
    <View gestureRecognizers={onPress ? tap : undefined} layout={{ flexDirection: 'row', alignItems: 'center', minHeight: 44, paddingLeft: space.l }}>
      <View
        layout={{ flex: 1, flexDirection: 'row', alignItems: 'center', paddingVertical: 11, paddingRight: space.l, gap: space.m }}
      >
        <View layout={{ flex: 1, gap: 2 }}>
          <Text fontSize={17} color={destructive ? palette.danger : onPress && !value && !right ? palette.accent : palette.label} iosRenderer="label">
            {title}
          </Text>
          {detail ? (
            <Text fontSize={13} color={palette.secondary} iosRenderer="label">
              {detail}
            </Text>
          ) : null}
        </View>
        {value ? (
          <Text fontSize={17} color={palette.secondary} numberOfLines={1} iosRenderer="core-text" layout={{ maxWidth: '55%' }}>
            {value}
          </Text>
        ) : null}
        {right}
      </View>
      {last ? null : <View layout={{ position: 'absolute', left: space.l, right: 0, bottom: 0, height: 0.5 }} style={{ background: palette.line }} />}
    </View>
  )
}

/** An iOS-style switch (NitroUI has no native one yet). */
export function Toggle({ on, onChange, tint }: { on: boolean; onChange: (on: boolean) => void; tint?: number }) {
  const palette = usePalette()
  const tap = useTap(() => onChange(!on))
  return (
    <View gestureRecognizers={tap} layout={{ width: 51, height: 31, padding: 2, justifyContent: 'center' }} style={{ background: on ? (tint ?? palette.good) : palette.tertiary, cornerRadius: 15.5 }}>
      <View layout={{ width: 27, height: 27 }} style={{ background: 0xffffffff, cornerRadius: 13.5, translateX: on ? 20 : 0, boxShadow: [{ offsetX: 0, offsetY: 2, blurRadius: 4, color: 0x00000026 }] }} />
    </View>
  )
}

/** A glass button; `prominent` fills it with the tint. */
export function Button({
  title,
  onPress,
  prominent,
  tint,
  disabled,
  large,
}: {
  title: string
  onPress: () => void
  prominent?: boolean
  tint?: number
  disabled?: boolean
  large?: boolean
}) {
  const palette = usePalette()
  const tap = useTap(disabled ? undefined : onPress)
  const fill = prominent ? (tint ?? palette.accent) : undefined
  return (
    <LiquidGlassView
      interactive={!disabled}
      tintColor={fill}
      gestureRecognizers={tap}
      style={{ cornerRadius: large ? 26 : 22, opacity: disabled ? 0.45 : 1 }}
      layout={{ height: large ? 52 : 44, paddingHorizontal: space.l, justifyContent: 'center', alignItems: 'center' }}
    >
      <Text fontSize={17} fontWeight="semibold" color={prominent ? 0xffffffff : palette.label} numberOfLines={1} iosRenderer="core-text">
        {title}
      </Text>
    </LiquidGlassView>
  )
}

/** A small coloured dot for a status. */
export function Dot({ color, size = 8 }: { color: number; size?: number }) {
  return <View layout={{ width: size, height: size }} style={{ background: color, cornerRadius: size / 2 }} />
}

/** "just now", "5 min ago", "yesterday", "3 Dec". */
export function relativeTime(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return ''
  const then = Date.parse(iso)
  if (Number.isNaN(then)) return ''
  const seconds = Math.max(0, Math.round((now - then) / 1000))
  if (seconds < 60) return 'just now'
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours} h ago`
  const days = Math.round(hours / 24)
  if (days === 1) return 'yesterday'
  if (days < 7) return `${days} days ago`
  const date = new Date(then)
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
  return `${date.getDate()} ${months[date.getMonth()]}`
}
