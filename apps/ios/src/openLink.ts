import type { NavigationContainer } from 'nitro-ui-navigation'
import type { ComponentRef } from 'react'
import { parseLink, planFor, routeFor, type Destination } from './links'
import { peekPendingLink } from './native'
import { refusePairLink } from './state'
import { talk } from './talk'

type Container = ComponentRef<typeof NavigationContainer>
/** What going somewhere takes, from the container (a link) or a screen (a row under Recent). */
type Navigator = Pick<Container, 'dispatch' | 'getRootState'>

/**
 * Goes where the link this app was opened with points. `cold`: the app was started by it. A pairing
 * link is refused while paired; one that started the app waits, so unpairing in the next few minutes
 * still finds it. A link we don't know has opened the app, and that's all it does.
 */
export function openPendingLink(container: Container | null, cold: boolean) {
  // Not up yet: `onReady` comes for it.
  if (!container?.isReady()) return
  const pending = peekPendingLink()
  if (!pending) return
  const link = parseLink(pending)
  if (link.kind === 'pair') {
    if (!cold) refusePairLink()
    return
  }
  talk.takePendingLink()
  if (link.kind === 'open') openDestination(container, link.to)
}

export function openDestination(container: Navigator, to: Destination) {
  const route = routeFor(to)
  const stack = container.getRootState()
  if (!stack) return
  const { close, tab, open } = planFor(route, stack.routes)
  if (close) container.dispatch({ type: 'POP', payload: { count: close } })
  if (tab) container.dispatch({ type: 'NAVIGATE', payload: { name: 'Home', params: { screen: tab } } })
  if (open && route.screen) container.dispatch({ type: 'PUSH', payload: { name: route.screen, params: 'params' in route ? route.params : undefined } })
}
