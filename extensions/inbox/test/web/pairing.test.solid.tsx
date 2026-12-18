import { createHash, webcrypto } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { currentContext } from '../../../../web/src/sdk/actions.ts'
import { api, store } from '../../../../web/src/sdk/client.ts'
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

it('runs only in a top-level local app and restores a pairing fragment without replacing later navigation', async () => {
  const dom = (
    globalThis as typeof globalThis & {
      jsdom: { reconfigure(settings: { url: string }): void }
    }
  ).jsdom
  const pair = inbox.commands!.find(
    (command) => command.title === 'Pair this window with native Inbox',
  )!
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
