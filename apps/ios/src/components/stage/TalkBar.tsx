import { useRef, useState } from 'react'
import { VoiceWave } from 'app-talk'
import { LiquidGlassView } from 'nitro-ui-glass'
import { Image, TextInput, View, type TextInputRef } from 'nitro-ui-renderer'
import type { Phase } from '../../state'
import { hex, night, space } from '../../theme'
import { symbol, useTap } from './stageBits'

type Props = {
  phase: Phase
  /** A conversation is under way (hands-free), including the pause between turns. */
  conversing: boolean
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
/** The bar's height (the talk button and its ring): the stage keeps her line clear of it. */
export const TALK_BAR_HEIGHT = BUTTON + 12

/**
 * The composer and the big talk button. Empty field: tap to talk (hands-free). While she
 * listens the field becomes your voice as her listening mark (the Mac pill's wave). One tap
 * ends the conversation at any point: while you talk (what you said so far is still sent, and
 * she answers it), while she thinks or speaks, or in the pause before she listens again. With
 * text in the field the button sends it.
 */
export function TalkBar({ phase, conversing, glow, name, disabled, onTalk, onFinish, onStop, onSend }: Props) {
  const input = useRef<TextInputRef>(null)
  const [text, setText] = useState('')
  const typed = text.trim().length > 0
  const listening = phase === 'listening'
  const busy = phase === 'sending' || phase === 'thinking' || phase === 'speaking' || (phase === 'idle' && conversing)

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
  } else if (listening) {
    icon = 'stop.fill'
    action = onFinish
  } else if (busy) {
    icon = 'stop.fill'
    action = onStop
  }
  const tap = useTap(disabled && !busy && !listening ? undefined : action)
  const image = symbol(icon)

  return (
    <View layout={{ flexDirection: 'row', alignItems: 'center', gap: space.m }}>
      <LiquidGlassView colorScheme="dark" style={{ cornerRadius: 24 }} layout={{ flex: 1, height: 48, paddingHorizontal: space.l - 4, justifyContent: 'center' }}>
        {/* Kept mounted while she listens, so a half-typed message waits underneath. */}
        <View isUserInteractionEnabled={!listening} style={{ opacity: listening ? 0 : 1 }}>
          <TextInput
            ref={input}
            placeholder={`Message ${name}`}
            onTextChanged={(change) => setText(change.text)}
            layout={{ height: 44 }}
          />
        </View>
        {/* Your voice, drawn natively from the engine's mic level: no JavaScript per frame. */}
        {listening ? <VoiceWave color={glow} layout={{ position: 'absolute', left: space.l, right: space.l, top: 8, bottom: 8 }} /> : null}
      </LiquidGlassView>
      <View layout={{ width: BUTTON + 12, height: BUTTON + 12, justifyContent: 'center', alignItems: 'center' }}>
        {/* Her ring while she's with you. */}
        <View
          layout={{ position: 'absolute', left: 0, top: 0, width: BUTTON + 12, height: BUTTON + 12, borderWidth: 3 }}
          style={{
            cornerRadius: (BUTTON + 12) / 2,
            borderColor: hex(glow, 1),
            opacity: listening ? 0.55 : busy ? 0.18 : 0,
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
