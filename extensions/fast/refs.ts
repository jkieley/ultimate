/** Fast mode in the browser: machine-wide and individual OpenAI opt-ins. Browser-safe. */
import { actionRef } from '../../shared/extension-api.ts'

/** The machine-wide opt-in, individual fast models, and whether the project decides the model list. */
export type FastStatus = { global: boolean; models: string[]; project: boolean }

/** No arguments → the machine-wide opt-in and scoped model list. */
export const StatusAction = actionRef<null, FastStatus>('fast', 'status')
/**
 * `{ model, on }` → the new status: add `model` to the user's `fastModels` or remove it. Refuses while the project's
 * settings decide the list.
 */
export const SetAction = actionRef<{ model: string; on: boolean }, FastStatus>('fast', 'set')
/** `{ on }` → the new status: set machine-wide Fast mode in user settings, preserving individual opt-ins. */
export const SetGlobalAction = actionRef<{ on: boolean }, FastStatus>('fast', 'setGlobal')
