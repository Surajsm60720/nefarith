import { Component, type ReactNode } from 'react'

/**
 * Keeps one Stage overlay's failure to itself. NitroUI's root has no boundary of its own, so an
 * error while rendering or committing any view (a native setter that throws included) unmounts
 * the whole app and leaves a white screen while the voice engine carries on. Around each overlay
 * this shows `fallback` instead (nothing by default), and tries the overlay again when `resetKey`
 * changes (the next voice phase), so one bad frame costs that card, never the screen.
 */
export class OverlayBoundary extends Component<{ resetKey: string; fallback?: ReactNode; name: string; children: ReactNode }, { failedAt: string | null }> {
  state: { failedAt: string | null } = { failedAt: null }

  static getDerivedStateFromError(): Partial<{ failedAt: string | null }> {
    // The key is filled in by componentDidCatch, which knows the props; any non-null marks it failed.
    return { failedAt: '' }
  }

  componentDidCatch(error: unknown) {
    console.error(`Stage overlay "${this.props.name}" failed:`, error)
    this.setState({ failedAt: this.props.resetKey })
  }

  componentDidUpdate(previous: { resetKey: string }) {
    if (this.state.failedAt !== null && previous.resetKey !== this.props.resetKey) this.setState({ failedAt: null })
  }

  render() {
    return this.state.failedAt === null ? this.props.children : (this.props.fallback ?? null)
  }
}
