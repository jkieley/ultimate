/** Fast mode in the browser: machine-wide and individual OpenAI opt-ins. Browser-safe. */
import type { ConversationId } from '@earendil-works/pi-durable'
import { actionRef } from '../../shared/extension-api.ts'

/** Machine-wide opt-ins, individual fast models, and whether the project decides the model list. */
export type FastStatus = { global: boolean; ultraFast: boolean; models: string[]; project: boolean }

/** No arguments → machine-wide opt-ins and scoped model list. */
export const StatusAction = actionRef<null, FastStatus>('fast', 'status')
/** No arguments → the scoped conversation's model, recorded family and whether its family or definition opts into Fast. */
export const ScopedFastAction = actionRef<
  null,
  {
    conversationId: ConversationId
    model: string | null
    family: string | null
    fast: boolean
  } | null
>('fast', 'scopedFast')
/**
 * `{ model, on }` → the new status: add `model` to the user's `fastModels` or remove it. Refuses while the project's
 * settings decide the list.
 */
export const SetAction = actionRef<{ model: string; on: boolean }, FastStatus>('fast', 'set')
/** `{ on }` → the new status: set machine-wide Fast mode in user settings, preserving individual opt-ins. */
export const SetGlobalAction = actionRef<{ on: boolean }, FastStatus>('fast', 'setGlobal')
/** `{ on }` → the new status: set machine-wide Codex Ultra-fast mode in user settings. */
export const SetUltraFastAction = actionRef<{ on: boolean }, FastStatus>('fast', 'setUltraFast')
