import { useEffect, useRef, useState } from 'react'
import { Text, View, type TextInputRef } from 'nitro-ui-renderer'
import { Button, Emblem, Section, usePalette } from '../../components/ui'
import { Field, RowNote, SubPage } from '../../components/settingsKit'
import { hubJson } from '../../hub'
import { agentFor, refreshConnection } from '../../state'
import { space } from '../../theme'
import { messageOf, useHubResource, type CastMember } from './shared'

/**
 * Settings › Nicknames: what you call each companion for short, as on the Mac's Settings ›
 * Shortcuts. Each is a `name.<id>` memory on the hub ("Calls Capella “Elle”"), so a name set
 * here, on the Mac, or by asking her shows up everywhere. Saved once typing stops.
 */

/** Longest a short name may be (`SHORT_NAME_MAX` in apps/hub/cast-names.ts). */
const MAX = 24
const SAVE_AFTER_MS = 900

type RowState = { saving?: boolean; problem?: string | null; saved?: boolean }

export function NicknamesScreen() {
  const cast = useHubResource<{ agents: CastMember[] }>('/api/agents', ['names'])
  const members = cast.state.kind === 'ready' ? cast.state.value.agents : []

  return (
    <SubPage>
      <Section header="What you call them" footer="Say or type it to call her in. Her full name still works.">
        {cast.state.kind === 'ready' ? (
          members.map((member, index) => <NameRow key={member.id} member={member} last={index === members.length - 1} />)
        ) : (
          <View layout={{ padding: 16 }}>
            <RowNote text={cast.state.kind === 'failed' ? cast.state.message : 'Loading…'} tone="quiet" />
          </View>
        )}
      </Section>
    </SubPage>
  )
}

function NameRow({ member, last }: { member: CastMember; last: boolean }) {
  const palette = usePalette()
  const input = useRef<TextInputRef>(null)
  const [text, setText] = useState(member.shortName)
  const [row, setRow] = useState<RowState>({})
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const typing = useRef(false)

  // A name changed on the Mac, or by asking her: show it, unless it's being typed here.
  useEffect(() => {
    if (typing.current) return
    input.current?.setText(member.shortName)
    setText(member.shortName)
  }, [member.shortName])

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current)
  }, [])

  const save = async (typed: string) => {
    const name = typed.trim().replace(/\s+/g, ' ') || member.defaultShortName
    typing.current = false
    if (name === member.shortName) return setRow({})
    setRow({ saving: true })
    try {
      await hubJson('/api/memories', { method: 'POST', body: { kind: 'preference', key: `name.${member.id}`, content: `Calls ${member.displayName} “${name}”` } })
      setRow({ saved: true })
      // The stage and chats use the new name too.
      void refreshConnection()
    } catch (error) {
      setRow({ problem: messageOf(error) })
    }
  }

  const edit = (next: string) => {
    setText(next)
    typing.current = true
    setRow({})
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => void save(next), SAVE_AFTER_MS)
  }

  const reset = () => {
    input.current?.setText(member.defaultShortName)
    edit(member.defaultShortName)
  }

  const isDefault = (text.trim() || member.defaultShortName).toLowerCase() === member.defaultShortName.toLowerCase()

  return (
    <View layout={{ paddingLeft: 16 }}>
      <View layout={{ paddingVertical: 12, paddingRight: 16, gap: space.s }}>
        <View layout={{ flexDirection: 'row', alignItems: 'center', gap: space.m }}>
          <Emblem agent={agentFor(member.id)} size={30} />
          <Text fontSize={17} color={palette.label} iosRenderer="label" layout={{ flex: 1 }}>
            {member.displayName}
          </Text>
          {row.saving ? <RowNote text="Saving…" tone="quiet" /> : row.saved ? <RowNote text="Saved" tone="quiet" /> : null}
        </View>
        <View layout={{ flexDirection: 'row', alignItems: 'center', gap: space.s }}>
          <View layout={{ flex: 1 }}>
            <Field inputRef={input} defaultValue={member.shortName} placeholder={member.defaultShortName} maxLength={MAX} onChange={edit} />
          </View>
          {isDefault ? null : <Button title="Reset" symbol="arrow.uturn.backward" small onPress={reset} />}
        </View>
        {row.problem ? <RowNote text={row.problem} tone="problem" /> : null}
      </View>
      {last ? null : <View layout={{ position: 'absolute', left: 16, right: 0, bottom: 0, height: 0.5 }} style={{ background: palette.line }} />}
    </View>
  )
}
