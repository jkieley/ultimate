import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { useProjectSetup } from './project-setup.ts'
import { isMissing } from './errors.shared.ts'
import { extensionLists, parseSettings } from './settings.ts'

export function extensionSettingsFiles(projectRoot: string, userHome = homedir()) {
  return [join(userHome, '.ultimate/settings.json'), join(projectRoot, '.ultimate/settings.json')]
}

const validLayers = new Map<string, Map<string, boolean>>()

export async function extensionSettings(projectRoot: string, userHome?: string) {
  const overrides = new Map<string, boolean>()
  const layers = new Map<string, 'user' | 'project'>()
  const contents: (string | null)[] = []
  const notices: string[] = []
  for (const [index, path] of extensionSettingsFiles(projectRoot, userHome).entries()) {
    if (index === 1 && !useProjectSetup(projectRoot, userHome)) {
      contents.push(null)
      continue
    }
    let content: string | null = null
    try {
      content = await readFile(path, 'utf8')
      const settings = parseSettings(content)
      if (settings.extensions === null) throw new Error('extensions must be an object')
      const extensions = extensionLists(settings)
      const layer = new Map<string, boolean>()
      for (const [key, enabled] of [
        ['enable', true],
        ['disable', false],
      ] as const)
        for (const name of (extensions[key] as string[] | undefined) ?? []) layer.set(name, enabled)
      validLayers.set(path, layer)
    } catch (error) {
      if (isMissing(error)) validLayers.delete(path)
      else notices.push(`${path}: ${String(error)}`)
    }
    for (const [name, enabled] of validLayers.get(path) ?? []) {
      overrides.set(name, enabled)
      layers.set(name, index === 0 ? 'user' : 'project')
    }
    contents.push(content)
  }
  return { overrides, layers, contents, notices }
}
