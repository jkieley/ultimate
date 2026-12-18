import { randomUUID } from 'node:crypto'
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context'
import { defineDoc, ROOT_CONVERSATION_ID as root } from '@earendil-works/pi-durable'
import { implementAction } from '../../lib/actions.ts'
import { deadline } from '../../lib/timers.shared.ts'
import type { ExtensionHost } from '../../server/extensions.ts'
import { checkpointEvery } from '../../shared/checkpoint.ts'
import { ClaimInstalledAction, InstalledOpenDoc, OpenInstalledAction } from './refs.ts'

const HANDOFF_MS = 8_000

export const InstalledOpen = defineDoc<NonNullable<typeof InstalledOpenDoc.value>>({
  kind: InstalledOpenDoc.kind,
  checkpointWhen: checkpointEvery(100),
  version: 1,
  scope: 'conversation',
  history: 'latest',
  fork: 'initial',
  initial: () => ({}),
})

const pending = (host: ExtensionHost) =>
  host.resource('installed-open', () => new Map<string, (opened: boolean) => void>())

function localOrigin(origin: string, server: URL) {
  const url = URL.parse(origin)
  return (
    url?.origin === origin &&
    url.protocol === 'http:' &&
    url.port === server.port &&
    (['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname) ||
      url.hostname.endsWith('.localhost'))
  )
}

export const openInstalled = implementAction(
  OpenInstalledAction,
  async (args, { host, signal }) => {
    if (!args || typeof args !== 'object' || Array.isArray(args)) return { opened: false }
    const { projectRoot, origin, key } = args
    if (
      projectRoot !== host.projectRoot ||
      typeof origin !== 'string' ||
      !localOrigin(origin, new URL(host.system().process.url)) ||
      typeof key !== 'string' ||
      !/^(message|todo|notice|failure):[1-9]\d{0,15}$/.test(key) ||
      !Number.isSafeInteger(Number(key.split(':')[1])) ||
      signal.aborted
    )
      return { opened: false }

    const harness = host.harness()
    const nonce = randomUUID()
    const requests = pending(host)
    const result = Promise.withResolvers<boolean>()
    let opened = false
    const complete = (accepted: boolean) => {
      requests.delete(nonce)
      result.resolve(accepted)
    }
    requests.set(nonce, complete)
    const expiresAt = Date.now() + HANDOFF_MS
    const abandon = () => complete(false)
    const cancelDeadline = deadline(HANDOFF_MS, abandon)
    signal.addEventListener('abort', abandon, { once: true })
    try {
      await harness.commit(async (tx) => {
        const state = await tx.doc(InstalledOpen, root)
        if (requests.has(nonce)) state.request = { nonce, key, origin, expiresAt }
      }, context)
      opened = await result.promise
      return { opened }
    } finally {
      requests.delete(nonce)
      signal.removeEventListener('abort', abandon)
      cancelDeadline()
      if (!opened) {
        await harness.commit(async (tx) => {
          const state = await tx.doc(InstalledOpen, root)
          if (state.request?.nonce === nonce) delete state.request
        }, context)
      }
    }
  },
)

export const claimInstalled = implementAction(ClaimInstalledAction, async (args, { host }) => {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return false
  const { nonce, origin } = args
  if (typeof nonce !== 'string' || typeof origin !== 'string') return false
  const requests = pending(host)
  if (!requests.has(nonce)) return false
  const claimed = await host.harness().commit(async (tx) => {
    const state = await tx.doc(InstalledOpen, root)
    const request = state.request
    if (
      request?.nonce !== nonce ||
      request.origin !== origin ||
      request.expiresAt <= Date.now() ||
      !requests.has(nonce)
    )
      return false
    delete state.request
    return true
  }, context)
  const complete = requests.get(nonce)
  if (!claimed || !complete) return false
  complete(true)
  return true
})
