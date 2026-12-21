import { defineExtension, ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable'
import { implementAction } from '../../lib/actions.ts'
import { readSettings, updateSettings, userSettingsPath } from '../../lib/settings.ts'
import type { ExtensionHost } from '../../server/extensions.ts'
import { ConversationsApi } from '../conversations/api.ts'
import { createNarrator, NARRATOR_SYSTEM } from './narrator.ts'
import { NarrateAction, PreferencesAction, SetPreferenceAction } from './refs.ts'
import type { NarrateRequest, NarrateStep, TranscriptPreferences } from './refs.ts'

export const traceSealed = true

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)
const optionalString = (value: unknown) => value === undefined || typeof value === 'string'
const statuses = new Set<unknown>([
  'streaming',
  'pending',
  'running',
  'done',
  'error',
  'interrupted',
])
const step = (value: unknown): value is NarrateStep =>
  record(value) &&
  (value.kind === 'thinking' || value.kind === 'tool') &&
  typeof value.summary === 'string' &&
  optionalString(value.name) &&
  optionalString(value.result) &&
  (value.status === undefined || statuses.has(value.status))

function request(value: unknown): value is NarrateRequest {
  return (
    record(value) &&
    typeof value.runKey === 'string' &&
    !!value.runKey.trim() &&
    typeof value.phase === 'string' &&
    optionalString(value.prompt) &&
    optionalString(value.previousLine) &&
    optionalString(value.thinking) &&
    Array.isArray(value.steps) &&
    value.steps.every(step)
  )
}

function narratorFor(host: ExtensionHost) {
  const narrators = host.resource(
    'compact-transcript.narrator',
    () => new WeakMap<ExtensionHost, ReturnType<typeof createNarrator>>(),
  )
  const installed = narrators.get(host)
  if (installed) return installed
  const narrator = createNarrator({
    async ask(prompt, signal) {
      const conversations = host.need(ConversationsApi)
      const model = await conversations.summaryModel()
      signal.throwIfAborted()
      if (!model) return { ok: false, reason: 'no-model' }
      const response = await conversations.askSummaryModel(
        host.modelRuntime,
        NARRATOR_SYSTEM,
        prompt,
        AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
        { model, maxTokens: 96 },
      )
      if (response.stopReason !== 'stop' || !response.text.trim()) {
        if (!signal.aborted)
          console.warn('Compact transcript: the model did not return a live summary')
        return { ok: false, reason: 'error' }
      }
      return { ok: true, text: response.text }
    },
  })
  narrators.set(host, narrator)
  host.onClose(async () => {
    narrator.dispose()
    narrators.delete(host)
  })
  return narrator
}

export default function compactTranscript(host: ExtensionHost) {
  host.need(ConversationsApi)
  narratorFor(host)
  return defineExtension({ name: 'compact-transcript' })
}

function preferences(value: unknown): TranscriptPreferences {
  return {
    enabled: !record(value) || value.enabled !== false,
    narrator: !record(value) || value.narrator !== false,
  }
}

export const actions = {
  preferences: implementAction(PreferencesAction, async (_args, { host }) =>
    preferences((await readSettings(userSettingsPath(host.userHome))).compactTranscript),
  ),
  setPreference: implementAction(SetPreferenceAction, async (args, { host }) => {
    if (
      !record(args) ||
      (args.key !== 'enabled' && args.key !== 'narrator') ||
      (typeof args.value !== 'boolean' && args.value !== 'toggle')
    )
      throw new Error('Choose a transcript preference and set it on or off')
    const { key, value } = args
    await updateSettings(userSettingsPath(host.userHome), (settings) => {
      const before = preferences(settings.compactTranscript)
      settings.compactTranscript = { ...before, [key]: value === 'toggle' ? !before[key] : value }
    })
    return null
  }),
  narrate: implementAction(NarrateAction, async (args, { conversationId, host, signal }) => {
    if (!request(args)) {
      throw new Error(
        'Expected a work digest with a nonempty runKey, a phase, and valid thinking or tool steps',
      )
    }
    return narratorFor(host).narrate(conversationId ?? ROOT_CONVERSATION_ID, args, signal)
  }),
}
