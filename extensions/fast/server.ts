import { lazyStream } from '@earendil-works/pi-ai'
import type { ProviderStreams } from '@earendil-works/pi-ai'
import { openAICodexResponsesApi } from '@earendil-works/pi-ai/api/openai-codex-responses.lazy'
import { openAIResponsesApi } from '@earendil-works/pi-ai/api/openai-responses.lazy'
import {
  AgentDoc,
  defineExtension,
  GenerationTask,
  hook,
  ProviderDoc,
} from '@earendil-works/pi-durable'
import { agentDefinitions, previewModel } from '../../lib/agents.ts'
import { Family } from '../models/api.ts'
import { Profile } from '../subagents/api.ts'
import { readSettings, updateSettings, userSettingsPath } from '../../lib/settings.ts'
import type { ExtensionHost } from '../../server/extensions.ts'
import { implementAction } from '../../lib/actions.ts'
import { FAST_PROVIDERS, fastProvider } from './providers.shared.ts'
import { SetAction, SetGlobalAction, StatusAction } from './refs.ts'

type Overlay = Parameters<ExtensionHost['modelRuntime']['registerProvider']>[1]
type Stream = NonNullable<Overlay['streamSimple']>
type FastHost = Pick<ExtensionHost, 'userHome' | 'projectSettings' | 'notice'>

const reported = new Set<string>()

const userFile = (host: Pick<ExtensionHost, 'userHome'>) => userSettingsPath(host.userHome)

async function fastSettings(host: FastHost) {
  const user = await readSettings(userFile(host))
  const scoped = await host.projectSettings()
  const project = Object.hasOwn(scoped, 'fastModels')
  const value = project ? scoped.fastModels : user.fastModels
  return { global: user.fastMode === true, project, models: () => effectiveModels(host, value) }
}

export async function fastModels(host: FastHost): Promise<Set<string>> {
  return (await fastSettings(host)).models()
}

function effectiveModels(host: FastHost, value: unknown): Set<string> {
  const preview = previewModel()
  const models = listedModels(host, value)
  if (preview && fastProvider(`${preview.provider}/`))
    models.add(`${preview.provider}/${preview.modelId}`)
  return models
}

function listedModels(host: FastHost, value: unknown): Set<string> {
  if (value === undefined) return new Set()
  const valid =
    Array.isArray(value) && value.every((entry) => typeof entry === 'string' && fastProvider(entry))
  if (valid) return new Set(value as string[])
  const message = `Invalid fastModels ${JSON.stringify(value)}: expected ["openai-codex/<id>" or "openai/<id>", …]; ignoring the configured model list`
  if (!reported.has(message)) {
    reported.add(message)
    host.notice(message)
  }
  return new Set()
}

const status = async (host: FastHost) => {
  const { global, project, models } = await fastSettings(host)
  return { global, project, models: [...models()] }
}

export const actions = {
  status: implementAction(StatusAction, async (_args, { host }) => {
    return status(host)
  }),
  setGlobal: implementAction(SetGlobalAction, async (args, { host }) => {
    const on = args && typeof args === 'object' && !Array.isArray(args) ? args.on : undefined
    if (typeof on !== 'boolean') throw new Error('Expected { on: boolean }')
    await updateSettings(userFile(host), (settings) => {
      settings.fastMode = on
    })
    return status(host)
  }),
  set: implementAction(SetAction, async (args, { host }) => {
    const { model, on } = args && typeof args === 'object' && !Array.isArray(args) ? args : {}
    if (typeof model !== 'string' || !fastProvider(model) || typeof on !== 'boolean')
      throw new Error('Expected { model: "openai-codex/<id>" or "openai/<id>", on: boolean }')
    if ((await fastSettings(host)).project)
      throw new Error('Fast models are set by project settings; edit that file to change them')
    await updateSettings(userFile(host), (settings) => {
      const listed = new Set(
        Array.isArray(settings.fastModels)
          ? settings.fastModels.filter((entry) => typeof entry === 'string')
          : [],
      )
      if (on) listed.add(model)
      else listed.delete(model)
      if (listed.size) settings.fastModels = [...listed]
      else delete settings.fastModels
    })
    return status(host)
  }),
}

export function fastStream(
  settings: () => Promise<{ global: boolean; models: () => ReadonlySet<string> }>,
  api: ProviderStreams,
  fastSessions: ReadonlySet<string> = new Set(),
): Stream {
  return (model, context, options) =>
    lazyStream(model, async () => {
      if (!fastProvider(`${model.provider}/`)) return api.streamSimple(model, context, options)
      if (options?.sessionId === undefined || !fastSessions.has(options.sessionId)) {
        const { global, models } = await settings()
        if (!global && !models().has(`${model.provider}/${model.id}`))
          return api.streamSimple(model, context, options)
      }
      // Pi upstream: @earendil-works/pi-ai@1.10.0 src/api/simple-options.ts — simple stream options drop serviceTier, so it goes into the payload. Drop when buildBaseOptions forwards serviceTier and Pi Durable stream settings accept it.
      return api.streamSimple(model, context, {
        ...options,
        onPayload: async (payload, payloadModel) => {
          const payloadTieredBeforeHooks = { ...(payload as object), service_tier: 'priority' }
          return (
            (await options?.onPayload?.(payloadTieredBeforeHooks, payloadModel)) ??
            payloadTieredBeforeHooks
          )
        },
      })
    })
}

export default function fastExtension(host: ExtensionHost) {
  const liveFacetRegistrations = host.resource('fast.facets', () => new Set<symbol>())
  const facet = Symbol('fast')
  liveFacetRegistrations.add(facet)
  host.onClose(async () => {
    liveFacetRegistrations.delete(facet)
    if (!liveFacetRegistrations.size)
      for (const provider of FAST_PROVIDERS) host.modelRuntime.unregisterProvider(provider)
  })
  const settings = () => fastSettings(host)
  const fastSessions = host.resource('fast.sessions', () => new Set<string>())
  host.modelRuntime.registerProvider('openai-codex', {
    api: 'openai-codex-responses',
    streamSimple: fastStream(settings, openAICodexResponsesApi(), fastSessions),
  })
  host.modelRuntime.registerProvider('openai', {
    api: 'openai-responses',
    streamSimple: fastStream(settings, openAIResponsesApi(), fastSessions),
  })
  return defineExtension({
    name: 'fast',
    hooks: [
      hook(GenerationTask, {
        beforeRequest: async (_request, api, context) => {
          const provider = await api.snapshot(ProviderDoc, api.conversationId, context)
          if (!provider) return
          const model = (await api.snapshot(AgentDoc, api.conversationId, context))?.model
          let priority = false
          if (model && fastProvider(`${model.provider}/`)) {
            const family = (await api.snapshot(Family, api.conversationId, context))?.name
            const profile = await api.snapshot(Profile, api.conversationId, context)
            const name = profile?.adhoc
              ? undefined
              : (profile?.definition ??
                (await api.snapshot(host.metadata, api.conversationId, context))?.label)
            const { definitions, families } = await agentDefinitions(host)
            priority =
              !!(family && families[family]?.fast) ||
              definitions.some((definition) => definition.name === name && definition.fast)
          }
          if (!priority) fastSessions.delete(provider.sessionId)
          else if (!fastSessions.has(provider.sessionId)) {
            if (fastSessions.size >= 10_000)
              fastSessions.delete(fastSessions.values().next().value!)
            fastSessions.add(provider.sessionId)
          }
        },
      }),
    ],
  })
}
