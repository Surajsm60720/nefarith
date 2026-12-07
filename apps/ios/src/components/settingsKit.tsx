import { useState, type ReactNode, type Ref } from 'react'
import { ScrollView, ScrollViewContent, Text, TextInput, useKeyboardInset, useSafeAreaInsets, View, type TextInputRef } from 'nitro-ui-renderer'
import { Backdrop, Icon, useOnStage, usePalette, useTap } from './ui'
import { space } from '../theme'

/**
 * Pieces the Settings sub-pages share (Language, Nicknames, Connectors, one connector), built
 * on the same glass cards and rows as the Settings tab.
 */

/** The stack's navigation bar under the status bar (as on the Chat screen). */
const NAV_BAR = 54

/** A scrolling page pushed on the stack: the sky, with room for the navigation bar and the keyboard. */
export function SubPage({ children }: { children: ReactNode }) {
  const insets = useSafeAreaInsets()
  const keyboard = useKeyboardInset()
  const her = useOnStage()
  return (
    <View layout={{ flex: 1 }}>
      <Backdrop glow={her.glow} />
      <ScrollView layout={{ flex: 1 }} contentInsetAdjustmentBehavior="never">
        <ScrollViewContent
          layout={{ paddingTop: insets.top + NAV_BAR + space.m, paddingBottom: Math.max(insets.bottom + 96, keyboard + space.xl), paddingHorizontal: 16, gap: space.xl }}
        >
          {children}
        </ScrollViewContent>
      </ScrollView>
    </View>
  )
}

/** A text field that sits inside a card. */
export function Field({
  defaultValue,
  placeholder,
  onChange,
  inputRef,
  maxLength,
}: {
  defaultValue: string
  placeholder?: string
  onChange: (text: string) => void
  inputRef?: Ref<TextInputRef>
  maxLength?: number
}) {
  const palette = usePalette()
  return (
    <TextInput
      ref={inputRef}
      defaultValue={defaultValue}
      placeholder={placeholder}
      onBeforeTextChange={maxLength ? (edit) => (edit.proposedText.length <= maxLength ? edit.proposedText : edit.text) : undefined}
      onTextChanged={(change) => onChange(change.text)}
      layout={{ height: 40, paddingHorizontal: space.m }}
      style={{ background: palette.dark ? 0xffffff14 : 0x7878801f, cornerRadius: 10 }}
    />
  )
}

/** A choice in a list: title, a line under it, and a checkmark on the one chosen. */
export function ChoiceRow({ title, detail, chosen, onPress, last }: { title: string; detail?: string; chosen: boolean; onPress: () => void; last?: boolean }) {
  const palette = usePalette()
  const tap = useTap(onPress)
  return (
    <View gestureRecognizers={tap} layout={{ flexDirection: 'row', alignItems: 'center', minHeight: 52, paddingLeft: 16 }}>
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
        <View layout={{ width: 22, alignItems: 'center' }}>{chosen ? <Icon name="checkmark" size={17} color={palette.accent} /> : null}</View>
        {last ? null : <View layout={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 0.5 }} style={{ background: palette.line }} />}
      </View>
    </View>
  )
}

/** A line that opens to show more ("How to change it"). */
export function Disclosure({ title, children }: { title: string; children: ReactNode }) {
  const palette = usePalette()
  const [open, setOpen] = useState(false)
  const tap = useTap(() => setOpen((was) => !was))
  return (
    <View layout={{ gap: space.m }}>
      <View gestureRecognizers={tap} layout={{ flexDirection: 'row', alignItems: 'center', gap: space.s, minHeight: 32 }}>
        <Text fontSize={15} fontWeight="semibold" color={palette.label} iosRenderer="label" layout={{ flex: 1 }}>
          {title}
        </Text>
        <Icon name={open ? 'chevron.up' : 'chevron.down'} size={13} color={palette.tertiary} />
      </View>
      {open ? children : null}
    </View>
  )
}

/** A small line in a row: a problem in red, or a quiet note. */
export function RowNote({ text, tone }: { text: string; tone?: 'problem' | 'quiet' }) {
  const palette = usePalette()
  return (
    <Text fontSize={13} color={tone === 'problem' ? palette.danger : palette.secondary} lineHeight={18} iosRenderer="label">
      {text}
    </Text>
  )
}
