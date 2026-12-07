import { useRef, useState } from 'react'
import { LiquidGlassView } from 'nitro-ui-glass'
import { Image, TextInput, View, type TextInputRef } from 'nitro-ui-renderer'
import type { Phase } from '../../state'
import { hex, night, space } from '../../theme'
import { symbol, useTap } from './stageBits'

type Props = {
  phase: Phase
  /** Mic level 0..1 while listening. */
  level: number
  /** Her colour on the night stage. */
  glow: string
  name: string
  disabled: boolean
  onTalk: () => void
  onFinish: () => void
  onStop: () => void
  onSend: (text: string) => void
}

const BUTTON = 60

/**
 * The composer and the big talk button. Empty field: tap to talk (hands-free); while you talk
 * the ring follows your voice and a tap sends now; while she thinks or speaks a tap stops her.
 * With text in the field the button sends it.
 */
export function TalkBar({ phase, level, glow, name, disabled, onTalk, onFinish, onStop, onSend }: Props) {
  const input = useRef<TextInputRef>(null)
  const [text, setText] = useState('')
  const typed = text.trim().length > 0
  const busy = phase === 'sending' || phase === 'thinking' || phase === 'speaking'

  let icon = 'mic.fill'
  let action = onTalk
  if (typed) {
    icon = 'arrow.up'
    action = () => {
      onSend(text)
      input.current?.setText('')
      input.current?.blur()
      setText('')
    }
  } else if (phase === 'listening') {
    icon = 'arrow.up'
    action = onFinish
  } else if (busy) {
    icon = 'stop.fill'
    action = onStop
  }
  const tap = useTap(disabled && !busy && phase !== 'listening' ? undefined : action)
  const listening = phase === 'listening'
  const image = symbol(icon)

  return (
    <View layout={{ flexDirection: 'row', alignItems: 'center', gap: space.m }}>
      <LiquidGlassView colorScheme="dark" style={{ cornerRadius: 24 }} layout={{ flex: 1, height: 48, paddingHorizontal: space.l - 4, justifyContent: 'center' }}>
        <TextInput
          ref={input}
          placeholder={`Message ${name}`}
          onTextChanged={(change) => setText(change.text)}
          layout={{ height: 44 }}
        />
      </LiquidGlassView>
      <View layout={{ width: BUTTON + 12, height: BUTTON + 12, justifyContent: 'center', alignItems: 'center' }}>
        {/* Your voice, as the ring's brightness (no motion, so it suits Reduce Motion too). */}
        <View
          layout={{ position: 'absolute', left: 0, top: 0, width: BUTTON + 12, height: BUTTON + 12, borderWidth: 3 }}
          style={{
            cornerRadius: (BUTTON + 12) / 2,
            borderColor: hex(glow, 1),
            opacity: listening ? 0.25 + Math.min(1, level * 2.5) * 0.75 : busy ? 0.18 : 0,
          }}
        />
        <LiquidGlassView
          colorScheme="dark"
          interactive
          tintColor={hex(glow, listening || typed ? 0.75 : 0.4)}
          gestureRecognizers={tap}
          style={{ cornerRadius: BUTTON / 2, opacity: disabled && !busy && !listening ? 0.5 : 1 }}
          layout={{ width: BUTTON, height: BUTTON, justifyContent: 'center', alignItems: 'center' }}
        >
          {image ? <Image image={image} resizeMode="contain" layout={{ width: 24, height: 24 }} style={{ tintColor: night.moon }} /> : null}
        </LiquidGlassView>
      </View>
    </View>
  )
}
