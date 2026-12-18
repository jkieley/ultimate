import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'

const fs = vi.hoisted(() => ({
  statSync: () => ({ dev: 1n, ino: 1n, isDirectory: () => true }),
  watch: vi.fn<() => EventEmitter>(),
}))
vi.mock('node:fs', async (original) => ({
  ...(await original<typeof import('node:fs')>()),
  ...fs,
}))

import { watchRoots } from '../server/watch-roots.ts'

it('reports a root watcher error and closes only the failed watcher', () => {
  const failing = Object.assign(new EventEmitter(), { close: vi.fn<() => void>() })
  const other = Object.assign(new EventEmitter(), { close: vi.fn<() => void>() })
  fs.watch.mockReturnValueOnce(failing).mockReturnValueOnce(other)
  const report = vi.fn<(message: string) => void>()
  const stop = watchRoots(
    ['/project/.ultimate', '/project/.pi', '/user/.ultimate'],
    vi.fn(),
    report,
  )
  try {
    expect(fs.watch).toHaveBeenCalledTimes(2)
    failing.emit(
      'error',
      Object.assign(new Error('ENOSPC: System limit for number of file watchers reached'), {
        code: 'ENOSPC',
      }),
    )
    expect(report).toHaveBeenCalledOnce()
    expect(report.mock.calls[0][0]).toMatch(
      /^Cannot watch \/project: ENOSPC.*Live reload of it is off until Ultimate restarts\..*max_user_watches.*restart Ultimate\.$/,
    )
    expect(failing.close).toHaveBeenCalledOnce()
    expect(other.close).not.toHaveBeenCalled()
  } finally {
    stop()
  }
})
