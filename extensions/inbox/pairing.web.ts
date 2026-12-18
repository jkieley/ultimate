import { api, notify, writerNow } from '@/sdk/solid'
import type { CommandContribution } from '@/sdk/solid'
import { deadline, type Cancel } from '../../lib/timers.shared.ts'
import { pairingOriginPort } from './pairing.shared.ts'
import { ArmWindowPairingAction } from './refs.ts'

const canPairWindow = () =>
  window.top === window &&
  matchMedia('(display-mode: standalone)').matches &&
  pairingOriginPort(location.origin) !== undefined

let arming = false
let active: { marker: string; before: string; cancel: Cancel } | undefined

function replaceFragment(fragment: string) {
  const url = new URL(location.href)
  url.hash = fragment
  history.replaceState(history.state, '', url)
}

export const pairWindowCommand: CommandContribution = {
  id: 'inbox.pair-window',
  title: 'Pair this window with native Inbox',
  when: canPairWindow,
  async run() {
    if (!canPairWindow() || arming) return
    arming = true
    const who = writerNow()
    try {
      const nonce = crypto.getRandomValues(new Uint8Array(24)).toHex()
      const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(nonce))
      const digest = new Uint8Array(hash).toHex()
      const { expiresAt } = await api.action(
        ArmWindowPairingAction,
        { origin: location.origin, digest },
        { who },
      )
      if (!canPairWindow()) return
      if (Date.now() >= expiresAt)
        throw new Error('Window pairing expired. Run this command again.')
      const marker = `#ultimate-inbox-pair=${nonce}`
      const before =
        active?.marker === location.hash ? active.before : (location.href.match(/#.*$/)?.[0] ?? '')
      replaceFragment(marker)
      active?.cancel()
      const cancel = deadline(expiresAt - Date.now(), () => {
        active = undefined
        if (location.hash === marker) replaceFragment(before)
      })
      active = { marker, before, cancel }
      notify({
        level: 'info',
        message: 'Now choose Pair Ultimate window in the native Inbox menu.',
      })
    } finally {
      arming = false
    }
  },
}
