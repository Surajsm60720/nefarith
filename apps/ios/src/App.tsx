import { useEffect } from 'react'
import { createBottomTabNavigator, NavigationContainer } from 'nitro-ui-navigation'
import { ChatsScreen } from './screens/ChatsScreen'
import { PairScreen } from './screens/PairScreen'
import { SettingsScreen } from './screens/SettingsScreen'
import { StageScreen } from './screens/StageScreen'
import { refreshConnection, useApp } from './state'

const Tab = createBottomTabNavigator()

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
      <Tab.Navigator>
        <Tab.Screen name="Stage" component={StageScreen} options={{ title: 'Stage', tabBarIcon: { sfSymbol: 'sparkles' } }} />
        <Tab.Screen name="Chats" component={ChatsScreen} options={{ title: 'Chats', tabBarIcon: { sfSymbol: 'bubble.left.and.bubble.right' } }} />
        <Tab.Screen name="Settings" component={SettingsScreen} options={{ title: 'Settings', tabBarIcon: { sfSymbol: 'gearshape' } }} />
      </Tab.Navigator>
    </NavigationContainer>
  )
}
