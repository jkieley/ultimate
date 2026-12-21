import { Rocket } from '@lucide/solid'
import { createSignal } from 'solid-js'
import { Toggle } from '@/components/ui/toggle.solid.tsx'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip.solid.tsx'
import { api, errorMessage, notify, ROOT, useAction, useSystem } from '@/sdk/solid'
import { SetUltraFastAction, StatusAction } from './refs.ts'

export const ultraFastCaveat = 'Requires OpenAI access for the model. Usage and pricing may differ.'

export function useFastStatus() {
  const system = useSystem()
  return useAction(StatusAction, null, {
    conversation: ROOT,
    on: () => system()?.configuration?.settings,
  })
}

export function useUltraFast() {
  const status = useFastStatus()
  const [pending, setPending] = createSignal(false)
  const on = () => status.data()?.ultraFast ?? false
  const disabled = () => pending() || status.loading() || !status.data()
  async function set(enabled: boolean) {
    setPending(true)
    try {
      await api.action(SetUltraFastAction, { on: enabled })
      await status.refetch()
    } catch (failure) {
      notify({
        level: 'error',
        message: `Could not change Ultra-fast mode: ${errorMessage(failure)}`,
      })
    } finally {
      setPending(false)
    }
  }
  return { on, disabled, pending, set }
}

export function UltraFastRocket() {
  const ultraFast = useUltraFast()
  return (
    <Tooltip delay={300} type="description">
      <TooltipTrigger
        aria-label="Codex Ultra-fast mode"
        render={(trigger) => (
          <Toggle
            {...trigger}
            class="size-8 rounded-sm text-muted-foreground hover:text-foreground data-pressed:bg-brand/10 data-pressed:text-brand lg:size-6"
            size={null}
            pressed={ultraFast.on()}
            disabled={ultraFast.disabled()}
            focusableWhenDisabled
            data-pending={ultraFast.pending() ? '' : undefined}
            onPressedChange={(on) => void ultraFast.set(on)}
          >
            <Rocket aria-hidden="true" class="size-3.5" />
          </Toggle>
        )}
      />
      <TooltipContent class="max-w-64" align="end" side="bottom" sideOffset={5}>
        Ultra-fast mode {ultraFast.on() ? 'on' : 'off'} · All Codex requests on this machine.{' '}
        {ultraFastCaveat}
      </TooltipContent>
    </Tooltip>
  )
}
