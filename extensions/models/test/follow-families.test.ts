import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { ProjectTrustStore } from '@earendil-works/pi-coding-agent'
import { fauxAssistantMessage, fauxProvider } from '@earendil-works/pi-ai/providers/faux'
import type { ConversationId } from '@earendil-works/pi-durable'
import { expect, it } from 'vitest'
import { Family } from '../../../shared/model-family.ts'
import { readSettings, updateSettings, userSettingsPath } from '../../../lib/settings.ts'
import { setAutomaticSummaries } from '../../conversations/summary.ts'
import type { FamiliesView } from '../refs.ts'
import { context } from '../../../server/harness.ts'
import { fauxServer, post, removeTemp, temp } from '../../../test/helpers.ts'

const action = (server: { url: string }, name: string, args: unknown) =>
  post(server, `/api/extensions/models/actions/${name}`, { args })

it('merges unrelated changes from different hosts into one personal configuration, with local overrides', async () => {
  const userHome = await temp('ultimate-family-hosts-')
  const roots = ['a', 'b'].map((name) => join(userHome, name))
  const settings = userSettingsPath(userHome)
  const projectSettings = {
    modelFamilies: {
      families: { default: { model: 'team/project' } },
      assign: { preview: 'fast' },
    },
    summaryModel: 'team/summary',
  }
  await mkdir(join(roots[0], '.ultimate'), { recursive: true })
  await mkdir(roots[1])
  await writeFile(userSettingsPath(roots[0]), JSON.stringify(projectSettings))
  await updateSettings(settings, (user) => {
    user.modelFamilies = { families: { investigator: { model: 'user/investigator', fast: true } } }
    user.summaryModel = 'user/summary'
    user.fastModels = ['user/priority']
  })
  const open = (root: string) =>
    fauxServer({
      ultimateRoot: resolve('.'),
      projectRoot: root,
      userHome,
      home: join(root, 'state'),
    })
  const a = await open(roots[0])
  const b = await open(roots[1])
  const view = async (server: typeof a) =>
    (await action(server, 'families', null)).data.result as FamiliesView
  const family = async (server: typeof a, name: string) =>
    (await view(server)).families.find((item) => item.name === name)!
  try {
    const before = (await family(a, 'default')).global!
    expect(before).toEqual({ color: 'sky' })
    const results = await Promise.all([
      action(a, 'saveFamilies', {
        family: 'default',
        before,
        after: { ...before, model: 'user/main' },
      }),
      action(b, 'saveFamilies', { family: 'default', before, after: { ...before, fast: false } }),
      action(b, 'saveFamilies', {
        feature: 'summaries',
        before: null,
        pin: 'user/summary',
        after: 'investigator',
      }),
      updateSettings(settings, (user) => {
        user.extensions = { disable: ['sounds'] }
      }),
    ])
    expect(results.slice(0, 3).map((result) => result?.status)).toEqual([200, 200, 200])
    expect(
      await action(b, 'saveFamilies', {
        family: 'default',
        before,
        after: { ...before, model: 'user/stale' },
      }),
    ).toMatchObject({
      status: 500,
      data: { error: expect.stringContaining('default.model changed') },
    })
    expect(await family(a, 'default')).toMatchObject({
      model: 'team/project',
      fast: false,
      overrides: ['model'],
    })
    expect(await family(b, 'default')).toMatchObject({
      model: 'user/main',
      fast: false,
      overrides: [],
    })
    expect((await view(a)).users.find((user) => user.id === 'summaries')).toMatchObject({
      pinned: 'team/summary',
      project: true,
    })
    expect((await view(b)).users.find((user) => user.id === 'summaries')).toMatchObject({
      family: 'investigator',
    })
    expect(await readSettings(settings)).toEqual({
      extensions: { disable: ['sounds'] },
      fastModels: ['user/priority'],
      modelFamilies: {
        assign: { summaries: 'investigator' },
        families: {
          default: { model: 'user/main', fast: false },
          investigator: { model: 'user/investigator', fast: true },
        },
      },
    })
    expect(await readSettings(userSettingsPath(roots[0]))).toEqual(projectSettings)
    const decisions = new ProjectTrustStore(join(userHome, '.ultimate'))
    decisions.set(roots[0], false)
    expect((await family(a, 'default')).model).toEqual('user/main')
    expect(decisions.getEntry(roots[1])?.decision).toBe(true)
  } finally {
    await Promise.all([a.close(), b.close()])
    await removeTemp(userHome)
  }
})

it('uses a shared family change on the next run without changing active requests, forks or same-model pins', async () => {
  const home = await temp('ultimate-follow-families-')
  const faux = fauxProvider({
    models: [
      { id: 'old', reasoning: true },
      { id: 'new', reasoning: true },
    ],
  })
  const provider = faux.getModel().provider
  const model = (id: string) => ({ provider, modelId: id })
  const settings = userSettingsPath(home)
  const save = (id: string) =>
    updateSettings(settings, (user) => {
      user.modelFamilies = {
        families: {
          default: { model: `${provider}/${id}`, thinking: id === 'new' ? 'low' : 'high' },
        },
      }
    })
  await save('old')
  const server = await fauxServer({
    ultimateRoot: resolve('.'),
    projectRoot: home,
    userHome: home,
    home: join(home, 'state'),
    faux,
  })
  const create = async () =>
    (await post(server, '/api/conversations', {})).data.id as ConversationId
  const conversation = async (id: ConversationId) =>
    (await server.harness.conversation(id, context))!
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const requested: string[] = []
  faux.setResponses([
    async (_transcript, _options, _state, selected) => {
      requested.push(selected.id)
      started.resolve()
      await release.promise
      return fauxAssistantMessage('First response.')
    },
    ...Array.from(
      { length: 4 },
      () =>
        (_transcript: unknown, _options: unknown, _state: unknown, selected: { id: string }) => {
          requested.push(selected.id)
          return fauxAssistantMessage('Next response.')
        },
    ),
  ])
  try {
    const following = await conversation(await create())
    const explicit = await conversation(await create())
    const legacy = await conversation(await create())
    expect(
      (await post(server, `/api/conversations/${explicit.id}/configure`, { model: model('old') }))
        .status,
    ).toBe(200)
    expect(await server.harness.snapshot(Family, explicit.id, context)).toEqual({
      name: null,
      pinned: true,
    })
    await server.harness.commit(async (tx) => {
      for (const chat of [following, explicit, legacy])
        await setAutomaticSummaries(tx, chat.id, false)
      ;(await tx.doc(Family, legacy.id)).name = null
    }, context)
    const at = await following.commit(
      (tx) =>
        tx.appendEntry(following.id, {
          kind: 'pi.user',
          model: [{ role: 'user', content: 'Start', timestamp: 1 }],
        }),
      context,
    )
    const fork = await following.fork(at.id, { ownership: { kind: 'ownerless' } }, context)
    await fork.commit((tx) => setAutomaticSummaries(tx, fork.id, false), context)
    await following.submit({ type: 'input', content: 'Start the next request' }, context)
    await started.promise
    await save('new')
    expect((await following.agent(context)).model).toEqual(model('old'))
    release.resolve()
    await server.harness.waitForIdle(context)
    for (const chat of [following, explicit, legacy, fork]) {
      await chat.submit({ type: 'input', content: 'Again' }, context)
      await server.harness.waitForIdle(context)
    }
    expect(requested).toEqual(['old', 'new', 'old', 'old', 'old'])
    expect((await following.agent(context)).thinkingLevel).toBe('low')
  } finally {
    release.resolve()
    await server.close()
    await removeTemp(home)
  }
})
