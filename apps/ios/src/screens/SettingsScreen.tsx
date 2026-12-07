import { Text, View } from 'nitro-ui-renderer'

export function SettingsScreen() {
  return (
    <View layout={{ flex: 1, justifyContent: 'center', alignItems: 'center' }}>
      <Text numberOfLines={1} iosRenderer="core-text">Settings</Text>
    </View>
  )
}
