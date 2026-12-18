/** Browser-safe contract for the viewer's live work summary. */
import { actionRef } from '../../shared/extension-api.ts'

/** Personal transcript preferences, applied in every project. */
export type TranscriptPreferences = { enabled: boolean; narrator: boolean }

/** Read both saved transcript preferences. */
export const PreferencesAction = actionRef<null, TranscriptPreferences>(
  'compact-transcript',
  'preferences',
)

/** Save one preference, or flip it against the current saved value. */
export const SetPreferenceAction = actionRef<
  { key: keyof TranscriptPreferences; value: boolean | 'toggle' },
  null
>('compact-transcript', 'setPreference')

/** A bounded description of a thinking or tool step. */
export type NarrateStep = {
  kind: 'thinking' | 'tool'
  name?: string
  summary: string
  status?: 'streaming' | 'pending' | 'running' | 'done' | 'error' | 'interrupted'
  result?: string
}

/** A single work run's scrubbed digest, never the full conversation. */
export type NarrateRequest = {
  runKey: string
  phase: string
  prompt?: string
  steps: readonly NarrateStep[]
  thinking?: string
  previousLine?: string
}

/** The latest line, or why a new line could not be generated. */
export type NarrateResponse =
  | { ok: true; line: string; cached?: boolean }
  | { ok: false; reason: 'no-model' | 'throttled' | 'aborted' | 'error'; line?: string }

/** A scrubbed work digest → one live status line, or a reason to keep the current display. */
export const NarrateAction = actionRef<NarrateRequest, NarrateResponse>(
  'compact-transcript',
  'narrate',
)
