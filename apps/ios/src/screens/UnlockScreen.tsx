import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigation, type StackNavigationProp } from 'nitro-ui-navigation'
import { Text, View } from 'nitro-ui-renderer'
import type { RootRoutes } from '../App'
import { Chip, SheetPage } from '../components/library-ui'
import { Button, Callout, Card, controlTint, Footnote, useOnStage, usePalette } from '../components/ui'
import { Keypad, LevelMeter, PasscodeDots } from '../components/voiceBits'
import { HubError } from '../hub'
import { askPhrase, biometryName, changePasscode, faceIdReady, outcomeOf, setLockOn, unlockWithFaceId, unlockWithPasscode, unlockWithPhrase, type Phrase } from '../lock'
import { validPasscode, waitText, wrongText, type UnlockOutcome } from '../lockWords'
import { talk } from '../talk'
import { hex, space } from '../theme'

/**
 * The unlock sheet, and the passcode steps of the lock's settings. Unlock: Face ID first when
 * it's set up, the passcode pad (with tries left and the wait after too many), or saying the
 * two words the hub gives. The other modes ask for the passcode to turn Face ID on, turn the
 * lock on or off, or change the passcode. The first passcode is set on the Mac.
 */

export type UnlockMode = 'unlock' | 'faceid' | 'lock-on' | 'lock-off' | 'change'

const TITLES: Record<UnlockMode, string> = {
  unlock: 'Enter your passcode',
  faceid: 'Enter your passcode',
  'lock-on': 'Enter your passcode',
  'lock-off': 'Enter your passcode',
  change: 'Enter your passcode',
}

const LINES: Record<UnlockMode, string> = {
  unlock: 'To see your memories, reminders, notes and chats on this iPhone.',
  faceid: 'Once, so Face ID can unlock with it from now on.',
  'lock-on': 'To turn the lock on from this iPhone.',
  'lock-off': 'Your memories and reminders will show for anyone with your devices.',
  change: 'The one you use now.',
}

export function unlockTitle(mode: UnlockMode): string {
  return mode === 'faceid'
    ? `Use ${biometryName() ?? 'Face ID'}`
    : mode === 'lock-on'
      ? 'Turn the Lock On'
      : mode === 'lock-off'
        ? 'Turn the Lock Off'
        : mode === 'change'
          ? 'Change Passcode'
          : 'Unlock'
}

type Status = { kind: 'idle' } | { kind: 'busy' } | { kind: 'error'; text: string } | { kind: 'wait'; until: number }

