import type { ReactNode } from 'react'
import { Image, Text, View } from 'nitro-ui-renderer'
import type { ImageLoader } from 'nitro-ui-renderer/hybrids'
import anilist from '../../assets/connectors/anilist.png'
import github from '../../assets/connectors/github.svg'
import githubDark from '../../assets/connectors/github-dark.svg'
import gmail from '../../assets/connectors/gmail.svg'
import googleCalendar from '../../assets/connectors/google-calendar.svg'
import grafana from '../../assets/connectors/grafana.svg'
import lifeos from '../../assets/connectors/lifeos.png'
import myanimelist from '../../assets/connectors/myanimelist.svg'
import prometheus from '../../assets/connectors/prometheus.svg'
import uptimekuma from '../../assets/connectors/uptimekuma.svg'
import { Icon, usePalette } from '../../components/ui'
import { hex } from '../../theme'
import { connectorSymbol, type Connector } from './shared'

/**
 * A connector's icon, drawn as the Mac's `ConnectorLogo` draws it (sources in
 * assets/connectors/SOURCES.md): the service's own logo on a neutral tile, an app-style icon
 * that is its own tile, a look-alike of the Mac app the Mac borrows its icon from (Calendar,
 * Activity Monitor), or its symbol on a plain tile for anything else.
 */

type Art =
  /** A mark on a neutral tile, inset by a fraction of the tile; `dark` is drawn for dark tiles. */
  | { kind: 'tile'; light: ImageLoader; dark?: ImageLoader; inset: number }
  /** An app-style icon that is its own tile. */
  | { kind: 'bleed'; image: ImageLoader }
  /** Drawn here in the manner of the Mac app whose icon the Mac shows. */
  | { kind: 'calendar' }
  | { kind: 'monitor' }

/** The same ids, files and insets as the Mac's `ConnectorLogo.art`. */
const ART: Readonly<Record<string, Art>> = {
  anilist: { kind: 'bleed', image: anilist },
  lifeos: { kind: 'bleed', image: lifeos },
  myanimelist: { kind: 'bleed', image: myanimelist },
  github: { kind: 'tile', light: github, dark: githubDark, inset: 0.2 },
  prometheus: { kind: 'tile', light: prometheus, inset: 0.16 },
  grafana: { kind: 'tile', light: grafana, inset: 0.17 },
  gmail: { kind: 'tile', light: gmail, inset: 0.15 },
  googlecalendar: { kind: 'tile', light: googleCalendar, inset: 0.15 },
  'google-calendar': { kind: 'tile', light: googleCalendar, inset: 0.15 },
  uptimekuma: { kind: 'tile', light: uptimekuma, inset: 0.12 },
  applecalendar: { kind: 'calendar' },
  'apple-calendar': { kind: 'calendar' },
  system: { kind: 'monitor' },
}

const WEEKDAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT']

/** A connector's icon: its own art when the app has it (a file's connector never borrows one), else its symbol. */
export function ConnectorIcon({ connector, size = 30 }: { connector: Connector; size?: number }) {
  const palette = usePalette()
  const art = connector.kind !== 'plugin' && Object.hasOwn(ART, connector.id) ? ART[connector.id] : undefined
  if (!art) {
    // No logo of its own: its symbol on a plain tile, like a logo's, never a coloured one.
    return (
      <View layout={{ width: size, height: size, justifyContent: 'center', alignItems: 'center', borderWidth: 0.5 }} style={{ cornerRadius: size * 0.26, cornerCurve: 'continuous', background: palette.fill2, borderColor: palette.line }}>
        <Icon name={connectorSymbol(connector.id)} size={size * 0.56} color={palette.label} />
      </View>
    )
  }

  const dark = palette.dark
  const radius = size * 0.26
  const shadow = [{ offsetX: 0, offsetY: size * 0.03, blurRadius: size * 0.08, color: dark ? 0x0000004d : 0x0000001f }]
  const tile = (background: number, border: number, children: ReactNode, clip = false) => (
    <View layout={{ width: size, height: size }} style={{ cornerRadius: radius, cornerCurve: 'continuous', background, boxShadow: shadow }}>
      <View
        layout={{ width: size, height: size, borderWidth: 0.5, overflow: clip ? 'hidden' : 'visible', justifyContent: 'center', alignItems: 'center' }}
        style={{ cornerRadius: radius, cornerCurve: 'continuous', borderColor: border }}
      >
        {children}
      </View>
    </View>
  )

  switch (art.kind) {
    case 'bleed':
      return tile(0xffffffff, dark ? 0xffffff1a : 0x00000014, <Image image={art.image} resizeMode="cover" layout={{ width: size, height: size }} />, true)
    case 'tile': {
      const inner = size * (1 - art.inset * 2)
      return tile(
        dark ? 0x303030ff : 0xffffffff,
        dark ? 0xffffff1a : 0x00000017,
        <Image image={dark ? (art.dark ?? art.light) : art.light} resizeMode="contain" layout={{ width: inner, height: inner }} />,
      )
    }
    case 'calendar': {
      // Calendar's look: a white page, today's weekday in red over the date in black.
      const today = new Date()
      return tile(
        0xffffffff,
        dark ? 0xffffff1a : 0x00000017,
        <View layout={{ alignItems: 'center', marginTop: -size * 0.04 }}>
          <Text fontSize={size * 0.2} fontWeight="semibold" color={hex('#FF3B30')} iosRenderer="label">
            {WEEKDAYS[today.getDay()]}
          </Text>
          <Text fontSize={size * 0.5} fontWeight="regular" color={0x1c1c1eff} lineHeight={size * 0.52} iosRenderer="label">
            {String(today.getDate())}
          </Text>
        </View>,
      )
    }
    case 'monitor':
      // Activity Monitor's look: a dark panel with a green trace.
      return tile(0x1c1c1eff, dark ? 0xffffff26 : 0x00000033, <Icon name="waveform.path.ecg" size={size * 0.6} color={hex('#32D74B')} />)
  }
}
