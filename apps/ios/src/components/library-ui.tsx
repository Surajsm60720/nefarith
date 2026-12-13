import { useEffect, useRef, useState, type ReactNode, type Ref } from 'react'
import { LiquidGlassView } from 'nitro-ui-glass'
import { Keyboard, ScrollView, ScrollViewContent, Text, TextInput, useKeyboardInset, useSafeAreaInsets, View, type TextInputRef, type ViewRef } from 'nitro-ui-renderer'
import { night, space } from '../theme'
import { Backdrop, Icon, useOnStage, usePalette, useTap } from './ui'

/**
 * Pieces the Library, its lists and their edit sheets share, in the look of ui.tsx: glass
 * filter chips, a search field, a text field and a scrolling page under a navigation bar.
 */

/** The stack's navigation bar under the status bar. */
export const NAV_BAR = 54

/** A page pushed on the stack: the sky, then content that scrolls. Its top inset already includes the navigation bar. */
export function StackPage({ children, glow, bottom = 40 }: { children: ReactNode; glow?: string; bottom?: number }) {
  const insets = useSafeAreaInsets()
  const keyboard = useKeyboardInset()
  const her = useOnStage()
  return (
    <View layout={{ flex: 1 }}>
      <Backdrop glow={glow ?? her.glow} />
      <ScrollView layout={{ flex: 1 }} contentInsetAdjustmentBehavior="never">
        <ScrollViewContent layout={{ paddingTop: insets.top + space.m, paddingBottom: insets.bottom + keyboard + bottom, paddingHorizontal: 16, gap: space.l }}>
          {children}
        </ScrollViewContent>
      </ScrollView>
    </View>
  )
}

/** A sheet's page (a `modal` stack screen): the sky with room for its own navigation bar. */
export function SheetPage({ children }: { children: ReactNode }) {
  const keyboard = useKeyboardInset()
  const insets = useSafeAreaInsets()
  const her = useOnStage()
  return (
    <View layout={{ flex: 1 }}>
      <Backdrop glow={her.glow} />
      <ScrollView layout={{ flex: 1 }} contentInsetAdjustmentBehavior="never">
        <ScrollViewContent layout={{ paddingTop: NAV_BAR + space.l, paddingBottom: insets.bottom + keyboard + space.xl, paddingHorizontal: 16, gap: space.l }}>{children}</ScrollViewContent>
      </ScrollView>
    </View>
  )
}

/**
 * Filter chips in a row that scrolls sideways. The chosen one is filled with `tint`.
 *
 * NitroUI's layout gives a scroll view's content (and a row inside it) the scroll view's own
 * width even when the chips need more, so they overflowed without the scroll view knowing it
 * could scroll. A marker after the last chip says where they really end; once laid out, that
 * width is given to the content.
 */
export function Chips<T extends string>({
  options,
  value,
  onChange,
  tint,
  badge,
}: {
  options: { value: T; label: string }[]
  value: T
  onChange: (value: T) => void
  tint: number
  /** A count shown on one chip (Needs OK). */
  badge?: { value: T; count: number }
}) {
  const end = useRef<ViewRef>(null)
  const [width, setWidth] = useState<number | undefined>(undefined)
  const shape = `${options.map((option) => option.label).join('|')}|${value}|${badge?.count ?? 0}`
  useEffect(() => {
    // After this layout pass: the row's own width is what it needs.
    const timer = setTimeout(() => {
      try {
        const frame = end.current?.getFrame()
        // The marker sits after the last chip (and a gap); the row's side padding goes after it.
        const needed = frame ? frame.x - space.s + 16 : 0
        if (needed > 0) setWidth((current) => (current !== undefined && Math.abs(current - needed) < 0.5 ? current : needed))
      } catch {
        // Not laid out yet: the next change measures again.
      }
    }, 0)
    return () => clearTimeout(timer)
  }, [shape])
  return (
    <ScrollView layout={{ flex: 0, flexDirection: 'row', marginHorizontal: -16 }} showsHorizontalScrollIndicator={false} contentInsetAdjustmentBehavior="never">
      <ScrollViewContent layout={{ flexDirection: 'row', ...(width !== undefined ? { width } : null) }}>
        <View layout={{ flexDirection: 'row', flexShrink: 0, alignSelf: 'flex-start', gap: space.s, paddingHorizontal: 16 }}>
          {options.map((option) => (
            <Chip
              key={option.value}
              label={option.label}
              on={option.value === value}
              tint={tint}
              count={badge && badge.value === option.value && badge.count > 0 ? badge.count : undefined}
              onPress={() => onChange(option.value)}
            />
          ))}
          {/* Where the last chip ends: the row's real width. */}
          <View ref={end} layout={{ width: 0, height: 1 }} />
        </View>
      </ScrollViewContent>
    </ScrollView>
  )
}

