import { lstat, open, readFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import type { JsonObject } from '@earendil-works/pi-durable'
import { mergeFamilies, parseFamilies } from './families.shared.ts'
import type { Families } from './families.shared.ts'
import { errnoCode, ignoring, isMissing } from './errors.shared.ts'
import { projectSettings } from './project-setup.ts'
import { readSettings, updateSettings, userSettingsPath } from './settings.ts'

const legacyPath = (userHome: string) => join(userHome, '.ultimate/model-families.json')
type Layer = ReturnType<typeof parseFamilies>

export type FamilyLayers = {
  user: Layer
  userSettings: JsonObject
  project: Layer
  errors: string[]
}

export async function readFamilyLayers(
  userHome: string,
  projectRoot: string,
  settings?: JsonObject,
): Promise<FamilyLayers> {
  const errors: string[] = []
  const parseLayerOrReportEmpty = (value: unknown, where: string) => {
    try {
      return parseFamilies(value)
    } catch (error) {
      errors.push(
        `${where}: ${error instanceof Error ? error.message : String(error)}. None of its families apply until it is fixed.`,
      )
      return parseFamilies(undefined)
    }
  }
  const user = await readSettings(userSettingsPath(userHome)).catch(
    (error: unknown): JsonObject => {
      errors.push(`${userSettingsPath(userHome)}: ${String(error)}`)
      return {}
    },
  )
  const project =
    settings ?? (await projectSettings(projectRoot, userHome, (error) => errors.push(error)))
  return {
    user: parseLayerOrReportEmpty(user.modelFamilies, 'user settings: modelFamilies'),
    userSettings: user,
    project: parseLayerOrReportEmpty(project.modelFamilies, 'project settings: modelFamilies'),
    errors,
  }
}

export const mergeLayers = ({ user, project }: FamilyLayers) => mergeFamilies(user, project)

export async function readFamilies(
  userHome: string,
  projectRoot: string,
  settings?: JsonObject,
): Promise<Families> {
  return mergeLayers(await readFamilyLayers(userHome, projectRoot, settings))
}

export const hasLegacyFamilies = async (userHome: string) =>
  (await lstat(legacyPath(userHome)).catch(ignoring(isMissing))) !== undefined

export async function migrateLegacyFamilies(
  userHome: string,
  approve: (legacy: unknown, shared: JsonObject['modelFamilies']) => JsonObject,
) {
  const path = legacyPath(userHome)
  const archive = `${path}.legacy`
  const original = await readFile(path)
  const unchanged = async (file: string) => (await readFile(file)).equals(original)
  const backup = await open(archive, 'wx', 0o600).catch(
    ignoring((error) => errnoCode(error) === 'EEXIST'),
  )
  if (backup) {
    try {
      await backup.writeFile(original)
      await backup.sync()
    } finally {
      await backup.close()
    }
  } else if (!(await lstat(archive)).isFile() || !(await unchanged(archive))) {
    throw new Error(
      `${archive} contains a different backup; preserve it under another name before migrating`,
    )
  }
  await updateSettings(userSettingsPath(userHome), (settings) => {
    const approved = approve(JSON.parse(original.toString('utf8')), settings.modelFamilies)
    parseFamilies(approved)
    settings.modelFamilies = approved
  })
  if (!(await unchanged(path)))
    throw new Error(
      `${path} changed during migration. Stop older hosts and reconcile it with ${archive} before removing it`,
    )
  await unlink(path)
  return archive
}
