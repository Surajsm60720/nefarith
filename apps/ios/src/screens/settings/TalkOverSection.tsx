import { useState } from 'react'
import { Row, RowSymbol, Section, Toggle } from '../../components/ui'
import { hex } from '../../theme'
import { talk } from '../../talk'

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
        icon={<RowSymbol name="waveform" color={hex('#B9A6E3')} />}
        title="Talk over her to interrupt"
        detail="She goes quiet, listens, and answers what you said."
        right={<Toggle on={prefs.on} onChange={(on) => update({ ...prefs, on })} />}
        last={!prefs.on}
      />
      {prefs.on ? (
        <Row
          icon={<RowSymbol name="speaker.wave.2" color={hex('#A29DB3')} />}
          title="On the iPhone speaker too"
          detail="Her voice sounds thinner with the mic open."
          right={<Toggle on={prefs.speaker} onChange={(speaker) => update({ ...prefs, speaker })} />}
        />
      ) : null}
      {prefs.on ? (
        <Row
          icon={<RowSymbol name="airpods" color={hex('#9C8CF0')} />}
          title="With Bluetooth headphones too"
          detail="AirPods can switch to call quality."
          right={<Toggle on={prefs.bluetooth} onChange={(bluetooth) => update({ ...prefs, bluetooth })} />}
          last
        />
      ) : null}
    </Section>
  )
}
