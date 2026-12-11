import { useNavigation, type StackNavigationProp } from 'nitro-ui-navigation'
import { View } from 'nitro-ui-renderer'
import type { RootRoutes } from '../../App'
import { Button, Callout, usePalette } from '../../components/ui'
import { space } from '../../theme'

/** Connections while locked: accounts, settings and errors are hidden, and changes need an unlock. */
export function LockedNotice() {
  const palette = usePalette()
  const navigation = useNavigation<StackNavigationProp<RootRoutes>>()
  return (
    <View layout={{ gap: space.s }}>
      <Callout symbol="lock.fill" text="Locked. Accounts and settings are hidden, and changes need an unlock." color={palette.secondary} />
      <Button title="Unlock" symbol="lock.open.fill" small onPress={() => navigation.push('Unlock', { mode: 'unlock', note: 'Unlock to change connectors.' })} />
    </View>
  )
}
