import { useEffect } from 'react'
import { createBottomTabNavigator, createStackNavigator, NavigationContainer } from 'nitro-ui-navigation'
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
import { ConnectorScreen } from './screens/settings/ConnectorScreen'
import { ConnectorsScreen } from './screens/settings/ConnectorsScreen'
import { LanguageScreen } from './screens/settings/LanguageScreen'
import { NicknamesScreen } from './screens/settings/NicknamesScreen'
import { EnrolScreen } from './screens/settings/EnrolScreen'
import { YourVoiceScreen } from './screens/settings/YourVoiceScreen'
import { UnlockScreen, unlockTitle, type UnlockMode } from './screens/UnlockScreen'
import { refreshLock } from './lock'
import type { EnrolWho } from './lockWords'
import type { MemoryFilter, MemoryKind } from './library'
import { refreshConnection, useApp } from './state'
import { reconnectNow, startSync, stopSync } from './sync'
import { startVoiceRoute } from './voiceRoute'

export type RootRoutes = {
  Home: undefined
  /** `messageId`: open at this message (a search hit) instead of the newest. */
  Chat: { threadId: string; title: string; messageId?: string }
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
  YourVoice: undefined
  /** Reading lines to set up a voice. */
  Enrol: { who: EnrolWho }
  /** The unlock sheet, or the passcode for a lock setting. `note` replaces its line. */
  Unlock: { mode: UnlockMode; note?: string }
}

const Root = createStackNavigator<RootRoutes>()
const Tab = createBottomTabNavigator()

function Home() {
  return (
    <Tab.Navigator>
      <Tab.Screen name="Stage" component={StageScreen} options={{ title: 'Stage', tabBarIcon: { sfSymbol: 'sparkles' } }} />
      <Tab.Screen name="Chats" component={ChatsScreen} options={{ title: 'Chats', tabBarIcon: { sfSymbol: 'bubble.left.and.bubble.right' } }} />
      <Tab.Screen name="Library" component={LibraryScreen} options={{ title: 'Library', tabBarIcon: { sfSymbol: 'books.vertical' } }} />
      <Tab.Screen name="Settings" component={SettingsScreen} options={{ title: 'Settings', tabBarIcon: { sfSymbol: 'gearshape' } }} />
    </Tab.Navigator>
  )
}

export function App() {
  const paired = useApp((s) => s.connection.state !== 'unpaired')
  const online = useApp((s) => s.connection.state === 'online')

  useEffect(() => {
    void refreshConnection()
    // Addresses change (Wi‑Fi to cellular, Tailscale on and off): check again now and then.
    const timer = setInterval(() => void refreshConnection(), 30_000)
    return () => clearInterval(timer)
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
    if (online) {
      reconnectNow()
      void refreshLock()
    }
  }, [online])

  if (!paired) return <PairScreen />

  return (
    <NavigationContainer>
      <Root.Navigator initialRouteName="Home">
        <Root.Screen name="Home" component={Home} options={{ headerShown: false }} />
        <Root.Screen name="Chat" component={ChatScreen} options={({ route }) => ({ title: route.params.title })} />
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
        <Root.Screen name="YourVoice" component={YourVoiceScreen} options={{ title: 'Your Voice' }} />
        <Root.Screen
          name="Enrol"
          component={EnrolScreen}
          options={({ route }) => ({ title: route.params.who.kind === 'guest' ? 'Add a Voice' : 'Your Voice', presentation: 'modal', sheetGrabberVisible: true })}
        />
        <Root.Screen
          name="Unlock"
          component={UnlockScreen}
          options={({ route }) => ({ title: unlockTitle(route.params.mode), presentation: 'modal', sheetGrabberVisible: true })}
        />
      </Root.Navigator>
    </NavigationContainer>
  )
}
