import { createContext, memo, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Switch } from 'app-talk'
import { LiquidGlassView } from 'nitro-ui-glass'
import { GestureRecognizerState, Image, LongPressGestureRecognizer, ScrollView, ScrollViewContent, TapGestureRecognizer, Text, useColorScheme, useSafeAreaInsets, View } from 'nitro-ui-renderer'
import { ImageFactory, type Image as NativeImage } from 'nitro-ui-renderer/hybrids'
import { faceImage, hasNativeControls } from '../native'
import { talk } from '../talk'
import { agentFor, useApp, type Agent } from '../state'
import { brand, hex, moonlight, night, space, withAlpha } from '../theme'
import { font } from '../typeScale'

/**
 * The pieces the list screens share (Chats, Library, Settings, their sub-pages, Pair), as in
 * Final 2: a flat night background (pale in light mode), opaque grouped rows, the type scale in
 * typeScale.ts, and glass only on bars and floating buttons.
 */

export type Palette = {
  dark: boolean
  /** The glass's own appearance. */
  glass: 'dark' | 'light'
  /** The page. */
  background: number
  /** A grouped row's surface. */
  cell: number
  label: number
  secondary: number
  tertiary: number
  line: number
  /** Quiet fills: a field, a plain button. */
  fill: number
  fill2: number
  /** Links and symbols in the brand colour. */
  accent: number
  /** Fill for a prominent button, and the ink on it. */
  tint: number
  tintInk: number
  /** A quiet surface for content (fields). */
  surface: number
  surfaceLine: number
  danger: number
  good: number
  warn: number
}

const darkPalette: Palette = {
  dark: true,
  glass: 'dark',
  background: night.sky,
  cell: night.raised,
  label: night.moon,
  secondary: night.moonDim,
  tertiary: withAlpha(night.moonDim, 0.6),
  line: 0xece9f41c,
  fill: 0xece9f414,
  fill2: 0xece9f424,
  accent: hex(brand.glow),
  tint: hex(brand.glow),
  tintInk: 0x0b2423ff,
  surface: 0xece9f414,
  surfaceLine: 0xece9f41c,
  danger: 0xff6961ff,
  good: 0x30d158ff,
  warn: 0xffb340ff,
}

const lightPalette: Palette = {
  dark: false,
  glass: 'light',
  background: moonlight.skyLow,
  cell: 0xffffffff,
  label: moonlight.ink,
  secondary: moonlight.inkDim,
  tertiary: withAlpha(moonlight.inkDim, 0.6),
  line: 0x1c1a241f,
  fill: 0x1c1a240f,
  fill2: 0x1c1a241a,
  accent: hex(brand.accent),
  tint: hex(brand.accent),
  tintInk: 0xffffffff,
  surface: 0xffffffff,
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

/** Whoever is on stage. */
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

/** The page behind a list screen: flat night, or the pale page in light mode. */
export function Backdrop() {
  const palette = usePalette()
  return <View isUserInteractionEnabled={false} layout={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 }} style={{ background: palette.background }} />
}

/**
 * A top-level page's header: its buttons on a row of their own (glass, like the system's bar
 * buttons; `leading` at the left, `trailing` at the right), then the large title, and an optional
 * grey line under it ("On Studio Mac").
 */
export function Header({ title, subtitle, leading, trailing }: { title: string; subtitle?: string; leading?: ReactNode; trailing?: ReactNode }) {
  const palette = usePalette()
  return (
    <View layout={{ gap: space.s, paddingHorizontal: space.xs }}>
      {leading || trailing ? (
        <View layout={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: space.m, minHeight: 44 }}>
          <View layout={{ flexDirection: 'row', alignItems: 'center', gap: space.m }}>{leading}</View>
          <View layout={{ flexDirection: 'row', alignItems: 'center', gap: space.m }}>{trailing}</View>
        </View>
      ) : null}
      <View layout={{ gap: 0 }}>
        <Text {...font.largeTitle} color={palette.label} numberOfLines={1} iosRenderer="core-text">
          {title}
        </Text>
        {subtitle ? (
          <Text {...font.subtitle} color={palette.secondary} numberOfLines={1} iosRenderer="core-text">
            {subtitle}
          </Text>
        ) : null}
      </View>
    </View>
  )
}

