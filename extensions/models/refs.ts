/**
 * Models in the browser: provider login flows, which a conversation's login dialog follows, and the actions that
 * start, answer and cancel them or log out, and the event of a completed login or logout. Browser-safe.
 */
import type { AuthEvent, AuthPrompt, AuthType, ModelThinkingLevel } from '@earendil-works/pi-ai'
import { actionRef, docRef } from '../../shared/extension-api.ts'
import { defineEvent } from '../../shared/events.ts'

/** One login flow as the browser sees it. Answers and credentials never enter it. */
export type LoginFlow = {
  provider: string
  type: AuthType
  status: 'running' | 'complete' | 'cancel' | 'error'
  /** The prompt waiting for an answer, without its `signal`. */
  prompt?: AuthPrompt
  events: AuthEvent[]
  error?: string
}

/** The login flows by flow id, on the root conversation (logins are machine-wide); finished ones are kept for a while. */
export const LoginDoc = docRef<{ flows: Record<string, LoginFlow> }>('models.login')

/** `{ provider, type }` → `{ flowId }`: start logging in to `provider`; its flow appears in `LoginDoc` on the root. */
export const LoginAction = actionRef<{ provider: string; type: AuthType }, { flowId: string }>(
  'models',
  'login',
)
/** `{ flowId, value }` → null: answer the flow's pending prompt; an empty answer is allowed. */
export const AnswerAction = actionRef<{ flowId: string; value: string }, null>('models', 'answer')
/** `{ flowId }` → null: cancel a running login flow. */
export const CancelAction = actionRef<{ flowId: string }, null>('models', 'cancel')
/** `{ provider }` → null: remove the provider's stored credential, which Pi shares. */
export const LogoutAction = actionRef<{ provider: string }, null>('models', 'logout')
/**
 * null → `{ errors }`: fetch every provider's model catalog from pi.dev now, as `pi update --models` does, so a model
 * released after the installed Pi shows up without an npm release. `errors` maps each provider whose fetch failed to
 * its message.
 */
export const RefreshCatalogAction = actionRef<null, { errors: Record<string, string> }>(
  'models',
  'refreshCatalog',
)

/**
 * A `models.fallback` entry: the conversation's model (`provider/id`) had no login here, so its next run switched to
 * `to`: the same model on another provider, its definition's pin or the default model. Without `to` nothing could
 * replace it (or only a pay-per-token login could replace a subscription), so it kept its model and needs the user.
 */
export type Fallback = { from: string; to?: string; reason: 'same' | 'pin' | 'default' | 'none' }

/**
 * A login or logout of model provider `provider` completed through Ultimate; react to it to drop what you knew about
 * that provider's credentials (setup checks again).
 */
export const LoginChanged = defineEvent<{ provider: string }>('models.login-changed')

/**
 * The family a conversation runs as, on that conversation: the one its definition or the `branch` call named when it
 * started, or the one picked for it in the model picker; null when nothing named one. Two families can share a model, so
 * the model alone never says which. The label shows it with the model the conversation actually runs (a preview runs
 * every family on one model).
 */
export const FamilyDoc = docRef<{ name: string | null }>('models.family')

/** The fields Settings can edit for a family. */
export type FamilySettings = Pick<FamilyView, 'model' | 'thinking' | 'color' | 'fast'>

/** One model family as the Agents panel shows it. */
export type FamilyView = {
  name: string
  color: string
  /** `provider/id`; unset for a default family that follows Pi's default model (`follows`). */
  model?: string
  thinking?: ModelThinkingLevel
  fast?: boolean
  /** Pi's default model and thinking, which a default family without its own runs. */
  follows?: string
  followsThinking?: ModelThinkingLevel
  builtin: boolean
  /** The family outside this project, or null when it exists only in project settings. */
  global: FamilySettings | null
  /** The fields that trusted project settings replace in this project. */
  overrides: (keyof FamilySettings)[]
}

/** Something that calls a model: an agent definition (`agent/<name>`) or a feature (`summaries`, `preview`). */
export type FamilyUser = {
  id: string
  kind: 'agent' | 'feature'
  label: string
  description: string
  /** The family it runs on; undefined while a model is pinned (`pinned`). */
  family?: string
  /** The family its definition names, or the feature's default. */
  natural: string
  /** A model it pins (`provider/id`, or `off`), and where: a definition file or a settings key. */
  pinned?: string
  pinnedIn?: string
  /** A feature the project's settings assign or pin, so the user's choice does not apply. */
  project?: true
  source?: 'builtin' | 'user' | 'project'
}

export type FamiliesView = {
  /** In display order: built-ins, then the user's. */
  families: FamilyView[]
  users: FamilyUser[]
  /** Personal assignments before project overrides. */
  assign: Record<string, string>
  pi: { model?: string; thinking?: ModelThinkingLevel }
  /** Settings problems: a `modelFamilies` layer that fails to parse counts as empty. */
  errors: string[]
}

/** No arguments → the families and who runs on which. */
export const FamiliesAction = actionRef<null, FamiliesView>('models', 'families')

export type SaveFamilies =
  | {
      family: string
      before: Partial<FamilySettings> | null
      after: Partial<FamilySettings> | null
    }
  | { feature: 'summaries' | 'preview'; before: string | null; pin: string | null; after: string }
/** Save only changed fields of one personal family or one feature's assignment. Conflicting changes are refused. */
export const SaveFamiliesAction = actionRef<SaveFamilies, null>('models', 'saveFamilies')

/**
 * `{ model }` (`provider/id`) → null: make it the default family's model, at the recommended thinking level, and run
 * the calling conversation on that family. Get ready's Continue calls it, so the first branch starts on the choice.
 */
export const SetDefaultAction = actionRef<{ model: string }, null>('models', 'setDefault')
