import { onSettled } from 'solid-js'
import { api, notify, writerNow } from '@/sdk/solid'
import type { CommandContribution } from '@/sdk/solid'
import { deadline, type Cancel } from '../../lib/timers.shared.ts'
import { pairingOriginPort } from './pairing.shared.ts'
import { ArmWindowPairingAction } from './refs.ts'

const canPairWindow = () =>
  window.top === window &&
  matchMedia('(display-mode: standalone)').matches &&
  pairingOriginPort(location.origin) !== undefined

const pairingFragment = /^#ultimate-inbox-pair=[0-9a-f]{48}$/
let arming = false
let active: { marker: string; before: string; expiresAt: number; cancel: Cancel } | undefined

function replaceFragment(fragment: string) {
  const url = new URL(location.href)
  url.hash = fragment
  history.replaceState(history.state, '', url)
}

export function PairingFragment() {
  onSettled(() => {
    const clearOrphan = () => {
      const hash = location.hash
      if (!pairingFragment.test(hash) || !canPairWindow()) return
      const pairing = active?.marker === hash ? active : undefined
      if (!pairing || Date.now() >= pairing.expiresAt) replaceFragment(pairing?.before ?? '')
    }
    clearOrphan()
    window.addEventListener('popstate', clearOrphan)
    window.addEventListener('pageshow', clearOrphan)
    return () => {
      window.removeEventListener('popstate', clearOrphan)
      window.removeEventListener('pageshow', clearOrphan)
    }
  })
  return null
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
      const fragment = location.href.match(/#.*$/)?.[0] ?? ''
      const before =
        active?.marker === fragment ? active.before : pairingFragment.test(fragment) ? '' : fragment
      replaceFragment(marker)
      active?.cancel()
      const cancel = deadline(expiresAt - Date.now(), () => {
        active = undefined
        if (location.hash === marker) replaceFragment(before)
      })
      active = { marker, before, expiresAt, cancel }
      notify({
        level: 'info',
        message: 'Now choose Pair Ultimate window in the native Inbox menu.',
      })
    } finally {
      arming = false
    }
  },
}