/** A row's symbol: in full colour on a soft circle of the same colour (Settings). */
export function RowSymbol({ name, color, size = 30 }: { name: string; color: number; size?: number }) {
  return (
    <View layout={{ width: size, height: size, justifyContent: 'center', alignItems: 'center' }} style={{ background: withAlpha(color, 0.18), cornerRadius: size / 2 }}>
      <Icon name={name} size={Math.round(size * 0.55)} color={color} />
    </View>
  )
}

/** A scrolling page under the status bar (tab screens have no navigation bar). */
export function Page({ header, children, bottom = 96 }: { header?: ReactNode; children: ReactNode; bottom?: number }) {
  const insets = useSafeAreaInsets()
  return (
    <View layout={{ flex: 1 }}>
      <Backdrop />
      <ScrollView layout={{ flex: 1 }} contentInsetAdjustmentBehavior="never">
        <ScrollViewContent layout={{ paddingTop: insets.top + space.s, paddingBottom: insets.bottom + bottom, paddingHorizontal: 16, gap: space.xl - 4 }}>
          {header}
          {children}
        </ScrollViewContent>
      </ScrollView>
    </View>
  )
}

/** A group of rows on an opaque surface (an inset grouped list). */
export function Card({ children, padded }: { children: ReactNode; padded?: boolean }) {
  const palette = usePalette()
  return (
    <View layout={{ overflow: 'hidden', ...(padded ? { padding: 16, gap: space.m } : null) }} style={{ background: palette.cell, cornerRadius: 22, cornerCurve: 'continuous' }}>
      {children}
    </View>
  )
}

/** A section's title, in Title 3. */
export function SectionTitle({ children, trailing }: { children: string; trailing?: ReactNode }) {
  const palette = usePalette()
  return (
    <View layout={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.m, paddingHorizontal: space.xs }}>
      <Text {...font.section} color={palette.label} numberOfLines={1} iosRenderer="core-text" layout={{ flexShrink: 1 }}>
        {children}
      </Text>
      {trailing}
    </View>
  )
}

export function Section({ header, footer, children }: { header?: string; footer?: ReactNode; children: ReactNode }) {
  return (
    <View layout={{ gap: space.s }}>
      {header ? <SectionTitle>{header}</SectionTitle> : null}
      <Card>{children}</Card>
      {typeof footer === 'string' ? <Footnote>{footer}</Footnote> : footer}
    </View>
  )
}

export function Footnote({ children }: { children: string }) {
  const palette = usePalette()
  return (
    <Text {...font.gloss} color={palette.secondary} iosRenderer="label" layout={{ paddingHorizontal: space.xs }}>
      {children}
    </Text>
  )
}

