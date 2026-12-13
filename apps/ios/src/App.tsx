import { useEffect } from 'react'
import { createBottomTabNavigator, createStackNavigator, NavigationContainer } from 'nitro-ui-navigation'
import { ChatEditScreen, ChatsCleanupScreen } from './screens/ChatEditScreen'
import { ChatScreen } from './screens/ChatScreen'
import { ChatsScreen } from './screens/ChatsScreen'
import { LibraryScreen } from './screens/LibraryScreen'
import { LogsScreen } from './screens/LogsScreen'
import { MemoriesScreen, MemoryEditScreen } from './screens/MemoriesScreen'
import { NoteEditScreen, NotesScreen } from './screens/NotesScreen'
import { ReminderEditScreen, RemindersScreen } from './screens/RemindersScreen'
import { PairScreen } from './screens/PairScreen'
import { SettingsScreen } from './screens/SettingsScreen'
import { StageScreen } from './screens/StageScreen'
import { AddConnectorScreen, McpServerEditScreen } from './screens/settings/AddConnectorScreen'
import { ConnectorScreen } from './screens/settings/ConnectorScreen'
import { ConnectionsTab, ConnectorsScreen } from './screens/settings/ConnectorsScreen'
import { LanguageScreen } from './screens/settings/LanguageScreen'
import { NicknamesScreen } from './screens/settings/NicknamesScreen'
import type { MemoryFilter, MemoryKind } from './library'
import { getState, refreshConnection, useApp } from './state'
import { getSyncState, onSyncState, reconnectNow, startSync, stopSync } from './sync'
import { startVoiceRoute } from './voiceRoute'

export type RootRoutes = {
  Home: undefined
  /** `messageId`: open at this message (a search hit) instead of the newest. */
  Chat: { threadId: string; title: string; messageId?: string }
  ChatEdit: { threadId: string; title: string }
  ChatsCleanup: undefined
  Memories: { filter?: MemoryFilter } | undefined
  MemoryEdit: { id?: number; kind?: MemoryKind }
  Reminders: undefined
  ReminderEdit: { id?: number }
  Notes: undefined
  NoteEdit: { id?: number }
  Logs: undefined
  Language: undefined
  Nicknames: undefined
  Connectors: undefined
  Connector: { id: string; title: string }
  AddConnector: undefined
  McpServerEdit: { id: string }
}

const Root = createStackNavigator<RootRoutes>()
const Tab = createBottomTabNavigator()

function Home() {
  return (
    // Stage in the middle, where the thumb rests, and where the app opens.
    <Tab.Navigator initialRouteName="Stage">
      <Tab.Screen name="Chats" component={ChatsScreen} options={{ title: 'Chats', tabBarIcon: { sfSymbol: 'bubble.left.and.bubble.right' } }} />
      <Tab.Screen name="Library" component={LibraryScreen} options={{ title: 'Library', tabBarIcon: { sfSymbol: 'books.vertical' } }} />
      <Tab.Screen name="Stage" component={StageScreen} options={{ title: 'Stage', tabBarIcon: { sfSymbol: 'sparkles' } }} />
      <Tab.Screen name="Connections" component={ConnectionsTab} options={{ title: 'Connections', tabBarIcon: { sfSymbol: 'powerplug' } }} />
      <Tab.Screen name="Settings" component={SettingsScreen} options={{ title: 'Settings', tabBarIcon: { sfSymbol: 'gearshape' } }} />
    </Tab.Navigator>
  )
}

function getConnectionState() {
  return getState().connection.state
}

/** 3 s for the first half minute offline, then 10 s; 30 s once it answers. */
export function nextCheckMs(state: string, misses: number): number {
  if (state === 'online' || state === 'unauthorized' || state === 'unpaired') return 30_000
  return misses <= 10 ? 3_000 : 10_000
}

