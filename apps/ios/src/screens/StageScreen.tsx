import { Text, View } from 'nitro-ui-renderer'
import { night } from '../theme'

/** Home: the companion on stage, her line, and talking. (Built in the stage work.) */
export function StageScreen() {
  return (
    <View layout={{ flex: 1, justifyContent: 'center', alignItems: 'center' }} style={{ background: night.sky }}>
      <Text color={night.moon} numberOfLines={1} iosRenderer="core-text">Stage</Text>
    </View>
  )
}
