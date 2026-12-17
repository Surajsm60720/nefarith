import { VoiceWave } from 'app-talk'
import { LiquidGlassView } from 'nitro-ui-glass'
import { Image, Text, View } from 'nitro-ui-renderer'
import { hasNativeControls } from '../../native'
import { night } from '../../theme'
import { font } from '../../typeScale'
import { symbol, useTap } from './stageBits'
import { liveWordParts } from './stageText'

/**
 * While you talk: a glass card over the bottom of the stage with your words as you say them
 * (recognised on the phone; the newest two dimmer while they settle), your voice moving on her
 * colour line under them, and Stop, which sends what you said. The wave is drawn natively from
 * the mic level and stills with Reduce Motion.
 */

const SETTLING = 0xece9f473
const HINT = 0xece9f4b3
/** Four lines of your words; older lines move up out of the card. */
const WORDS_MAX = 100

export function Talking({ words, glow, onStop }: { words: string; glow: string; onStop: () => void }) {
  const tap = useTap(onStop)
  const stop = symbol('stop.fill')
  const { settled, settling } = liveWordParts(words)
  return (
    <View layout={{ paddingTop: 16, paddingBottom: 14, paddingLeft: 18, paddingRight: 16 }}>
      <LiquidGlassView colorScheme="dark" isUserInteractionEnabled={false} style={{ cornerRadius: 28, cornerCurve: 'continuous' }} layout={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 }} />
      <View isUserInteractionEnabled={false} layout={{ maxHeight: WORDS_MAX, overflow: 'hidden', justifyContent: 'flex-end' }}>
        {!settled.length ? (
          <Text {...font.section} color={SETTLING} numberOfLines={1} iosRenderer="core-text">
            Say something…
          </Text>
        ) : !settling.length ? (
          <Text {...font.section} color={night.moon} iosRenderer="label" layout={{ flexShrink: 0 }}>
            {settled.join(' ')}
          </Text>
        ) : (
          // Word by word so the dimmer two follow on the same line (a Text has one colour).
          <View layout={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 5, flexShrink: 0 }}>
            {[...settled, ...settling].map((word, index) => (
              <Text key={index} {...font.section} color={index < settled.length ? night.moon : SETTLING} numberOfLines={1} iosRenderer="core-text" layout={{ maxWidth: '100%' }}>
                {word}
              </Text>
            ))}
          </View>
        )}
      </View>
      <View isUserInteractionEnabled={false} layout={{ height: 36, marginTop: 8 }}>
        {hasNativeControls ? (
          <VoiceWave color={glow} variant="line" layout={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 }} />
        ) : (
          <VoiceWave color={glow} layout={{ position: 'absolute', left: 24, right: 24, top: 0, bottom: 0 }} />
        )}
      </View>
      <View layout={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginTop: 12 }}>
        <Text {...font.gloss} color={HINT} numberOfLines={1} iosRenderer="core-text" layout={{ flexShrink: 1 }}>
          Stop when you’re done
        </Text>
        <View gestureRecognizers={tap} layout={{ height: 40, paddingLeft: 16, paddingRight: 18, flexDirection: 'row', alignItems: 'center', gap: 7 }} style={{ background: night.moon, cornerRadius: 20 }}>
          {stop ? <Image image={stop} resizeMode="contain" layout={{ width: 12, height: 12 }} style={{ tintColor: night.sky }} /> : null}
          <Text {...font.button} color={night.sky} numberOfLines={1} iosRenderer="core-text">
            Stop
          </Text>
          <Text fontSize={1} color={0x00000000} numberOfLines={1} iosRenderer="label" layout={{ position: 'absolute', left: 0, top: 0, width: 1, height: 1 }}>
            Stop and send
          </Text>
        </View>
      </View>
    </View>
  )
}