/** One row: an optional face or logo, a title with a line under it, and something on the right. */
export function Row({
  icon,
  title,
  titleLines,
  detail,
  value,
  right,
  onPress,
  onLongPress,
  chevron,
  last,
  destructive,
}: {
  icon?: ReactNode
  title: string
  /** Cut a long title after this many lines. Fixed for the row's life (NitroUI can't change it in place). */
  titleLines?: number
  detail?: string
  value?: string
  right?: ReactNode
  onPress?: () => void
  /** More options for this row (rename, delete). */
  onLongPress?: () => void
  chevron?: boolean
  last?: boolean
  /** The title in red: an action that removes something. */
  destructive?: boolean
}) {
  const palette = usePalette()
  const tap = useTap(onPress)
  const tapAndHold = useTapAndHold(onPress, onLongPress)
  return (
    <View gestureRecognizers={onLongPress ? tapAndHold : onPress ? tap : undefined} layout={{ flexDirection: 'row', alignItems: 'center', minHeight: 48, paddingLeft: 16, gap: space.m }}>
      {icon}
      <View layout={{ flex: 1, flexDirection: 'row', alignItems: 'center', paddingVertical: 11, paddingRight: 16, gap: space.m }}>
        <View layout={{ flex: 1, gap: 1 }}>
          <Text {...font.row} color={destructive ? palette.danger : palette.label} numberOfLines={titleLines} iosRenderer="label">
            {title}
          </Text>
          {detail ? (
            <Text {...font.subtitle} color={palette.secondary} iosRenderer="label">
              {detail}
            </Text>
          ) : null}
        </View>
        {value ? (
          <Text {...font.row} color={palette.secondary} numberOfLines={1} iosRenderer="core-text" layout={{ maxWidth: '50%' }}>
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

/** The system switch (UISwitch); a drawn one on a build from before it. */
export function Toggle({ on, onChange, disabled }: { on: boolean; onChange: (on: boolean) => void; disabled?: boolean }) {
  if (hasNativeControls) return <Switch value={on} onChange={onChange} disabled={disabled} />
  return <DrawnToggle on={on} onChange={disabled ? () => {} : onChange} />
}

function DrawnToggle({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  const palette = usePalette()
  const tap = useTap(() => onChange(!on))
  return (
    <View gestureRecognizers={tap} layout={{ width: 51, height: 31, padding: 2, justifyContent: 'center' }} style={{ background: on ? palette.good : palette.fill2, cornerRadius: 15.5 }}>
      <View layout={{ width: 27, height: 27 }} style={{ background: 0xffffffff, cornerRadius: 13.5, translateX: on ? 20 : 0 }} />
    </View>
  )
}

/**
 * A capsule button. Plain: a quiet fill. `prominent`: filled with the tint. `glass`: Liquid Glass,
 * for buttons that float over content (the page header's). `destructive` writes it in red.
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
  glass,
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
  glass?: boolean
}) {
  const palette = usePalette()
  const tap = useTap(disabled ? undefined : onPress)
  const color = prominent ? (tint !== undefined ? 0xffffffff : palette.tintInk) : destructive ? palette.danger : palette.label
  const height = large ? 52 : small ? 34 : 44
  const layout = { height, ...(iconOnly ? { width: height } : { paddingHorizontal: small ? 14 : space.l }), flexDirection: 'row' as const, gap: 6, justifyContent: 'center' as const, alignItems: 'center' as const }
  const content = (
    <>
      {symbol ? <Icon name={symbol} size={iconOnly && !small ? 19 : small ? 14 : 17} color={color} /> : null}
      {iconOnly ? (
        // NitroUI has no accessibility props: a transparent label carries the name for VoiceOver.
        <Text fontSize={1} color={0x00000000} numberOfLines={1} iosRenderer="label" layout={{ position: 'absolute', left: 0, top: 0, width: 1, height: 1 }}>
          {title}
        </Text>
      ) : (
        <Text {...(small ? font.button : font.navTitle)} color={color} numberOfLines={1} iosRenderer="core-text">
          {title}
        </Text>
      )}
    </>
  )
  if (glass) {
    return (
      <LiquidGlassView interactive={!disabled} colorScheme={palette.glass} gestureRecognizers={tap} style={{ cornerRadius: height / 2, opacity: disabled ? 0.45 : 1 }} layout={layout}>
        {content}
      </LiquidGlassView>
    )
  }
  return (
    <View gestureRecognizers={tap} layout={layout} style={{ background: prominent ? (tint ?? palette.tint) : palette.fill2, cornerRadius: height / 2, opacity: disabled ? 0.45 : 1 }}>
      {content}
    </View>
  )
}

/** A small coloured dot for a status (a connector's health). */
export function Dot({ color, size = 8 }: { color: number; size?: number }) {
  return <View layout={{ width: size, height: size }} style={{ background: color, cornerRadius: size / 2 }} />
}

/** Numbered steps, as on the Pair screen and the Action button card. */
export function Step({ n, text, color }: { n: number; text: string; color?: number }) {
  const palette = usePalette()
  const mark = color ?? palette.accent
  return (
    <View layout={{ flexDirection: 'row', gap: space.m, alignItems: 'flex-start' }}>
      <View layout={{ width: 24, height: 24, justifyContent: 'center', alignItems: 'center' }} style={{ background: mark, cornerRadius: 12 }}>
        <Text {...font.caption} fontWeight="semibold" color={palette.dark ? night.sky : 0xffffffff} numberOfLines={1} iosRenderer="core-text">
          {String(n)}
        </Text>
      </View>
      <Text {...font.subtitle} color={palette.label} layout={{ flex: 1 }} iosRenderer="label">
        {text}
      </Text>
    </View>
  )
}

/**
 * Faces made on this phone from each companion's model (FaceMaker.swift; never in the app or the
 * repository), loaded once each and shared by every list. A `face` event says one was (re)made.
 */
const faces = new Map<string, NativeImage | null>()
const faceWatchers = new Set<() => void>()
let faceEvents: { remove(): void } | null = null

function loadFace(agentId: string) {
  const png = faceImage(agentId)
  if (!png) return
  ImageFactory.loadFromEncodedImageDataAsync(png)
    .then((image) => {
      faces.set(agentId, image)
      for (const watcher of faceWatchers) watcher()
    })
    .catch(() => undefined)
}

function useFaceImage(agentId: string): NativeImage | undefined {
  // The image lives in state (not read from the map while rendering), so the React Compiler's
  // memoising can't hold on to an empty one after it loads.
  const [image, setImage] = useState(() => faces.get(agentId) ?? undefined)
  useEffect(() => {
    const watcher = () => setImage(faces.get(agentId) ?? undefined)
    faceWatchers.add(watcher)
    if (!faceEvents) {
      faceEvents = talk.addOnEventListener((name, raw) => {
        if (name !== 'face') return
        try {
          const id = String((JSON.parse(raw) as { agentId?: unknown }).agentId ?? '')
          if (id) loadFace(id)
        } catch {
          // Not a face event we know.
        }
      })
    }
    if (!faces.has(agentId)) {
      // Marked as asked, so the other rows showing her don't load her again.
      faces.set(agentId, null)
      loadFace(agentId)
    } else {
      watcher()
    }
    return () => {
      faceWatchers.delete(watcher)
    }
  }, [agentId])
  return image
}

/**
 * A companion where a list shows a person: her face (head and shoulders) on a disc lit in her
 * colour. Until her face is made on this phone, the disc alone: her colour mark.
 */
export const Face = memo(function Face({ agent, size = 40 }: { agent: Agent; size?: number }) {
  const glow = hex(agent.glow)
  const image = useFaceImage(agent.id)
  return (
    <View
      layout={{ width: size, height: size, borderWidth: 0.5, overflow: 'hidden' }}
      style={{
        cornerRadius: size / 2,
        borderColor: 0xffffff33,
        background: { type: 'linear-gradient', colors: [mix(glow, 0xffffffff, 0.45), glow, mix(glow, 0x000000ff, 0.35)], locations: [0, 0.55, 1], start: { x: 0.25, y: 0 }, end: { x: 0.75, y: 1 } },
      }}
    >
      {image ? <Image image={image} resizeMode="cover" layout={{ width: size, height: size }} /> : null}
    </View>
  )
})

/**
 * Liquid Glass as a layer behind a control's content (a field, a capsule), not its parent: text
 * and fields inside the glass view lose their own colour. Controls and floating chrome only,
 * never list rows or content cards (DESIGN-SYSTEM.md › Glass).
 */
export function GlassBacking({ radius, scheme, tint }: { radius: number; scheme: 'dark' | 'light'; tint?: number }) {
  return (
    <LiquidGlassView
      colorScheme={scheme}
      tintColor={tint}
      isUserInteractionEnabled={false}
      style={{ cornerRadius: radius }}
      layout={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 }}
    />
  )
}

/** Two companions for a roundtable row: the speaker over the first of the rest. */
export function Duo({ first, second, size = 44 }: { first: Agent; second: Agent; size?: number }) {
  const palette = usePalette()
  const small = Math.round(size * 0.68)
  return (
    <View layout={{ width: size, height: size }}>
      <View layout={{ position: 'absolute', left: 0, top: 0 }}>
        <Face agent={first} size={small} />
      </View>
      <View layout={{ position: 'absolute', right: -2, bottom: -2, padding: 2 }} style={{ background: palette.background, cornerRadius: small / 2 + 2 }}>
        <Face agent={second} size={small} />
      </View>
    </View>
  )
}

/** A notice in a tinted box: a symbol and a line or two. */
export function Callout({ symbol, text, color }: { symbol: string; text: string; color: number }) {
  const palette = usePalette()
  return (
    <View layout={{ flexDirection: 'row', gap: space.m, alignItems: 'flex-start', padding: 14 }} style={{ background: withAlpha(color, 0.14), cornerRadius: 16, cornerCurve: 'continuous' }}>
      <Icon name={symbol} size={18} color={color} />
      <Text {...font.subtitle} color={palette.label} layout={{ flex: 1 }} iosRenderer="label">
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
