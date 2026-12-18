import { Check, ChevronDown, Cpu, LoaderCircle, Search } from '@lucide/solid'
import { createMemo, createSignal, For, Show, untrack } from 'solid-js'
import { Button } from '@/components/ui/button.solid.tsx'
import { Kbd } from '@/components/ui/kbd.solid.tsx'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover.solid.tsx'
import { SegmentedControl, SegmentedControlItem } from '@/components/ui/segmented-control.solid.tsx'
import {
  cn,
  errorMessage,
  Provided,
  useDialog,
  useModels,
  useProvided,
  writingAs,
} from '@/sdk/solid'
import { DEFAULT_FAMILY, familyTitle } from '../../lib/families.shared.ts'
import type { FamiliesView, FamilyView } from './refs.ts'
import { familyOf, modelIdOf, runsOn, thinkingOf } from './family-state.web.ts'
import { FamilyDot, PickContext, useCurrentModel, useFamilies } from './readers.solid.tsx'
import { FastMode, RequestedSpeed } from './options.web.ts'
import type { Speed } from './options.web.ts'
import { dialogs, modelKey, pickerTarget } from './state.web.ts'
import type { ModelInfo, ModelPick, ThinkingLevel } from './state.web.ts'

const toolbarButton =
  'flex h-7 max-w-56 shrink-0 items-center gap-1.5 rounded-md px-2 font-mono text-[0.7188rem] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground data-open:bg-accent data-open:text-foreground'
const Down = (props: { class?: string }) => (
  <ChevronDown class={cn('size-3 shrink-0 opacity-60 @max-md:hidden', props.class)} />
)

export function PickControl(props: { pick: ModelPick }) {
  return (
    <PickContext value={props.pick}>
      <ModelControl />
    </PickContext>
  )
}

type Current = ReturnType<typeof useCurrentModel>

export function ModelControl() {
  const current = useCurrentModel()
  const families = useFamilies()
  const models = useModels()
  const gone = () => !!models() && !!current.ref() && !current.model()
  const family = createMemo(() => (gone() ? undefined : familyOf(families(), current.recorded())))
  const moveTo = createMemo(() => {
    if (!gone() || !current.byId) return undefined
    const named = families()?.families.find(
      (item) => item.name === (current.recorded() ?? DEFAULT_FAMILY),
    )
    const target = named && runsOn(named)
    if (!target) return undefined
    const listed = models()?.models.find((model) => `${model.provider}/${model.id}` === target)
    return listed?.available
      ? { family: named, model: { provider: listed.provider, modelId: listed.id } }
      : undefined
  })
  const writes = createWrites()
  return (
    <>
      <Show
        when={!current.loading() && current.dialog()}
        keyed
        fallback={
          <Button
            aria-label="Loading model"
            class={toolbarButton}
            disabled
            size={null}
            title="Loading model"
            variant={null}
          >
            <Cpu class="size-3.5 shrink-0" /> model… <Down />
          </Button>
        }
      >
        {(dialog) => {
          const [open, setOpen] = useDialog(dialog)
          return (
            <Popover onOpenChange={setOpen} open={open()}>
              <Trigger current={current} family={family()} />
              <PopoverContent
                align="start"
                aria-label={`${current.label} options`}
                class="w-80 p-1 font-mono"
                side="top"
              >
                <Options
                  current={current}
                  families={families()}
                  writes={writes}
                  family={family()?.name}
                  model={current.model()}
                  modelId={current.ref()?.modelId}
                  thinking={current.thinking() ?? 'off'}
                  close={() => setOpen(false)}
                />
              </PopoverContent>
            </Popover>
          )
        }}
      </Show>
      <Show when={moveTo()}>
        {(move) => (
          <Button
            aria-label={`Switch to ${move().model.provider}/${move().model.modelId}`}
            class={cn(toolbarButton, 'text-foreground')}
            data-pending={writes.pending() ? '' : undefined}
            disabled={writes.pending() !== undefined}
            onClick={(_, details) => {
              const { model, family: target } = move()
              void writes.run(`family/${target.name}`, () =>
                current.select(model, details.source, target),
              )
            }}
            size={null}
            title={writes.error() ?? `Switch to ${familyTitle(move().family.name)}'s current model`}
            variant={null}
          >
            → {move().model.modelId}
          </Button>
        )}
      </Show>
    </>
  )
}

