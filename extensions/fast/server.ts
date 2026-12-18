import { BACKGROUND_CONTEXT, withAbortSignal } from '@earendil-works/chord/context'
import type { Context } from '@earendil-works/chord/context'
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
import type { ConversationId, DocumentReader } from '@earendil-works/pi-durable'
import { agentDefinitions, previewModel } from '../../lib/agents.ts'
import { Family } from '../../shared/model-family.ts'
import { Profile } from '../subagents/api.ts'
import { readSettings, updateSettings, userSettingsPath } from '../../lib/settings.ts'
import type { ExtensionHost } from '../../server/extensions.ts'
import { implementAction } from '../../lib/actions.ts'
import { FAST_PROVIDERS, fastProvider, requestTier } from './providers.shared.ts'
import {
  ScopedFastAction,
  SetAction,
  SetGlobalAction,
  SetUltraFastAction,
  StatusAction,
} from './refs.ts'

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
  return {
    global: user.fastMode === true,
    ultraFast: user.ultraFastMode === true,
    project,
    models: () => effectiveModels(host, value),
  }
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
  const { global, ultraFast, project, models } = await fastSettings(host)
  return { global, ultraFast, project, models: [...models()] }
}

const setMode = (ref: typeof SetGlobalAction, key: 'fastMode' | 'ultraFastMode') =>
  implementAction(ref, async (args, { host }) => {
    const on = args && typeof args === 'object' && !Array.isArray(args) ? args.on : undefined
    if (typeof on !== 'boolean') throw new Error('Expected { on: boolean }')
    await updateSettings(userFile(host), (settings) => {
      settings[key] = on
    })
    return status(host)
  })

async function scopedFast(
  host: ExtensionHost,
  read: Pick<DocumentReader, 'snapshot'>,
  conversationId: ConversationId,
  context: Context,
) {
  const ref = (await read.snapshot(AgentDoc, conversationId, context))?.model
  const model = ref ? `${ref.provider}/${ref.modelId}` : null
  if (!model || !fastProvider(model)) return { model, family: null, fast: false }

  const family = (await read.snapshot(Family, conversationId, context))?.name ?? null
  const profile = await read.snapshot(Profile, conversationId, context)
  const name = profile?.adhoc
    ? undefined
    : (profile?.definition ?? (await read.snapshot(host.metadata, conversationId, context))?.label)
  const { definitions, families } = await agentDefinitions(host)
  const fast =
    !!(family && families[family]?.fast) ||
    definitions.some((definition) => definition.name === name && definition.fast)
  return { model, family, fast }
}

export const actions = {
  status: implementAction(StatusAction, async (_args, { host }) => status(host)),
  scopedFast: implementAction(ScopedFastAction, async (_args, { host, conversationId, signal }) => {
    if (conversationId === undefined) return null
    return {
      conversationId,
      ...(await scopedFast(
        host,
        host.harness(),
        conversationId,
        withAbortSignal(signal, BACKGROUND_CONTEXT),
      )),
    }
  }),
  setGlobal: setMode(SetGlobalAction, 'fastMode'),
  setUltraFast: setMode(SetUltraFastAction, 'ultraFastMode'),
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
  settings: () => Promise<{
    global: boolean
    ultraFast: boolean
    models: () => ReadonlySet<string>
  }>,
  api: ProviderStreams,
  fastSessions: ReadonlySet<string> = new Set(),
): Stream {
  return (model, context, options) =>
    lazyStream(model, async () => {
      const key = `${model.provider}/${model.id}`
      if (!fastProvider(key)) return api.streamSimple(model, context, options)
      const codex = model.provider === 'openai-codex'
      const scoped = options?.sessionId !== undefined && fastSessions.has(options.sessionId)
      const saved = codex || !scoped ? await settings() : undefined
      const tier = requestTier(
        key,
        scoped,
        saved && { ...saved, listed: () => saved.models().has(key) },
      )
      if (tier === 'standard') return api.streamSimple(model, context, options)
      const ultra = tier === 'ultra-fast'
      // Pi upstream: @earendil-works/pi-ai@1.10.0 src/api/simple-options.ts — simple stream options drop serviceTier, so it goes into the payload. Drop when buildBaseOptions forwards serviceTier and Pi Durable stream settings accept it.
      return api.streamSimple(model, context, {
        ...options,
        onPayload: async (payload, payloadModel) => {
          const tiered = { ...(payload as object), service_tier: ultra ? 'ultrafast' : 'priority' }
          const next = (await options?.onPayload?.(tiered, payloadModel)) ?? tiered
          return ultra ? { ...next, service_tier: 'ultrafast' } : next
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
          const { fast } = await scopedFast(host, api, api.conversationId, context)
          if (!fast) fastSessions.delete(provider.sessionId)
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
