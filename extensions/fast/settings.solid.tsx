import { createSignal, Show } from 'solid-js'
import { Switch } from '@/components/ui/switch.solid.tsx'
import { api, errorMessage, ROOT, useAction } from '@/sdk/solid'
import { SetGlobalAction, StatusAction } from './refs.ts'
import { ultraFastCaveat, useUltraFast } from './ultra-fast.solid.tsx'

export function FastSummary() {
  const status = useAction(StatusAction, null, { conversation: ROOT, focus: true })
  return (
    <>
      {status.data()?.ultraFast
        ? status.data()?.global
          ? 'Ultra-fast: Codex · Fast: OpenAI API'
          : 'Ultra-fast on for Codex'
        : status.data()?.global
          ? 'On for all supported models'
          : 'Off · individual opt-ins'}
    </>
  )
}

export function FastSettings() {
  const status = useAction(StatusAction, null, { conversation: ROOT, focus: true })
  const ultraFast = useUltraFast()
  const [pending, setPending] = createSignal(false)
  const [error, setError] = createSignal<string>()
  async function toggle(on: boolean) {
    setPending(true)
    setError(undefined)
    try {
      await api.action(SetGlobalAction, { on })
      await status.refetch()
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setPending(false)
    }
  }
  return (
    <div class="flex flex-col gap-3 px-3">
      <label class="flex items-start justify-between gap-4">
        <span class="flex min-w-0 flex-col gap-1">
          <span class="text-[0.7813rem]">Fast mode for all supported models</span>
          <span class="text-[0.7188rem] leading-snug text-muted-foreground">
            Use the priority tier for OpenAI Codex and OpenAI API requests on this machine,
            including agents and summaries. Turning this off restores saved individual choices.
          </span>
          <span class="text-[0.7188rem] leading-snug text-muted-foreground">
            Up to 2.5× included Codex usage; typically 2× Standard API pricing. Rates and
            availability vary by model and plan.
          </span>
        </span>
        <Switch
          aria-label="Fast mode for all supported models"
          checked={status.data()?.global ?? false}
          class="mt-0.5"
          disabled={pending() || status.loading() || !status.data()}
          data-pending={pending() ? '' : undefined}
          onCheckedChange={(on) => void toggle(on)}
        />
      </label>
      <label class="flex items-start justify-between gap-4 border-t border-border/70 pt-3">
        <span class="flex min-w-0 flex-col gap-1">
          <span class="text-[0.7813rem]">Ultra-fast mode for all Codex models</span>
          <span class="text-[0.7188rem] leading-snug text-muted-foreground">
            Request the Ultra-fast tier for all Codex requests on this machine instead of Fast. When
            off, your Fast choices resume. OpenAI API models are unaffected.
          </span>
          <span class="text-[0.7188rem] leading-snug text-muted-foreground">
            {ultraFastCaveat} If OpenAI rejects a request, turn Ultra-fast off and retry.
          </span>
        </span>
        <Switch
          aria-label="Ultra-fast mode for all Codex models"
          class="mt-0.5"
          disabled={ultraFast.disabled()}
          data-pending={ultraFast.pending() ? '' : undefined}
          bind={[ultraFast.on, (on) => void ultraFast.set(on)]}
        />
      </label>
      <Show when={error() || status.error()?.message}>
        {(message) => (
          <p class="text-[0.7188rem] text-error" role="alert">
            {message()}
          </p>
        )}
      </Show>
    </div>
  )
}