export function UnlockScreen({ route }: { route: { params: RootRoutes['Unlock'] } }) {
  const mode = route.params?.mode ?? 'unlock'
  const palette = usePalette()
  const her = useOnStage()
  const tint = controlTint(her)
  const navigation = useNavigation<StackNavigationProp<RootRoutes>>()
  const [digits, setDigits] = useState('')
  const [status, setStatus] = useState<Status>({ kind: 'idle' })
  const [now, setNow] = useState(Date.now())
  // Changing the passcode: the current one, then the new one twice.
  const [step, setStep] = useState<'current' | 'new' | 'again'>('current')
  const kept = useRef({ current: '', next: '' })
  const [phrase, setPhrase] = useState<boolean>(false)
  const biometry = biometryName()
  const faceId = mode === 'unlock' && faceIdReady()

  const done = useCallback(() => navigation.goBack(), [navigation])

  // A wait counts down; the pad comes back when it's over.
  const waiting = status.kind === 'wait' && status.until > now
  useEffect(() => {
    if (status.kind !== 'wait') return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [status.kind])

  const show = (outcome: UnlockOutcome) => {
    switch (outcome.kind) {
      case 'unlocked':
        return true
      case 'wrong':
        setStatus({ kind: 'error', text: wrongText(outcome.triesLeft) })
        break
      case 'wait':
        setNow(Date.now())
        setStatus({ kind: 'wait', until: Date.now() + outcome.retryAfter * 1000 })
        break
      case 'voice':
      case 'failed':
        setStatus({ kind: 'error', text: outcome.message })
        break
    }
    setDigits('')
    return false
  }

  const tryFaceId = useCallback(async () => {
    setStatus({ kind: 'busy' })
    const outcome = await unlockWithFaceId()
    if (outcome.kind === 'cancelled') return setStatus({ kind: 'idle' })
    if (outcome.kind === 'wrong') {
      setStatus({ kind: 'error', text: 'Your passcode changed. Type the new one; Face ID will use it next time.' })
      return
    }
    if (show(outcome)) done()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [done])

  // Face ID first, once, when it's set up.
  const asked = useRef(false)
  useEffect(() => {
    if (!faceId || asked.current) return
    asked.current = true
    void tryFaceId()
  }, [faceId, tryFaceId])

  const submit = async (code: string) => {
    if (!validPasscode(code)) return
    setStatus({ kind: 'busy' })
    if (mode === 'change') {
      if (step === 'current') {
        kept.current.current = code
        setDigits('')
        setStep('new')
        return setStatus({ kind: 'idle' })
      }
      if (step === 'new') {
        kept.current.next = code
        setDigits('')
        setStep('again')
        return setStatus({ kind: 'idle' })
      }
      if (code !== kept.current.next) {
        setDigits('')
        setStep('new')
        return setStatus({ kind: 'error', text: 'Those didn’t match. Type the new passcode again.' })
      }
      try {
        await changePasscode(kept.current.current, code)
        return done()
      } catch (error) {
        setStep('current')
        return show(outcomeOf(error))
      }
    }
    if (mode === 'lock-on' || mode === 'lock-off') {
      try {
        await setLockOn(mode === 'lock-on', code)
        return done()
      } catch (error) {
        return show(error instanceof HubError ? outcomeOf(error) : { kind: 'failed', message: 'That didn’t work. Try again.' })
      }
    }
    const outcome = await unlockWithPasscode(code)
    if (!show(outcome)) return
    // Turning Face ID on, or typed here with Face ID on but nothing kept yet: keep it behind Face ID.
    if (mode === 'faceid' && !talk.saveBiometricPasscode(code)) {
      setStatus({ kind: 'error', text: `${biometry ?? 'Face ID'} isn’t available. Check it’s set up in the iPhone’s Settings.` })
      return
    }
    done()
  }

  const type = (digit: string) => {
    if (status.kind === 'busy' || waiting) return
    if (status.kind === 'error') setStatus({ kind: 'idle' })
    setDigits((was) => (was.length >= 8 ? was : was + digit))
  }

  const heading = mode === 'change' ? (step === 'current' ? 'Enter your passcode' : step === 'new' ? 'Enter a new passcode' : 'Type it again') : TITLES[mode]
  const line = mode === 'change' ? (step === 'current' ? LINES.change : '4 to 8 digits.') : LINES[mode]
  const note = route.params?.note

  return (
    <SheetPage>
      {phrase ? (
        <PhraseCard tint={tint} onUnlocked={done} onPasscode={() => setPhrase(false)} />
      ) : (
        <>
          <View layout={{ gap: space.xs, alignItems: 'center' }}>
            <Text fontSize={22} fontWeight="bold" color={palette.label} textAlign="center" iosRenderer="label">
              {heading}
            </Text>
            <Text fontSize={15} color={palette.secondary} textAlign="center" lineHeight={20} iosRenderer="label">
              {note ?? line}
            </Text>
          </View>
          <PasscodeDots count={digits.length} tint={hex(her.glow)} />
          <View layout={{ minHeight: 22, alignItems: 'center' }}>
            <Text fontSize={15} color={status.kind === 'error' || waiting ? palette.danger : palette.secondary} textAlign="center" iosRenderer="label">
              {waiting ? waitText(((status as { until: number }).until - now) / 1000) : status.kind === 'error' ? status.text : status.kind === 'busy' ? 'Checking…' : ''}
            </Text>
          </View>
          <Keypad
            onDigit={type}
            onDelete={() => setDigits((was) => was.slice(0, -1))}
            disabled={status.kind === 'busy' || waiting}
            extra={faceId && biometry ? { symbol: biometry === 'Touch ID' ? 'touchid' : 'faceid', label: biometry, onPress: () => void tryFaceId() } : undefined}
          />
          <Button
            title={mode === 'unlock' || mode === 'faceid' ? 'Unlock' : mode === 'change' && step !== 'again' ? 'Next' : 'Done'}
            prominent
            large
            tint={tint}
            disabled={!validPasscode(digits) || status.kind === 'busy' || waiting}
            onPress={() => void submit(digits)}
          />
          {mode === 'unlock' ? <Button title="Say the Phrase Instead" symbol="waveform" disabled={waiting} onPress={() => setPhrase(true)} /> : null}
          {mode === 'unlock' ? <Footnote>Forgot it? Reset it in the Nefarith app on your Mac.</Footnote> : null}
        </>
      )}
    </SheetPage>
  )
}

type PhraseState =
  | { kind: 'asking' }
  | { kind: 'ready'; phrase: Phrase }
  | { kind: 'listening'; phrase: Phrase }
  | { kind: 'checking'; phrase: Phrase }
  | { kind: 'failed'; text: string; phrase: Phrase | null }

/**
 * Unlocking by voice: the hub gives two words (good for a minute, one try); the owner says them.
 * Both the words and the voice must match; a voice alone never unlocks anything.
 */
function PhraseCard({ tint, onUnlocked, onPasscode }: { tint: number; onUnlocked: () => void; onPasscode: () => void }) {
  const palette = usePalette()
  const her = useOnStage()
  const [lang, setLang] = useState<'en' | 'jp' | undefined>(undefined)
  const [state, setState] = useState<PhraseState>({ kind: 'asking' })
  const [level, setLevel] = useState(0)

  const ask = useCallback(async (language?: 'en' | 'jp') => {
    setState({ kind: 'asking' })
    try {
      const phrase = await askPhrase(language)
      setLang(phrase.lang)
      setState({ kind: 'ready', phrase })
    } catch (error) {
      const text =
        error instanceof HubError && error.reason === 'no-voice'
          ? 'Set up your voice in Settings › Your voice first.'
          : error instanceof HubError
            ? error.message
            : 'Couldn’t get the words. Try again.'
      setState({ kind: 'failed', text, phrase: null })
    }
  }, [])

  useEffect(() => {
    void ask()
    return () => talk.cancelClip()
  }, [ask])

  const say = async (phrase: Phrase) => {
    setState({ kind: 'listening', phrase })
    const outcome = await unlockWithPhrase((value) => setLevel(value))
    setLevel(0)
    if (outcome.kind === 'cancelled') return setState({ kind: 'ready', phrase })
    if (outcome.kind === 'silent') return setState({ kind: 'failed', text: 'Didn’t hear anything. Try again.', phrase })
    if (outcome.kind === 'unlocked') return onUnlocked()
    // One try per phrase: any answer but a wait needs new words.
    const text = outcome.kind === 'wait' ? waitText(outcome.retryAfter) : outcome.kind === 'wrong' ? 'That didn’t sound like you. Use your passcode.' : outcome.message
    setState({ kind: 'failed', text, phrase: null })
  }

  const phrase = state.kind === 'failed' ? state.phrase : state.kind === 'asking' ? null : state.phrase
  const listening = state.kind === 'listening'

  return (
    <View layout={{ gap: space.l }}>
      <View layout={{ gap: space.xs, alignItems: 'center' }}>
        <Text fontSize={22} fontWeight="bold" color={palette.label} textAlign="center" iosRenderer="label">
          Say these words
        </Text>
        <Text fontSize={15} color={palette.secondary} textAlign="center" lineHeight={20} iosRenderer="label">
          In your normal voice, then stop. They work once, for a minute.
        </Text>
      </View>
      <Card padded>
        <View layout={{ minHeight: 120, justifyContent: 'center', alignItems: 'center', gap: space.m }}>
          <View layout={{ gap: space.xs, alignItems: 'center' }}>
            <Text fontSize={36} fontWeight="bold" color={palette.label} textAlign="center" lineHeight={44} iosRenderer="label">
              {phrase ? phrase.phrase : state.kind === 'asking' ? '…' : ' '}
            </Text>
            {/* Japanese words come with their romaji: VoiceOver reads it after them. */}
            {phrase?.reading ? (
              <Text fontSize={20} color={palette.secondary} textAlign="center" lineHeight={26} iosRenderer="label">
                {phrase.reading}
              </Text>
            ) : null}
          </View>
          <LevelMeter level={level} color={hex(her.glow)} active={listening} />
        </View>
      </Card>
      <View layout={{ minHeight: 22, alignItems: 'center' }}>
        <Text fontSize={15} color={state.kind === 'failed' ? palette.danger : palette.secondary} textAlign="center" lineHeight={20} iosRenderer="label">
          {state.kind === 'failed' ? state.text : listening ? 'Listening…' : state.kind === 'checking' ? 'Checking…' : ''}
        </Text>
      </View>
      {listening ? (
        <Button title="Done" symbol="stop.fill" prominent large tint={tint} onPress={() => talk.finishClip()} />
      ) : phrase && state.kind !== 'failed' ? (
        <Button title="Say Them" symbol="mic.fill" prominent large tint={tint} disabled={state.kind !== 'ready'} onPress={() => void say(phrase)} />
      ) : (
        <Button title="New Words" symbol="arrow.clockwise" prominent large tint={tint} disabled={state.kind === 'asking'} onPress={() => void ask(lang)} />
      )}
      <View layout={{ flexDirection: 'row', justifyContent: 'center', gap: space.s }}>
        <Chip label="English" on={lang === 'en'} tint={tint} onPress={() => void ask('en')} />
        <Chip label="Japanese" on={lang === 'jp'} tint={tint} onPress={() => void ask('jp')} />
      </View>
      <Button title="Use Passcode" symbol="circle.grid.3x3.fill" disabled={listening} onPress={onPasscode} />
      <Callout symbol="info.circle" text="A recording could sound like you, so your voice only works with words just given to this iPhone." color={palette.secondary} />
    </View>
  )
}
