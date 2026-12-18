import { settle } from '@ui-sdk/core/testing'
import { flush } from 'solid-js'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ROOT } from '@/sdk/solid'
import { FakeSource, fakeSubscriptions } from '../../../../test/web/fake-source.ts'
import { renderSolid } from '../../../../test/web/solid-dom-setup.ts'
import { store, uiState } from '../../../../web/src/sdk/client.ts'
import { LinkOverlay } from '../../chrome.solid.tsx'
import { SELECTED } from '../../items.shared.ts'
import { ClaimInstalledAction, InstalledOpenDoc } from '../../refs.ts'

const harness = vi.hoisted(() => ({
  sources: [] as FakeSource[],
  server: undefined as ReturnType<typeof fakeSubscriptions> | undefined,
  action: vi.fn<(...args: unknown[]) => Promise<boolean>>(),
}))

vi.mock('../../../../web/src/sdk/client.ts', async () => {
  const { createStore } = await import('../../../../web/src/sdk/store.ts')
  const { createRegistry } = await import('../../../../web/src/sdk/registry.ts')
  const { createUiState } = await import('../../../../web/src/sdk/ui-state.ts')
  return {
    store: createStore({
      eventSource: (url) => {
        const stream = new FakeSource(url)
        harness.sources.push(stream)
        return stream
      },
      fetch: async (url, init) =>
        harness.server?.handle(url as string, init) ?? Response.json({ ok: true }),
    }),
    registry: createRegistry(),
    uiState: createUiState(undefined),
    api: { action: harness.action },
  }
})

beforeEach(() => {
  harness.action.mockReset()
  harness.server = fakeSubscriptions(harness.sources)
  store.start()
  harness.sources.at(-1)!.open()
})
afterEach(() => {
  store.stop()
  harness.sources.length = 0
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function mount(standalone: boolean, initiallyFocused: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: standalone && query === '(display-mode: standalone)',
    addEventListener() {},
  }))
  const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(initiallyFocused)
  renderSolid(() => <LinkOverlay entries={[{ key: 'message:15', at: 100 }]} />)
  return (focused: boolean) => {
    focus.mockReturnValue(focused)
    window.dispatchEvent(new Event(focused ? 'focus' : 'blur'))
  }
}

const request = () => ({
  nonce: 'link',
  key: 'message:15',
  origin: location.origin,
  expiresAt: Date.now() + 8000,
})

it('never subscribes to installed links in a regular focused tab', async () => {
  mount(false, true)
  await settle()
  expect(harness.server!.of(ROOT)).toBeUndefined()
  expect(harness.action).not.toHaveBeenCalled()
  expect(uiState.get(SELECTED)).toBeUndefined()
})

it('claims only when a matching standalone page gets focus and opens in that same page after acceptance', async () => {
  const focus = mount(true, false)
  await settle()
  const url = location.href
  const stream = harness.server!.of(ROOT)!
  const send = (value: NonNullable<typeof InstalledOpenDoc.value>) =>
    stream.send('doc', { kind: InstalledOpenDoc.kind, value })
  const link = request()
  send({ request: link })
  flush()
  expect(harness.action).not.toHaveBeenCalled()
  expect(uiState.get(SELECTED)).toBeUndefined()

  send({ request: { ...link, origin: 'http://other.localhost' } })
  focus(true)
  flush()
  expect(harness.action).not.toHaveBeenCalled()

  const accepted = Promise.withResolvers<boolean>()
  harness.action.mockReturnValueOnce(accepted.promise)
  send({ request: link })
  flush()
  expect(harness.action).toHaveBeenCalledExactlyOnceWith(
    ClaimInstalledAction,
    { nonce: link.nonce, origin: location.origin },
    { signal: expect.any(AbortSignal) },
  )
  expect(uiState.get(SELECTED)).toBeUndefined()
  send({})
  focus(false)
  flush()
  accepted.resolve(true)
  await settle()
  expect(uiState.get(SELECTED)).toEqual({ key: 'message:15', at: 100, open: true })
  expect(uiState.get('shell.surface')).toBe('board')
  expect(location.href).toBe(url)
})
