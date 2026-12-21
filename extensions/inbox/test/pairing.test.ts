import { expect, it, vi } from 'vitest'
import type { ActionContext } from '../../../server/actions.ts'
import { createTestExtensionHost } from '../../../test/helpers.ts'
import { actions } from '../server.ts'

it('binds one 90-second window pairing ticket to the registered origin and project and consumes it once', async () => {
  const origin = 'http://ultimate.localhost:4919'
  const projectRoot = '/project'
  let registeredUrl = 'http://127.0.0.1:4919'
  const ctx = {
    host: createTestExtensionHost({
      projectRoot,
      system: () => ({ process: { url: 'http://127.0.0.1:4919' } }),
      projects: async () => [{ current: true, root: projectRoot, running: { url: registeredUrl } }],
    }),
  } as ActionContext
  const oldDigest = 'a'.repeat(64)
  const digest = 'b'.repeat(64)
  const request = { origin, projectRoot, digest }
  const clock = vi.spyOn(Date, 'now').mockReturnValue(1000)
  try {
    await expect(
      actions.armWindowPairing({ origin: 'http://ultimate.localhost:4920', digest }, ctx),
    ).rejects.toThrow('local Ultimate app window')
    await actions.armWindowPairing({ origin, digest: oldDigest }, ctx)
    expect(await actions.armWindowPairing({ origin, digest }, ctx)).toEqual({ expiresAt: 91_000 })
    expect(await actions.claimWindowPairing({ ...request, digest: oldDigest }, ctx)).toBe(false)
    expect(
      await actions.claimWindowPairing(
        { ...request, origin: 'http://ultimate.localhost:4920' },
        ctx,
      ),
    ).toBe(false)
    expect(
      await actions.claimWindowPairing({ ...request, origin: 'http://localhost:4919' }, ctx),
    ).toBe(false)
    expect(await actions.claimWindowPairing({ ...request, projectRoot: '/project/' }, ctx)).toBe(
      false,
    )
    registeredUrl = 'http://127.0.0.1:4920'
    expect(await actions.claimWindowPairing(request, ctx)).toBe(false)
    registeredUrl = 'http://127.0.0.1:4919'
    clock.mockReturnValue(90_999)
    expect(
      await Promise.all([
        actions.claimWindowPairing(request, ctx),
        actions.claimWindowPairing(request, ctx),
      ]),
    ).toEqual([true, false])
    const { expiresAt } = await actions.armWindowPairing({ origin, digest }, ctx)
    clock.mockReturnValue(expiresAt)
    expect(await actions.claimWindowPairing(request, ctx)).toBe(false)
  } finally {
    clock.mockRestore()
  }
})

it('refuses to arm or claim a window when the current registration is incomplete', async () => {
  const origin = 'http://ultimate.localhost:4919'
  const projectRoot = '/project'
  const url = 'http://127.0.0.1:4919'
  const digest = 'c'.repeat(64)
  const complete = { current: true, root: projectRoot, running: { url } }
  let projects: { current: boolean; root?: string; running?: { url: string } }[] = [complete]
  const ctx = {
    host: createTestExtensionHost({
      projectRoot,
      system: () => ({ process: { url } }),
      projects: async () => projects,
    }),
  } as ActionContext
  await actions.armWindowPairing({ origin, digest }, ctx)
  for (const incomplete of [
    [],
    [{ current: true, running: { url } }],
    [{ current: true, root: projectRoot }],
  ]) {
    projects = incomplete
    expect.soft(await actions.claimWindowPairing({ origin, projectRoot, digest }, ctx)).toBe(false)
    await expect
      .soft(actions.armWindowPairing({ origin, digest }, ctx))
      .rejects.toThrow('local Ultimate app window')
  }
  projects = [complete]
  expect(await actions.claimWindowPairing({ origin, projectRoot, digest }, ctx)).toBe(true)
})
