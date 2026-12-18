import { mkdir, rename } from 'node:fs/promises'
import { getAgentDir } from '@earendil-works/pi-coding-agent'
import { fauxProvider } from '@earendil-works/pi-ai/providers/faux'
import { isModelType } from '@earendil-works/pi-ai/models'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { writeJson, writeTextAtomically } from '../../lib/json-file.ts'
import { privateModelsStore } from '../../lib/project-paths.ts'
import type { ModelsResponse } from '../../shared/protocol.ts'
import { attach, fauxServer, temp, trimmedSourceCopy, until } from '../helpers.ts'

it('invalidates a connected peer after user configuration and shared model catalog writes', async () => {
  const home = await temp()
  const ultimateRoot = await trimmedSourceCopy(home, [])
  const userHome = join(home, 'user')
  const previewUser = join(home, 'preview-user')
  const pi = getAgentDir()
  const previewPi = join(previewUser, '.pi/agent')
  const provider = 'fixture-catalog'
  const faux = fauxProvider({ provider, models: [{ id: 'stale' }] })
  const stale = faux.getModel()
  const fresh = { ...stale, id: 'fresh' }
  const previewOnly = { ...stale, id: 'preview-only' }
  const store = (model: typeof stale) => ({ [provider]: { models: [model] } })
  await writeJson(join(pi, 'models-store.json'), store(stale))
  await writeJson(privateModelsStore(previewUser), store(previewOnly))

  await using cleanup = new AsyncDisposableStack()
  const open = async (name: string, config = userHome) => {
    const projectRoot = join(home, name)
    await mkdir(projectRoot)
    const server = await fauxServer({
      ultimateRoot,
      projectRoot,
      userHome: config,
      home: join(home, `${name}-state`),
    })
    cleanup.defer(() => server.close())
    return server
  }
  const origin = await open('origin')
  const peer = await open('peer')
  vi.stubEnv('ULTIMATE_USER_HOME', previewUser)
  vi.stubEnv('PI_CODING_AGENT_DIR', previewPi)
  const preview = await open('preview', previewUser).finally(() => vi.unstubAllEnvs())

  const published = Promise.withResolvers<AbortSignal>()
  const finish = Promise.withResolvers<void>()
  const network = vi.fn<(project: string) => void>()
  for (const server of [origin, peer, preview]) {
    let models = [stale]
    server.host.modelRuntime.registerNativeProvider({
      ...faux.provider,
      getModels: () => models,
      getAllModels: () => models,
      refreshModels: async (refresh) => {
        if (!refresh.allowNetwork) {
          await refresh.publish({
            update: () => {
              models = refresh.stored?.models.filter((model) => isModelType(model, 'chat')) ?? []
            },
          })
          return
        }
        network(server.host.projectRoot)
        await refresh.publish({
          persist: { models: [fresh] },
          update: () => {
            models = [fresh]
          },
        })
        published.resolve(refresh.signal)
        await finish.promise
      },
    })
    await server.host.modelRuntime.refresh({ providers: [provider], allowNetwork: false })
  }

  const stream = await attach(peer, { view: false })
  cleanup.defer(() => stream.close())
  await until(() => !!stream.system()?.configuration)
  const before = stream.system().configuration!
  const privateValue = 'private user configuration value'
  await writeJson(join(userHome, '.ultimate/settings.json'), { personal: privateValue })
  await until(() => stream.system().configuration!.settings > before.settings)
  expect(JSON.stringify(stream.events)).not.toContain(privateValue)
  await writeTextAtomically(
    join(userHome, '.ultimate/settings.json'),
    'private-setting-invalid-json',
  )
  await until(() =>
    stream.system().extensionDiagnostics.some((line) => line.includes('SyntaxError')),
  )
  expect(JSON.stringify(stream.events)).not.toContain('private-se')
  expect(stream.connections()).toBe(1)
  await writeJson(join(userHome, '.ultimate/settings.json'), {})

  const userAgents = join(userHome, '.ultimate/agents')
  const agentsBefore = stream.system().configuration!.agents
  await writeTextAtomically(
    join(userAgents, 'helper.md'),
    '---\nname: shared-helper\ndescription: Helps\nresident: true\n---\nHelp.\n',
  )
  await until(() => stream.system().configuration!.agents > agentsBefore)
  const resident = () => stream.conversations().find(({ title }) => title === '@shared-helper')
  await until(() => resident()?.label === 'agent')
  const addedAgents = stream.system().configuration!.agents
  await rename(userAgents, join(home, 'removed-agents'))
  await until(() => stream.system().configuration!.agents > addedAgents)
  await until(() => resident()?.label === undefined)

  const list = async (server: typeof peer) => {
    const response = await fetch(`${server.url}/api/models`)
    expect(response.status).toBe(200)
    return (await response.json()) as ModelsResponse
  }
  const ids = async (server: typeof peer) =>
    (await list(server)).models
      .filter((model) => model.provider === provider)
      .map((model) => model.id)
  expect(await ids(peer)).toEqual(['stale'])
  expect(await ids(preview)).toEqual(['preview-only'])
  const catalogBefore = stream.system().configuration!.models
  const originBefore = origin.system.current().configuration!.models
  const previewBefore = preview.system.current().configuration!.models
  const originRefresh = vi.spyOn(origin.host.modelRuntime, 'refresh')
  const force = origin.host.modelRuntime.refresh({
    providers: [provider],
    allowNetwork: true,
    force: true,
  })
  try {
    await until(() => stream.system().configuration!.models > catalogBefore)
    await until(() => originRefresh.mock.calls.some(([options]) => options?.allowNetwork === false))
    expect(await ids(peer)).toEqual(['fresh'])
    expect((await published.promise).aborted).toBe(false)
    expect(await ids(preview)).toEqual(['preview-only'])
    expect(preview.system.current().configuration!.models).toBe(previewBefore)
    expect(network).toHaveBeenCalledExactlyOnceWith(origin.host.projectRoot)
  } finally {
    finish.resolve()
    await force
  }
  expect(await force).toEqual({ aborted: false, errors: new Map() })
  await until(() => origin.system.current().configuration!.models > originBefore)

  await writeJson(privateModelsStore(previewUser), store({ ...stale, id: 'preview-updated' }))
  await until(() => preview.system.current().configuration!.models > previewBefore)
  expect(await ids(preview)).toEqual(['preview-updated'])
  expect(await ids(peer)).toEqual(['fresh'])
  const previewCatalogBefore = preview.system.current().configuration!.models

  const piConfig = {
    providers: {
      'fixture-custom': {
        baseUrl: 'http://127.0.0.1:1',
        api: 'openai-completions',
        apiKey: 'fixture-key',
        models: [{ id: 'configured', name: 'Configured' }],
      },
    },
  }
  await writeJson(join(previewPi, 'models.json'), piConfig)
  await until(() => preview.system.current().configuration!.models > previewCatalogBefore)
  expect((await list(preview)).models).toContainEqual(
    expect.objectContaining({ id: 'configured', provider: 'fixture-custom' }),
  )
  expect((await list(peer)).models).not.toContainEqual(
    expect.objectContaining({ provider: 'fixture-custom' }),
  )
})
