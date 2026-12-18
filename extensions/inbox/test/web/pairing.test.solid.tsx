import { createHash, webcrypto } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { renderSolid } from '../../../../test/web/solid-dom-setup.ts'
import { currentContext } from '../../../../web/src/sdk/actions.ts'
import { api, store } from '../../../../web/src/sdk/client.ts'
import { PairingFragment } from '../../pairing.web.ts'
import { ArmWindowPairingAction } from '../../refs.ts'
import inbox from '../../web.solid.tsx'

vi.mock('../../../../web/src/sdk/client.ts', async () => {
  const { createStore } = await import('../../../../web/src/sdk/store.ts')
  const { createRegistry } = await import('../../../../web/src/sdk/registry.ts')
  return {
    api: { action: vi.fn<() => Promise<{ expiresAt: number }>>() },
    store: createStore(),
    registry: createRegistry(),
  }
})

const dom = (
  globalThis as typeof globalThis & {
    jsdom: { reconfigure(settings: { url: string }): void }
  }
).jsdom
const pair = inbox.commands!.find(
  (command) => command.title === 'Pair this window with native Inbox',
)!

it('runs only in a top-level local app and restores a pairing fragment without replacing later navigation', async () => {
  const context = currentContext()
  const action = vi.mocked(api.action)
  const frame = document.createElement('iframe')
  document.body.append(frame)
  let standalone = false
  vi.stubGlobal('matchMedia', () => ({ matches: standalone }))
  vi.stubGlobal('crypto', webcrypto)
  vi.useFakeTimers()
  action.mockImplementation(async () => ({ expiresAt: Date.now() + 90_000 }))
  try {
    expect(pair.when!(context)).toBe(false)
    await pair.run(context)
    standalone = true
    vi.stubGlobal('top', frame.contentWindow)
    expect(pair.when!(context)).toBe(false)
    await pair.run(context)
    vi.stubGlobal('top', window)
    dom.reconfigure({ url: 'https://remote.example/' })
    expect(pair.when!(context)).toBe(false)
    await pair.run(context)
    expect(action).not.toHaveBeenCalled()

    dom.reconfigure({ url: 'http://ultimate.localhost:4919/?conversation=7#existing' })
    expect(pair.when!(context)).toBe(true)
    await pair.run(context)
    const marker = location.hash
    expect(marker).toMatch(/^#ultimate-inbox-pair=[0-9a-f]{48}$/)
    const nonce = marker.split('=')[1]
    expect(action).toHaveBeenCalledWith(
      ArmWindowPairingAction,
      {
        origin: 'http://ultimate.localhost:4919',
        digest: createHash('sha256').update(nonce).digest('hex'),
      },
      { who: 'person' },
    )
    expect(store.getState().notices.at(-1)?.message).toBe(
      'Now choose Pair Ultimate window in the native Inbox menu.',
    )
    await pair.run(context)
    expect(location.hash).not.toBe(marker)
    vi.advanceTimersByTime(90_000)
    expect(location.href).toBe('http://ultimate.localhost:4919/?conversation=7#existing')

    await pair.run(context)
    history.replaceState(history.state, '', '#new')
    vi.advanceTimersByTime(90_000)
    expect(location.hash).toBe('#new')
  } finally {
    frame.remove()
    action.mockReset()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})

it('clears an orphaned pairing fragment after reload or history traversal', async () => {
  const origin = 'http://ultimate.localhost:4919'
  const orphan = `#ultimate-inbox-pair=${'a'.repeat(48)}`
  dom.reconfigure({ url: `${origin}/?conversation=7${orphan}` })
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  vi.stubGlobal('crypto', webcrypto)
  vi.useFakeTimers()
  const action = vi.mocked(api.action)
  action.mockImplementation(async () => ({ expiresAt: Date.now() + 90_000 }))
  const revisit = (hash: string) => {
    history.replaceState(history.state, '', hash)
    window.dispatchEvent(new PopStateEvent('popstate'))
  }
  try {
    renderSolid(() => <PairingFragment />)
    expect.soft(location.href).toBe(`${origin}/?conversation=7`)

    revisit('#existing')
    expect(location.hash).toBe('#existing')
    await pair.run(currentContext())
    const marker = location.hash
    revisit(marker)
    expect(location.hash).toBe(marker)
    revisit('#elsewhere')
    vi.advanceTimersByTime(90_000)
    revisit(marker)
    expect.soft(location.hash).toBe('')

    history.replaceState(history.state, '', orphan)
    await pair.run(currentContext())
    vi.advanceTimersByTime(90_000)
    expect(location.hash).toBe('')
  } finally {
    action.mockReset()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})
