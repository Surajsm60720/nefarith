import { registerView, viewPropsSetters, type SharedViewProps } from 'nitro-ui-renderer'
import { VoiceWaveView } from './VoiceWaveView.nitro'

/** Props for {@link VoiceWave}. */
export interface VoiceWaveProps extends Omit<SharedViewProps, 'children'> {
  /** Her colour as `#RRGGBB`. */
  color: string
  /** Defaults to true. */
  active?: boolean
  /** `mark` (default): the small three-ribbon mark. `line`: the full-width talking wave on her line. */
  variant?: 'mark' | 'line'
}

declare module 'nitro-ui-renderer' {
  interface ViewDefinitionMap {
    NefVoiceWaveView: { view: VoiceWaveView; props: VoiceWaveProps }
  }
}

const WaveHost = registerView('NefVoiceWaveView', () => new VoiceWaveView(), {
  ...viewPropsSetters,
  color: (view, value) => {
    view.color = value
  },
  active: (view, value) => {
    view.active = value ?? true
  },
  variant: (view, value) => {
    view.variant = value ?? 'mark'
  },
})

/** Your voice as her listening mark (see {@link VoiceWaveView}). Give it a layout. */
export function VoiceWave({ active = true, ...props }: VoiceWaveProps) {
  return <WaveHost active={active} {...props} />
}
