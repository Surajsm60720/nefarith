import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { LiquidGlassView } from 'nitro-ui-glass'
import { GestureRecognizerState, Image, LongPressGestureRecognizer, ScrollView, ScrollViewContent, TapGestureRecognizer, Text, useColorScheme, useSafeAreaInsets, View } from 'nitro-ui-renderer'
import { ImageFactory, type Image as NativeImage } from 'nitro-ui-renderer/hybrids'
import { agentFor, useApp, type Agent } from '../state'
import { aurora, brand, hex, moonlight, night, radius, space, withAlpha } from '../theme'

/**
 * The pieces the Chats, Chat, Settings and Pair screens share, drawn like the Mac's Settings:
 * a night sky (moonlight in light mode) lit by whoever is on stage, Liquid Glass cards with
 * hairline rows, symbol tiles, and glass capsule buttons.
 */

export type Palette = {
  dark: boolean
  /** The glass's own appearance. */
  glass: 'dark' | 'light'
  label: number
  secondary: number
  tertiary: number
  line: number
  /** Links and symbols in the brand colour. */
  accent: number
  /** Fill for a prominent button. */
  tint: number
  /** A quiet surface for content that isn't glass (chat bubbles, fields). */
  surface: number
  surfaceLine: number
  danger: number
  good: number
  warn: number
}

const darkPalette: Palette = {
  dark: true,
  glass: 'dark',
  label: night.moon,
  secondary: night.moonDim,
  tertiary: withAlpha(night.moonDim, 0.6),
  line: 0xffffff17,
  accent: hex(brand.glow),
  tint: hex(brand.accent),
  surface: 0xffffff12,
  surfaceLine: 0xffffff1c,
  danger: 0xff6961ff,
  good: 0x30d158ff,
  warn: 0xffb340ff,
}

const lightPalette: Palette = {
  dark: false,
  glass: 'light',
  label: moonlight.ink,
  secondary: moonlight.inkDim,
  tertiary: withAlpha(moonlight.inkDim, 0.6),
  line: 0x1c1a2417,
  accent: hex(brand.accent),
  tint: hex(brand.accent),
  surface: 0xffffffd9,
  surfaceLine: 0x1c1a2414,
  danger: 0xd70015ff,
  good: 0x248a3dff,
  warn: 0xc93400ff,
}

/** Forces a subtree's appearance (pairing is always night, like the stage). */
const SchemeContext = createContext<'dark' | 'light' | null>(null)

export function Night({ children }: { children: ReactNode }) {
  return <SchemeContext.Provider value="dark">{children}</SchemeContext.Provider>
}

export function usePalette(): Palette {
  const forced = useContext(SchemeContext)
  const system = useColorScheme()
  return (forced ?? system) === 'dark' ? darkPalette : lightPalette
}

/** Whoever is on stage: her colour lights the sky and the page headers. */
export function useOnStage(): Agent {
  return agentFor(useApp((s) => s.activeAgentId))
}

