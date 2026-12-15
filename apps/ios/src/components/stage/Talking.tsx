import { VoiceWave } from 'app-talk'
import { LiquidGlassView } from 'nitro-ui-glass'
import { Image, Text, View } from 'nitro-ui-renderer'
import { hasNativeControls } from '../../native'
import { hex, night } from '../../theme'
import { font } from '../../typeScale'
import { symbol, useTap } from './stageBits'

/**
 * While you talk: your words as you say them (recognised on the phone), and her colour line
 * across the screen with your voice moving on it, the Stop button in the middle. Stop sends what
 * you said. The wave is drawn natively from the mic level and stills with Reduce Motion.
 */

/** The line, the wave and the button: their height above the bottom edge they sit on. */
export const FOOT_HEIGHT = 72

export function Talking({ words, glow, bottom, onStop }: { words: string; glow: string; bottom: number; onStop: () => void }) {
  const tap = useTap(onStop)
  const stop = symbol('stop.fill')
  return (
    <>
      {words ? (
        // Touches pass through your words to her.
        <View isUserInteractionEnabled={false} layout={{ position: 'absolute', left: 28, right: 28, bottom: bottom + FOOT_HEIGHT + 20, alignItems: 'center' }}>
          <LiquidGlassView colorScheme="dark" style={{ cornerRadius: 12 }} layout={{ paddingHorizontal: 10, paddingVertical: 4 }}>
            <Text {...font.section} color={night.moon} textAlign="center" numberOfLines={4} iosRenderer="label">
              {words}
            </Text>
          </LiquidGlassView>
        </View>
      ) : null}
      <View layout={{ position: 'absolute', left: 0, right: 0, bottom, height: FOOT_HEIGHT }}>
        <View
          isUserInteractionEnabled={false}
          layout={{ position: 'absolute', left: 0, right: 0, top: FOOT_HEIGHT / 2, height: 1 }}
          style={{
            opacity: 0.85,
            background: { type: 'linear-gradient', colors: [hex(glow, 0), hex(glow), hex(glow), hex(glow, 0)], locations: [0, 0.18, 0.82, 1], start: { x: 0, y: 0.5 }, end: { x: 1, y: 0.5 } },
          }}
        />
        {hasNativeControls ? (
          <VoiceWave color={glow} variant="line" layout={{ position: 'absolute', left: 0, right: 0, top: 14, height: 44 }} />
        ) : (
          <VoiceWave color={glow} layout={{ position: 'absolute', left: 24, right: 24, top: 14, height: 44 }} />
        )}
        <View layout={{ position: 'absolute', left: 0, right: 0, top: 4, alignItems: 'center' }}>
          <LiquidGlassView
            interactive
            colorScheme="dark"
            gestureRecognizers={tap}
            style={{ cornerRadius: 32 }}
            layout={{ width: 64, height: 64, justifyContent: 'center', alignItems: 'center' }}
          >
            <View isUserInteractionEnabled={false} layout={{ position: 'absolute', left: 0, top: 0, right: 0, bottom: 0, borderWidth: 2 }} style={{ cornerRadius: 32, borderColor: hex(glow) }} />
            {stop ? <Image image={stop} resizeMode="contain" layout={{ width: 20, height: 20 }} style={{ tintColor: hex(glow) }} /> : null}
            <Text fontSize={1} color={0x00000000} numberOfLines={1} iosRenderer="label" layout={{ position: 'absolute', left: 0, top: 0, width: 1, height: 1 }}>
              Stop and send
            </Text>
          </LiquidGlassView>
        </View>
      </View>
    </>
  )
}
