import { expect, it, vi } from 'vitest'

const audio = vi.hoisted(() => ({
  unlock: vi.fn<() => Promise<void>>(),
  band: vi.fn<() => void>(),
}))
vi.mock('../../tones.web.ts', () => ({ engine: async () => audio }))

import { conduct } from '../../conductor.web.ts'

it('does not start a band when audio unlock finishes after parking it', async ({
  onTestFinished,
}) => {
  vi.stubGlobal('navigator', { userActivation: { hasBeenActive: true } })
  onTestFinished(() => {
    vi.unstubAllGlobals()
  })
  const unlock = Promise.withResolvers<void>()
  const startedUnlock = Promise.withResolvers<void>()
  audio.unlock.mockImplementation(() => {
    startedUnlock.resolve()
    return unlock.promise
  })
  const starting = conduct('chiptune')
  await startedUnlock.promise
  await conduct(undefined)
  unlock.resolve()
  await starting
  expect(audio.band).not.toHaveBeenCalled()
})
