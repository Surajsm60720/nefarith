import { useState } from 'react'
import { Callout, Footnote, Section, usePalette } from '../../components/ui'
import { ChoiceRow, SubPage } from '../../components/settingsKit'
import { hubJson } from '../../hub'
import { LANGUAGES, messageOf, useHubResource, type ReplyLanguage, type SharedSettings } from './shared'

/** Settings › Language: the language replies come in, shared with the Mac and the web. */
export function LanguageScreen() {
  const palette = usePalette()
  const settings = useHubResource<SharedSettings>('/api/settings', ['settings'])
  const [problem, setProblem] = useState<string | null>(null)
  const current = settings.state.kind === 'ready' ? settings.state.value.replyLanguage.value : null

  const choose = async (id: ReplyLanguage) => {
    if (id === current || settings.state.kind !== 'ready') return
    const before = settings.state.value
    // Shown at once; put back if the Mac doesn't take it.
    settings.set({ ...before, replyLanguage: { value: id, source: 'setting' } })
    setProblem(null)
    try {
      await hubJson('/api/settings', { method: 'PATCH', body: { replyLanguage: id } })
    } catch (error) {
      settings.set(before)
      setProblem(messageOf(error))
    }
  }

  return (
    <SubPage>
      <Section header="Replies in" footer="Your Mac and the web use this too. There, the EN/JP switch above a chat changes just that chat.">
        {settings.state.kind === 'ready'
          ? LANGUAGES.map((language, index) => (
              <ChoiceRow
                key={language.id}
                title={language.title}
                detail={language.detail}
                chosen={language.id === current}
                onPress={() => void choose(language.id)}
                last={index === LANGUAGES.length - 1}
              />
            ))
          : null}
        {settings.state.kind === 'loading' ? <ChoiceRow title="Loading…" chosen={false} onPress={() => {}} last /> : null}
        {settings.state.kind === 'failed' ? <ChoiceRow title={settings.state.message} chosen={false} onPress={() => void settings.reload()} last /> : null}
      </Section>
      {problem ? <Callout symbol="exclamationmark.triangle.fill" text={problem} color={palette.warn} /> : null}
      <Footnote>Reminders and the time of day follow your Mac’s time zone.</Footnote>
    </SubPage>
  )
}
