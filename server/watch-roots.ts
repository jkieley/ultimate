import { statSync, watch } from 'node:fs'
import { dirname } from 'node:path'
import { isMissing } from '../lib/errors.shared.ts'
import { closeOnWatchError, watchFailure } from '../lib/watch.ts'

const entry = (path: string) => statSync(path, { throwIfNoEntry: false, bigint: true })
const identity = (stat: NonNullable<ReturnType<typeof entry>>) => `${stat.dev}:${stat.ino}`

export function watchRoots(
  roots: string[],
  appeared: (root: string) => void,
  report: (message: string) => void,
  disappeared?: (root: string) => void,
) {
  type Parent = { watcher: ReturnType<typeof watch>; listeners: Set<() => void> }
  const parents = new Map<string, Parent>()
  const observe = (key: string, directory: string, listener: () => void) => {
    let parent = parents.get(key)
    if (!parent) {
      const listeners = new Set<() => void>()
      const watcher = closeOnWatchError(
        watch(directory, () => {
          for (const notify of listeners) notify()
        }),
        directory,
        report,
      )
      parent = { watcher, listeners }
      parents.set(key, parent)
    }
    const { watcher, listeners } = parent
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
      if (!listeners.size) {
        parents.delete(key)
        watcher.close()
      }
    }
  }
  const cleanups = [...new Set(roots)].map((root) => {
    let previous: string | undefined
    let parentKey: string | undefined
    let detach: (() => void) | undefined
    let initializing = true
    const attach = () => {
      let directory = dirname(root)
      for (;;) {
        const stat = entry(directory)
        if (stat?.isDirectory()) {
          const key = `${directory}:${identity(stat)}`
          if (key === parentKey) break
          detach?.()
          try {
            detach = observe(key, directory, attach)
            parentKey = key
            break
          } catch (error) {
            if (!isMissing(error)) {
              report(watchFailure(directory, error as Error))
              return
            }
          }
        }
        directory = dirname(directory)
      }
      const stat = entry(root)
      const next = stat && identity(stat)
      if (!initializing && next !== previous) {
        if (next) appeared(root)
        else disappeared?.(root)
      }
      previous = next
    }
    attach()
    initializing = false
    return () => detach?.()
  })
  return () => cleanups.forEach((close) => close())
}
