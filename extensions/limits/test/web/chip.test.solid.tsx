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

const harness = vi.hoisted(() => ({
  sources: [] as FakeSource[],
  wide: true,
  listeners: [] as (() => void)[],
}))
vi.stubGlobal('matchMedia', () => ({
  get matches() {
    return harness.wide
  },
  addEventListener: (_: string, listener: () => void) => harness.listeners.push(listener),
}))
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

it('shows each provider on its own and keeps resets, staleness, months and refresh failures honest', async ({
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
  const publish = (value: LimitsState) => {
    server.of(ROOT)!.send('doc', { kind: LimitsDoc.kind, value })
    flush()
  }
  const chip = (provider: string) =>
    container.querySelector<HTMLElement>(`[data-limits][data-provider="${provider}"]`)
  const open = async (label: string) => {
    const control = agent.snapshot().find((entry) => !entry.offPage && entry.label === label)!
    expect(
      await agent.act({ steps: [{ ref: control.ref, action: 'setOpen', args: [true] }] }),
    ).toMatchObject({ ok: true })
    await settle()
    flush()
    return container.querySelector(`[data-slot="popover-content"][aria-label="${label}"]`)!
  }
  publish({ readings: {} })
  expect(container.querySelector('[data-limits]')).toBeNull()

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
  const fireworks = { at: now - 60_000, spentUsd: 31.5, budgetUsd: 50 }
  publish({ readings: { 'openai-codex': codex, 'claude-code': claude }, fireworks })
  expect(chip('openai-codex')!.textContent).toBe('Codex82%')
  expect(chip('openai-codex')!.dataset.limits).toBe('warning')
  expect(chip('claude-code')!.textContent).toBe('Claude49%')
  expect(chip('fireworks')!.textContent).toBe('Fireworks63%')

  const codexOnly = await open('OpenAI Codex usage')
  expect(codexOnly.textContent).toContain('Subscription usage · not API limits')
  const codexSection = codexOnly.querySelector('[aria-label="OpenAI Codex limits"]')!
  expect(codexSection.textContent).toContain('pro')
  expect(codexSection.textContent).toContain('1m ago')
  expect(codexSection.textContent).toMatch(/Weekly.*82%.*resets.*5 hours.*reset/s)
  expect(codexOnly.textContent).not.toContain('Claude')
  const spend = await open('Fireworks usage')
  expect(spend.textContent).toMatch(
    /Spent this month\$31\.50.*63% of \$50\.00 display budget · not a Fireworks limit.*Updated 1m ago/s,
  )
  expect(spend.textContent).not.toContain('Codex')

  publish({
    readings: {
      'openai-codex': { ...codex, at: now - STALE - 1, error: 'HTTP 503' },
      'claude-code': { at: now, windows: [], error: 'request failed' },
    },
    fireworks: { spentUsd: 31.5, at: now - STALE - 1 },
  })
  expect(chip('openai-codex')!.textContent).toBe('Codex82%')
  expect(chip('openai-codex')!.dataset.limits).toBe('ok')
  expect(chip('openai-codex')!.innerHTML).toContain('text-muted-foreground/60')
  expect(chip('claude-code')!.textContent).toBe('Claude—')
  expect(chip('fireworks')!.textContent).toBe('Fireworks$31.50')
  expect((await open('OpenAI Codex usage')).textContent).toMatch(
    /stale · .*Last refresh failed: HTTP 503/s,
  )
  expect((await open('Claude Code usage')).textContent).toContain(
    'Limits unavailable: request failed',
  )
  expect((await open('Fireworks usage')).textContent).toContain('Stale · updated 6h ago')

  const lastMonth = Date.parse('2026-10-31T23:59:00Z')
  publish({
    readings: {},
    fireworks: {
      at: lastMonth,
      spentUsd: 48,
      budgetUsd: 50,
      error: 'Fireworks usage request failed',
    },
  })
  expect(chip('fireworks')!.textContent).toBe('Fireworks—')
  let details = (await open('Fireworks usage')).textContent
  expect(details).toContain('Awaiting this month’s reading')
  expect(details).toContain('Spend unavailable: Fireworks usage request failed')
  expect(details).not.toContain('$')
  publish({
    readings: {},
    fireworks: { budgetUsd: 50, error: 'Sign in to Fireworks to read spend' },
  })
  details = (await open('Fireworks usage')).textContent
  expect(details).toContain('Spend unavailable: Sign in to Fireworks to read spend')
  expect(details).not.toContain('$')
  expect(details).not.toContain('Awaiting')

  harness.wide = false
  for (const listener of harness.listeners) listener()
  publish({ readings: { 'openai-codex': codex, 'claude-code': claude }, fireworks })
  const compact = container.querySelectorAll('[data-limits]')
  expect(compact).toHaveLength(1)
  expect(compact[0].textContent).toBe('82%+2')
  const all = await open('Usage: OpenAI Codex, Claude Code, Fireworks')
  expect(
    [...all.querySelectorAll('section')].map((section) => section.getAttribute('aria-label')),
  ).toEqual(['OpenAI Codex limits', 'Claude Code limits', 'Fireworks spend'])
  expect(all.querySelector('[aria-label="Claude Code limits"]')!.textContent).toMatch(/max.*49%/s)
  expect(all.querySelector('[aria-label="Fireworks spend"]')!.textContent).toContain('$31.50')

  publish({ readings: { 'openai-codex': { at: now, windows: [codex.windows[0]] } } })
  expect(container.querySelector('[data-limits]')!.textContent).toBe('reset')
  expect(container.querySelector<HTMLElement>('[data-limits]')!.dataset.limits).toBe('ok')
  publish({
    readings: {
      'claude-code': { ...claude, windows: [{ name: 'five_hour', used: 60, limited: true }] },
    },
  })
  expect(container.querySelector<HTMLElement>('[data-limits]')!.dataset.limits).toBe('error')
  expect(container.querySelector('[data-provider="fireworks"]')).toBeNull()
  publish({ readings: {} })
  expect(container.querySelector('[data-limits]')).toBeNull()
})
