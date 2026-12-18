import { clampThinkingLevel } from '@earendil-works/pi-ai'
import { AgentDoc, configure } from '@earendil-works/pi-durable'
import type { ConversationId, JsonObject, Tx } from '@earendil-works/pi-durable'
import type { ExtensionHost } from '../../server/extensions.ts'
import { agentDefinitions, defaultAgent, hasLogin, previewModel } from '../../lib/agents.ts'
import {
  agentUser,
  BUILTIN_FAMILIES,
  DEFAULT_FAMILY,
  definitionRuns,
  FEATURES,
  isFamilyName,
  mergeFamilies,
  parseFamilies,
  RECOMMENDED_THINKING,
  refName,
  refOf,
} from '../../lib/families.shared.ts'
import type { Families, Feature } from '../../lib/families.shared.ts'
import {
  hasLegacyFamilies,
  mergeLayers,
  readFamilyLayers,
  readFamilies,
} from '../../lib/families-settings.ts'
import { updateSettings, userSettingsPath } from '../../lib/settings.ts'
import type { FamiliesView, FamilyUser, SaveFamilies } from './refs.ts'
import { Family } from '../../shared/model-family.ts'

const featurePinsInSettings: Record<
  Feature,
  { key: string; read: (settings: JsonObject) => unknown }
> = {
  summaries: { key: 'summaryModel', read: (settings) => settings.summaryModel },
  preview: {
    key: 'instance.model',
    read: (settings) => {
      const instance = settings.instance
      return instance && typeof instance === 'object' && !Array.isArray(instance)
        ? instance.model
        : undefined
    },
  },
}
const pinned = (value: unknown) =>
  value === undefined
    ? undefined
    : value === null
      ? 'off'
      : typeof value === 'string'
        ? value
        : JSON.stringify(value)

const piDefault = (host: Pick<ExtensionHost, 'settings'>) => {
  const provider = host.settings.getDefaultProvider()
  const modelId = host.settings.getDefaultModel()
  return {
    model: provider && modelId ? { provider, modelId } : undefined,
    thinking: host.settings.getDefaultThinkingLevel(),
  }
}

export const legacyFamiliesWarning =
  'Older per-project families in ~/.ultimate/model-families.json are not used. Review and migrate them before removing that file.'

export async function familiesView(host: ExtensionHost): Promise<FamiliesView> {
  const project = await host.projectSettings()
  const layers = await readFamilyLayers(host.userHome, host.projectRoot, project)
  const config = mergeLayers(layers)
  const { definitions } = await agentDefinitions(host)
  const user = layers.userSettings
  const pi = piDefault(host)
  const global = mergeFamilies(layers.user).families
  const families = Object.entries(config.families).map(([name, spec]) => {
    const follows = name === DEFAULT_FAMILY && !spec.model && pi.model
    return {
      name,
      ...spec,
      ...(follows ? { follows: refName(pi.model!), followsThinking: pi.thinking } : {}),
      builtin: Object.hasOwn(BUILTIN_FAMILIES, name),
      global: Object.hasOwn(global, name) ? global[name] : null,
      overrides: familyFields.filter((key) => layers.project.families[name]?.[key] !== undefined),
    }
  })
  const agents: FamilyUser[] = definitions.map((definition) => {
    const runs = definitionRuns(definition, config)
    const id = agentUser(definition.name)
    return {
      id,
      kind: 'agent',
      label: definition.name,
      description: definition.description,
      ...(runs.family ? { family: runs.family } : {}),
      natural: definition.family ?? DEFAULT_FAMILY,
      ...(definition.model
        ? {
            pinned: refName(definition.model),
            pinnedIn: definition.overlays?.at(-1) ?? definition.path,
          }
        : {}),
      source: definition.source,
    }
  })
  const features: FamilyUser[] = (Object.keys(FEATURES) as Feature[]).map((id) => {
    const { label, description, family } = FEATURES[id]
    const projectPin = pinned(featurePinsInSettings[id].read(project))
    const pin = projectPin ?? pinned(featurePinsInSettings[id].read(user))
    const assigned = config.assign[id] ?? family
    return {
      id,
      kind: 'feature',
      label,
      description,
      ...(pin
        ? {}
        : { family: Object.hasOwn(config.families, assigned) ? assigned : DEFAULT_FAMILY }),
      natural: family,
      ...(pin
        ? {
            pinned: pin,
            pinnedIn: `${projectPin ? 'project' : 'user'} settings: ${featurePinsInSettings[id].key}`,
          }
        : {}),
      ...(projectPin || Object.hasOwn(layers.project.assign, id) ? { project: true as const } : {}),
    }
  })
  return {
    families,
    users: [...agents, ...features],
    assign: layers.user.assign,
    pi: {
      ...(pi.model ? { model: refName(pi.model) } : {}),
      ...(pi.thinking ? { thinking: pi.thinking } : {}),
    },
    errors: [
      ...layers.errors,
      ...((await hasLegacyFamilies(host.userHome)) ? [legacyFamiliesWarning] : []),
    ],
  }
}

const familyFields = ['model', 'thinking', 'color', 'fast'] as const
const changedSinceOpen = (field: string) =>
  new Error(`${field} changed since you opened it. Reopen Settings and try again`)

