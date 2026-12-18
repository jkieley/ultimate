import { createMemo } from 'solid-js'
import type { Accessor } from 'solid-js'
import {
  defineWebExtension,
  provide,
  useAction,
  useConversationId,
  useConversationSummary,
  useSystem,
} from '@/sdk/solid'
import { FastMode, RequestedSpeed } from '../models/ui.solid.tsx'
import { settingsSection } from '../settings/ui.solid.tsx'
import { fastProvider, requestTier } from './providers.shared.ts'
import { ScopedFastAction } from './refs.ts'
import { FastSettings, FastSummary } from './settings.solid.tsx'
import { FastToggle } from './toggle.solid.tsx'
import { UltraFastRocket, useFastStatus } from './ultra-fast.solid.tsx'

function useRequestedSpeed(input: Accessor<{ model: string; family: string | undefined }>) {
  const status = useFastStatus()
  const id = useConversationId()
  const conversation = useConversationSummary(id)
  const system = useSystem()
  const scoped = useAction(ScopedFastAction, null, {
    on: () => [
      input().model,
      input().family,
      conversation()?.label,
      system()?.configuration?.settings,
      system()?.configuration?.agents,
    ],
  })
  return createMemo(() => {
    const { model, family } = input()
    if (!model) return 'unknown'
    if (!fastProvider(model)) return 'standard'
    const saved = status.data()
    const own = scoped.data()
    if (
      status.loading() ||
      status.error() ||
      !saved ||
      scoped.loading() ||
      scoped.error() ||
      !own ||
      own.conversationId !== id() ||
      own.model !== model ||
      own.family !== (family ?? null)
    )
      return 'unknown'
    return requestTier(model, own.fast, { ...saved, listed: () => saved.models.includes(model) })
  })
}

export default defineWebExtension({
  slots: { 'titlebar.right': [{ component: UltraFastRocket, phone: true }] },
  provides: [
    provide(FastMode, FastToggle),
    provide(RequestedSpeed, useRequestedSpeed),
    settingsSection({
      id: 'fast',
      title: 'Fast mode',
      order: 25,
      summary: FastSummary,
      body: FastSettings,
    }),
  ],
})
