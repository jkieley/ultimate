import { existsSync, watch } from 'node:fs'
import { realpath, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context'
import { ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable'
import { ignoring, isMissing, rebuiltOnOpen } from '../../lib/errors.shared.ts'
import { git, inWorkTree } from '../../lib/git.ts'
import { readJson, writeJson } from '../../lib/json-file.ts'
import { installOwed } from '../../lib/packages.ts'
import { every } from '../../lib/timers.shared.ts'
import type { ExtensionHost } from '../../server/extensions.ts'
import { DRAIN_TIMED_OUT, RESTART_ABORTED, SWAP_IN_PROGRESS } from '../../shared/protocol.ts'
import { PendingWork } from '../coding-tools/api.ts'
import { LandingRestartGate } from './api.ts'

const receiptName = 'ultimate-landing-core.json'
type Receipt = { root: string; head: string; installedAt?: number }
type Checkout = { root: string; path: string }

async function rolloutCheckout(path: string): Promise<Checkout> {
  const root = await realpath(path)
  return { root, path: join(await git(root, 'rev-parse', '--absolute-git-dir'), receiptName) }
}

const installedAt = async (root: string) =>
  (await stat(join(root, 'node_modules/.pnpm/lock.yaml')).catch(ignoring(isMissing)))?.mtimeMs ?? 0

const receiptFor = async ({ root, path }: Checkout) => {
  const receipt = await readJson<Receipt | undefined>(path, undefined)
  return receipt?.root === root ? receipt : undefined
}

export async function recordLandedCore(root: string, head: string, ready: boolean) {
  const checkout = await rolloutCheckout(root)
  if (ready && ((await git(root, 'rev-parse', 'HEAD')) !== head || (await installOwed(root))))
    return false
  const receipt: Receipt = { root: checkout.root, head }
  if (ready) receipt.installedAt = await installedAt(root)
  await writeJson(checkout.path, receipt)
  return ready
}

export async function landingOwnsRestart(path: string) {
  if (!(await inWorkTree(path))) return false
  const checkout = await rolloutCheckout(path)
  const receipt = await receiptFor(checkout)
  return (
    !!receipt &&
    receipt.head === (await git(checkout.root, 'rev-parse', 'HEAD')) &&
    (receipt.installedAt === undefined ||
      receipt.installedAt === (await installedAt(checkout.root)))
  )
}

export async function watchLandedCore(
  host: ExtensionHost,
  opened: AsyncDisposableStack,
  landing: () => Promise<boolean>,
) {
  if (
    process.env.ULTIMATE_INSTANCE_OWNER ||
    process.env.ULTIMATE_SUPERVISED !== '1' ||
    !process.send
  )
    return
  if (!(await inWorkTree(host.ultimateRoot))) return
  const checkout = await rolloutCheckout(host.ultimateRoot)
  const { root, path } = checkout
  const attemptFile = join(host.home, 'workspaces-core-restart.json')
  const indexLock = join(dirname(path), 'index.lock')
  const state = host.resource<{ current?: Promise<void>; noted?: string }>(
    'workspaces.core-restart',
    () => ({}),
  )
  const stopping = new AbortController()
  type Next =
    | { kind: 'none' }
    | { kind: 'wait' }
    | { kind: 'blocked'; reason: string }
    | { kind: 'ready'; key: string }
  const check = async (): Promise<Next> => {
    if (stopping.signal.aborted) return { kind: 'none' }
    const receipt = await receiptFor(checkout)
    if (!receipt || receipt.installedAt === undefined) return { kind: 'none' }
    if (receipt.installedAt <= Date.parse(host.system().process.startedAt) && !host.coreChanged())
      return { kind: 'none' }
    if (await landing()) return { kind: 'wait' }
    if (host.want(LandingRestartGate)?.allowed() === false)
      return {
        kind: 'blocked',
        reason: `paused or updating; landing ${receipt.head.slice(0, 7)} applies when it clears`,
      }
    const tests = await host.harness().snapshot(PendingWork, ROOT_CONVERSATION_ID, context)
    if (Object.values(tests?.pending ?? {}).some((jobs) => Object.keys(jobs).length > 0))
      return { kind: 'wait' }
    if (await installOwed(root))
      return {
        kind: 'blocked',
        reason: `landed packages are not installed in ${root}; run pnpm install --frozen-lockfile there`,
      }
    if (existsSync(indexLock))
      return {
        kind: 'blocked',
        reason: `git index.lock exists in ${root}; wait for git or remove the stale lock`,
      }
    if (await git(root, '--no-optional-locks', 'status', '--porcelain'))
      return {
        kind: 'blocked',
        reason: `uncommitted changes in ${root}; commit or stash them`,
      }
    if (
      receipt.head !== (await git(root, 'rev-parse', 'HEAD')) ||
      receipt.installedAt !== (await installedAt(root)) ||
      existsSync(indexLock)
    )
      return { kind: 'wait' }
    return { kind: 'ready', key: `${receipt.head}:${receipt.installedAt}` }
  }
  const noted = (reason: string) => {
    if (state.noted === reason) return
    state.noted = reason
    host.notice(`Cannot apply landed core yet: ${reason}.`)
  }
  const changedDuringSwap = 'Landed core is no longer ready to restart.'
  const reconcile = () => {
    if (state.current || stopping.signal.aborted) return
    state.current = (async () => {
      const next = await check()
      if (next.kind === 'blocked') {
        noted(next.reason)
        return
      }
      state.noted = undefined
      if (next.kind !== 'ready' || stopping.signal.aborted) return
      const key = next.key
      if (key === (await readJson(attemptFile, ''))) return
      const error = await host.restart(
        async () => {
          const again = await check()
          if (again.kind !== 'ready' || again.key !== key || stopping.signal.aborted)
            throw new Error(changedDuringSwap)
          await writeJson(attemptFile, key)
        },
        {
          drain: { reason: 'Restarting for landed core changes', onTimeout: 'abort' },
          signal: stopping.signal,
        },
      )
      if (
        [DRAIN_TIMED_OUT, RESTART_ABORTED, SWAP_IN_PROGRESS].includes(error) ||
        error.includes(changedDuringSwap)
      )
        return
      const after = await check()
      if (after.kind !== 'ready' || after.key !== key) return
      await writeJson(attemptFile, key)
      host.notice(`Restart after landing failed: ${error}`)
    })()
      .catch((error: unknown) => {
        if (!stopping.signal.aborted) host.notice(`Restart after landing: ${String(error)}`)
      })
      .finally(() => {
        state.current = undefined
      })
    rebuiltOnOpen('the clone keeps the verified landing receipt across restarts', state.current)
  }
  const stop = every(10_000, reconcile, { unref: true })
  opened.defer(() => {
    stopping.abort()
    stop()
  })
  const warn = (error: unknown) =>
    host.notice(`Cannot watch for landed core; still checking periodically: ${String(error)}`)
  try {
    const watcher = watch(dirname(path), { persistent: false }, (_event, name) => {
      if (!name || name === receiptName) reconcile()
    })
    watcher.on('error', warn)
    opened.defer(() => watcher.close())
  } catch (error) {
    warn(error)
  }
  reconcile()
}
