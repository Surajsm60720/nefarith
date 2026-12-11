import { useEffect, useRef, useState } from 'react'
import { useNavigation, type StackNavigationProp } from 'nitro-ui-navigation'
import { Text, View } from 'nitro-ui-renderer'
import type { RootRoutes } from '../../App'
import { SheetPage } from '../../components/library-ui'
import { Button, Callout, Card, controlTint, Icon, useOnStage, usePalette } from '../../components/ui'
import { LevelMeter } from '../../components/voiceBits'
import { enrolHeaders, LINE_SECONDS, lineResult, linesFor, type EnrolWho } from '../../lockWords'
import { emitLocal } from '../../sync'
import { talk } from '../../talk'
import { hex, space, withAlpha } from '../../theme'

/**
 * Setting up a voice, in a sheet: one line at a time, read out loud. Each is recorded on the
 * phone (about four seconds; it stops when you do), sent to the hub as an iPhone recording, and
 * kept, or asked for again when it was too short. The owner reads six lines, three English and
 * three Japanese; anyone else four.
 */

type Phase = { kind: 'ready' } | { kind: 'recording' } | { kind: 'sending' } | { kind: 'again'; note: string } | { kind: 'failed'; message: string }

export function EnrolScreen({ route }: { route: { params: RootRoutes['Enrol'] } }) {
  const who: EnrolWho = route.params.who
  const palette = usePalette()
  const her = useOnStage()
  const tint = controlTint(her)
  const navigation = useNavigation<StackNavigationProp<RootRoutes>>()
  const lines = linesFor(who)
  const [index, setIndex] = useState(0)
  const [kept, setKept] = useState<number[]>([])
  const [phase, setPhase] = useState<Phase>({ kind: 'ready' })
  const [level, setLevel] = useState(0)
  const profileId = useRef<number | null>(who.kind === 'more' ? who.profileId : null)
  const done = index >= lines.length
  const line = lines[Math.min(index, lines.length - 1)]!

  // Leaving the sheet mid-line throws the recording away.
  useEffect(() => () => talk.cancelClip(), [])

  const record = async () => {
    setPhase({ kind: 'recording' })
    let clip
    try {
      clip = await talk.recordClip(LINE_SECONDS, (value) => setLevel(value))
    } catch (error) {
      setLevel(0)
      const message = error instanceof Error ? error.message : ''
      if (/cancel/i.test(message)) return setPhase({ kind: 'ready' })
      return setPhase({ kind: 'failed', message: message || 'The microphone didn’t start.' })
    }
    setLevel(0)
    if (!clip.heard || clip.seconds < 1.5) {
      talk.discardClip(clip.path)
      return setPhase({ kind: 'again', note: 'Didn’t hear the line. Read it out, a little louder.' })
    }
    setPhase({ kind: 'sending' })
    const reply = await talk.postClip(clip.path, '/api/voice-id/samples', 'POST', JSON.stringify(enrolHeaders(who, profileId.current)))
    const result = lineResult(reply.status, reply.body)
    switch (result.kind) {
      case 'kept':
        profileId.current = result.profileId
        setKept((was) => [...was, index])
        setIndex((was) => was + 1)
        setPhase({ kind: 'ready' })
        emitLocal('voices')
        break
      case 'again':
        setPhase({ kind: 'again', note: result.note })
        break
      case 'locked':
        setPhase({ kind: 'failed', message: 'Unlock, then read the line again.' })
        navigation.push('Unlock', { mode: 'unlock', note: 'Unlock to change voices.' })
        break
      case 'failed':
        setPhase({ kind: 'failed', message: result.message })
        break
    }
  }

  const name = who.kind === 'owner' ? null : who.name
  const title = done ? (name ? `${name}’s voice` : 'Your voice') : `Line ${index + 1} of ${lines.length}`
  const recording = phase.kind === 'recording'
  const status = done
    ? who.kind === 'owner'
      ? 'Done. She’ll know it’s you.'
      : who.kind === 'guest'
        ? `Done. She’ll know ${who.name}.`
        : 'Added. She’ll know you a little better.'
    : phase.kind === 'recording'
      ? 'Listening… read the line, then pause.'
      : phase.kind === 'sending'
        ? 'Checking…'
        : phase.kind === 'again'
          ? phase.note
          : phase.kind === 'failed'
            ? phase.message
            : index > 0
              ? 'Kept. Next line.'
              : who.kind === 'guest'
                ? `Hand the phone to ${who.name}. Press Record, then read the line out.`
                : 'Press Record, then read the line out.'

  return (
    <SheetPage>
      <View layout={{ gap: space.m, alignItems: 'center' }}>
        <Text fontSize={22} fontWeight="bold" color={palette.label} textAlign="center" iosRenderer="label">
          {title}
        </Text>
        <LineDots count={lines.length} index={index} kept={kept} again={phase.kind === 'again'} tint={hex(her.glow)} />
      </View>

      <Card padded>
        <View layout={{ minHeight: 150, justifyContent: 'center', alignItems: 'center', gap: space.l }}>
          {done ? (
            <Icon name="checkmark.circle.fill" size={56} color={palette.good} />
          ) : (
            <View layout={{ gap: space.xs, alignItems: 'center' }}>
              <Text fontSize={26} fontWeight="semibold" color={palette.label} textAlign="center" lineHeight={34} iosRenderer="label">
                {line.text}
              </Text>
              {/* The romaji, under a Japanese line: VoiceOver reads it after the line. */}
              {line.reading ? (
                <Text fontSize={17} color={palette.secondary} textAlign="center" lineHeight={22} iosRenderer="label">
                  {line.reading}
                </Text>
              ) : null}
            </View>
          )}
          {done ? null : <LevelMeter level={level} color={hex(her.glow)} active={recording} />}
        </View>
      </Card>

      <Text
        fontSize={15}
        color={phase.kind === 'failed' ? palette.danger : phase.kind === 'again' ? palette.warn : palette.secondary}
        textAlign="center"
        lineHeight={20}
        iosRenderer="label"
      >
        {status}
      </Text>

      {done ? (
        <Button title="Done" prominent large tint={tint} onPress={() => navigation.goBack()} />
      ) : recording ? (
        <Button title="Stop" symbol="stop.fill" prominent large tint={tint} onPress={() => talk.finishClip()} />
      ) : (
        <Button
          title={phase.kind === 'again' || phase.kind === 'failed' ? 'Try Again' : 'Record'}
          symbol="mic.fill"
          prominent
          large
          tint={tint}
          disabled={phase.kind === 'sending'}
          onPress={() => void record()}
        />
      )}
      {!done && index === 0 && phase.kind !== 'recording' ? (
        <Callout
          symbol="info.circle"
          text={who.kind === 'owner' ? 'Somewhere quiet, in your normal voice. About half a minute in all.' : 'Somewhere quiet, in a normal voice.'}
          color={palette.secondary}
        />
      ) : null}
      {!done && kept.length > 0 && phase.kind !== 'recording' ? (
        <Text fontSize={13} color={palette.tertiary} textAlign="center" iosRenderer="label">
          {`Stopping now keeps the ${kept.length === 1 ? 'line' : `${kept.length} lines`} read so far.`}
        </Text>
      ) : null}
    </SheetPage>
  )
}

/** One dot per line: kept (filled), the one being read (ringed, amber when it needs another go), to come. */
function LineDots({ count, index, kept, again, tint }: { count: number; index: number; kept: number[]; again: boolean; tint: number }) {
  const palette = usePalette()
  return (
    <View layout={{ flexDirection: 'row', gap: space.s, alignItems: 'center' }}>
      {Array.from({ length: count }, (_, i) => {
        const isKept = kept.includes(i)
        const current = i === index
        return (
          <View
            key={i}
            layout={{ width: current ? 22 : 10, height: 10, borderWidth: current ? 1.5 : 0 }}
            style={{
              cornerRadius: 5,
              borderColor: again ? palette.warn : tint,
              background: isKept ? tint : current ? withAlpha(again ? palette.warn : tint, 0.25) : withAlpha(palette.secondary, 0.25),
            }}
          />
        )
      })}
    </View>
  )
}