/** Her control colour (Mac `Companion.controlTint`): Sonora's amber darkens for white text. */
export function controlTint(agent: Agent): number {
  return agent.id === 'sonora' ? hex('#9A5A12') : hex(agent.accent)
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

/** A tap, plus a long press (iOS's way to more options on a row), for `gestureRecognizers`. */
export function useTapAndHold(onTap: (() => void) | undefined, onHold: (() => void) | undefined) {
  const tap = useTap(onTap)
  const latest = useRef(onHold)
  latest.current = onHold
  return useMemo(() => {
    const hold = new LongPressGestureRecognizer()
    hold.minimumPressDuration = 0.45
    hold.onLongPress = (recognizer) => {
      if (recognizer.state === GestureRecognizerState.Began) latest.current?.()
    }
    return [...tap, hold]
  }, [tap])
}

const symbols = new Map<string, NativeImage | null>()

/** An SF Icon, loaded once. */
export function sfSymbol(name: string): NativeImage | undefined {
  if (!symbols.has(name)) {
    try {
      symbols.set(name, ImageFactory.loadFromSymbol(name))
    } catch {
      symbols.set(name, null)
    }
  }
  return symbols.get(name) ?? undefined
}

export function Icon({ name, size = 17, color }: { name: string; size?: number; color: number }) {
  const image = sfSymbol(name)
  if (!image) return null
  return <Image image={image} resizeMode="contain" layout={{ width: size, height: size }} style={{ tintColor: color }} />
}

/** A Settings tile: the symbol in white on a lit square of colour (Mac sidebar tiles). */
export function SymbolTile({ name, color, size = 30 }: { name: string; color: number; size?: number }) {
  return (
    <View
      layout={{ width: size, height: size, justifyContent: 'center', alignItems: 'center', borderWidth: 0.5 }}
      style={{
        cornerRadius: size * 0.26,
        cornerCurve: 'continuous',
        borderColor: 0xffffff33,
        background: { type: 'linear-gradient', colors: [mix(color, 0xffffffff, 0.22), color], start: { x: 0.5, y: 0 }, end: { x: 0.5, y: 1 } },
      }}
    >
      <Icon name={name} size={size * 0.56} color={0xffffffff} />
    </View>
  )
}

/** The sky behind a screen, fixed while the page scrolls. Static: drawn once per appearance and companion. */
export function Backdrop({ glow }: { glow?: string }) {
  const palette = usePalette()
  const her = glow ?? brand.glow
  const dark = palette.dark
  return (
    <View
      isUserInteractionEnabled={false}
      layout={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, overflow: 'hidden' }}
      style={{
        background: dark
          ? { type: 'linear-gradient', colors: [night.skyHigh, night.sky, night.skyLow], start: { x: 0.5, y: 0 }, end: { x: 0.5, y: 1 } }
          : { type: 'linear-gradient', colors: [moonlight.skyHigh, moonlight.skyLow], start: { x: 0.5, y: 0 }, end: { x: 0.5, y: 1 } },
      }}
    >
      {/* The aurora band across the top. */}
      <View
        layout={{ position: 'absolute', left: 0, right: 0, top: 0, height: 360 }}
        style={{
          background: {
            type: 'linear-gradient',
            colors: [hex(aurora, dark ? 0.22 : 0.1), hex(aurora, 0)],
            start: { x: 0.2, y: 0 },
            end: { x: 0.55, y: 1 },
          },
        }}
      />
      {/* Her light, high in the far corner: only the shadow of an off-screen disc shows. */}
      <View
        layout={{ position: 'absolute', right: -120, top: -900, width: 380, height: 380 }}
        style={{
          background: hex(her),
          cornerRadius: 190,
          boxShadow: [{ offsetX: 0, offsetY: 760, blurRadius: 180, color: hex(her, dark ? 0.55 : 0.5) }],
        }}
      />
      {dark ? <Stars /> : null}
    </View>
  )
}

/** A sparse, still field of stars that thins out down the screen. Same layout every launch. */
const STARS = (() => {
  let seed = 0x9e3779b9
  const next = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 0x100000000
  }
  return Array.from({ length: 34 }, () => {
    const x = next()
    const fall = next()
    const r = 0.5 + next() * 0.9
    return { left: `${Math.round(x * 1000) / 10}%` as `${number}%`, top: `${Math.round(fall * fall * 700) / 10}%` as `${number}%`, size: r * 2, alpha: (0.18 + next() * 0.5) * (1 - fall * 0.8) }
  })
})()

function Stars() {
  return (
    <>
      {STARS.map((star, index) => (
        <View
          key={index}
          layout={{ position: 'absolute', left: star.left, top: star.top, width: star.size, height: star.size }}
          style={{ background: withAlpha(night.moon, star.alpha), cornerRadius: star.size / 2 }}
        />
      ))}
    </>
  )
}

