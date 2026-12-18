import { createAgent } from '@ui-sdk/solid/agent'
import { flush } from 'solid-js'
import { afterEach, expect, it, vi } from 'vitest'
import { FakeSource, fakeSubscriptions } from '../../../../test/web/fake-source.ts'
import { renderSolid } from '../../../../test/web/solid-dom-setup.ts'

const harness = vi.hoisted(() => {
  const endpoint = 'https://push.example.test/device'
  const unsubscribe = vi.fn<() => Promise<boolean>>(async () => true)
  const subscription = { endpoint, unsubscribe, toJSON: () => ({ endpoint }) }
  const restored = Promise.withResolvers<typeof subscription>()
  const pushManager = { getSubscription: () => restored.promise }
  class Registration {
    get pushManager() {
      return pushManager
    }
    async getNotifications() {
      return []
    }
  }
  const register = vi.fn<(path: string) => Promise<Registration>>(async () => new Registration())
  vi.stubGlobal('ServiceWorkerRegistration', Registration)
  vi.stubGlobal('Notification', { permission: 'granted' })
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: Object.assign(new EventTarget(), { register }),
  })
  return {
    endpoint,
    register,
    restore: () => restored.resolve(subscription),
    unsubscribe,
    sources: [] as FakeSource[],
    actions: [] as { name: string; args: unknown; source: string | null }[],
  }
})
vi.mock('../../../../web/src/sdk/client.ts', async () => {
  const { createStore } = await import('../../../../web/src/sdk/store.ts')
  const { createApi } = await import('../../../../web/src/sdk/api.ts')
  const { createReads } = await import('../../../../web/src/sdk/reads.ts')
  const { createRegistry } = await import('../../../../web/src/sdk/registry.ts')
  const { createUiState } = await import('../../../../web/src/sdk/ui-state.ts')
  const server = fakeSubscriptions(harness.sources)
  const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = input as string
    const action = /^\/api\/extensions\/push\/actions\/(\w+)$/.exec(path)
    if (!action) return server.handle(path, init) ?? Response.json({ ok: true })
    const { args } = JSON.parse(init!.body as string) as { args: unknown }
    const source = new Headers(init!.headers).get('x-ultimate-source')
    harness.actions.push({ name: action[1], args, source })
    return Response.json({ result: null })
  }
  const store = createStore({
    eventSource: (url) => {
      const stream = new FakeSource(url)
      harness.sources.push(stream)
      return stream
    },
    fetch,
  })
  const api = createApi(store, { fetch })
  return {
    store,
    api,
    reads: createReads(api, store),
    registry: createRegistry(),
    uiState: createUiState(undefined),
  }
})

import { store } from '../../../../web/src/sdk/client.ts'
import { events } from '../../../../web/src/sdk/events.ts'
import { setPageActive } from '../../../../web/src/sdk/page.ts'
import { Bell, Pusher } from '../../notifications.solid.tsx'

const agent = createAgent()
afterEach(() => {
  store.stop()
  vi.useRealTimers()
})

async function act(step: Parameters<typeof agent.act>[0]['steps'][number]) {
  const result = agent.act({ steps: [step] })
  await vi.advanceTimersByTimeAsync(100)
  flush()
  return result
}

it('starts push on activation, reports only visible presence, and lets an agent unsubscribe', async ({
  onTestFinished,
}) => {
  const { endpoint, register, unsubscribe, actions } = harness
  const open = vi.fn<(data: unknown) => void>()
  onTestFinished(events.on('inbox:open', open))
  const notificationClick = () =>
    navigator.serviceWorker.dispatchEvent(
      new MessageEvent('message', { data: { type: 'ultimate:open', url: '/?inbox=7' } }),
    )
  const showProject = async (active: boolean) => {
    setPageActive(active)
    flush()
    await vi.advanceTimersByTimeAsync(10)
  }
  const presence = () => actions.filter(({ name }) => name === 'present').map(({ args }) => args)
  vi.useFakeTimers()
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  onTestFinished(() => {
    vi.unstubAllGlobals()
  })
  setPageActive(false)
  store.start()
  harness.sources[0].open()
  const container = renderSolid(() => (
    <>
      <Pusher />
      <Bell />
    </>
  ))
  await vi.advanceTimersByTimeAsync(10)
  notificationClick()
  expect(register).not.toHaveBeenCalled()
  expect(open).not.toHaveBeenCalled()
  expect(actions).toEqual([])

  await showProject(true)
  await showProject(false)
  harness.restore()
  await vi.advanceTimersByTimeAsync(10)
  expect(actions).toEqual([])

  await showProject(true)
  expect(presence()).toEqual([{ endpoint, visible: true }])
  notificationClick()
  expect(open).toHaveBeenCalledExactlyOnceWith({ key: '7' })

  await showProject(false)
  await vi.advanceTimersByTimeAsync(20_000)
  notificationClick()
  expect(open).toHaveBeenCalledOnce()
  expect(presence()).toEqual([
    { endpoint, visible: true },
    { endpoint, visible: false },
  ])

  await showProject(true)
  expect(register).toHaveBeenCalledExactlyOnceWith('/sw.js')
  expect(actions.filter(({ name }) => name === 'subscribe')).toHaveLength(1)
  expect(presence().at(-1)).toEqual({ endpoint, visible: true })

  expect(container.querySelector('button[aria-label="Notifications"]')?.textContent).toBe('notify')
  const trigger = agent.snapshot().find((entry) => entry.label === 'Notifications')
  expect(trigger).toMatchObject({ component: 'popover', open: false })
  const changes = vi.fn<Parameters<typeof agent.subscribe>[0]>()
  onTestFinished(agent.subscribe(changes))
  expect(await act({ ref: trigger!.ref, action: 'setOpen', args: [true] })).toMatchObject({
    ok: true,
  })
  const toggle = agent
    .snapshot()
    .find((entry) => !entry.offPage && entry.label === 'Notifications on this device')
  expect(toggle).toMatchObject({ component: 'switch', checked: true })
  expect(await act({ ref: toggle!.ref, action: 'setChecked', args: [false] })).toMatchObject({
    ok: true,
  })
  expect(unsubscribe).toHaveBeenCalledOnce()
  expect(harness.actions).toContainEqual({
    name: 'unsubscribe',
    args: { endpoint },
    source: 'agent',
  })
  expect(container.querySelector('[role="switch"]')?.getAttribute('aria-checked')).toBe('false')
  expect(changes).toHaveBeenCalledWith(
    expect.objectContaining({
      label: 'Notifications on this device',
      key: 'checked',
      value: false,
      source: 'agent',
    }),
  )
})
