import { useState } from 'react'
import { Row, Section, SymbolTile, Toggle } from '../../components/ui'
import { talk } from '../../talk'
import { hex } from '../../theme'

/** "Talk over her to interrupt": this iPhone's own (the Mac and the web have theirs), kept natively so the Action button follows it too. */
export function TalkOverSection() {
  const [prefs, setPrefs] = useState(() => talk.talkOverPrefs())
  const update = (next: { on: boolean; speaker: boolean; bluetooth: boolean }) => {
    talk.setTalkOverPrefs(next)
    setPrefs(next)
  }
  return (
    <Section header="Talking over her" footer="Tapping the talk button while she speaks always stops her too.">
      <Row
        icon={<SymbolTile name="waveform.and.mic" color={hex('#FF9F0A')} />}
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
