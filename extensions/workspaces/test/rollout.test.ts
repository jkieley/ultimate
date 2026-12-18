import { appendFile, mkdir, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { git } from '../../../lib/git.ts'
import type { ExtensionHost } from '../../../server/extensions.ts'
import { createTestExtensionHost, temp, until } from '../../../test/helpers.ts'
import { LandingRestartGate } from '../api.ts'
import { recordLandedCore, watchLandedCore } from '../rollout.ts'

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
  vi.unstubAllEnvs()
})

function supervise() {
  vi.stubEnv('ULTIMATE_SUPERVISED', '1')
  vi.stubEnv('ULTIMATE_INSTANCE_OWNER', undefined)
  const original = Object.getOwnPropertyDescriptor(process, 'send')
  Object.defineProperty(process, 'send', { value: () => {}, configurable: true })
  cleanups.push(() => {
    if (original) Object.defineProperty(process, 'send', original)
    else Reflect.deleteProperty(process, 'send')
  })
}

async function clone() {
  const dir = await temp('ultimate-rollout-')
  const root = join(dir, 'clone')
  const home = join(dir, 'home')
  await mkdir(root)
  await mkdir(join(root, 'node_modules/.pnpm'), { recursive: true })
  await mkdir(join(home, 'preview-pids'), { recursive: true })
  await writeFile(join(root, '.gitignore'), 'node_modules\n')
  await writeFile(join(root, 'README.md'), 'readme\n')
  await writeFile(join(root, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n')
  await writeFile(join(root, 'node_modules/.pnpm/lock.yaml'), 'lockfileVersion: 9\n')
  await git(root, 'init', '-b', 'main')
  await git(root, 'config', 'user.email', 'test@example.com')
  await git(root, 'config', 'user.name', 'Test')
  await git(root, 'add', '.')
  await git(root, 'commit', '-m', 'fixture')
  const installed = join(root, 'node_modules/.pnpm/lock.yaml')
  const old = new Date(Date.now() - 60_000)
  await utimes(installed, old, old)
  const head = (await git(root, 'rev-parse', 'HEAD')).trim()
  expect(await recordLandedCore(root, head, true)).toBe(true)
  return { root, home }
}

function hostFor(
  root: string,
  home: string,
  options: { allowed?: boolean; started?: boolean } = {},
) {
  const restart = vi.fn<ExtensionHost['restart']>(async () => 'build refused')
  const notice = vi.fn<ExtensionHost['notice']>()
  const resources = new Map<string, unknown>()
  let snapshots = 0
  const host = createTestExtensionHost({
    ultimateRoot: root,
    projectRoot: root,
    home,
    coreChanged: () => true,
    system: () => ({ process: { startedAt: new Date().toISOString() } }),
    harness: () => ({
      snapshot: async () => {
        snapshots++
        return { pending: {}, ...(options.started ? { started: { 2: ['dev-server'] } } : {}) }
      },
    }),
    want: (api: unknown) =>
      api === LandingRestartGate ? { allowed: () => options.allowed ?? true } : undefined,
    resource: (key: string, create: () => unknown) => {
      if (!resources.has(key)) resources.set(key, create())
      return resources.get(key)
    },
    restart,
    notice,
  })
  return { host, restart, notice, snapshots: () => snapshots }
}

async function watch(f: ReturnType<typeof hostFor>) {
  const opened = new AsyncDisposableStack()
  cleanups.push(() => void opened.disposeAsync())
  await watchLandedCore(f.host, opened, async () => false)
  return opened
}

it('swaps with a clean receipt while background groups and previews are present', async () => {
  supervise()
  const { root, home } = await clone()
  await writeFile(join(home, 'preview-pids/fixture.txt'), 'preview running\n')
  const f = hostFor(root, home, { started: true })
  const opened = await watch(f)
  await until(() => f.restart.mock.calls.length > 0)
  expect(f.restart).toHaveBeenCalledWith(expect.any(Function), {
    drain: { reason: 'Restarting for landed core changes', onTimeout: 'abort' },
    signal: expect.any(AbortSignal),
  })
  expect(f.notice).not.toHaveBeenCalledWith(expect.stringContaining('Cannot apply landed core yet'))
  await opened.disposeAsync()
})

it('surfaces a dirty checkout once with its fix and does not restart', async () => {
  supervise()
  const { root, home } = await clone()
  await appendFile(join(root, 'README.md'), 'dirty\n')
  const f = hostFor(root, home)
  const first = await watch(f)
  await until(() => f.notice.mock.calls.length > 0)
  expect(f.notice).toHaveBeenCalledWith(
    expect.stringContaining(`Cannot apply landed core yet: uncommitted changes in ${root}`),
  )
  expect(f.restart).not.toHaveBeenCalled()
  await first.disposeAsync()
  const before = f.snapshots()
  const second = await watch(f)
  await until(() => f.snapshots() > before)
  expect(f.notice).toHaveBeenCalledTimes(1)
  await second.disposeAsync()
})

it('surfaces owed packages and a paused update gate instead of waiting silently', async () => {
  supervise()
  const { root, home } = await clone()
  await appendFile(join(root, 'pnpm-lock.yaml'), '# changed\n')
  const owed = hostFor(root, home)
  const owedOpen = await watch(owed)
  await until(() => owed.notice.mock.calls.length > 0)
  expect(owed.notice).toHaveBeenCalledWith(
    expect.stringContaining('landed packages are not installed'),
  )
  expect(owed.restart).not.toHaveBeenCalled()
  await owedOpen.disposeAsync()

  const paused = hostFor(root, home, { allowed: false })
  const pausedOpen = await watch(paused)
  await until(() => paused.notice.mock.calls.length > 0)
  expect(paused.notice).toHaveBeenCalledWith(expect.stringContaining('paused or updating'))
  expect(paused.restart).not.toHaveBeenCalled()
  await pausedOpen.disposeAsync()
})

it('surfaces a stale git index lock with its fix', async () => {
  supervise()
  const { root, home } = await clone()
  await writeFile(join(root, '.git/index.lock'), '')
  const f = hostFor(root, home)
  const opened = await watch(f)
  await until(() => f.notice.mock.calls.length > 0)
  expect(f.notice).toHaveBeenCalledWith(expect.stringContaining(`git index.lock exists in ${root}`))
  expect(f.restart).not.toHaveBeenCalled()
  await opened.disposeAsync()
})
