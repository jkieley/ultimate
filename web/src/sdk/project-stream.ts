const native = 'ultimate.events.native'
const resident = 'ultimate.events.resident'
const windowLease = 'ultimate.projects.ready-window'
const nativeLimit = 4

const url = new URL(location.href)
const parentUrl = URL.parse(url.searchParams.get('projectView') ?? '')
const local =
  url.protocol === 'http:' && /^(127\.0\.0\.1|localhost)$|\.localhost$/.test(url.hostname)
const peer = window !== window.parent && url.searchParams.has('projectView')
const parentOrigin =
  peer &&
  local &&
  parentUrl?.protocol === url.protocol &&
  parentUrl.hostname === url.hostname &&
  parentUrl.origin === url.searchParams.get('projectView') &&
  parentUrl.origin !== url.origin
    ? parentUrl.origin
    : undefined

const locks = local ? navigator.locks : undefined
export const canKeepProjectsReady = !!locks && typeof BroadcastChannel !== 'undefined'
export const readyWindowParam = 'projectReadyWindow'

export function claimReadyWindow(signal: AbortSignal, granted: (held: boolean) => void) {
  if (!locks) return
  const hold = async (lock: Lock | null) => {
    if (!lock || signal.aborted) return
    granted(true)
    await new Promise<void>((release) => {
      signal.addEventListener('abort', () => release(), { once: true })
    })
  }
  void locks
    .request(windowLease, { ifAvailable: true }, (lock) => {
      if (lock || signal.aborted) return hold(lock)
      granted(false)
      return undefined
    })
    .then(async () => {
      if (!signal.aborted) await locks.request(windowLease, { signal }, hold)
    })
    .catch((error: unknown) => {
      if (!signal.aborted) {
        console.error('Could not reserve a ready-project window:', error)
        granted(false)
      }
    })
}

type Stream = { start: () => void; stop: () => void }

export function startPageStream(stream: Stream, signal: AbortSignal) {
  if (!peer && !canKeepProjectsReady) {
    stream.start()
    signal.addEventListener('abort', stream.stop, { once: true })
    return
  }
  if (!locks || !canKeepProjectsReady || (peer && !parentOrigin)) return
  const channel = new BroadcastChannel(resident)
  const broadcast = channel.postMessage.bind(channel)
  const post = (message: string) => {
    if (parentOrigin) window.parent.postMessage({ projectView: message }, parentOrigin)
  }
  const nativeCount = async () =>
    (await locks.query()).held?.filter((lock) => lock.name === native).length ?? 0
  const done = Promise.withResolvers<void>()
  signal.addEventListener(
    'abort',
    () => {
      stream.stop()
      done.resolve()
      channel.close()
    },
    { once: true },
  )
  const failed = (error: unknown) => {
    if (signal.aborted) return
    console.error('Could not coordinate project streams:', error)
    if (peer) post('capacity')
    else stream.start()
  }
  if (!peer) {
    void locks
      .request(native, { mode: 'shared', signal }, async () => {
        if ((await nativeCount()) >= nativeLimit && !signal.aborted) {
          broadcast('yield')
          await locks.request(resident, { mode: 'shared', signal }, () => undefined)
        }
        if (!signal.aborted) stream.start()
        await done.promise
      })
      .then(() => {
        const released = new BroadcastChannel(resident)
        const broadcastRelease = released.postMessage.bind(released)
        broadcastRelease('space')
        released.close()
      })
      .catch(failed)
    return
  }
  let pending: Promise<void> | undefined
  let yieldStream: (() => void) | undefined
  let retry = false
  let yieldRequested = false
  const admit = () => {
    if (signal.aborted) return
    if (pending) {
      retry = true
      return
    }
    yieldRequested = false
    pending = locks
      .request(resident, { signal }, async () => {
        if (signal.aborted) return
        if ((await nativeCount()) >= nativeLimit || yieldRequested) {
          if (!signal.aborted) post('capacity')
          return
        }
        if (signal.aborted) return
        const parked = Promise.withResolvers<void>()
        yieldStream = () => {
          stream.stop()
          post('capacity')
          parked.resolve()
        }
        post('loading')
        stream.start()
        await Promise.race([parked.promise, done.promise])
        yieldStream = undefined
      })
      .catch(failed)
      .finally(() => {
        pending = undefined
        if (!retry) return
        retry = false
        admit()
      })
  }
  let ownership = !url.searchParams.has(readyWindowParam)
  channel.addEventListener('message', (event) => {
    if (event.data === 'yield') {
      yieldRequested = true
      yieldStream?.()
    } else if (event.data === 'space' && ownership) admit()
  })
  if (!ownership) {
    claimReadyWindow(signal, (held) => {
      ownership = held
      post(held ? 'owner' : 'contended')
      if (held) admit()
    })
  } else admit()
}