function editFamily(settings: JsonObject, args: Extract<SaveFamilies, { family: string }>) {
  const { family, before, after } = args
  if (typeof family !== 'string' || !isFamilyName(family))
    throw new Error('Use a family name with lowercase letters, digits and -')
  const spec = (value: unknown) =>
    value === null ? null : parseFamilies({ families: { [family]: value } }).families[family]
  const previous = spec(before)
  const next = spec(after)
  const user = parseFamilies(settings.modelFamilies)
  const global = mergeFamilies(user).families
  const current = Object.hasOwn(global, family) ? global[family] : null
  if (!!previous !== !!current) throw changedSinceOpen(family)
  const layer = (settings.modelFamilies ??= {}) as JsonObject
  const families = (layer.families ??= {}) as JsonObject
  if (!next) {
    if (!previous || Object.hasOwn(BUILTIN_FAMILIES, family))
      throw new Error('Only a personal custom family can be removed')
    if (familyFields.some((key) => previous[key] !== current?.[key])) throw changedSinceOpen(family)
    delete families[family]
    return
  }
  const saved = Object.hasOwn(families, family) ? (families[family] as JsonObject) : {}
  for (const key of familyFields) {
    if (previous?.[key] === next[key]) continue
    if (previous?.[key] !== current?.[key]) throw changedSinceOpen(`${family}.${key}`)
    const value = next[key]
    if (value === undefined) delete saved[key]
    else saved[key] = value
  }
  families[family] = saved
}

function editAssignment(
  settings: JsonObject,
  project: JsonObject,
  args: Extract<SaveFamilies, { feature: Feature }>,
) {
  const { feature, before, pin, after } = args
  if (typeof feature !== 'string' || !Object.hasOwn(FEATURES, feature))
    throw new Error('Pick Summaries or Previews')
  const setting = featurePinsInSettings[feature]
  if (
    setting.read(project) !== undefined ||
    Object.hasOwn(parseFamilies(project.modelFamilies).assign, feature)
  )
    throw new Error(`${FEATURES[feature].label} is set by this project's settings`)
  const user = parseFamilies(settings.modelFamilies)
  if (typeof after !== 'string' || !Object.hasOwn(mergeFamilies(user).families, after))
    throw new Error('Pick a family available everywhere on this machine')
  if (before !== (user.assign[feature] ?? null) || pin !== (pinned(setting.read(settings)) ?? null))
    throw changedSinceOpen(FEATURES[feature].label)
  const layer = (settings.modelFamilies ??= {}) as JsonObject
  const assign = (layer.assign ??= {}) as JsonObject
  assign[feature] = after
  if (feature === 'summaries') delete settings.summaryModel
  if (feature === 'preview') {
    const instance = settings.instance
    if (instance && typeof instance === 'object' && !Array.isArray(instance)) {
      delete instance.model
      if (!Object.keys(instance).length) delete settings.instance
    }
  }
}

export async function saveFamilies(host: ExtensionHost, args: SaveFamilies) {
  const project = 'feature' in args ? await host.projectSettings() : undefined
  await updateSettings(userSettingsPath(host.userHome), (settings) => {
    if ('family' in args) editFamily(settings, args)
    else if ('feature' in args && project) editAssignment(settings, project, args)
    else throw new Error('Choose a family or a feature assignment to save')
  })
  return null
}

export async function setDefault(host: ExtensionHost, name: string) {
  const ref = refOf(name)
  const model = ref && host.modelRuntime.getModel(ref.provider, ref.modelId)
  if (
    !ref ||
    !model ||
    !(await host.models()).some(
      (item) => item.available && item.provider === ref.provider && item.id === ref.modelId,
    )
  )
    throw new Error(`Model ${name} is not available`)
  const thinking = clampThinkingLevel(model, RECOMMENDED_THINKING)
  await updateSettings(userSettingsPath(host.userHome), (settings) => {
    parseFamilies(settings.modelFamilies)
    const layer = (settings.modelFamilies ??= {}) as JsonObject
    const families = (layer.families ??= {}) as JsonObject
    const current = (families[DEFAULT_FAMILY] ??= {}) as JsonObject
    Object.assign(current, { model: name, thinking })
  })
  return readFamilies(host.userHome, host.projectRoot, await host.projectSettings())
}

export async function configureFamily(
  host: ExtensionHost,
  tx: Tx,
  id: ConversationId,
  families: Families,
) {
  const state = await tx.doc(Family, id)
  if (!state.name || state.pinned) return
  const name = Object.hasOwn(families.families, state.name) ? state.name : DEFAULT_FAMILY
  const spec = families.families[name]
  const available = host.modelRuntime.getAvailableSnapshot()
  const defaults = families.families[DEFAULT_FAMILY]
  const inherited = defaultAgent(available, host.settings, defaults)
  const ref = previewModel() ?? refOf(spec.model) ?? inherited.model
  if (!ref || !hasLogin(available, ref)) return
  const model = host.modelRuntime.getModel(ref.provider, ref.modelId)
  if (!model) return
  const thinkingLevel = clampThinkingLevel(
    model,
    state.thinking ?? spec.thinking ?? inherited.thinkingLevel ?? 'off',
  )
  const agent = await tx.doc(AgentDoc, id)
  if (
    agent.model?.provider !== ref.provider ||
    agent.model.modelId !== ref.modelId ||
    agent.thinkingLevel !== thinkingLevel
  )
    await configure(tx, id, { model: ref, thinkingLevel })
  state.name = name
}

export async function followFamilyOnInput(
  host: ExtensionHost,
  tx: Tx,
  id: ConversationId,
  families: Families,
) {
  const conversation = await tx.conversation(id)
  if (!conversation || conversation.owner || conversation.parent) return
  await configureFamily(host, tx, id, families)
}
