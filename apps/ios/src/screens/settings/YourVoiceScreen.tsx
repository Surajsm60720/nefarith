import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { useNavigation, type StackNavigationProp } from 'nitro-ui-navigation'
import { ScrollView, ScrollViewContent, Text, View } from 'nitro-ui-renderer'
import type { RootRoutes } from '../../App'
import { Chip } from '../../components/library-ui'
import { Field, SubPage } from '../../components/settingsKit'
import { Button, Callout, controlTint, Row, Section, SymbolTile, Toggle, useOnStage, usePalette } from '../../components/ui'
import { HubError, hubFetch, hubJson } from '../../hub'
import { biometryName, faceIdReady, loadVoices, lockNow, setIdleMinutes, setLockOn, useLock } from '../../lock'
import { IDLE_CHOICES, isLocked, minutesText, samplesText, untilText, type VoiceProfile, type VoiceStatus } from '../../lockWords'
import { useApp } from '../../state'
import { emitLocal, useHubVersion } from '../../sync'
import { talk } from '../../talk'
import { hex, space } from '../../theme'

/**
 * Settings › Your voice: her knowing the owner's voice (and others'), the lock on memories,
 * reminders, notes and chats, and talking over her. Shared with the Mac and the web through the
 * hub, except Face ID and talking over her, which are this iPhone's own.
 */

const TILE = {
  voice: hex('#FF375F'),
  guest: hex('#64D2FF'),
  lock: hex('#5E5CE6'),
  faceId: hex('#30D158'),
  talkOver: hex('#FF9F0A'),
}

type Load = { kind: 'loading' } | { kind: 'ready'; status: VoiceStatus } | { kind: 'failed'; message: string }

export function YourVoiceScreen() {
  const palette = usePalette()
  const her = useOnStage()
  const tint = controlTint(her)
  const navigation = useNavigation<StackNavigationProp<RootRoutes>>()
  const online = useApp((s) => s.connection.state === 'online')
  const version = useHubVersion(['voices'])
  const [load, setLoad] = useState<Load>({ kind: 'loading' })
  const [problem, setProblem] = useState('')

  const reload = useCallback(async () => {
    try {
      setLoad({ kind: 'ready', status: await loadVoices() })
    } catch (error) {
      setLoad((was) => (was.kind === 'ready' ? was : { kind: 'failed', message: error instanceof HubError ? error.message : 'Couldn’t load your voices.' }))
    }
  }, [])
  useEffect(() => {
    if (online) void reload()
  }, [online, reload, version])
  // Back from a sheet (a voice read, an unlock): read again.
  useEffect(() => navigation.addListener('focus', () => void reload()), [navigation, reload])

  const unlockFirst = (note: string) => navigation.push('Unlock', { mode: 'unlock', note })

  /** A change to voices; a 423 asks to unlock first. */
  const change = async (work: () => Promise<unknown>) => {
    setProblem('')
    try {
      await work()
      emitLocal('voices')
    } catch (error) {
      if (error instanceof HubError && error.locked) return unlockFirst('Unlock to change voices.')
      setProblem(error instanceof HubError ? error.message : 'That didn’t work. Try again.')
    }
  }

  if (load.kind !== 'ready') {
    return (
      <SubPage>
        {load.kind === 'failed' ? (
          <View layout={{ gap: space.m }}>
            <Callout symbol="wifi.exclamationmark" text={load.message} color={palette.warn} />
            <Button title="Try Again" symbol="arrow.clockwise" onPress={() => void reload()} />
          </View>
        ) : (
          <Text fontSize={15} color={palette.secondary} iosRenderer="label">
            {online ? 'Loading…' : 'Shown when your Mac is reachable.'}
          </Text>
        )}
      </SubPage>
    )
  }

  const status = load.status
  const owner = status.profiles.find((profile) => profile.role === 'owner') ?? null
  const guests = status.profiles.filter((profile) => profile.role === 'guest')
  const modelNote = status.model.ready
    ? null
    : status.model.status === 'loading'
      ? 'The voice model is loading on your Mac. Recording works once it’s ready.'
      : 'The voice model isn’t running on your Mac. Start Voices there to record.'

  return (
    <SubPage>
      {problem ? <Callout symbol="exclamationmark.triangle.fill" text={problem} color={palette.warn} /> : null}
      {modelNote ? <Callout symbol="waveform.badge.exclamationmark" text={modelNote} color={palette.warn} /> : null}

      <Section
        header="Your voice"
        footer="She’ll be relaxed with you and a little more formal with others. A recording could sound like you, so your voice alone never unlocks anything."
      >
        {owner ? (
          <VoiceRow
            profile={owner}
            tile={<SymbolTile name="person.wave.2.fill" color={TILE.voice} />}
            onMore={() => navigation.push('Enrol', { who: { kind: 'more', profileId: owner.id, name: owner.name } })}
            onRename={(name) => change(() => hubJson(`/api/voice-id/profiles/${owner.id}`, { method: 'PATCH', body: { name } }))}
            onRemove={() => change(() => hubFetch(`/api/voice-id/profiles/${owner.id}`, { method: 'DELETE' }))}
            last
          />
        ) : (
          <Row
            icon={<SymbolTile name="person.wave.2.fill" color={TILE.voice} />}
            title="Recognise my voice"
            detail="Read six short lines out loud: three in English, three in Japanese. About half a minute, somewhere quiet."
            right={<Button title="Set Up" small prominent tint={tint} disabled={!status.model.ready} onPress={() => navigation.push('Enrol', { who: { kind: 'owner' } })} />}
            last
          />
        )}
      </Section>

      <OtherVoices guests={guests} canRecord={status.model.ready} onChange={change} />

      <LockSection status={status} onProblem={setProblem} />

      <TalkOverSection />
    </SubPage>
  )
}

