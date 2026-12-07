import { useEffect } from 'react'
import { createBottomTabNavigator, createStackNavigator, NavigationContainer } from 'nitro-ui-navigation'
import { ChatScreen } from './screens/ChatScreen'
import { ChatsScreen } from './screens/ChatsScreen'
import { PairScreen } from './screens/PairScreen'
import { SettingsScreen } from './screens/SettingsScreen'
import { StageScreen } from './screens/StageScreen'
import { ConnectorScreen } from './screens/settings/ConnectorScreen'
import { ConnectorsScreen } from './screens/settings/ConnectorsScreen'
import { LanguageScreen } from './screens/settings/LanguageScreen'
import { NicknamesScreen } from './screens/settings/NicknamesScreen'
import { refreshConnection, useApp } from './state'

export type RootRoutes = {
  Home: undefined
  Chat: { threadId: string; title: string }
  Language: undefined
  Nicknames: undefined
  Connectors: undefined
  Connector: { id: string; title: string }
}

const Root = createStackNavigator<RootRoutes>()
const Tab = createBottomTabNavigator()

function Home() {
  return (
    <Tab.Navigator>
      <Tab.Screen name="Stage" component={StageScreen} options={{ title: 'Stage', tabBarIcon: { sfSymbol: 'sparkles' } }} />
      <Tab.Screen name="Chats" component={ChatsScreen} options={{ title: 'Chats', tabBarIcon: { sfSymbol: 'bubble.left.and.bubble.right' } }} />
      <Tab.Screen name="Settings" component={SettingsScreen} options={{ title: 'Settings', tabBarIcon: { sfSymbol: 'gearshape' } }} />
    </Tab.Navigator>
  )
}

export function App() {
  const paired = useApp((s) => s.connection.state !== 'unpaired')

  useEffect(() => {
    void refreshConnection()
    // Addresses change (Wi‑Fi to cellular, Tailscale on and off): check again now and then.
    const timer = setInterval(() => void refreshConnection(), 30_000)
    return () => clearInterval(timer)
  }, [])

  if (!paired) return <PairScreen />

  return (
    <NavigationContainer>
      <Root.Navigator initialRouteName="Home">
        <Root.Screen name="Home" component={Home} options={{ headerShown: false }} />
        <Root.Screen name="Chat" component={ChatScreen} options={({ route }) => ({ title: route.params.title })} />
        <Root.Screen name="Language" component={LanguageScreen} options={{ title: 'Language' }} />
        <Root.Screen name="Nicknames" component={NicknamesScreen} options={{ title: 'Nicknames' }} />
        <Root.Screen name="Connectors" component={ConnectorsScreen} options={{ title: 'Connections' }} />
        <Root.Screen name="Connector" component={ConnectorScreen} options={({ route }) => ({ title: route.params.title })} />
      </Root.Navigator>
    </NavigationContainer>
  )
}
