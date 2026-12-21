import { flush } from 'solid-js'
import { afterEach, expect, it, vi } from 'vitest'
import { SOURCE_HEADER, UI_REVISION } from '../../shared/protocol.ts'
import type { StreamedView, SystemInfo, UiUpdateRequest } from '../../shared/protocol.ts'
import { FakeSource, fakeSubscriptions } from './fake-source.ts'

function storage() {
  const values = new Map<string, string>()
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: vi.fn<Storage['setItem']>((key, value) => {
      values.set(key, value)
    }),
    removeItem: (key: string) => values.delete(key),
  }
}

let stop: (() => void) | undefined
afterEach(() => {
  try {
    stop?.()
  } finally {
    stop = undefined
    vi.unstubAllGlobals()
    vi.useRealTimers()
  }
})

async function setup(pagePath = '/', embedded = false) {
  vi.resetModules()
  vi.useFakeTimers()
  const location = {
    href: `http://localhost${pagePath}`,
    get search() {
      return new URL(this.href).search
    },
    reload: vi.fn<() => void>(),
  }
  const window = new EventTarget()
  Object.assign(window, { top: embedded ? new EventTarget() : window })
  const writeUrl = (_state: unknown, _title: string, url: URL) => (location.href = url.href)
  const session = storage()
  const local = storage()
  const toggle = vi.fn<DOMTokenList['toggle']>()
  const setAttribute = vi.fn<Element['setAttribute']>()
  const source = new FakeSource('/api/events')
  const server = fakeSubscriptions([source])
  const writes: { change: UiUpdateRequest; source: string | null }[] = []
  vi.stubGlobal('window', window)
  vi.stubGlobal('location', location)
  vi.stubGlobal('history', { replaceState: writeUrl, pushState: writeUrl })
  vi.stubGlobal('sessionStorage', session)
  vi.stubGlobal('localStorage', local)
  vi.stubGlobal('document', {
    addEventListener() {},
    removeEventListener() {},
    getElementById: () => null,
    querySelector: (selector: string) =>
      selector === 'meta[name=ultimate-web]' ? { content: 'old' } : { setAttribute },
    documentElement: { classList: { toggle } },
  })
  vi.stubGlobal('addEventListener', () => {})
  vi.stubGlobal('EventSource', function () {
    return source
  })
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    if (path === '/api/ui') {
      const request = new Request(new URL(path, location.href), init)
      writes.push({
        change: (await request.json()) as UiUpdateRequest,
        source: request.headers.get(SOURCE_HEADER),
      })
      return Response.json({ ok: true, rev: 8 })
    }
    return server.handle(path, init) ?? Response.json({ providers: [], models: [] })
  })
  const { store, uiState } = await import('../../web/src/sdk/client.ts')
  stop = () => store.stop()
  store.start()
  source.open()
  return { location, session, local, toggle, setAttribute, source, server, store, uiState, writes }
}

it('keeps syncing UI state, selection and theme, writing the theme only when it changes', async () => {
  const { location, session, local, toggle, setAttribute, source, server, store, uiState } =
    await setup()
  source.send('ui', { value: { 'shell.surface': 'agent' } })
  source.send('ui', { value: { 'shell.surface': 'system', 'shell.conversation': 7 } })
  await vi.advanceTimersByTimeAsync(10)
  location.href = 'http://localhost/'
  server.of(7, true)?.send('view', {
    conversation: { id: 7 },
    entries: [],
    docs: {},
  } as unknown as StreamedView)
  store.setUi({ theme: 'light' })
  expect(uiState.get('shell.surface')).toBe('system')
  expect(store.getState().view?.conversation.id).toBe(7)
  expect(location.href).toBe('http://localhost/?conversation=7')
  expect(local.getItem('ultimate.theme')).toBe('light')
  expect(toggle).toHaveBeenLastCalledWith('dark', false)
  expect(setAttribute).toHaveBeenLastCalledWith('content', '#f2f3f5')

  // Later updates with the same theme write nothing: a theme-color write per event leaked in Chrome app windows.
  const themeWrites = [setAttribute.mock.calls.length, toggle.mock.calls.length]
  source.send('ui', { value: { 'shell.surface': 'agent', 'shell.conversation': 7 } })
  store.setUi({ theme: 'light' })
  expect([setAttribute.mock.calls.length, toggle.mock.calls.length]).toEqual(themeWrites)
  store.setUi({ theme: 'dark' })
  expect(local.getItem('ultimate.theme')).toBe('dark')
  expect(toggle).toHaveBeenLastCalledWith('dark', true)
  expect(setAttribute).toHaveBeenLastCalledWith('content', '#0e0e10')

  source.send('system', {
    web: { id: 'new', changed: ['web/src/sdk/client.ts'] },
    process: { pid: 1, generation: 1 },
  } as SystemInfo)
  await vi.advanceTimersByTimeAsync(1000)
  expect(session.setItem.mock.calls.filter(([key]) => key === 'ultimate.web-switch')).toHaveLength(
    1,
  )
  expect(location.reload).toHaveBeenCalledOnce()
})

it('keeps resident selection local and shares edits made in the foreground only', async () => {
  const { location, source, uiState, writes } = await setup(
    '/?shell&projectView&conversation=7',
    true,
  )
  const { setPageActive } = await import('../../web/src/sdk/page.ts')
  const { writingAs } = await import('../../web/src/sdk/writer.ts')
  source.send('ui', {
    value: { 'shell.conversation': 42, 'shell.panelWidth': 352, 'ext.example.pref': 'saved' },
  })
  writingAs('app', () => uiState.set('ext.example.pref', 'cold effect'))
  expect(uiState.get('shell.conversation')).toBe(7)
  expect(uiState.get('ext.example.pref')).toBe('saved')
  await uiState.flush()
  expect(writes).toEqual([])

  setPageActive(true)
  flush()
  uiState.set('shell.conversation', 8)
  uiState.set('shell.panelWidth', 480)
  uiState.set('shell.modifierHints', false)
  setPageActive(false)
  flush()
  writingAs('app', () => uiState.set('ext.example.pref', 'parked effect'))
  expect(uiState.get('ext.example.pref')).toBe('saved')
  await uiState.flush()
  expect(writes).toMatchObject([
    {
      source: 'person',
      change: {
        ops: [
          { key: 'shell.panelWidth', value: 480, who: 'person' },
          { key: 'shell.modifierHints', value: false, who: 'person' },
        ],
      },
    },
  ])
  expect(new URL(location.href).searchParams.get('conversation')).toBe('8')

  source.send('ui', {
    value: {
      'shell.conversation': 43,
      'shell.panelWidth': 500,
      'ext.example.pref': 'other tab',
      [UI_REVISION]: 9,
    },
  })
  expect(uiState.get('shell.conversation')).toBe(8)
  expect(uiState.get('shell.panelWidth')).toBe(500)
  expect(uiState.get('ext.example.pref')).toBe('other tab')
})