/** One voice: its name and recordings; tap to rename, read more lines, or remove. */
function VoiceRow({
  profile,
  tile,
  onMore,
  onRename,
  onRemove,
  last,
}: {
  profile: VoiceProfile
  tile: ReactNode
  onMore?: () => void
  onRename: (name: string) => Promise<void>
  onRemove: () => Promise<void>
  last?: boolean
}) {
  const palette = usePalette()
  const [open, setOpen] = useState(false)
  const [name, setName] = useState(profile.name)
  const [confirm, setConfirm] = useState(false)
  const trimmed = name.trim()
  return (
    <View>
      <Row icon={tile} title={profile.name} detail={samplesText(profile.samples)} chevron onPress={() => setOpen((was) => !was)} last={last && !open} />
      {open ? (
        <View layout={{ paddingHorizontal: 16, paddingBottom: 16, gap: space.m }}>
          <Field defaultValue={profile.name} placeholder="Name" maxLength={64} onChange={setName} />
          <View layout={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.s }}>
            <Button title="Save Name" small disabled={!trimmed || trimmed === profile.name} onPress={() => void onRename(trimmed).then(() => setOpen(false))} />
            {onMore ? <Button title="Read More Lines" symbol="mic.fill" small onPress={onMore} /> : null}
            <Button title={confirm ? 'Tap Again to Remove' : 'Remove'} symbol="trash" small destructive onPress={() => (confirm ? void onRemove() : setConfirm(true))} />
          </View>
          {confirm ? (
            <Text fontSize={13} color={palette.secondary} lineHeight={18} iosRenderer="label">
              She’ll stop knowing this voice. Chats stay.
            </Text>
          ) : null}
        </View>
      ) : null}
    </View>
  )
}

