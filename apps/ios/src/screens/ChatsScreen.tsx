import { Text, View } from 'nitro-ui-renderer'

export function ChatsScreen() {
  return (
    <View layout={{ flex: 1, justifyContent: 'center', alignItems: 'center' }}>
      <Text numberOfLines={1} iosRenderer="core-text">Chats</Text>
    </View>
  )
}
