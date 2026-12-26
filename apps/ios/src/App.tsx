import { useCallback, useEffect, useRef, type ComponentRef } from 'react'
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
import { NotificationKindScreen } from './screens/settings/NotificationKindScreen'
import { NotificationsScreen } from './screens/settings/NotificationsScreen'
import type { MemoryFilter, MemoryKind } from './library'
import { startConnectionChecks } from './connectionCheck'
import type { TabName } from './links'
import { kindInfo, type Kind } from './notifications'
import { openPendingLink } from './openLink'
import { getState, onLink, refreshConnection, useApp } from './state'
import { getSyncState, onSyncState, reconnectNow, startSync, stopSync } from './sync'
import { talk } from './talk'
import { startVoiceRoute } from './voiceRoute'
import { haptic } from './native'

export type RootRoutes = {
  /** `screen`: the tab to show. */
  Home: { screen: TabName } | undefined
  /** `messageId`: open at this message (a search hit) instead of the newest. */
  Chat: {
    threadId: string
    title: string
    messageId?: string
    /** From a notification: if the chat is gone, show Chats instead. */
    orChats?: boolean
  }
  ChatEdit: { threadId: string; title: string }
  ChatsCleanup: undefined
  /** `agentId`: only what she keeps (from Settings › Nicknames). */
  Memories: { filter?: MemoryFilter; agentId?: string; title?: string } | undefined
  MemoryEdit: { id?: number; kind?: MemoryKind }
  Reminders: undefined
  ReminderEdit: { id?: number }
  Notes: undefined
  NoteEdit: { id?: number }
  Logs: undefined
  Language: undefined
  Nicknames: undefined
  Notifications: undefined
  NotificationKind: { kind: Kind }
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
      <Tab.Screen name="Stage" component={StageScreen} options={{ title: 'Stage', tabBarIcon: { sfSymbol: 'person.wave.2' } }} />
      <Tab.Screen name="Connections" component={ConnectionsTab} options={{ title: 'Connectors', tabBarIcon: { sfSymbol: 'powerplug' } }} />
      <Tab.Screen name="Settings" component={SettingsScreen} options={{ title: 'Settings', tabBarIcon: { sfSymbol: 'gearshape' } }} />
    </Tab.Navigator>
  )
}

/** The tab in front, from the navigation state: a light selection haptic when it changes. */
let shownTab: string | null = null
function onNavigationState(navState: unknown) {
  const home = (navState as { routes?: { name: string; state?: { index?: number; routeNames?: string[]; routes?: { name: string }[] } }[] } | undefined)?.routes?.[0]
  const tabs = home?.name === 'Home' ? home.state : undefined
  const tab = tabs?.routes?.[tabs.index ?? 0]?.name ?? null
  if (tab && shownTab && tab !== shownTab) haptic('select')
  if (tab) shownTab = tab
}

function getConnectionState() {
  return getState().connection.state
}

export function App() {
  const paired = useApp((s) => s.connection.state !== 'unpaired')
  const online = useApp((s) => s.connection.state === 'online')

  // Check the hub now and then (connectionCheck.ts): every few seconds while it doesn't answer,
  // so the app connects on its own soon after the Mac wakes or the hub starts; never in the
  // background.
  useEffect(() => {
    const checks = startConnectionChecks(() => refreshConnection({ periodic: true }))
    // The live stream got through while the app still thought the hub was away: check now.
    const unsubscribe = onSyncState(() => {
      if (getSyncState() === 'live' && getConnectionState() !== 'online') checks.checkNow()
    })
    const app = talk.addOnEventListener((name, raw) => {
      if (name !== 'app') return
      let state = ''
      try {
        state = String((JSON.parse(raw) as { state?: unknown }).state ?? '')
      } catch {
        return
      }
      if (state === 'background') checks.pause()
      else if (state === 'active') checks.resume()
    })
    return () => {
      checks.stop()
      unsubscribe()
      app.remove()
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

  // Links (links.ts): one the app was opened with, once the screens are up, and any that come later.
  // Unpaired, the pairing screen takes them.
  const container = useRef<ComponentRef<typeof NavigationContainer>>(null)
  const openedWith = useCallback(() => openPendingLink(container.current, true), [])
  useEffect(() => (paired ? onLink(() => openPendingLink(container.current, false)) : undefined), [paired])

  if (!paired) return <PairScreen />

  return (
    <NavigationContainer ref={container} onReady={openedWith} onStateChange={onNavigationState}>
      <Root.Navigator initialRouteName="Home">
        <Root.Screen name="Home" component={Home} options={{ headerShown: false }} />
        {/* Her own header (face, name, mood) over her theme; the edge swipe back still works. */}
        <Root.Screen name="Chat" component={ChatScreen} options={({ route }) => ({ title: route.params.title, headerShown: false })} />
<Root.Screen name="ChatEdit" component={ChatEditScreen} options={{ title: 'Chat', presentation: 'modal', sheetGrabberVisible: true }} />
        <Root.Screen name="ChatsCleanup" component={ChatsCleanupScreen} options={{ title: 'Delete Old Chats', presentation: 'modal', sheetGrabberVisible: true }} />
        <Root.Screen name="Memories" component={MemoriesScreen} options={({ route }) => ({ title: route.params?.title ?? 'Memories' })} />
        <Root.Screen name="MemoryEdit" component={MemoryEditScreen} options={({ route }) => ({ title: route.params?.id == null ? 'New Memory' : 'Memory', presentation: 'modal', sheetGrabberVisible: true })} />
        <Root.Screen name="Reminders" component={RemindersScreen} options={{ title: 'Reminders' }} />
        <Root.Screen name="ReminderEdit" component={ReminderEditScreen} options={({ route }) => ({ title: route.params?.id == null ? 'New Reminder' : 'Reminder', presentation: 'modal', sheetGrabberVisible: true })} />
        <Root.Screen name="Notes" component={NotesScreen} options={{ title: 'Notes' }} />
        <Root.Screen name="NoteEdit" component={NoteEditScreen} options={({ route }) => ({ title: route.params?.id == null ? 'New Note' : 'Note', presentation: 'modal', sheetGrabberVisible: true })} />
        <Root.Screen name="Logs" component={LogsScreen} options={{ title: 'Logs' }} />
        <Root.Screen name="Language" component={LanguageScreen} options={{ title: 'Language' }} />
        <Root.Screen name="Nicknames" component={NicknamesScreen} options={{ title: 'Nicknames' }} />
        <Root.Screen name="Notifications" component={NotificationsScreen} options={{ title: 'Notifications' }} />
        <Root.Screen name="NotificationKind" component={NotificationKindScreen} options={({ route }) => ({ title: kindInfo(route.params.kind)?.title ?? 'Notification' })} />
        <Root.Screen name="Connectors" component={ConnectorsScreen} options={{ title: 'Connections' }} />
        <Root.Screen name="Connector" component={ConnectorScreen} options={({ route }) => ({ title: route.params.title })} />
        <Root.Screen name="AddConnector" component={AddConnectorScreen} options={{ title: 'Add a connection', presentation: 'modal', sheetGrabberVisible: true }} />
        <Root.Screen name="McpServerEdit" component={McpServerEditScreen} options={{ title: 'MCP Server', presentation: 'modal', sheetGrabberVisible: true }} />
      </Root.Navigator>
    </NavigationContainer>
  )
}