export function App() {
  const paired = useApp((s) => s.connection.state !== 'unpaired')
  const online = useApp((s) => s.connection.state === 'online')

  // Check the hub now and then: every 30 s while it answers (addresses change: Wi‑Fi to
  // cellular, Tailscale on and off), and every few seconds while it doesn't, so the app
  // connects on its own soon after the Mac wakes or the hub starts.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null
    let misses = 0
    let stopped = false
    const check = async () => {
      timer = null
      const connection = await refreshConnection()
      if (stopped) return
      misses = connection.state === 'offline' ? misses + 1 : 0
      timer = setTimeout(() => void check(), nextCheckMs(connection.state, misses))
    }
    void check()
    // The live stream got through while the app still thought the hub was away: check now.
    const unsubscribe = onSyncState(() => {
      const state = getSyncState()
      if (state === 'live' && getConnectionState() !== 'online' && timer) {
        clearTimeout(timer)
        void check()
      }
    })
    return () => {
      stopped = true
      if (timer) clearTimeout(timer)
      unsubscribe()
    }
  }, [])

  // The live channel (sync.ts) runs while paired, and tries again at once when the Mac is back.
  useEffect(() => {
    if (!paired) return
    startSync()
    // One speaker at a time, and reminders as notifications on this phone.
    startVoiceRoute()
    return () => stopSync()
  }, [paired])
  useEffect(() => {
    if (online) reconnectNow()
  }, [online])

  if (!paired) return <PairScreen />

  return (
    <NavigationContainer>
      <Root.Navigator initialRouteName="Home">
        <Root.Screen name="Home" component={Home} options={{ headerShown: false }} />
        <Root.Screen name="Chat" component={ChatScreen} options={({ route }) => ({ title: route.params.title })} />
<Root.Screen name="ChatEdit" component={ChatEditScreen} options={{ title: 'Chat', presentation: 'modal', sheetGrabberVisible: true }} />
        <Root.Screen name="ChatsCleanup" component={ChatsCleanupScreen} options={{ title: 'Delete Old Chats', presentation: 'modal', sheetGrabberVisible: true }} />
        <Root.Screen name="Memories" component={MemoriesScreen} options={{ title: 'Memories' }} />
        <Root.Screen name="MemoryEdit" component={MemoryEditScreen} options={({ route }) => ({ title: route.params?.id == null ? 'New Memory' : 'Memory', presentation: 'modal', sheetGrabberVisible: true })} />
        <Root.Screen name="Reminders" component={RemindersScreen} options={{ title: 'Reminders' }} />
        <Root.Screen name="ReminderEdit" component={ReminderEditScreen} options={({ route }) => ({ title: route.params?.id == null ? 'New Reminder' : 'Reminder', presentation: 'modal', sheetGrabberVisible: true })} />
        <Root.Screen name="Notes" component={NotesScreen} options={{ title: 'Notes' }} />
        <Root.Screen name="NoteEdit" component={NoteEditScreen} options={({ route }) => ({ title: route.params?.id == null ? 'New Note' : 'Note', presentation: 'modal', sheetGrabberVisible: true })} />
        <Root.Screen name="Logs" component={LogsScreen} options={{ title: 'Logs' }} />
        <Root.Screen name="Language" component={LanguageScreen} options={{ title: 'Language' }} />
        <Root.Screen name="Nicknames" component={NicknamesScreen} options={{ title: 'Nicknames' }} />
        <Root.Screen name="Connectors" component={ConnectorsScreen} options={{ title: 'Connections' }} />
        <Root.Screen name="Connector" component={ConnectorScreen} options={({ route }) => ({ title: route.params.title })} />
        <Root.Screen name="AddConnector" component={AddConnectorScreen} options={{ title: 'Add a Connection', presentation: 'modal', sheetGrabberVisible: true }} />
        <Root.Screen name="McpServerEdit" component={McpServerEditScreen} options={{ title: 'MCP Server', presentation: 'modal', sheetGrabberVisible: true }} />
      </Root.Navigator>
    </NavigationContainer>
  )
}