function OtherVoices({ guests, canRecord, onChange }: { guests: VoiceProfile[]; canRecord: boolean; onChange: (work: () => Promise<unknown>) => Promise<void> }) {
  const palette = usePalette()
  const her = useOnStage()
  const navigation = useNavigation<StackNavigationProp<RootRoutes>>()
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState('')
  const [confirmAll, setConfirmAll] = useState(false)
  const trimmed = name.trim()
  return (
    <Section header="Other voices" footer="She’ll know them by name and stay a little more formal with them. Four short lines each.">
      {guests.map((guest) => (
        <VoiceRow
          key={guest.id}
          profile={guest}
          tile={<SymbolTile name="person.fill" color={TILE.guest} />}
          onRename={(next) => onChange(() => hubJson(`/api/voice-id/profiles/${guest.id}`, { method: 'PATCH', body: { name: next } }))}
          onRemove={() => onChange(() => hubFetch(`/api/voice-id/profiles/${guest.id}`, { method: 'DELETE' }))}
        />
      ))}
      {adding ? (
        <View layout={{ padding: 16, gap: space.m }}>
          <Text fontSize={15} fontWeight="semibold" color={palette.label} iosRenderer="label">
            Who’s this voice?
          </Text>
          <Field defaultValue="" placeholder="Their name" maxLength={64} onChange={setName} />
          <View layout={{ flexDirection: 'row', gap: space.s }}>
            <Button
              title="Next"
              small
              prominent
              tint={controlTint(her)}
              disabled={!trimmed || !canRecord}
              onPress={() => {
                setAdding(false)
                navigation.push('Enrol', { who: { kind: 'guest', name: trimmed } })
              }}
            />
            <Button title="Cancel" small onPress={() => setAdding(false)} />
          </View>
        </View>
      ) : (
        <Row
          icon={<SymbolTile name="person.badge.plus" color={TILE.guest} />}
          title={guests.length ? 'Add another voice' : 'Add someone you live with'}
          chevron
          onPress={canRecord ? () => setAdding(true) : undefined}
          last={guests.length === 0}
        />
      )}
      {guests.length ? (
        <View layout={{ padding: 16, gap: space.s }}>
          <Button
            title={confirmAll ? 'Tap Again to Delete All Voice Data' : 'Delete All Voice Data'}
            symbol="trash"
            small
            destructive
            prominent={confirmAll}
            tint={confirmAll ? palette.danger : undefined}
            onPress={() => (confirmAll ? void onChange(() => hubFetch('/api/voice-id', { method: 'DELETE' })).then(() => setConfirmAll(false)) : setConfirmAll(true))}
          />
        </View>
      ) : null}
    </Section>
  )
}

