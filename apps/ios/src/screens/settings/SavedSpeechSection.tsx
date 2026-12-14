import { Row, Section, SymbolTile } from '../../components/ui'
import { useApp } from '../../state'
import { hex } from '../../theme'
import { useHubResource } from './shared'

/** What the hub answers at /api/speech-cache/stats (apps/hub/speech-cache-routes.ts). */
type SpeechCacheStats = {
  disk: { clips: number; mb: number; limitMB: number } | null
  memory: { clips: number; mb: number }
}

/** "30 MB", "1 GB", "under 1 MB". */
function megabytes(mb: number): string {
  if (mb >= 1024) return `${Number.isInteger(mb / 1024) ? mb / 1024 : (mb / 1024).toFixed(1)} GB`
  if (mb > 0 && mb < 1) return 'under 1 MB'
  return `${Math.round(mb)} MB`
}

/** "183 lines · 30 MB of 512 MB". */
export function savedSpeechLine(stats: SpeechCacheStats): string {
  if (!stats.disk) return 'Nothing is kept on disk.'
  const lines = stats.disk.clips === 1 ? '1 line' : `${stats.disk.clips} lines`
  return `${lines} · ${megabytes(stats.disk.mb)} of ${megabytes(stats.disk.limitMB)}`
}

/** Saved speech on the Mac, read-only here: its size and clearing are in the Mac's Settings › Voice. */
export function SavedSpeechSection() {
  const online = useApp((s) => s.connection.state === 'online')
  // Reloads on reconnect and when settings change (a new size limit).
  const stats = useHubResource<SpeechCacheStats>('/api/speech-cache/stats', ['settings'])
  const detail =
    stats.state.kind === 'ready'
      ? savedSpeechLine(stats.state.value)
      : stats.state.kind === 'failed'
        ? online
          ? 'Couldn’t load it from your Mac.'
          : 'Shown when your Mac is reachable'
        : online
          ? 'Loading…'
          : 'Shown when your Mac is reachable'
  return (
    <Section header="Saved speech" footer="Lines she has said are kept on your Mac so they play at once. Change the space or clear it in the Mac’s Settings › Voice.">
      <Row icon={<SymbolTile name="waveform" color={hex('#FF9F0A')} />} title="On your Mac" detail={detail} last />
    </Section>
  )
}
