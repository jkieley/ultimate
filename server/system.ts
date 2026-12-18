import { watch } from 'node:fs'
import { stat } from 'node:fs/promises'
import {
  arch,
  cpus,
  freemem,
  homedir,
  hostname,
  platform,
  release,
  totalmem,
  userInfo,
} from 'node:os'
import { dirname, relative, join, sep } from 'node:path'
import { projectSkills, skillRoots } from './skills.ts'
import {
  projectDecision,
  projectName,
  projectSetup,
  projectSettings,
} from '../lib/project-setup.ts'
import { discoveryRoots } from '../lib/project-paths.ts'
import { extensionSettingsFiles } from '../lib/extension-settings.ts'
import { loadProjectContextFiles } from '@earendil-works/pi-coding-agent'
import type { ExtensionInfo, SystemInfo } from '../shared/protocol.ts'
import type { Watch } from './extensions.ts'
import type { PreparedHost } from './harness.ts'
import { watchRoots } from './watch-roots.ts'
import { exec as run } from '../lib/exec.ts'
import { batch, deadline } from '../lib/timers.shared.ts'
import { corePath } from '../lib/layers.ts'
import { meansNone, rebuiltOnOpen } from '../lib/errors.shared.ts'
import { closeOnWatchError } from '../lib/watch.ts'
import type { Cancel } from '../lib/timers.shared.ts'

export function skillInfo({
  skills,
  diagnostics,
}: ReturnType<typeof projectSkills>): Pick<SystemInfo, 'skills' | 'skillDiagnostics'> {
  return {
    skills: skills.map((skill) => ({
      name: skill.name,
      description: skill.description,
      path: skill.filePath,
      scope: skill.scope,
      overrides: skill.overrides,
      ...(skill.disableModelInvocation && { manual: true as const }),
    })),
    skillDiagnostics: diagnostics.map((diagnostic) => ({
      type: diagnostic.type,
      message: diagnostic.message,
      ...(diagnostic.path && { path: diagnostic.path }),
    })),
  }
}
export function parseGitStatus(
  output: string,
): Pick<SystemInfo['code'], 'branch' | 'sha' | 'dirty'> {
  let branch = ''
  let sha = ''
  let dirty = false
  for (const line of output.split('\n')) {
    if (!line) continue
    if (line.startsWith('# branch.oid ')) {
      const oid = line.slice('# branch.oid '.length)
      if (oid !== '(initial)') sha = oid.slice(0, 7)
    } else if (line.startsWith('# branch.head ')) {
      const head = line.slice('# branch.head '.length)
      if (head !== '(detached)') branch = head
    } else if (!line.startsWith('# ')) {
      dirty = true
    }
  }
  return { branch, sha, dirty }
}
async function bytes(path: string) {
  try {
    return (await stat(path)).size
  } catch {
    return 0
  }
}
const inside = (directory: string, file: string) =>
  file === directory || file.startsWith(directory + sep)
const agentIn = (directory: string, file: string) =>
  file === directory || (dirname(file) === directory && file.endsWith('.md'))

function extensionAgentsChanged(directory: string, file: string, event: string | undefined) {
  if (!inside(directory, file)) return false
  const parts = relative(directory, file).split(sep)
  if (parts.length === 1) return event !== 'change'
  if (parts[1] === 'api.ts') return parts.length === 2
  return agentIn(join(directory, parts[0], 'agents'), file)
}

async function sameFile(left: string, right: string) {
  const [a, b] = await Promise.all([stat(left).catch(meansNone), stat(right).catch(meansNone)])
  return a && b && a.dev === b.dev && a.ino === b.ino
}