export function Chip({ label, on, tint, count, onPress, symbol }: { label: string; on: boolean; tint: number; count?: number; onPress: () => void; symbol?: string }) {
  const palette = usePalette()
  // Choosing something ends typing: the keyboard would cover what comes next (Save, Add).
  const tap = useTap(() => {
    void Keyboard.dismiss()
    onPress()
  })
  const color = on ? 0xffffffff : palette.label
  return (
    <LiquidGlassView
      interactive
      colorScheme={on ? 'dark' : palette.glass}
      tintColor={on ? tint : palette.dark ? undefined : 0xffffff73}
      gestureRecognizers={tap}
      style={{ cornerRadius: 17 }}
      layout={{ height: 34, paddingHorizontal: 14, flexDirection: 'row', alignItems: 'center', gap: 6 }}
    >
      {symbol ? <Icon name={symbol} size={13} color={color} /> : null}
      <Text fontSize={15} fontWeight={on ? 'semibold' : 'medium'} color={color} numberOfLines={1} iosRenderer="core-text">
        {label}
      </Text>
      {count ? (
        <View layout={{ minWidth: 20, height: 20, paddingHorizontal: 6, justifyContent: 'center', alignItems: 'center' }} style={{ background: on ? 0xffffff40 : palette.danger, cornerRadius: 10 }}>
          <Text fontSize={12} fontWeight="bold" color={0xffffffff} numberOfLines={1} iosRenderer="core-text">
            {String(count)}
          </Text>
        </View>
      ) : null}
    </LiquidGlassView>
  )
}

/**
 * A glass search field with a magnifying glass. While it has text, a clear button empties it
 * and puts the keyboard away (pages here can't dismiss it by scrolling).
 */
export function SearchField({ placeholder, onChange }: { placeholder: string; onChange: (text: string) => void }) {
  const palette = usePalette()
  const input = useRef<TextInputRef>(null)
  const [typed, setTyped] = useState(false)
  const clear = useTap(() => {
    input.current?.setText('')
    setTyped(false)
    onChange('')
    void Keyboard.dismiss()
  })
  return (
    <LiquidGlassView
      colorScheme={palette.glass}
      tintColor={palette.dark ? undefined : 0xffffff73}
      style={{ cornerRadius: 22 }}
      layout={{ height: 44, flexDirection: 'row', alignItems: 'center', gap: space.s, paddingHorizontal: 14 }}
    >
      <Icon name="magnifyingglass" size={16} color={palette.secondary} />
      <TextInput
        ref={input}
        placeholder={placeholder}
        onTextChanged={(change) => {
          setTyped(change.text.length > 0)
          onChange(change.text)
        }}
        layout={{ flex: 1, height: 44 }}
      />
      {typed ? (
        <View gestureRecognizers={clear} layout={{ width: 32, height: 44, justifyContent: 'center', alignItems: 'flex-end' }}>
          <Icon name="xmark.circle.fill" size={17} color={palette.tertiary} />
        </View>
      ) : null}
    </LiquidGlassView>
  )
}

/**
 * A text field on a quiet surface. Its text follows the system appearance (NitroUI has no text
 * colour for it), so the surface does too.
 */
export function Field({
  placeholder,
  defaultValue,
  onChange,
  multiline,
  minHeight,
  inputRef,
}: {
  placeholder: string
  defaultValue?: string
  onChange: (text: string) => void
  multiline?: boolean
  minHeight?: number
  inputRef?: Ref<TextInputRef>
}) {
  const palette = usePalette()
  return (
    <TextInput
      ref={inputRef}
      key={multiline ? 'multi' : 'single'}
      multiline={multiline}
      placeholder={placeholder}
      defaultValue={defaultValue}
      onTextChanged={(change) => onChange(change.text)}
      layout={multiline ? { minHeight: minHeight ?? 140, padding: 12 } : { height: 50, paddingHorizontal: 16 }}
      style={{ background: palette.dark ? night.raised : 0xffffffff, cornerRadius: 14, cornerCurve: 'continuous', borderColor: palette.surfaceLine }}
    />
  )
}

/** A small label over a group of controls. */
export function Label({ children }: { children: string }) {
  const palette = usePalette()
  return (
    <Text fontSize={13} fontWeight="semibold" color={palette.secondary} numberOfLines={1} iosRenderer="core-text" layout={{ paddingHorizontal: space.xs }}>
      {children}
    </Text>
  )
}

/** A centred empty state inside a card. */
export function Empty({ symbol, title, text }: { symbol: string; title: string; text?: string }) {
  const palette = usePalette()
  return (
    <View layout={{ alignItems: 'center', gap: space.s, paddingVertical: space.l, paddingHorizontal: space.l }}>
      <Icon name={symbol} size={36} color={palette.tertiary} />
      <Text fontSize={17} fontWeight="semibold" color={palette.label} textAlign="center" iosRenderer="label">
        {title}
      </Text>
      {text ? (
        <Text fontSize={15} color={palette.secondary} textAlign="center" lineHeight={20} iosRenderer="label">
          {text}
        </Text>
      ) : null}
    </View>
  )
}