/** The lock: on or off, unlocked here or not, how long until it locks again, the passcode, Face ID. */
function LockSection({ status, onProblem }: { status: VoiceStatus; onProblem: (text: string) => void }) {
  const palette = usePalette()
  const her = useOnStage()
  const navigation = useNavigation<StackNavigationProp<RootRoutes>>()
  const lock = useLock() ?? status.lock
  const locked = isLocked(lock)
  const biometry = biometryName()
  const [faceId, setFaceId] = useState(() => faceIdReady())
  useEffect(() => navigation.addListener('focus', () => setFaceId(faceIdReady())), [navigation])
  const [busy, setBusy] = useState(false)

  const turn = async (on: boolean) => {
    onProblem('')
    setBusy(true)
    try {
      await setLockOn(on)
    } catch (error) {
      // From a phone, on (while locked) and off need the passcode typed again.
      if (error instanceof HubError && error.locked) navigation.push('Unlock', { mode: on ? 'lock-on' : 'lock-off' })
      else onProblem(error instanceof HubError ? error.message : 'That didn’t work. Try again.')
    } finally {
      setBusy(false)
    }
  }

  const idle = async (minutes: number) => {
    try {
      await setIdleMinutes(minutes)
    } catch (error) {
      if (error instanceof HubError && error.locked) navigation.push('Unlock', { mode: 'unlock', note: 'Unlock to change this.' })
    }
  }

  const faceIdToggle = (on: boolean) => {
    if (on) return navigation.push('Unlock', { mode: 'faceid' })
    talk.forgetBiometricPasscode()
    setFaceId(false)
  }

  const choices = IDLE_CHOICES.includes(lock.idleMinutes) ? IDLE_CHOICES : [...IDLE_CHOICES, lock.idleMinutes].sort((a, b) => a - b)
  const until = untilText(lock)

  return (
    <Section header="Lock" footer="This keeps things private from people nearby. It doesn’t protect against apps on your Mac: any app running there can act as the Nefarith app.">
      <Row
        icon={<SymbolTile name="lock.fill" color={TILE.lock} />}
        title="Lock memories and reminders"
        detail={
          lock.hasPasscode
            ? 'People with you can still chat with her, but can’t see or change your memories, notes, reminders, chats or settings.'
            : 'Set your passcode in the Nefarith app on your Mac first.'
        }
        right={lock.hasPasscode ? <Toggle on={lock.on} onChange={(on) => (busy ? undefined : void turn(on))} /> : undefined}
        last={!lock.on && !lock.hasPasscode}
      />
      {lock.on ? (
        <Row
          icon={<SymbolTile name={locked ? 'lock.fill' : 'lock.open.fill'} color={locked ? hex('#8E8E93') : TILE.faceId} />}
          title={locked ? 'Locked' : 'Unlocked on this iPhone'}
          detail={until ?? undefined}
          right={
            locked ? (
              <Button title="Unlock" small prominent tint={controlTint(her)} onPress={() => navigation.push('Unlock', { mode: 'unlock' })} />
            ) : (
              <Button title="Lock Now" symbol="lock.fill" small onPress={() => void lockNow()} />
            )
          }
        />
      ) : null}
      {lock.on ? (
        <View layout={{ paddingLeft: 16, paddingVertical: 12, gap: space.s }}>
          <Text fontSize={17} color={palette.label} iosRenderer="label">
            Lock again after
          </Text>
          <ScrollView layout={{ flex: 0, flexDirection: 'row' }} showsHorizontalScrollIndicator={false} contentInsetAdjustmentBehavior="never">
            <ScrollViewContent layout={{ flexDirection: 'row', flexShrink: 0, gap: space.s, paddingRight: 16 }}>
              {choices.map((minutes) => (
                <Chip
                  key={minutes}
                  label={minutesText(minutes)}
                  on={minutes === lock.idleMinutes}
                  tint={controlTint(her)}
                  onPress={() => (locked ? navigation.push('Unlock', { mode: 'unlock', note: 'Unlock to change this.' }) : void idle(minutes))}
                />
              ))}
            </ScrollViewContent>
          </ScrollView>
          <Text fontSize={13} color={palette.secondary} iosRenderer="label">
            {locked ? 'Unlock to change this.' : 'Counted from the last thing you did on this iPhone.'}
          </Text>
        </View>
      ) : null}
      {lock.hasPasscode ? (
        <Row
          icon={<SymbolTile name="circle.grid.3x3.fill" color={hex('#8E8E93')} />}
          title="Passcode"
          detail="4 to 8 digits, the same on all your devices."
          right={<Button title="Change" small onPress={() => navigation.push('Unlock', { mode: 'change' })} />}
          last={!biometry}
        />
      ) : null}
      {lock.hasPasscode && biometry ? (
        <Row
          icon={<SymbolTile name={biometry === 'Touch ID' ? 'touchid' : 'faceid'} color={TILE.faceId} />}
          title={`Unlock with ${biometry}`}
          detail={`Your passcode is kept on this iPhone behind ${biometry}.`}
          right={<Toggle on={faceId} onChange={faceIdToggle} />}
          last
        />
      ) : null}
    </Section>
  )
}

/** "Talk over her to interrupt": this iPhone's own (the Mac and the web have theirs). */
function TalkOverSection() {
  const [prefs, setPrefs] = useState(() => talk.talkOverPrefs())
  const update = (next: { on: boolean; speaker: boolean; bluetooth: boolean }) => {
    talk.setTalkOverPrefs(next)
    setPrefs(next)
  }
  return (
    <Section header="Talking over her" footer="Tapping the talk button while she speaks always stops her too.">
      <Row
        icon={<SymbolTile name="waveform.and.mic" color={TILE.talkOver} />}
        title="Talk over her to interrupt"
        detail="Start talking while she speaks: she goes quiet, listens, and answers what you said."
        right={<Toggle on={prefs.on} onChange={(on) => update({ ...prefs, on })} />}
        last={!prefs.on}
      />
      {prefs.on ? (
        <Row
          icon={<SymbolTile name="speaker.wave.2" color={hex('#8E8E93')} />}
          title="On the iPhone speaker too"
          detail="Off at first: with the mic open, her voice sounds thinner through the speaker."
          right={<Toggle on={prefs.speaker} onChange={(speaker) => update({ ...prefs, speaker })} />}
        />
      ) : null}
      {prefs.on ? (
        <Row
          icon={<SymbolTile name="airpods" color={hex('#8E8E93')} />}
          title="With Bluetooth headphones too"
          detail="Off at first: with the mic open, AirPods can switch to call quality while she talks."
          right={<Toggle on={prefs.bluetooth} onChange={(bluetooth) => update({ ...prefs, bluetooth })} />}
          last
        />
      ) : null}
    </Section>
  )
}
