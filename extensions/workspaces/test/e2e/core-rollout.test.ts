import { spawn } from 'node:child_process'
import { appendFile, cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { git } from '../../../../lib/git.ts'
import { groupAlive } from '../../../../lib/process-group.ts'
import { pace } from '../../../../lib/timers.shared.ts'
import { scriptedModel } from '../../../../test/e2e/scripted-model.ts'
import { attach, children } from '../../../../test/e2e/supervisor-helpers.ts'
import { cleanEnv, post, sourceCopy, temp, until } from '../../../../test/helpers.ts'

let model: Awaited<ReturnType<typeof scriptedModel>> | undefined
afterEach(async () => {
  await model?.close()
  model = undefined
})

async function fixture(failInstall = false) {
  const dir = await temp('ultimate-core-rollout-')
  const root = await sourceCopy(dir)
  const app = join(dir, 'app')
  await mkdir(app)
  await writeFile(
    join(root, '.ultimate/settings.json'),
    JSON.stringify({ lander: { checks: ['test -f server/main.ts'] } }),
  )
  await git(root, 'init', '-b', 'main')
  await git(root, 'config', 'user.email', 'test@example.com')
  await git(root, 'config', 'user.name', 'Test')
  await git(root, 'add', '.')
  await git(root, 'commit', '-m', 'fixture')
  const origin = join(dir, 'origin.git')
  await git(root, 'clone', '--bare', root, origin)
  await git(root, 'remote', 'add', 'origin', origin)
  await git(root, 'fetch', 'origin')
  await git(root, 'remote', 'set-head', 'origin', 'main')
  const tools = join(dir, 'bin')
  if (failInstall) {
    await mkdir(tools)
    await rm(join(root, 'node_modules/.pnpm'))
    await mkdir(join(root, 'node_modules/.pnpm'))
    await cp(join(root, 'pnpm-lock.yaml'), join(root, 'node_modules/.pnpm/lock.yaml'))
    await writeFile(
      join(tools, 'pnpm'),
      '#!/bin/sh\ncp pnpm-lock.yaml node_modules/.pnpm/lock.yaml\necho fixture-install-failed >&2\nexit 1\n',
      { mode: 0o755 },
    )
  }
  model = await scriptedModel((last) =>
    last.role === 'user' && last.text.includes('land the fixture')
      ? { tool: { name: 'workspace', args: { action: 'submit', divergence: 'None' } } }
      : last.role === 'user' && last.text.includes('start a background server')
        ? { tool: { name: 'bash', args: { command: 'exec sleep 300', background: true } } }
        : { text: 'Done.' },
  )
  const start = async (project: string, name: string) => {
    const home = join(dir, `state-${name}`)
    const agentDir = join(dir, `agent-${name}`)
    await cp(model!.env.PI_CODING_AGENT_DIR, agentDir, { recursive: true })
    const child = spawn(
      process.execPath,
      [join(root, 'bin/ultimate.ts'), project, '--port', '0', '--no-open'],
      {
        cwd: root,
        env: cleanEnv({
          HOME: dir,
          ULTIMATE_USER_HOME: dir,
          ULTIMATE_HOME: home,
          PI_CODING_AGENT_DIR: agentDir,
          PATH: `${tools}:${process.env.PATH}`,
        }),
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    )
    children.push(child)
    let output = ''
    child.stdout.on('data', (chunk) => {
      output += chunk
    })
    child.stderr.on('data', (chunk) => {
      output += chunk
    })
    const urlPattern = /Ultimate: (http:\/\/[^\s]+)/
    await until(
      () => {
        if (child.exitCode !== null) throw new Error(output)
        return urlPattern.test(output)
      },
      30_000,
      () => pace(20),
    )
    return { url: urlPattern.exec(output)![1], output: () => output, home }
  }
  const [local, sibling] = await Promise.all([start(root, 'local'), start(app, 'app')])
  const [localEvents, siblingEvents] = await Promise.all([attach(local.url), attach(sibling.url)])
  const action = async (
    url: string,
    name: string,
    args: unknown = null,
    extension = 'workspaces',
  ) => {
    const res = await post(url, `/api/extensions/${extension}/actions/${name}`, { args })
    if (res.status !== 200) throw new Error(`${name}: ${JSON.stringify(res.data)}`)
    return res.data.result
  }
  const land = async (changes?: { path: string; text: string }[]) => {
    const { id } = await action(local.url, 'create', { title: 'Verified test landing' })
    let tree: string | undefined
    await until(
      async () => {
        const info = await action(local.url, 'info', { id })
        if (info?.state === 'ready') tree = info.path
        return !!tree
      },
      10_000,
      () => pace(50),
    )
    if (changes) {
      for (const change of changes) await appendFile(join(tree!, change.path), change.text)
    } else
      await appendFile(join(tree!, 'server/main.ts'), '\nexport const coreRolloutFixture = true\n')
    if (failInstall) await appendFile(join(tree!, 'pnpm-lock.yaml'), '\n# fixture package change\n')
    await git(tree!, 'add', '.')
    await git(tree!, 'commit', '-m', 'Change the running core')
    expect(
      (await post(local.url, `/api/conversations/${id}/submit`, { text: 'land the fixture' }))
        .status,
    ).toBe(202)
    return id
  }
  return { root, local, sibling, localEvents, siblingEvents, land, action }
}

it('swaps both supervisors for a verified landing once their exact clone is clean', async () => {
  const f = await fixture()
  await appendFile(join(f.root, 'README.md'), '\nDirty tracked change\n')
  await f.land()
  await until(
    async () => (await f.action(f.local.url, 'landings'))?.length > 0,
    20_000,
    () => pace(50),
  )
  const status = await f.action(f.sibling.url, 'state', null, 'update')
  expect(status).toMatchObject({ restart: true, autoRestartWhenIdle: false })
  // A full reconciliation interval passes while the verified checkout is still dirty.
  await pace(11_000)
  expect(f.localEvents.system().process.generation).toBe(1)
  expect(f.siblingEvents.system().process.generation).toBe(1)
  await git(f.root, 'restore', 'README.md')
  await until(
    () => [f.localEvents, f.siblingEvents].every((s) => s.system().process.generation === 2),
    30_000,
    () => pace(50),
  )
  expect(f.localEvents.system().code.coreStale).toBe(false)
  expect(f.siblingEvents.system().code.coreStale).toBe(false)
})

it('does not approve a rollout after a failed install even if pnpm wrote its installed lockfile', async () => {
  const f = await fixture(true)
  await f.land()
  await until(
    async () => (await f.action(f.local.url, 'landings'))?.length > 0,
    20_000,
    () => pace(50),
  )
  expect(await readFile(join(f.root, 'node_modules/.pnpm/lock.yaml'), 'utf8')).toBe(
    await readFile(join(f.root, 'pnpm-lock.yaml'), 'utf8'),
  )
  expect(await f.action(f.sibling.url, 'state', null, 'update')).toMatchObject({ install: true })
  await pace(11_000)
  expect(f.localEvents.system().process.generation).toBe(1)
  expect(f.siblingEvents.system().process.generation).toBe(1)
})

it('swaps both supervisors with a live background group and a preview pid, keeping the group stoppable', async () => {
  const f = await fixture()
  const conversation = (await post(f.local.url, '/api/conversations', {})).data.id as number
  expect(
    (
      await post(f.local.url, `/api/conversations/${conversation}/submit`, {
        text: 'start a background server',
      })
    ).status,
  ).toBe(202)
  const groupDir = join(f.local.home, 'background', String(conversation))
  let pgid = 0
  await until(
    async () => {
      const files = await readdir(groupDir).catch(() => [])
      const pidFile = files.find((file) => file.endsWith('.pid'))
      if (!pidFile) return false
      pgid = Number((await readFile(join(groupDir, pidFile), 'utf8')).trim())
      return Number.isSafeInteger(pgid) && pgid > 1
    },
    15_000,
    () => pace(50),
  )
  await mkdir(join(f.sibling.home, 'preview-pids'), { recursive: true })
  await writeFile(join(f.sibling.home, 'preview-pids', 'fixture.txt'), 'preview running\n')
  await f.land()
  await until(
    async () => (await f.action(f.local.url, 'landings'))?.length > 0,
    20_000,
    () => pace(50),
  )
  await until(
    () => [f.localEvents, f.siblingEvents].every((s) => s.system().process.generation === 2),
    30_000,
    () => pace(50),
  )
  expect(groupAlive(pgid)).toBe(true)
  expect(
    (
      await post(f.local.url, '/api/extensions/conversations/actions/conclude', {
        args: { ids: [conversation] },
      })
    ).status,
  ).toBe(200)
  await until(
    () => !groupAlive(pgid),
    10_000,
    () => pace(50),
  )
})

it('applies an extension and web-only landing to a sibling without swapping its core', async () => {
  const f = await fixture()
  const buildBefore = f.siblingEvents.system().build.extensions.workspaces
  const webBefore = f.siblingEvents.system().web.id
  await f.land([
    { path: 'extensions/workspaces/README.md', text: '\n\nFixture extension change.\n' },
    { path: 'web/src/index.css', text: '\n/* Fixture web landing. */\n' },
  ])
  await until(
    async () => (await f.action(f.local.url, 'landings'))?.length > 0,
    20_000,
    () => pace(50),
  )
  await until(
    () =>
      f.siblingEvents.system().build.extensions.workspaces !== buildBefore &&
      f.siblingEvents.system().web.id !== webBefore,
    30_000,
    () => pace(50),
  )
  expect(f.siblingEvents.system().process.generation).toBe(1)
})