const speeds: Record<Speed, string> = {
  standard: 'Standard',
  fast: 'Fast',
  'ultra-fast': 'Ultra-fast',
  unknown: 'Unknown',
}

function Trigger(props: { current: Current; family: FamilyView | undefined }) {
  const byId = untrack(() => props.current.byId)
  const ref = () => props.current.ref()
  const modelId = () => ref()?.modelId ?? 'no model'
  const selectedKey = () => {
    const selected = ref()
    return selected ? `${selected.provider}/${selected.modelId}` : ''
  }
  const family = () => (props.family ? familyTitle(props.family.name) : undefined)
  const requested = byId
    ? useProvided(RequestedSpeed, () => ({
        model: selectedKey(),
        family: props.current.recorded(),
      }))
    : undefined
  const speed = (): Speed | undefined =>
    requested ? (ref() ? (requested() ?? 'standard') : 'unknown') : undefined
  const thinking = () =>
    byId || props.current.model()?.reasoning ? (props.current.thinking() ?? 'off') : undefined
  const description = () => {
    const level = thinking()
    const tier = speed()
    return [
      byId ? (family() ? `${family()} family` : 'No family') : family(),
      byId ? selectedKey() || modelId() : modelId(),
      level && `thinking ${level}`,
      tier && (tier === 'unknown' ? 'requested speed unknown' : `requested speed ${speeds[tier]}`),
    ]
      .filter(Boolean)
      .join(' · ')
  }
  return (
    <PopoverTrigger
      aria-label={props.current.label}
      aria-description={byId ? description() : undefined}
      class={cn(
        toolbarButton,
        'min-w-0 shrink',
        byId &&
          'max-w-80 text-left @max-[40rem]:grid @max-[40rem]:h-9 @max-[40rem]:grid-cols-[auto_minmax(0,1fr)] @max-[40rem]:content-center @max-[40rem]:gap-y-0 @max-[40rem]:px-1.5',
      )}
      title={description()}
    >
      <Show when={props.family} fallback={<Cpu class="size-3.5 shrink-0" />}>
        {(chosen) => <FamilyDot color={chosen().color} class="mx-0.5" />}
      </Show>
      <span class={cn('min-w-0 truncate', ref() ? 'text-foreground/85' : 'text-warning')}>
        {byId ? modelId() : (family() ?? modelId())}
      </span>
      <Show when={thinking()}>
        <span class={cn('shrink-0 opacity-50', byId && '@max-[40rem]:hidden')}>·</span>
        <span
          class={cn(
            'flex shrink-0 items-center gap-1.5',
            byId && '@max-[40rem]:col-span-2 @max-[40rem]:gap-1 @max-[40rem]:text-[0.6875rem]',
          )}
        >
          <span>{thinking()}</span>
          <Show when={speed()}>
            {(tier) => (
              <>
                <span class="opacity-50">·</span>
                <span
                  class={cn(
                    'whitespace-nowrap',
                    (tier() === 'fast' || tier() === 'ultra-fast') && 'text-brand',
                    tier() === 'unknown' && 'opacity-60',
                  )}
                >
                  {speeds[tier()]}
                </span>
              </>
            )}
          </Show>
        </span>
      </Show>
      <Down class={byId ? '@max-[40rem]:hidden' : undefined} />
    </PopoverTrigger>
  )
}

function createWrites() {
  const [error, setError] = createSignal<string>()
  const [pending, setPending] = createSignal<string>()
  let changing = false
  async function run(key: string, write: () => Promise<unknown>, done?: () => void) {
    if (changing) return
    changing = true
    setPending(key)
    setError(undefined)
    try {
      await write()
      done?.()
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      changing = false
      setPending(undefined)
    }
  }
  return { error, pending, run }
}