export async function createSystem(
  host: PreparedHost,
  watchRepo: Watch,
  url: string,
  registry: (() => ExtensionInfo[]) & { diagnostics: () => Promise<string[]> },
  emit: (info: SystemInfo) => void,
  notice: (message: string) => void = () => {},
  processInfo: { activationError?: string } = {},
  origins: () => string[] = () => [],
  web: () => SystemInfo['web'] = () => ({ id: '', changed: [] }),
  agentsChanged?: () => void,
) {
  const startedAt = new Date().toISOString()
  let coreStale = false
  let code: SystemInfo['code'] = {
    ultimateRoot: host.ultimateRoot,
    branch: '',
    sha: '',
    dirty: false,
  }
  let value: SystemInfo
  let previous = ''
  let cancelRefresh: Cancel | undefined
  let lastGit = 0
  let closed = false
  let chain = Promise.resolve()
  const configuration = { settings: 0, agents: 0, models: 0 }
  const [userSettings, localSettings] = extensionSettingsFiles(host.projectRoot, host.userHome)
  const reportError = (error: unknown) => notice(`System refresh failed: ${String(error)}`)
  async function refresh(git = false) {
    if (git) {
      const status = await run('git', ['status', '--porcelain=v2', '--branch'], {
        cwd: host.ultimateRoot,
      }).catch(meansNone)
      code = {
        ultimateRoot: host.ultimateRoot,
        ...parseGitStatus(status?.stdout ?? ''),
        coreStale,
      }
      lastGit = Date.now()
    }
    const cpu = cpus()
    let settingsError: string | undefined
    const settings = (await sameFile(userSettings, localSettings))
      ? {}
      : await projectSettings(host.projectRoot, host.userHome, (message) => {
          settingsError = message
          notice(message)
        })
    value = {
      draining: host.draining(),
      build: host.build(),
      configuration: { ...configuration },
      project: {
        root: host.projectRoot,
        name: projectName(host.projectRoot, settings),
        ...(await projectSetup(host.projectRoot, host.userHome)),
        settings,
        ...(settingsError ? { settingsError } : {}),
      },
      machine: {
        hostname: hostname(),
        home: homedir(),
        platform: platform(),
        release: release(),
        arch: arch(),
        cpuModel: cpu[0]?.model ?? '',
        cpuCount: cpu.length,
        totalMemory: totalmem(),
        freeMemory: freemem(),
        user: userInfo().username,
      },
      process: {
        pid: process.pid,
        node: process.version,
        startedAt,
        generation: Number(process.env.ULTIMATE_GENERATION ?? 1),
        ...(processInfo.activationError ? { activationError: processInfo.activationError } : {}),
        url,
      },
      access: { origins: origins() },
      persistence: {
        kind: 'sqlite',
        path: host.database,
        sizeBytes: await bytes(host.database),
        walBytes: await bytes(host.database + '-wal'),
      },
      execution: { kind: 'node-local', defaultCwd: host.projectRoot },
      code,
      web: web(),
      extensions: registry(),
      extensionDiagnostics: await registry.diagnostics(),
      ...skillInfo(projectSkills(host)),
      contextFiles: loadProjectContextFiles({
        cwd: host.projectRoot,
        agentDir: join(host.userHome, '.ultimate'),
      }).map((file) => file.path),
    }
    const withoutVolatileSizeAndMemory = JSON.stringify({
      ...value,
      machine: { ...value.machine, freeMemory: 0 },
      persistence: { ...value.persistence, sizeBytes: 0, walBytes: 0 },
    })
    if (withoutVolatileSizeAndMemory !== previous) {
      previous = withoutVolatileSizeAndMemory
      emit(value)
    }
  }
  const changed = () => {
    if (!closed) chain = chain.then(() => refresh()).catch(reportError)
    return chain
  }
  const configChanges = new Set<'settings' | 'agents'>()
  const publishConfiguration = batch(100, () => {
    for (const key of configChanges) configuration[key]++
    if (configChanges.has('agents')) agentsChanged?.()
    configChanges.clear()
    rebuiltOnOpen('open reads configuration again', changed())
  })
  let catalogReload: Promise<void> | undefined
  let reloadAgain = false
  const reloadCatalog = batch(100, () => {
    reloadAgain = true
    catalogReload ??= (async () => {
      while (reloadAgain) {
        if (closed) break
        reloadAgain = false
        await host.modelRuntime.refresh({ allowNetwork: false })
        configuration.models++
        await changed()
      }
    })()
      .catch(reportError)
      .finally(() => {
        catalogReload = undefined
      })
  })
  const trust = join(host.userHome, '.ultimate/trust.json')
  const secrets = join(host.userHome, '.ultimate/secrets.json')
  const catalogFiles = new Set([...host.modelCatalogFiles, secrets])
  const sources = discoveryRoots(host.ultimateRoot, host.projectRoot, host.userHome)
  const skills = skillRoots(host, host.projectRoot, true).map(([folder]) => folder)
  const globalSkills = new Set(skillRoots(host, host.projectRoot, false).map(([folder]) => folder))
  let decision = projectDecision(host.projectRoot, host.userHome)
  const schedule = (event?: string, path?: string | null) => {
    if (closed) return
    if (path && catalogFiles.has(path)) {
      reloadCatalog()
      return
    }
    if (path === trust) {
      const next = projectDecision(host.projectRoot, host.userHome)
      if (decision !== next) {
        configChanges.add('settings')
        configChanges.add('agents')
        decision = next
      }
    } else if (path === userSettings || (path === localSettings && decision === true)) {
      configChanges.add('settings')
    } else if (
      path &&
      (skills.some(
        (folder) => (decision === true || globalSkills.has(folder)) && inside(folder, path),
      ) ||
        sources.some(
          ({ source, path: folder }) =>
            (source !== 'project' || decision === true) &&
            (agentIn(join(folder, 'agents'), path) ||
              extensionAgentsChanged(join(folder, 'extensions'), path, event)),
        ))
    ) {
      configChanges.add('agents')
    }
    if (configChanges.size) publishConfiguration()
    if (path && corePath(relative(host.ultimateRoot, path))) {
      coreStale = true
      code.coreStale = true
    }
    if (cancelRefresh) return
    cancelRefresh = deadline(Math.max(100, 2000 - (Date.now() - lastGit)), () => {
      cancelRefresh = undefined
      chain = chain.then(() => refresh(true)).catch(reportError)
    })
  }
  const unwatch = watchRepo((watcher) => {
    const projectConfig = join(host.projectRoot, '.ultimate')
    const resources = [
      ...sources.map(({ path }) => join(path, 'agents')),
      ...skills,
      userSettings,
      localSettings,
      trust,
      ...catalogFiles,
    ]
    const roots = [host.ultimateRoot, projectConfig, ...resources]
    watcher.add(
      [...new Set(roots)].filter(
        (root) => !roots.some((parent) => parent !== root && inside(parent, root)),
      ),
    )
    const stopRoots = watchRoots(
      [projectConfig, ...resources],
      (root) => {
        watcher.add(root)
        schedule('add', root)
      },
      notice,
      (root) => schedule('unlink', root),
    )
    watcher.on('all', schedule)
    return () => {
      stopRoots()
      watcher.off('all', schedule)
    }
  })
  const gitDir = await run('git', ['rev-parse', '--absolute-git-dir'], {
    cwd: host.ultimateRoot,
  }).then(({ stdout }) => stdout.trim(), meansNone)
  const headMoves = gitDir
    ? closeOnWatchError(
        watch(gitDir, (_event, name) => {
          if (name?.startsWith('HEAD')) schedule()
        }),
        gitDir,
        notice,
      )
    : undefined
  await refresh(true)
  return {
    current: () => value,
    changed,
    async close() {
      closed = true
      cancelRefresh?.()
      publishConfiguration.cancel()
      reloadCatalog.cancel()
      unwatch()
      headMoves?.close()
      await catalogReload
      await chain
    },
  }
}
