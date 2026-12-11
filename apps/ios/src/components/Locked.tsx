import { useNavigation, type StackNavigationProp } from 'nitro-ui-navigation'
import { Text, View } from 'nitro-ui-renderer'
import type { RootRoutes } from '../App'
import { space, withAlpha } from '../theme'
import { Button, Card, controlTint, Icon, useOnStage, usePalette } from './ui'

/**
 * What a list shows while the lock hides it (the hub answered 423): that it's locked, and the
 * way to unlock. People nearby can still talk to her; they just can't see this.
 */
export function LockedCard({ text }: { text: string }) {
  const palette = usePalette()
  const her = useOnStage()
  const navigation = useNavigation<StackNavigationProp<RootRoutes>>()
  return (
    <Card padded>
      <View layout={{ alignItems: 'center', gap: space.s, paddingTop: space.s }}>
        <View layout={{ width: 52, height: 52, justifyContent: 'center', alignItems: 'center' }} style={{ background: withAlpha(palette.secondary, 0.16), cornerRadius: 26 }}>
          <Icon name="lock.fill" size={24} color={palette.secondary} />
        </View>
        <Text fontSize={17} fontWeight="semibold" color={palette.label} textAlign="center" iosRenderer="label">
          Locked
        </Text>
        <Text fontSize={15} color={palette.secondary} textAlign="center" lineHeight={20} iosRenderer="label">
          {text}
        </Text>
      </View>
      <Button title="Unlock" symbol="lock.open.fill" prominent tint={controlTint(her)} onPress={() => navigation.push('Unlock', { mode: 'unlock' })} />
    </Card>
  )
}

/** A small "Locked" mark for a row (a locked chat). */
export function LockedMark() {
  const palette = usePalette()
  return (
    <View
      layout={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, height: 22 }}
      style={{ background: withAlpha(palette.secondary, 0.16), cornerRadius: 11 }}
    >
      <Icon name="lock.fill" size={11} color={palette.secondary} />
      <Text fontSize={12} fontWeight="semibold" color={palette.secondary} numberOfLines={1} iosRenderer="core-text">
        Locked
      </Text>
    </View>
  )
}
