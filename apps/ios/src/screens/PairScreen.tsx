import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { LiquidGlassView } from 'nitro-ui-glass'
import { Linking } from 'nitro-ui-core'
import { ScrollView, ScrollViewContent, Text, TextInput, useColorScheme, useKeyboardInset, useSafeAreaInsets, View } from 'nitro-ui-renderer'
import { QRScanner, QRScannerAccess, type CameraPermission } from 'app-talk'
import { Backdrop, Button, Callout, Night, Step, useTap } from '../components/ui'
import { parseInvite, parseLink, type PairInvite } from '../links'
import { pair } from '../pairing'
import { linked, onLink } from '../state'
import { talk } from '../talk'
import { brand, hex, night, space } from '../theme'
import { font } from '../typeScale'

/**
 * First run: pair this iPhone with the Mac (or home server) the companions run on. The Mac's
 * Settings › iPhone shows a QR code: scan it here (or with the Camera app, which opens the
 * same link). Without a camera, type the Mac's address and the 6-digit code shown under it.
 * Every scanned or opened link is confirmed with a tap before pairing.
 */

type Status =
  | { kind: 'idle' }
  | { kind: 'scanning'; hint?: string }
  | { kind: 'cameraOff' }
  | { kind: 'confirm'; invite: PairInvite }
  | { kind: 'pairing'; name?: string }
  | { kind: 'failed'; message: string }

const CAST_GLOWS = ['#F0899B', '#B9A6E3', '#6FC7C1', '#9C8CF0', '#FFC163']
const TEAL = hex(brand.accent)
const GLOW = hex(brand.glow)

export function PairScreen() {
  return (
    <Night>
      <Pairing />
    </Night>
  )
}

function Pairing() {
  const insets = useSafeAreaInsets()
  const keyboard = useKeyboardInset()
  const access = useMemo(() => new QRScannerAccess(), [])
  const [camera, setCamera] = useState<CameraPermission>(() => access.cameraPermission())
  const [status, setStatus] = useState<Status>({ kind: 'idle' })
  const hasCamera = camera !== 'unavailable'
  const [manual, setManual] = useState(!hasCamera)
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
      // A notification's link has nowhere to go before pairing.
      if (link && parseLink(link).kind !== 'pair') return
      const invite = link ? parseInvite(link) : null
      if (invite?.secret) setStatus({ kind: 'confirm', invite })
      else if (link) setStatus({ kind: 'failed', message: 'That link isn’t a Nefarith pairing link.' })
    }
    take()
    return onLink(take)
  }, [])

  // Ask for the camera when the owner chooses to scan, not before.
  const scan = async () => {
    let allowed = access.cameraPermission() === 'granted'
    if (!allowed && access.cameraPermission() === 'undetermined') allowed = await access.requestCamera()
    const now = access.cameraPermission()
    setCamera(now)
    if (now === 'unavailable') {
      setManual(true)
      setStatus({ kind: 'idle' })
    } else setStatus(allowed ? { kind: 'scanning' } : { kind: 'cameraOff' })
  }

  // A scanned code goes through the same confirmation as a link from the Camera app.
  const scanned = (value: string) => {
    const invite = value.trim().startsWith('nefarith://') ? parseInvite(value) : null
    if (invite?.secret) setStatus({ kind: 'confirm', invite })
    else setStatus({ kind: 'scanning', hint: 'That’s not the pairing code. Use the one in Settings › iPhone on your Mac.' })
  }

  const noCamera = () => {
    setCamera('unavailable')
    setManual(true)
    setStatus({ kind: 'idle' })
  }

  const submitManual = () => {
    const invite = parseInvite(address)
    if (!invite) return setStatus({ kind: 'failed', message: 'Type the address shown on your Mac, like studio.tail1234.ts.net:8787.' })
    // A pasted pairing link still needs the tap that names the Mac.
    if (invite.secret) return setStatus({ kind: 'confirm', invite })
    if (!/^\d{6}$/.test(code)) return setStatus({ kind: 'failed', message: 'The code is the 6 digits under the QR code on your Mac.' })
    void run({ ...invite, code })
  }

  const showManual = useTap(() => {
    setManual(true)
    setStatus({ kind: 'idle' })
  })

  const pairing = status.kind === 'pairing'
  const scanning = status.kind === 'scanning'
  // Typing the address and code: the keyboard would cover the fields (the scroll view can't be
  // scrolled to them), so the intro and the steps step aside until it goes.
  const typing = keyboard > 0 && manual && status.kind !== 'confirm' && !scanning

  return (
    <View layout={{ flex: 1 }} style={{ background: night.sky }}>
      <Backdrop />
      <ScrollView layout={{ flex: 1 }} contentInsetAdjustmentBehavior="never">
        <ScrollViewContent
          layout={{
            paddingTop: insets.top + space.xl,
            paddingBottom: insets.bottom + keyboard + space.xl,
            paddingHorizontal: space.l,
            gap: space.xl,
            minHeight: '100%',
          }}
        >
          <View layout={{ flexDirection: 'row', gap: 6, marginTop: space.l, alignItems: 'flex-end' }}>
            {CAST_GLOWS.map((glow, index) => (
              <View key={glow} layout={{ width: 6, height: [14, 20, 28, 20, 14][index] }} style={{ background: hex(glow), cornerRadius: 3 }} />
            ))}
          </View>

          <View layout={{ gap: space.s }}>
            <Text {...font.largeTitle} color={night.moon} numberOfLines={1} iosRenderer="core-text">
              Nefarith
            </Text>
            {typing ? null : (
              <Text {...font.row} color={night.moonDim} iosRenderer="label">
                Talk to them from your iPhone. They still think and speak on your Mac; this phone hears you and plays their voices.
              </Text>
            )}
          </View>

          {typing ? null : status.kind === 'confirm' ? (
            <Glass>
              <Text {...font.section} color={night.moon} iosRenderer="label">
                {`Pair with ${status.invite.name ?? 'this Mac'}?`}
              </Text>
              <Text {...font.subtitle} color={night.moonDim} iosRenderer="label">
                {`${hostOf(status.invite.urls[0])}. Only pair with a Mac you own.`}
              </Text>
              <Button title="Pair" prominent tint={TEAL} large onPress={() => void run(status.invite)} />
              <Button title="Not Now" large onPress={() => setStatus({ kind: 'idle' })} />
            </Glass>
          ) : scanning ? (
            <Glass>
              <Viewfinder onScan={scanned} onUnavailable={noCamera} />
              <Text {...font.subtitle} color={status.hint ? 0xffb4aeff : night.moonDim} textAlign="center" iosRenderer="label">
                {status.hint ?? 'Point at the QR code in Settings › iPhone on your Mac.'}
              </Text>
              <Button title="Cancel" onPress={() => setStatus({ kind: 'idle' })} />
            </Glass>
          ) : (
            <Glass>
              <Text {...font.navTitle} color={night.moon} iosRenderer="label">
                On your Mac
              </Text>
              <Step n={1} text="Open Nefarith › Settings › iPhone and turn on Let your iPhone connect." />
              <Step n={2} text={hasCamera ? 'Scan the code it shows, then tap Pair.' : 'Type the address and the 6-digit code it shows.'} />
              {hasCamera ? <Button title="Scan the Code on Your Mac" symbol="qrcode.viewfinder" prominent tint={TEAL} large disabled={pairing} onPress={() => void scan()} /> : null}
              <Text {...font.gloss} color={night.moonDim} iosRenderer="label">
                Away from home, both need Tailscale. On the same Wi‑Fi, turn on Also on your home Wi‑Fi too.
              </Text>
            </Glass>
          )}

          {status.kind === 'cameraOff' ? (
            <View layout={{ gap: space.m }}>
              <Callout symbol="camera.fill" text="Nefarith can’t use the camera. Turn it on in Settings › Apps › Nefarith › Camera, or type the code instead." color={0xff9f0aff} />
              <Button title="Open Settings" symbol="arrow.up.forward.app" onPress={() => void Linking.openURL('app-settings:')} />
            </View>
          ) : null}

          {pairing ? (
            <Text {...font.subtitle} color={night.moon} iosRenderer="label">
              {status.name ? `Pairing with ${status.name}…` : 'Pairing…'}
            </Text>
          ) : null}

          {status.kind === 'failed' ? <Callout symbol="exclamationmark.triangle.fill" text={status.message} color={0xff6961ff} /> : null}

          {status.kind === 'confirm' ? null : manual ? (
            <View layout={{ gap: space.m }}>
              {hasCamera ? null : (
                <Text {...font.subtitle} color={night.moonDim} iosRenderer="label">
                  No camera here. Type the address and code from your Mac.
                </Text>
              )}
              <Field placeholder="Mac’s address or pairing link" onChange={setAddress} />
              <Field placeholder="6-digit code" onChange={(text) => setCode(text.replace(/\D/g, '').slice(0, 6))} digits />
              <Button title={pairing ? 'Pairing…' : 'Pair'} prominent={!hasCamera} tint={TEAL} large disabled={pairing} onPress={submitManual} />
            </View>
          ) : (
            <Text {...font.subtitle} color={GLOW} gestureRecognizers={showManual} numberOfLines={1} iosRenderer="core-text" layout={{ paddingVertical: space.s }}>
              Type the address and code instead
            </Text>
          )}
        </ScrollViewContent>
      </ScrollView>
    </View>
  )
}