/** A page header like the Mac's Settings panes: a tile in her colour, the title, a line under it. */
export function Header({ symbol, title, subtitle, tint, trailing }: { symbol: string; title: string; subtitle?: string; tint: number; trailing?: ReactNode }) {
  const palette = usePalette()
  return (
    <View layout={{ flexDirection: 'row', alignItems: 'center', gap: space.m, paddingHorizontal: space.xs, marginTop: space.s }}>
      <SymbolTile name={symbol} color={tint} size={44} />
      <View layout={{ flex: 1, gap: 2 }}>
        <Text fontSize={28} fontWeight="bold" color={palette.label} numberOfLines={1} iosRenderer="core-text">
          {title}
        </Text>
        {subtitle ? (
          <Text fontSize={15} color={palette.secondary} numberOfLines={1} iosRenderer="core-text">
            {subtitle}
          </Text>
        ) : null}
      </View>
      {trailing}
    </View>
  )
}

/** A scrolling page on the sky, under the status bar (tab screens have no navigation bar). */
export function Page({ header, children }: { header?: ReactNode; children: ReactNode }) {
  const insets = useSafeAreaInsets()
  const her = useOnStage()
  return (
    <View layout={{ flex: 1 }}>
      <Backdrop glow={her.glow} />
      <ScrollView layout={{ flex: 1 }} contentInsetAdjustmentBehavior="never">
        <ScrollViewContent layout={{ paddingTop: insets.top + space.m, paddingBottom: insets.bottom + 96, paddingHorizontal: 16, gap: space.xl }}>
          {header}
          {children}
        </ScrollViewContent>
      </ScrollView>
    </View>
  )
}

/** A Liquid Glass card. */
export function Card({ children, padded }: { children: ReactNode; padded?: boolean }) {
  const palette = usePalette()
  return (
    <LiquidGlassView
      effect="regular"
      colorScheme={palette.glass}
      tintColor={palette.dark ? undefined : 0xffffff73}
      style={{ cornerRadius: radius.glass, cornerCurve: 'continuous' }}
      layout={{ overflow: 'hidden', ...(padded ? { padding: 16, gap: space.m } : null) }}
    >
      {children}
    </LiquidGlassView>
  )
}

export function Section({ header, footer, children }: { header?: string; footer?: ReactNode; children: ReactNode }) {
  const palette = usePalette()
  return (
    <View layout={{ gap: space.s }}>
      {header ? (
        <Text fontSize={13} fontWeight="semibold" color={palette.secondary} numberOfLines={1} iosRenderer="core-text" layout={{ paddingHorizontal: space.xs }}>
          {header}
        </Text>
      ) : null}
      <Card>{children}</Card>
      {typeof footer === 'string' ? <Footnote>{footer}</Footnote> : footer}
    </View>
  )
}

export function Footnote({ children }: { children: string }) {
  const palette = usePalette()
  return (
    <Text fontSize={13} color={palette.secondary} lineHeight={18} iosRenderer="label" layout={{ paddingHorizontal: space.xs }}>
      {children}
    </Text>
  )
}

/** One row: an optional tile, a title with a line under it, and something on the right. */
export function Row({
  icon,
  title,
  detail,
  value,
  right,
  onPress,
  onLongPress,
  chevron,
  last,
}: {
  icon?: ReactNode
  title: string
  detail?: string
  value?: string
  right?: ReactNode
  onPress?: () => void
  /** More options for this row (rename, delete). */
  onLongPress?: () => void
  chevron?: boolean
  last?: boolean
}) {
  const palette = usePalette()
  const tap = useTap(onPress)
  const tapAndHold = useTapAndHold(onPress, onLongPress)
  return (
    <View gestureRecognizers={onLongPress ? tapAndHold : onPress ? tap : undefined} layout={{ flexDirection: 'row', alignItems: 'center', minHeight: 52, paddingLeft: 16, gap: space.m }}>
      {icon}
      <View layout={{ flex: 1, flexDirection: 'row', alignItems: 'center', paddingVertical: 12, paddingRight: 16, gap: space.m }}>
        <View layout={{ flex: 1, gap: 3 }}>
          <Text fontSize={17} color={palette.label} iosRenderer="label">
            {title}
          </Text>
          {detail ? (
            <Text fontSize={14} color={palette.secondary} lineHeight={19} iosRenderer="label">
              {detail}
            </Text>
          ) : null}
        </View>
        {value ? (
          <Text fontSize={15} color={palette.secondary} numberOfLines={1} iosRenderer="core-text" layout={{ maxWidth: '50%' }}>
            {value}
          </Text>
        ) : null}
        {right}
        {chevron ? <Icon name="chevron.right" size={13} color={palette.tertiary} /> : null}
        {last ? null : <Divider inset={0} />}
      </View>
    </View>
  )
}

