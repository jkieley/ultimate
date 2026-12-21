import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai/providers/faux'
import { ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable'
import type { ConversationId } from '@earendil-works/pi-durable'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ToolExecutionApi } from '@earendil-works/pi-durable'
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node'
import type { createBashTool } from '@earendil-works/pi-durable/tools'
import codingTools from '../../server.ts'
import { sweepEarlierProcesses } from '../../background.ts'
import { BackgroundGroups } from '../../api.ts'
import { BackgroundEndedEntry } from '../../refs.ts'
import { context } from '../../../../server/harness.ts'
import { groupAlive, groupTarget, spawnGroup, stopGroup } from '../../../../lib/process-group.ts'
import { fauxServer, post, removeTemp, temp, until } from '../../../../test/helpers.ts'

type Server = Awaited<ReturnType<typeof fauxServer>>
let directory: string
const servers: Server[] = []
const started: number[] = []

beforeEach(async () => {
  directory = await temp('ultimate-background-')
})
afterEach(async () => {
  vi.unstubAllEnvs()
  const [closing, home, groups] = [servers.splice(0), directory, started.splice(0)]
  for (const server of closing) await server.close()
  await sweepEarlierProcesses(join(home, 'home'), () => false)
  await until(() => groups.every((pgid) => !groupAlive(pgid)))
  await removeTemp(home)
})

/** Boot this test's server in its body: a boot slowed by other files' boots counts against the test, not a hook. */
async function boot() {
  const server = await fauxServer({
    ultimateRoot: resolve('.'),
    home: join(directory, 'home'),
    userHome: directory,
  })
  servers.push(server)
  return server
}

async function background(server: Server, conversation: ConversationId, command: string) {
  server.host.faux!.setResponses([
    fauxAssistantMessage([fauxToolCall('bash', { command, background: true })], {
      stopReason: 'toolUse',
    }),
    fauxAssistantMessage('Started'),
  ])
  const handle = (await server.harness.conversation(conversation, context))!
  await (await handle.submit({ type: 'input', content: 'Start it' }, context)).wait(context)
  const view = await handle.context(context)
  const text = JSON.stringify(
    view.entries.filter((entry: { kind: string }) => entry.kind === 'pi.tool-result').at(-1)?.model,
  )
  const pgid = Number(/process group (\d+)/.exec(text)![1])
  started.push(pgid)
  return { pgid, log: /Output: ([^\\]+)/.exec(text)![1] }
}

const create = async (server: Server) =>
  (await post(server, '/api/conversations', {})).data.id as ConversationId
const conversationAction = (server: Server, name: string, ids: number[]) =>
  post(server, `/api/extensions/conversations/actions/${name}`, { args: { ids } })
const groupsOf = async (server: Server, id: number) =>
  readdir(join(server.host.home, 'background', String(id))).catch(() => [])

it('starts a command in its own group, logs its output and stops by the returned group', async () => {
  const server = await boot()
  const id = await create(server)
  const { pgid, log } = await background(server, id, 'echo ready; echo oops >&2; exec sleep 300')
  expect(log.startsWith(join(server.host.home, 'background', String(id)))).toBe(true)
  await until(async () => (await readFile(log, 'utf8')) === 'ready\noops\n')
  expect(groupAlive(pgid)).toBe(true)
  process.kill(groupTarget(pgid), 'SIGTERM')
  await until(() => !groupAlive(pgid))
  await until(async () => !(await groupsOf(server, id)).some((file) => file.endsWith('.pid')))
})

it('wakes the idle conversation once, with its exit code and log tail, when a background command ends', async () => {
  const server = await boot()
  const id = await create(server)
  const go = join(directory, 'go')
  await background(
    server,
    id,
    `until [ -e '${go}' ]; do sleep 0.05; done; seq 1 30; echo failing >&2; exit 3`,
  )
  server.host.faux!.setResponses([fauxAssistantMessage('Saw it fail')])
  await writeFile(go, '')
  const handle = (await server.harness.conversation(id, context))!
  const ended = async () =>
    (await handle.context(context)).entries.filter(
      (entry: { kind: string }) => entry.kind === 'coding-tools.background-ended',
    )
  await until(async () => (await ended()).length === 1)
  const [entry] = await ended()
  if (!BackgroundEndedEntry.is(entry)) throw new Error('Not a background-ended entry')
  expect(entry.data).toMatchObject({ exitCode: 3, signal: null })
  expect(entry.data.tail.split('\n')).toEqual([
    ...Array.from({ length: 19 }, (_, i) => String(i + 12)),
    'failing',
  ])
  expect(JSON.stringify(entry.model)).toContain('exited with code 3')
  await until(async () =>
    JSON.stringify((await handle.context(context)).entries.at(-1)?.model).includes('Saw it fail'),
  )
  await until(async () => !(await groupsOf(server, id)).some((file) => file.endsWith('.pid')))
  expect(await ended()).toHaveLength(1)
})

