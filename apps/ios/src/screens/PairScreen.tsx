import { Text, View } from 'nitro-ui-renderer'

export function PairScreen() {
  return (
    <View layout={{ flex: 1, justifyContent: 'center', alignItems: 'center' }}>
      <Text numberOfLines={1} iosRenderer="core-text">Pair</Text>
    </View>
  )
}