export function Divider({ inset = 16 }: { inset?: number }) {
  const palette = usePalette()
  return <View layout={{ position: 'absolute', left: inset, right: 0, bottom: 0, height: 0.5 }} style={{ background: palette.line }} />
}

/** An iOS-style switch (NitroUI has no native one yet). */
export function Toggle({ on, onChange, tint }: { on: boolean; onChange: (on: boolean) => void; tint?: number }) {
  const palette = usePalette()
  const tap = useTap(() => onChange(!on))
  return (
    <View
      gestureRecognizers={tap}
      layout={{ width: 51, height: 31, padding: 2, justifyContent: 'center' }}
      style={{ background: on ? (tint ?? palette.good) : palette.dark ? 0xffffff29 : 0x7878802e, cornerRadius: 15.5 }}
    >
      <View
        layout={{ width: 27, height: 27 }}
        style={{ background: 0xffffffff, cornerRadius: 13.5, translateX: on ? 20 : 0, boxShadow: [{ offsetX: 0, offsetY: 2, blurRadius: 4, color: 0x00000026 }] }}
      />
    </View>
  )
}

/**
 * A Liquid Glass capsule button. `prominent` fills it with the tint; `small` fits inside a row;
 * `destructive` writes it in red.
 */
export function Button({
  title,
  symbol,
  onPress,
  prominent,
  tint,
  disabled,
  large,
  small,
  destructive,
  iconOnly,
}: {
  /** Shown, or with `iconOnly` read by VoiceOver only (the label stays in the view, invisible). */
  title: string
  symbol?: string
  /** Just the symbol: a round button, with `title` as its spoken label. */
  iconOnly?: boolean
  onPress: () => void
  prominent?: boolean
  tint?: number
  disabled?: boolean
  large?: boolean
  small?: boolean
  destructive?: boolean
}) {
  const palette = usePalette()
  const tap = useTap(disabled ? undefined : onPress)
  // Text on glass loses its colour, so a destructive button is tinted red as a whole.
  const fill = prominent ? (tint ?? palette.tint) : destructive ? withAlpha(palette.danger, 0.22) : undefined
  const color = prominent ? 0xffffffff : destructive ? palette.danger : palette.label
  const height = large ? 52 : small ? 34 : 44
  return (
    <LiquidGlassView
      interactive={!disabled}
      // A filled button is dark glass in both modes, so its label stays white.
      colorScheme={prominent ? 'dark' : palette.glass}
      tintColor={fill}
      gestureRecognizers={tap}
      style={{ cornerRadius: height / 2, opacity: disabled ? 0.45 : 1 }}
      layout={{ height, ...(iconOnly ? { width: height } : { paddingHorizontal: small ? 14 : space.l }), flexDirection: 'row', gap: 6, justifyContent: 'center', alignItems: 'center' }}
    >
      {symbol ? <Icon name={symbol} size={small ? 14 : 17} color={color} /> : null}
      {iconOnly ? (
        // NitroUI has no accessibility props: a transparent label carries the name for VoiceOver.
        <Text fontSize={1} color={0x00000000} numberOfLines={1} iosRenderer="label" layout={{ position: 'absolute', left: 0, top: 0, width: 1, height: 1 }}>
          {title}
        </Text>
      ) : (
        <Text fontSize={small ? 15 : 17} fontWeight="semibold" color={color} numberOfLines={1} iosRenderer="core-text">
          {title}
        </Text>
      )}
    </LiquidGlassView>
  )
}

