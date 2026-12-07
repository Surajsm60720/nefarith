import { useCallback, useEffect, useState } from 'react'
import { LiquidGlassView } from 'nitro-ui-glass'
import { ScrollView, ScrollViewContent, Text, TextInput, useColorScheme, useKeyboardInset, useSafeAreaInsets, View } from 'nitro-ui-renderer'
import { Button, useTap } from '../components/ui'
import { pair, parseInvite, type PairInvite } from '../pairing'
import { linked, onLink } from '../state'
import { talk } from '../talk'
import { hex, night, space } from '../theme'

/**
 * First run: pair this iPhone with the Mac (or home server) the companions run on. The Mac's
 * Settings › iPhone shows a QR code; the Camera opens it straight into the app. Without the
 * code at hand, type the Mac's address and the 6-digit code shown under it.
 */

type Status =
  | { kind: 'idle' }
  | { kind: 'confirm'; invite: PairInvite }
  | { kind: 'pairing'; name?: string }
  | { kind: 'failed'; message: string }

const CAST_GLOWS = ['#F0899B', '#B9A6E3', '#6FC7C1', '#9C8CF0', '#FFC163']

export function PairScreen() {
  const insets = useSafeAreaInsets()
  const keyboard = useKeyboardInset()
  const [status, setStatus] = useState<Status>({ kind: 'idle' })
  const [manual, setManual] = useState(false)
  const [address, setAddress] = useState('')
  const [code, setCode] = useState('')

  const run = useCallback(async (invite: PairInvite) => {
    setStatus({ kind: 'pairing', name: invite.name })
    const result = await pair(invite, 'iPhone')
    if (result.ok) linked()
    else setStatus({ kind: 'failed', message: result.message })
  }, [])

  // Opened from the Mac's QR code (or a shared link): ask first, naming the Mac and its address,
  // so a link from someone else can't pair this phone with their machine unnoticed.
  useEffect(() => {
    const take = () => {
      const link = talk.takePendingLink()
      const invite = link ? parseInvite(link) : null
      if (invite?.secret) setStatus({ kind: 'confirm', invite })
      else if (link) setStatus({ kind: 'failed', message: 'That link isn’t a Nefarith pairing link.' })
    }
    take()
    return onLink(take)
  }, [run])

  const submitManual = () => {
    const invite = parseInvite(address)
    if (!invite) return setStatus({ kind: 'failed', message: 'Type the address shown on your Mac, like studio.tail1234.ts.net:8787.' })
    if (invite.secret) return void run(invite)
    if (!/^\d{6}$/.test(code)) return setStatus({ kind: 'failed', message: 'The code is the 6 digits under the QR code on your Mac.' })
    void run({ ...invite, code })
  }

  const showManual = useTap(() => {
    setManual(true)
    setStatus({ kind: 'idle' })
  })

  const pairing = status.kind === 'pairing'

  return (
    <View layout={{ flex: 1 }} style={{ background: night.sky }}>
      <ScrollView layout={{ flex: 1 }} contentInsetAdjustmentBehavior="never">
        <ScrollViewContent
          layout={{
            paddingTop: insets.top + space.xxl,
            paddingBottom: insets.bottom + keyboard + space.xl,
            paddingHorizontal: space.xl,
            gap: space.xl,
            minHeight: '100%',
          }}
        >
          <View layout={{ flexDirection: 'row', gap: 6, marginTop: space.xl }}>
            {CAST_GLOWS.map((glow, index) => (
              <View key={glow} layout={{ width: 6, height: [14, 20, 28, 20, 14][index] }} style={{ background: hex(glow), cornerRadius: 3 }} />
            ))}
          </View>

          <View layout={{ gap: space.s }}>
            <Text fontSize={34} fontWeight="bold" color={night.moon} numberOfLines={1} iosRenderer="core-text">
              Nefarith
            </Text>
            <Text fontSize={17} color={night.moonDim} lineHeight={23} iosRenderer="label">
              Talk to them from your iPhone. They still think and speak on your Mac; this phone hears you and plays their voices.
            </Text>
          </View>

          <LiquidGlassView effect="regular" colorScheme="dark" style={{ cornerRadius: 22 }} layout={{ padding: space.l, gap: space.m }}>
            <Text fontSize={17} fontWeight="semibold" color={night.moon} iosRenderer="label">
              On your Mac
            </Text>
            <Step n={1} text="Open Nefarith › Settings › iPhone and turn on Let your iPhone connect." />
            <Step n={2} text="Point this iPhone’s Camera at the code, then tap Pair here." />
            <Text fontSize={13} color={night.moonDim} lineHeight={18} iosRenderer="label">
              Away from home, both need Tailscale. On the same Wi‑Fi, turn on Also on your home Wi‑Fi too.
            </Text>
          </LiquidGlassView>

          {status.kind === 'confirm' ? (
            <LiquidGlassView effect="regular" colorScheme="dark" style={{ cornerRadius: 22 }} layout={{ padding: space.l, gap: space.m }}>
              <Text fontSize={17} fontWeight="semibold" color={night.moon} iosRenderer="label">
                {`Pair with ${status.invite.name ?? 'this Mac'}?`}
              </Text>
              <Text fontSize={15} color={night.moonDim} lineHeight={21} iosRenderer="label">
                {`${hostOf(status.invite.urls[0])}. Only pair with a Mac you own.`}
              </Text>
              <Button title="Pair" prominent tint={hex('#0A5C5C')} large onPress={() => void run(status.invite)} />
              <Button title="Not Now" large onPress={() => setStatus({ kind: 'idle' })} />
            </LiquidGlassView>
          ) : null}

          {pairing ? (
            <Text fontSize={15} color={night.moon} iosRenderer="label">
              {status.name ? `Pairing with ${status.name}…` : 'Pairing…'}
            </Text>
          ) : null}

          {status.kind === 'failed' ? (
            <View layout={{ padding: space.m }} style={{ background: 0xff453a26, cornerRadius: 12 }}>
              <Text fontSize={15} color={0xffb4aeff} lineHeight={20} iosRenderer="label">
                {status.message}
              </Text>
            </View>
          ) : null}

          {manual ? (
            <View layout={{ gap: space.m }}>
              <Field placeholder="Mac’s address or pairing link" onChange={setAddress} />
              <Field placeholder="6-digit code" onChange={(text) => setCode(text.replace(/\D/g, '').slice(0, 6))} digits />
              <Button title={pairing ? 'Pairing…' : 'Pair'} prominent tint={hex('#0A5C5C')} large disabled={pairing} onPress={submitManual} />
            </View>
          ) : (
            <Text fontSize={15} color={hex('#6FC7C1')} gestureRecognizers={showManual} numberOfLines={1} iosRenderer="core-text" layout={{ paddingVertical: space.s }}>
              No camera? Type the address and code
            </Text>
          )}
        </ScrollViewContent>
      </ScrollView>
    </View>
  )
}

