import { useEffect, useMemo, useState } from 'react'
import { Talk } from 'app-talk'
import { TapGestureRecognizer, Text, View, ScrollView, ScrollViewContent } from 'nitro-ui-renderer'

const talk = new Talk()

export function App() {
  const [log, setLog] = useState<string[]>([])
  const [thread, setThread] = useState('')
  useEffect(() => {
    talk.setHub({ id: 'local', name: 'This Mac', urls: ['http://127.0.0.1:8787'], token: 'none', deviceId: 'sim' })
    fetch('http://127.0.0.1:8787/api/threads', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).then((r) => r.json()).then((made) => setThread(String((made as { thread?: { id?: string }; id?: string }).thread?.id ?? (made as { id?: string }).id ?? ''))).catch((e) => setLog((l) => [String(e), ...l]))
    const sub = talk.addOnEventListener((name, data) => {
      if (name === 'level' || name === 'delta') return
      setLog((l) => [`${name} ${data.slice(0, 140)}`, ...l].slice(0, 60))
    })
    return () => sub.remove()
  }, [])
  const tap = useMemo(() => {
    const g = new TapGestureRecognizer()
    g.onTap = () => talk.listen(thread, false)
    return [g]
  }, [thread])
  return (
    <View layout={{ flex: 1, paddingTop: 80, paddingHorizontal: 16 }}>
      <Text fontSize={22} layout={{ padding: 12 }} gestureRecognizers={tap}>Talk ({thread.slice(0, 8)})</Text>
      <ScrollView layout={{ flex: 1 }}>
        <ScrollViewContent>
          {log.map((line, i) => <Text key={i} fontSize={11}>{line}</Text>)}
        </ScrollViewContent>
      </ScrollView>
    </View>
  )
}
