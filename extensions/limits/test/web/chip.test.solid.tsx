import { settle } from '@ui-sdk/core/testing'
import { createAgent } from '@ui-sdk/solid/agent'
import { flush } from 'solid-js'
import { expect, it, vi } from 'vitest'
import { ROOT } from '@/sdk/solid'
import { FakeSource, fakeSubscriptions } from '../../../../test/web/fake-source.ts'
import { renderSolid } from '../../../../test/web/solid-dom-setup.ts'
import { store } from '../../../../web/src/sdk/client.ts'
import { Chip, STALE } from '../../chip.solid.tsx'
import { LimitsDoc } from '../../refs.ts'
import type { LimitsState } from '../../refs.ts'

const harness = vi.hoisted(() => ({ sources: [] as FakeSource[] }))
vi.mock('../../../../web/src/sdk/client.ts', async () => {
  const { createStore } = await import('../../../../web/src/sdk/store.ts')
  const { createApi } = await import('../../../../web/src/sdk/api.ts')
  const { createUiState } = await import('../../../../web/src/sdk/ui-state.ts')
  const fetch: typeof globalThis.fetch = async (input, init) =>
    server.handle(input as string, init) ?? Response.json({ result: null })
  const clientStore = createStore({
    eventSource: (url) => {
      const stream = new FakeSource(url)
      harness.sources.push(stream)
      return stream
    },
    fetch,
  })
  return {
    store: clientStore,
    api: createApi(clientStore, { fetch }),
    uiState: createUiState(undefined),
  }
})

const server = fakeSubscriptions(harness.sources)
const agent = createAgent()

it('opens global subscription readings and keeps resets, freshness and refresh failures honest', async ({
  onTestFinished,
}) => {
  const now = Date.parse('2026-11-29T12:00:00Z')
  vi.useFakeTimers({ now, toFake: ['Date'] })
  store.start()
  onTestFinished(() => {
    store.stop()
    vi.useRealTimers()
  })
  harness.sources.at(-1)!.open()
  const container = renderSolid(() => <Chip />)
  await settle()
  const publish = (readings: LimitsState['readings']) => {
    server.of(ROOT)!.send('doc', { kind: LimitsDoc.kind, value: { readings } })
    flush()
  }
  const chip = () => container.querySelector('[data-limits]')!
  publish({})
  expect(chip()).toBeNull()

  const codex = {
    at: now - 60_000,
    plan: 'pro',
    windows: [
      { name: 'five_hour', used: 100, resetsAt: now - 1 },
      { name: 'seven_day', used: 82, resetsAt: now + 3600_000 },
    ],
  }
  const claude = {
    at: now,
    plan: 'max',
    windows: [{ name: 'seven_day', used: 49, resetsAt: now + 7200_000 }],
  }
  publish({ 'openai-codex': codex, 'claude-code': claude })
  expect(chip().textContent).toContain('Claude · Codex')
  expect(chip().textContent).toContain('82%')
  expect(chip().getAttribute('data-limits')).toBe('warning')
  const control = agent
    .snapshot()
    .find((entry) => !entry.offPage && entry.label === 'Subscription usage limits')!
  expect(
    await agent.act({ steps: [{ ref: control.ref, action: 'setOpen', args: [true] }] }),
  ).toMatchObject({ ok: true })
  await settle()
  flush()
  const content = container.querySelector('[data-slot="popover-content"]')!
  expect(content.textContent).toContain('Subscription usage · not API limits')
  const codexSection = content.querySelector('[aria-label="OpenAI Codex limits"]')!
  expect(codexSection.textContent).toContain('pro')
  expect(codexSection.textContent).toContain('1m ago')
  expect(codexSection.textContent).toMatch(/Weekly.*82%.*resets.*5 hours.*reset/s)
  expect(content.querySelector('[aria-label="Claude Code limits"]')!.textContent).toContain('max')

  publish({
    'openai-codex': { ...codex, at: now - STALE - 1, error: 'HTTP 503' },
    'claude-code': { ...claude, at: now - STALE - 1 },
  })
  expect(chip().textContent).toContain('82%')
  expect(chip().className).toContain('text-muted-foreground/60')
  expect(content.textContent).toContain('Last refresh failed: HTTP 503')

  publish({ 'openai-codex': { at: now, windows: [codex.windows[0]] } })
  expect(chip().textContent).toContain('reset')
  expect(chip().getAttribute('data-limits')).toBe('ok')
  publish({
    'claude-code': {
      ...claude,
      windows: [{ name: 'five_hour', used: 60, limited: true }],
    },
  })
  expect(chip().textContent).toContain('Claude')
  expect(chip().textContent).not.toContain('Codex')
  expect(chip().getAttribute('data-limits')).toBe('error')
  publish({})
  expect(chip()).toBeNull()
})