function Options(props: {
  current: Current
  families: FamiliesView | undefined
  writes: ReturnType<typeof createWrites>
  family: string | undefined
  model: ModelInfo | undefined
  modelId: string | undefined
  thinking: ThinkingLevel
  close: () => void
}) {
  const models = useModels()
  const [, setPicker] = useDialog(dialogs.picker)
  const pending = () => props.writes.pending()
  const shown = createMemo(() =>
    (props.families?.families ?? []).filter((family) => runsOn(family)),
  )

  function openPicker(source: string) {
    const close = props.close
    pickerTarget.set(props.current.target())
    writingAs(source, () => {
      close()
      setPicker(true)
    })
  }

  function chooseFamily(family: FamilyView, source: string) {
    const target = runsOn(family)!
    const provider = target.slice(0, target.indexOf('/'))
    const modelId = modelIdOf(target)
    const available = models()?.models.find(
      (entry) => entry.provider === provider && entry.id === modelId,
    )?.available
    if (available !== true) return openPicker(source)
    const { select } = props.current
    return props.writes.run(
      `family/${family.name}`,
      () => select({ provider, modelId }, source, family),
      props.close,
    )
  }

  return (
    <>
      <div class="px-2 pt-1 pb-1.5 section-label">Model</div>
      <div class="max-h-[40vh] overflow-y-auto">
        <For each={shown()} keyed={(family) => family.name}>
          {(family) => (
            <Button
              aria-current={family().name === props.family ? 'true' : undefined}
              aria-label={`${family().name} family`}
              class="flex h-7 w-full items-center justify-start gap-2 rounded-sm px-2 text-left text-[0.75rem] font-normal"
              data-pending={pending() === `family/${family().name}` ? '' : undefined}
              disabled={pending() !== undefined}
              onClick={(_, details) => chooseFamily(family(), details.source)}
              size={null}
              variant="ghost"
            >
              <LoaderCircle class="hidden size-3.5 motion-safe:animate-spin in-data-pending:block" />
              <Check
                class={cn(
                  'size-3.5 shrink-0 in-data-pending:hidden',
                  family().name === props.family ? 'text-brand' : 'opacity-0',
                )}
              />
              <FamilyDot color={family().color} />
              <span class="shrink-0 font-sans text-foreground">{familyTitle(family().name)}</span>
              <span class="ml-auto truncate pl-3 text-[0.6875rem] text-muted-foreground">
                {[modelIdOf(runsOn(family())!), thinkingOf(family())].filter(Boolean).join(' · ')}
              </span>
            </Button>
          )}
        </For>
      </div>
      <Show when={props.current.byId}>
        <Button
          aria-label="Pick another model"
          class="flex h-7 w-full items-center justify-start gap-2 rounded-sm px-2 text-left text-[0.75rem] font-normal text-muted-foreground"
          disabled={pending() !== undefined}
          onClick={(_, details) => openPicker(details.source)}
          size={null}
          variant="ghost"
        >
          <Show
            when={!props.family && props.modelId}
            fallback={<Search class="size-3.5 shrink-0" />}
          >
            <Check class="size-3.5 shrink-0 text-brand" />
          </Show>
          <span class="shrink-0">Other model…</span>
          <Show when={!props.family && props.modelId}>
            <span class="ml-auto truncate pl-3 text-[0.6875rem] text-brand">{props.modelId}</span>
          </Show>
        </Button>
      </Show>
      <Show when={props.model?.reasoning && props.current.setThinking && props.model}>
        {(model) => (
          <>
            <div class="mt-1 border-t border-border/70 px-2 pt-2 pb-1.5 section-label">
              Thinking
            </div>
            <div class="px-1 pb-1">
              <SegmentedControl
                aria-label="Thinking level"
                class="w-full"
                disabled={pending() !== undefined}
                onValueChange={(level) => {
                  const { setThinking } = props.current
                  if (level && setThinking)
                    void props.writes.run(`thinking/${level}`, () => setThinking(level))
                }}
                value={props.thinking}
              >
                <For each={model().thinkingLevels}>
                  {(level) => (
                    <SegmentedControlItem
                      aria-label={`${level} effort`}
                      class="flex-1 justify-center"
                      value={level}
                    >
                      {level}
                    </SegmentedControlItem>
                  )}
                </For>
              </SegmentedControl>
            </div>
          </>
        )}
      </Show>
      <Show when={props.current.byId && props.model}>
        {(model) => (
          <Provided
            point={FastMode}
            input={{
              model: modelKey(model()),
              familyFast: shown().find((family) => family.name === props.current.recorded())?.fast,
              disabled: pending() !== undefined,
            }}
          />
        )}
      </Show>
      <Show when={props.writes.error() || props.current.cycles}>
        <div class="mt-1 flex items-center gap-1.5 border-t border-border/70 px-2 pt-1.5 pb-1 text-[0.6875rem] text-muted-foreground">
          <Show
            when={props.writes.error()}
            fallback={
              <>
                <Kbd>⇧ Tab</Kbd> cycles thinking
              </>
            }
          >
            {(message) => <span class="text-error">{message()}</span>}
          </Show>
        </div>
      </Show>
    </>
  )
}