it('concluding stops the groups started before it, and a resumed conversation keeps its new ones', async () => {
  const server = await boot()
  const [concluded, other] = [await create(server), await create(server)]
  const before = await background(server, concluded, 'exec sleep 300')
  const untouched = await background(server, other, 'exec sleep 300')
  expect((await conversationAction(server, 'conclude', [concluded])).status).toBe(200)
  await until(() => !groupAlive(before.pgid))
  await until(async () => (await groupsOf(server, concluded)).length === 0)
  expect((await conversationAction(server, 'resume', [concluded])).status).toBe(200)
  const after = await background(server, concluded, 'exec sleep 300')
  expect((await conversationAction(server, 'conclude', [other])).status).toBe(200)
  await until(() => !groupAlive(untouched.pgid))
  expect(groupAlive(after.pgid)).toBe(true)
})

it('stops the new group when the commit that records it fails', async () => {
  const home = join(directory, 'direct')
  const bash = codingTools({
    home,
    userHome: directory,
    harness: undefined as never,
    images: undefined as never,
    need: (() => ({ concludedIn: async () => new Set() })) as never,
    notice: () => {},
    skills: () => [],
    emit: (async () => undefined) as never,
    onOpen: () => {},
    react: () => {},
  }).tools!.find((tool) => tool.name === 'bash') as ReturnType<typeof createBashTool>
  const spawned: number[] = []
  const api = {
    conversationId: 7,
    env: new NodeExecutionEnv({ cwd: directory }),
    commit: async () => {
      const groups = join(home, 'background', '7')
      const pidFile = (await readdir(groups)).find((file) => file.endsWith('.pid'))!
      spawned.push(Number(await readFile(join(groups, pidFile), 'utf8')))
      started.push(...spawned)
      expect(groupAlive(spawned[0])).toBe(true)
      throw new Error('aborted by the conclusion')
    },
  } as unknown as ToolExecutionApi
  await expect(
    bash.execute({ command: 'exec sleep 300', background: true } as never, api, context),
  ).rejects.toThrow('aborted by the conclusion')
  expect(spawned).toHaveLength(1)
  expect(groupAlive(spawned[0])).toBe(false)
  expect(
    (await readdir(join(home, 'background', '7'))).every((file) => !file.endsWith('.pid')),
  ).toBe(true)
})

it('stops on open what an earlier process recorded and keeps its own', async () => {
  const server = await boot()
  const id = await create(server)
  const own = await background(server, id, 'exec sleep 300')
  const earlier = join(server.host.home, 'background', '999')
  await mkdir(earlier, { recursive: true })
  const leftover = spawnGroup('sleep', ['300'], { pidFile: join(earlier, '1234567-x.pid') })
  const leftoverPid = leftover.child.pid!
  try {
    await sweepEarlierProcesses(server.host.home)
    expect(groupAlive(leftoverPid)).toBe(false)
    expect(groupAlive(own.pgid)).toBe(true)
  } finally {
    await stopGroup(leftoverPid, { leader: leftover })
  }
})

it('tells the owner on open that a restart stopped its background group, once', async () => {
  const server = await boot()
  const id = await create(server)
  const earlier = join(server.host.home, 'background', String(id))
  await mkdir(earlier, { recursive: true })
  const name = '1234567-left'
  await writeFile(join(earlier, `${name}.cmd`), 'pnpm dev')
  await writeFile(join(earlier, `${name}.log`), 'listening\n')
  const leftover = spawnGroup('sleep', ['300'], { pidFile: join(earlier, `${name}.pid`) })
  const pgid = leftover.child.pid!
  started.push(pgid)
  try {
    await server.close()
    servers.splice(0)
    const reopened = await boot()
    reopened.host.faux!.setResponses([fauxAssistantMessage('Rerunning it')])
    const again = (await reopened.harness.conversation(id, context))!
    const ended = async () =>
      (await again.context(context)).entries.filter((entry) => BackgroundEndedEntry.is(entry))
    await until(async () => (await ended()).length === 1)
    expect(groupAlive(pgid)).toBe(false)
    const [notice] = await ended()
    if (!BackgroundEndedEntry.is(notice)) throw new Error('Not a background-ended entry')
    expect(notice.data).toMatchObject({
      pgid,
      command: 'pnpm dev',
      signal: 'restart',
      tail: 'listening',
    })
    expect(JSON.stringify(notice.model)).toContain(
      `Background process group ${pgid} was stopped when Ultimate restarted: pnpm dev.`,
    )
    await again.waitForIdle(context)
    expect(await ended()).toHaveLength(1)
    expect(await groupsOf(reopened, id)).toEqual([`${name}.log`])

    await writeFile(join(earlier, '7654321-gone.cmd'), 'pnpm watch')
    await reopened.close()
    servers.splice(0)
    const third = await boot()
    third.host.faux!.setResponses([fauxAssistantMessage('Noted')])
    const last = (await third.harness.conversation(id, context))!
    const stoppedAgain = async () =>
      (await last.context(context)).entries.filter((entry) => BackgroundEndedEntry.is(entry))
    await until(async () => (await stoppedAgain()).length === 2)
    await last.waitForIdle(context)
    const notices = await stoppedAgain()
    expect(notices.map((entry) => (entry.data as { command: string }).command)).toEqual([
      'pnpm dev',
      'pnpm watch',
    ])
    expect(JSON.stringify(notices[1].model)).toContain(
      'Background process group was stopped when Ultimate restarted: pnpm watch.',
    )
    expect(await groupsOf(third, id)).toEqual([])
  } finally {
    await stopGroup(pgid, { leader: leftover })
  }
})

