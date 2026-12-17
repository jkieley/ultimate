import { createSignal, Show } from 'solid-js'
import { Switch } from '@/components/ui/switch.solid.tsx'
import { api, errorMessage, ROOT, useAction } from '@/sdk/solid'
import { SetGlobalAction, StatusAction } from './refs.ts'

export function FastSummary() {
  const status = useAction(StatusAction, null, { conversation: ROOT, focus: true })
  return <>{status.data()?.global ? 'On for all supported models' : 'Off · individual opt-ins'}</>
}

export function FastSettings() {
  const status = useAction(StatusAction, null, { conversation: ROOT, focus: true })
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
