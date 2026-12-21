import { mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { ROOT_CONVERSATION_ID as root } from '@earendil-works/pi-durable'
import { expect, it, vi } from 'vitest'
import { Inbox } from '../extensions/inbox/server.ts'
import type { WaitingAction } from '../extensions/inbox/refs.ts'
import { Messages } from '../extensions/messages/api.ts'
import type { Message } from '../extensions/messages/refs.ts'
import { postAction } from '../lib/remote.ts'
import { context } from '../server/harness.ts'
import { fauxServer, post, temp, until } from './helpers.ts'

const question = (id: number, fields: Partial<Message> = {}): Message => ({
  id,
  at: id * 100,
  text: `**Question ${id}**: more detail`,
  from: root,
  to: 'user',
  reply: true,
  state: 'delivered',
  ...fields,
})

type Summary = NonNullable<typeof WaitingAction.result>

it('serves the local native caller the Inbox waiting summary and wakes on later board and to-do commits', async () => {
  const home = await temp()
  const projectRoot = join(home, 'project')
  await mkdir(projectRoot)
  const server = await fauxServer({
    ultimateRoot: resolve('.'),
    home: join(home, 'state'),
    projectRoot,
    userHome: home,
  })
  try {
    await server.harness.commit(async (tx) => {
      const board = await tx.doc(Messages, root)
      board.messages = [
        question(1, { text: '**Approve `ship`?** The details' }),
        question(2, { state: 'sent' }),
        question(3, { state: 'answered' }),
        question(4, { state: 'dismissed' }),
        question(5, { state: 'dismissed', closed: { replacedBy: 1 } }),
        question(6, { state: 'dismissed', closed: { concluded: true } }),
        question(7, { reply: false }),
        question(8, { to: root }),
        question(9, { from: 'remote' }),
      ]
      board.next = 10
      const todos = await tx.doc(Inbox, root)
      todos.items = [
        { id: 1, at: 90, kind: 'todo', owner: 'user', text: 'Review [changes](/diff)' },
        { id: 2, at: 110, kind: 'todo', owner: 'ultimate', text: 'Agent work' },
        { id: 3, at: 120, kind: 'notice', owner: 'user', text: 'Read this' },
        { id: 4, at: 130, kind: 'failure', owner: 'user', text: 'Run failed' },
        { id: 5, at: 140, kind: 'failure', owner: 'ultimate', text: 'Agent saw this' },
        { id: 6, at: 150, kind: 'todo', owner: 'user', text: 'Finished', done: 160 },
        { id: 7, at: 170, kind: 'notice', owner: 'user', text: 'Dismissed', done: 180 },
      ]
      todos.next = 8
    }, context)

    const path = '/api/extensions/inbox/actions/waiting'
    const stale = await post(server, path, { args: { projectRoot: join(home, 'stale') } })
    expect(stale).toMatchObject({
      status: 500,
      data: { error: 'Project does not match this instance. Refresh the local project list.' },
    })
    const read = (since?: string) =>
      postAction({ url: server.url, label: 'Inbox' }, 'inbox', 'waiting', {
        projectRoot,
        ...(since === undefined ? {} : { since }),
      }) as Promise<Summary>
    const initial = await read()
    expect(initial.items).toEqual([
      { key: 'todo:1', title: 'Review changes', kind: 'todo', at: 90 },
      { key: 'message:1', title: 'Approve ship?', kind: 'question', at: 100 },
      { key: 'notice:3', title: 'Read this', kind: 'notice', at: 120 },
      { key: 'failure:4', title: 'Run failed', kind: 'failure', at: 130 },
    ])

    const observations = vi.spyOn(server.harness, 'observeCommits')
    let settled = false
    const waitingForBoard = read(initial.revision).then((summary) => {
      settled = true
      return summary
    })
    await until(() => observations.mock.calls.length > 0)
    await server.harness.commit(async (tx) => {
      const todos = await tx.doc(Inbox, root)
      todos.items.find((item) => item.id === 2)!.text = 'Still agent work'
    }, context)
    expect(await read()).toEqual(initial)
    expect(settled).toBe(false)

    await server.harness.commit(async (tx) => {
      const board = await tx.doc(Messages, root)
      board.messages.find((message) => message.id === 1)!.state = 'answered'
    }, context)
    const boardChanged = await waitingForBoard
    expect(boardChanged.revision).not.toBe(initial.revision)
    expect(boardChanged.items).toEqual(initial.items.filter((item) => item.kind !== 'question'))

    observations.mockClear()
    const waitingForTodos = read(boardChanged.revision)
    await until(() => observations.mock.calls.length > 0)
    expect(
      await post(server, '/api/extensions/inbox/actions/done', { args: { id: 3 } }),
    ).toMatchObject({ status: 200 })
    const todosChanged = await waitingForTodos
    expect(todosChanged.revision).not.toBe(boardChanged.revision)
    expect(todosChanged.items).toEqual(boardChanged.items.filter((item) => item.kind !== 'notice'))
  } finally {
    await server.close()
  }
})