const previousBuild = JSON.stringify({
  id: 'previous',
  at: new Date(0).toISOString(),
  generation: 1,
  changed: [],
  core: 'previous',
  lib: 'previous',
  extensions: {},
  history: [],
})
const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const record = async (server: Server, id: ConversationId, name: string) =>
  server.harness.commit(async (tx) => {
    const groups = await tx.doc(BackgroundGroups, ROOT_CONVERSATION_ID)
    groups.started[id] = [name]
  }, context)
const endedEntries = async (server: Server, id: ConversationId) =>
  (await (await server.harness.conversation(id, context))!.context(context)).entries.filter(
    (entry: { kind: string }) => entry.kind === BackgroundEndedEntry.kind,
  )

it('hands recorded background groups across planned swaps and stops them with their descendants on conclusion', async () => {
  const first = await boot()
  const id = await create(first)
  const name = '1234567-adopted'
  const groupDir = join(first.host.home, 'background', String(id))
  await mkdir(groupDir, { recursive: true })
  const childFile = join(groupDir, 'child')
  await writeFile(join(groupDir, `${name}.cmd`), 'sleep 300')
  await writeFile(join(groupDir, `${name}.log`), 'ready\n')
  const leftover = spawnGroup('bash', ['-c', `sleep 300 & echo $! > '${childFile}'; wait`], {
    pidFile: join(groupDir, `${name}.pid`),
  })
  const pgid = leftover.child.pid!
  started.push(pgid)
  await until(async () => !!(await readFile(childFile, 'utf8').catch(() => '')))
  const childPid = Number((await readFile(childFile, 'utf8')).trim())
  await record(first, id, name)
  await first.close()
  servers.splice(0)
  vi.stubEnv('ULTIMATE_PREVIOUS_BUILD', previousBuild)
  const second = await boot()
  expect(groupAlive(pgid)).toBe(true)
  expect(alive(childPid)).toBe(true)
  expect(
    (await second.harness.snapshot(BackgroundGroups, ROOT_CONVERSATION_ID, context))?.started[id],
  ).toEqual([name])
  expect(await endedEntries(second, id)).toHaveLength(0)
  await second.close()
  servers.splice(0)
  const third = await boot()
  expect(groupAlive(pgid)).toBe(true)
  expect(alive(childPid)).toBe(true)
  expect(
    (await third.harness.snapshot(BackgroundGroups, ROOT_CONVERSATION_ID, context))?.started[id],
  ).toEqual([name])
  expect(await endedEntries(third, id)).toHaveLength(0)
  expect((await conversationAction(third, 'conclude', [id])).status).toBe(200)
  await until(() => !groupAlive(pgid))
  await until(() => !alive(childPid))
  await until(
    async () =>
      !(await third.harness.snapshot(BackgroundGroups, ROOT_CONVERSATION_ID, context))?.started[id],
  )
  expect(await endedEntries(third, id)).toHaveLength(0)
})

it('reports an adopted group ending on its own once, without inventing an exit code', async () => {
  const first = await boot()
  const id = await create(first)
  const name = '1234567-finished'
  const groupDir = join(first.host.home, 'background', String(id))
  await mkdir(groupDir, { recursive: true })
  const go = join(groupDir, 'go')
  await writeFile(join(groupDir, `${name}.cmd`), 'sleep 300')
  await writeFile(join(groupDir, `${name}.log`), 'listening\n')
  const leftover = spawnGroup('bash', ['-c', `until [ -e '${go}' ]; do sleep 0.05; done`], {
    pidFile: join(groupDir, `${name}.pid`),
  })
  const pgid = leftover.child.pid!
  started.push(pgid)
  await record(first, id, name)
  await first.close()
  servers.splice(0)
  vi.stubEnv('ULTIMATE_PREVIOUS_BUILD', previousBuild)
  const second = await boot()
  second.host.faux!.setResponses([fauxAssistantMessage('Noted')])
  expect(groupAlive(pgid)).toBe(true)
  await writeFile(go, '')
  await until(async () => (await endedEntries(second, id)).length === 1)
  const [entry] = await endedEntries(second, id)
  if (!BackgroundEndedEntry.is(entry)) throw new Error('Not a background-ended entry')
  expect(entry.data).toMatchObject({ pgid, exitCode: null, signal: null })
  expect(JSON.stringify(entry.model)).toContain('ended: sleep 300')
  await until(async () =>
    (await groupsOf(second, id)).every((file) => !/\.(pid|cmd|start)$/.test(file)),
  )
  expect(await groupsOf(second, id)).toContain(`${name}.log`)
  await until(
    async () =>
      !(await second.harness.snapshot(BackgroundGroups, ROOT_CONVERSATION_ID, context))?.started[
        id
      ],
  )
})