/** A small coloured dot for a status. */
export function Dot({ color, size = 8 }: { color: number; size?: number }) {
  return <View layout={{ width: size, height: size }} style={{ background: color, cornerRadius: size / 2 }} />
}

/** Numbered steps, as on the Pair screen and the Action button card. */
export function Step({ n, text, color }: { n: number; text: string; color?: number }) {
  const palette = usePalette()
  const mark = color ?? palette.accent
  return (
    <View layout={{ flexDirection: 'row', gap: space.m, alignItems: 'flex-start' }}>
      {/* Colour sits in fills, not text: text inside Liquid Glass loses its colour. */}
      <View layout={{ width: 24, height: 24, justifyContent: 'center', alignItems: 'center' }} style={{ background: mark, cornerRadius: 12 }}>
        <Text fontSize={13} fontWeight="semibold" color={palette.dark ? night.sky : 0xffffffff} numberOfLines={1} iosRenderer="core-text">
          {String(n)}
        </Text>
      </View>
      <Text fontSize={15} color={palette.label} lineHeight={21} layout={{ flex: 1 }} iosRenderer="label">
        {text}
      </Text>
    </View>
  )
}

/**
 * A companion as a disc lit in her colour with her initial in night ink (Mac `CompanionEmblem`).
 * The colour is in the fill because text inside Liquid Glass loses its colour.
 */
export function Emblem({ agent, size = 40 }: { agent: Agent; size?: number }) {
  return (
    <View
      layout={{ width: size, height: size, justifyContent: 'center', alignItems: 'center', borderWidth: 0.5 }}
      style={{
        cornerRadius: size / 2,
        borderColor: 0xffffff40,
        background: { type: 'linear-gradient', colors: [mix(hex(agent.glow), 0xffffffff, 0.25), hex(agent.glow)], start: { x: 0.5, y: 0 }, end: { x: 0.5, y: 1 } },
      }}
    >
      <Text fontSize={size * 0.44} fontWeight="bold" color={night.sky} numberOfLines={1} iosRenderer="core-text">
        {agent.displayName.slice(0, 1)}
      </Text>
    </View>
  )
}

/** A notice in a tinted box: a symbol and a line or two. */
export function Callout({ symbol, text, color }: { symbol: string; text: string; color: number }) {
  const palette = usePalette()
  return (
    <View layout={{ flexDirection: 'row', gap: space.m, alignItems: 'flex-start', padding: 14 }} style={{ background: withAlpha(color, 0.14), cornerRadius: 16, cornerCurve: 'continuous' }}>
      <Icon name={symbol} size={18} color={color} />
      <Text fontSize={15} color={palette.label} lineHeight={20} layout={{ flex: 1 }} iosRenderer="label">
        {text}
      </Text>
    </View>
  )
}

/** Blend two 0xRRGGBBAA colours; `amount` of `b`. */
function mix(a: number, b: number, amount: number): number {
  const channel = (shift: number) => Math.round(((a >>> shift) & 0xff) * (1 - amount) + ((b >>> shift) & 0xff) * amount)
  return ((channel(24) << 24) | (channel(16) << 16) | (channel(8) << 8) | (a & 0xff)) >>> 0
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


/**
 * A "tap again to …" state that drops back by itself after `ms`, so a button left armed doesn't
 * do it on a tap much later. Same shape as `useState(false)`.
 */
export function useConfirm(ms = 4000): [boolean, (next: boolean) => void] {
  const [armed, setArmed] = useState(false)
  useEffect(() => {
    if (!armed) return
    const timer = setTimeout(() => setArmed(false), ms)
    return () => clearTimeout(timer)
  }, [armed, ms])
  return [armed, setArmed]
}