function hostOf(url: string | undefined): string {
  return url ? url.replace(/^https?:\/\//, '').replace(/:\d+$/, '') : 'Unknown address'
}

function Step({ n, text }: { n: number; text: string }) {
  return (
    <View layout={{ flexDirection: 'row', gap: space.m, alignItems: 'flex-start' }}>
      <View layout={{ width: 24, height: 24, justifyContent: 'center', alignItems: 'center' }} style={{ background: hex('#6FC7C1', 0.18), cornerRadius: 12 }}>
        <Text fontSize={13} fontWeight="semibold" color={hex('#6FC7C1')} numberOfLines={1} iosRenderer="core-text">
          {String(n)}
        </Text>
      </View>
      <Text fontSize={15} color={night.moon} lineHeight={21} layout={{ flex: 1 }} iosRenderer="label">
        {text}
      </Text>
    </View>
  )
}

function Field({ placeholder, onChange, digits }: { placeholder: string; onChange: (text: string) => void; digits?: boolean }) {
  // The field's text follows the system appearance (NitroUI has no text colour for it), so its
  // background does too: white in light mode, night raised in dark.
  const dark = useColorScheme() === 'dark'
  return (
    <TextInput
      placeholder={placeholder}
      onBeforeTextChange={digits ? (edit) => (/^\d{0,6}$/.test(edit.proposedText) ? edit.proposedText : edit.text) : undefined}
      onTextChanged={(change) => onChange(change.text)}
      layout={{ height: 50, paddingHorizontal: space.l }}
      style={{ background: dark ? night.raised : 0xffffffff, cornerRadius: 14 }}
    />
  )
}
