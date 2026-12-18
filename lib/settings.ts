import { mkdir, stat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import type { JsonObject } from '@earendil-works/pi-durable'
import { ignoring, isMissing } from './errors.shared.ts'
import { readJson, writeJson, writeTarget } from './json-file.ts'
import { acquireLock } from './lock.ts'

export const userSettingsPath = (userHome: string) => join(userHome, '.ultimate/settings.json')

export async function readSettings(path: string): Promise<JsonObject> {
  const value = await readJson<unknown>(path, {})
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Settings must be a JSON object')
  return value as JsonObject
}

export async function updateSettings(
  path: string,
  modify: (value: JsonObject) => void | Promise<void>,
) {
  const target = await writeTarget(resolve(path))
  await mkdir(dirname(target), { recursive: true })
  const lock = await acquireLock(`${target}.lock`, { pid: process.pid }, 5000).catch((error) => {
    throw new Error(`Could not lock ${path} for saving; retry after the other write finishes`, {
      cause: error,
    })
  })
  try {
    const value = await readSettings(target)
    const before = JSON.stringify(value)
    await modify(value)
    if (JSON.stringify(value) !== before) {
      const current = await stat(target).catch(ignoring(isMissing))
      await writeJson(target, value, { mode: current ? current.mode & 0o777 : 0o600 })
    }
  } finally {
    await lock.close()
  }
}

export function extensionLists(value: JsonObject) {
  const extensions = value.extensions ?? {}
  if (typeof extensions !== 'object' || Array.isArray(extensions))
    throw new Error('extensions must be a JSON object')
  for (const key of ['enable', 'disable']) {
    const names = extensions[key]
    if (
      names !== undefined &&
      (!Array.isArray(names) || names.some((name) => typeof name !== 'string'))
    )
      throw new Error(`extensions.${key} must be an array of names`)
  }
  value.extensions = extensions
  return extensions
}

export function toggleExtension(extensions: JsonObject, name: string, enabled: boolean) {
  const key = enabled ? 'enable' : 'disable'
  const opposite = enabled ? 'disable' : 'enable'
  extensions[key] = [...new Set([...((extensions[key] as string[]) ?? []), name])]
  if (extensions[opposite] !== undefined)
    extensions[opposite] = (extensions[opposite] as string[]).filter((entry) => entry !== name)
}