function Glass({ children }: { children: ReactNode }) {
  return (
    <LiquidGlassView effect="regular" colorScheme="dark" style={{ cornerRadius: 24, cornerCurve: 'continuous' }} layout={{ padding: space.l, gap: space.m }}>
      {children}
    </LiquidGlassView>
  )
}

/** The live camera in a rounded square, with the four corners of a frame drawn over it. */
function Viewfinder({ onScan, onUnavailable }: { onScan: (value: string) => void; onUnavailable: () => void }) {
  return (
    <View layout={{ width: '100%', aspectRatio: 1, overflow: 'hidden' }} style={{ background: 0x000000ff, cornerRadius: 18, cornerCurve: 'continuous' }}>
      <QRScanner
        layout={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 }}
        onScan={onScan}
        onStatus={(status) => {
          if (status === 'unavailable') onUnavailable()
        }}
      />
      {(['tl', 'tr', 'bl', 'br'] as const).map((corner) => (
        <Corner key={corner} corner={corner} />
      ))}
    </View>
  )
}

function Corner({ corner }: { corner: 'tl' | 'tr' | 'bl' | 'br' }) {
  const top = corner[0] === 't'
  const left = corner[1] === 'l'
  const inset = '18%'
  const size = 34
  const line = { background: GLOW, cornerRadius: 2 }
  return (
    <View
      isUserInteractionEnabled={false}
      layout={{
        position: 'absolute',
        width: size,
        height: size,
        ...(top ? { top: inset } : { bottom: inset }),
        ...(left ? { left: inset } : { right: inset }),
      }}
    >
      <View layout={{ position: 'absolute', height: 4, width: size, ...(top ? { top: 0 } : { bottom: 0 }), left: 0 }} style={line} />
      <View layout={{ position: 'absolute', width: 4, height: size, ...(left ? { left: 0 } : { right: 0 }), top: 0 }} style={line} />
    </View>
  )
}

function hostOf(url: string | undefined): string {
  return url ? url.replace(/^https?:\/\//, '').replace(/:\d+$/, '') : 'Unknown address'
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
