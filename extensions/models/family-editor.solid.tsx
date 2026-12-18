import { ChevronDown, Plus } from '@lucide/solid'
import { createMemo, createSignal, For, Show, untrack } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { Button } from '@/components/ui/button.solid.tsx'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu.solid.tsx'
import { Form } from '@/components/ui/form.solid.tsx'
import { Input } from '@/components/ui/input.solid.tsx'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover.solid.tsx'
import { SegmentedControl, SegmentedControlItem } from '@/components/ui/segmented-control.solid.tsx'
import { api, errorMessage, Provided, useModels } from '@/sdk/solid'
import {
  BUILTIN_FAMILIES,
  DEFAULT_FAMILY,
  FAMILY_COLORS,
  FEATURES,
  familyColor,
  familyTitle,
  isFamilyName,
} from '../../lib/families.shared.ts'
import { useFamilyRead } from './readers.solid.tsx'
import type { FamilySpec, Feature } from '../../lib/families.shared.ts'
import { modelIdOf } from './family-state.web.ts'
import { ModelSelect } from './model-select.solid.tsx'
import { FastMode } from './options.web.ts'
import { SaveFamiliesAction } from './refs.ts'
import type { FamiliesView, FamilyView } from './refs.ts'

const colors = Object.keys(FAMILY_COLORS)
const control =
  'h-7 w-full min-w-0 rounded-md border border-border/80 bg-background px-2 font-mono text-[0.7188rem] outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40'

type Spec = FamilySpec & { color: string }

export function moveFeature(view: FamiliesView, id: string, family: string) {
  if (!Object.hasOwn(FEATURES, id)) throw new Error('Pick Summaries or Previews')
  const feature = id as Feature
  const user = view.users.find((item) => item.id === feature)
  return api.action(SaveFamiliesAction, {
    feature,
    before: view.assign[feature] ?? null,
    pin: user?.pinned ?? null,
    after: family,
  })
}

const overrideLabels = { model: 'model', thinking: 'thinking', color: 'color', fast: 'Fast mode' }

function FamilyScope(props: { family: FamilyView }) {
  return (
    <div class="space-y-1 text-[0.6875rem] text-muted-foreground">
      <div class="section-label">
        {props.family.global ? 'Everywhere on this machine' : 'Only in this project'}
      </div>
      <Show when={props.family.overrides.length}>
        This project overrides:{' '}
        {props.family.overrides.map((field) => overrideLabels[field]).join(', ')}.
      </Show>
    </div>
  )
}

export function FamilyPopover(props: {
  family: FamilyView
  view: FamiliesView
  class?: string
  title?: string
  children: JSX.Element
}) {
  const [open, setOpen] = createSignal(false)
  return (
    <Popover open={open()} onOpenChange={setOpen}>
      <PopoverTrigger
        aria-label={`Edit ${props.family.name} model family`}
        class={props.class}
        title={props.title}
      >
        {props.children}
      </PopoverTrigger>
      <PopoverContent align="start" class="w-80 p-0">
        <Show when={open()}>
          <Show
            when={props.family.global}
            fallback={
              <div class="space-y-2 p-3">
                <div class="font-mono text-[0.7813rem] font-medium">
                  {familyTitle(props.family.name)}
                </div>
                <FamilyScope family={props.family} />
              </div>
            }
          >
            {(global) => (
              <FamilyForm
                close={() => setOpen(false)}
                family={props.family}
                initial={global()}
                pi={props.view.pi}
              />
            )}
          </Show>
        </Show>
      </PopoverContent>
    </Popover>
  )
}

function FamilyForm(props: {
  family: FamilyView
  initial: Spec
  pi: FamiliesView['pi']
  close: () => void
}) {
  const models = useModels()
  const { refetch } = useFamilyRead()
  const initial = untrack(() => props.initial)
  const [draft, setDraft] = createSignal(initial)
  const [pending, setPending] = createSignal(false)
  const [error, setError] = createSignal<string>()
  const name = () => props.family.name
  const model = () => draft().model ?? (name() === DEFAULT_FAMILY ? props.pi.model : undefined)
  const info = createMemo(() =>
    models()?.models.find((item) => `${item.provider}/${item.id}` === model()),
  )
  const levels = createMemo(() => {
    const choices = new Set<NonNullable<Spec['thinking']> | ''>()
    if (!BUILTIN_FAMILIES[name()]?.thinking) choices.add('')
    const selected = draft().thinking
    const entry = info()
    for (const level of entry?.reasoning ? entry.thinkingLevels : entry ? ['off' as const] : [])
      choices.add(level)
    if (selected) choices.add(selected)
    return [...choices]
  })
  const followsThinking = () => name() === DEFAULT_FAMILY && props.pi.thinking
  const thinkingLabel = (value: string) =>
    value || (followsThinking() ? `Pi's default · ${followsThinking()}` : 'inherit')
  const follows = () => (name() === DEFAULT_FAMILY ? props.pi.model : undefined)
  const defaultModel = () => follows() && `Pi's default · ${modelIdOf(follows()!)}`
  const set = (change: Partial<Spec>) => {
    setDraft((previous) => ({ ...previous, ...change }))
    setError(undefined)
  }
  async function apply(next?: Spec) {
    if (pending()) return
    setPending(true)
    setError(undefined)
    try {
      await api.action(SaveFamiliesAction, { family: name(), before: initial, after: next ?? null })
      await refetch()
      props.close()
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setPending(false)
    }
  }
  return (
    <Form class="flex flex-col gap-3 p-3">
      <div class="flex items-center gap-2">
        <span class="font-mono text-[0.7813rem] font-medium">{familyTitle(name())}</span>
        <SegmentedControl
          aria-label={`Choose ${name()} family palette`}
          bind={[() => draft().color, (color) => set({ color })]}
          class="ml-auto gap-1 border-0 p-0"
        >
          <For each={colors}>
            {(color) => (
              <SegmentedControlItem
                aria-label={`${color} swatch for ${name()} family`}
                class="size-3 rounded-full p-0 ring-offset-1 ring-offset-popover hover:ring-1 hover:ring-foreground/40 data-checked:ring-1 data-checked:ring-foreground/70"
                style={{ 'background-color': familyColor(color) }}
                title={color}
                value={color}
              />
            )}
          </For>
        </SegmentedControl>
      </div>
      <FamilyScope family={props.family} />
      <div class="flex flex-col gap-1">
        <div class="section-label">Model</div>
        <ModelSelect
          class={control}
          inherit={name() === DEFAULT_FAMILY && draft().model ? defaultModel() : undefined}
          name={`${name()} family`}
          onChange={(next) => set({ model: next })}
          placeholder={defaultModel()}
          value={draft().model}
        />
        <Show when={model() && (!info() || !info()?.available)}>
          <p class="text-[0.6875rem] text-warning">
            {info() ? `No ${info()?.provider} login: ` : 'Not in the model list: '}
            new conversations use the default; followers keep their model until this one is
            available.
          </p>
        </Show>
      </div>
      <div class="flex flex-col gap-1">
        <div class="section-label">Thinking</div>
        <DropdownMenu>
          <DropdownMenuTrigger
            aria-label={`Reasoning level for ${name()} family`}
            class={`${control} flex items-center justify-between`}
          >
            {thinkingLabel(draft().thinking ?? '')}
            <ChevronDown class="size-3 text-muted-foreground" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" class="font-mono">
            <DropdownMenuRadioGroup
              bind={[
                () => draft().thinking ?? 'inherit',
                (value) =>
                  set({ thinking: value === 'inherit' ? undefined : (value as Spec['thinking']) }),
              ]}
            >
              <For each={levels()}>
                {(level) => (
                  <DropdownMenuRadioItem
                    aria-label={`Set ${name()} family to ${thinkingLabel(level)}`}
                    value={level || 'inherit'}
                  >
                    {thinkingLabel(level)}
                  </DropdownMenuRadioItem>
                )}
              </For>
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <Show when={model()}>
        {(selected) => (
          <Provided
            point={FastMode}
            input={{
              model: selected(),
              familyFast: draft().fast,
              setFamilyFast: (fast) => set({ fast: fast === !!initial.fast ? initial.fast : fast }),
              disabled: pending(),
            }}
          />
        )}
      </Show>
      <Show when={error()}>
        <p class="font-mono text-[0.6875rem] break-words text-error">{error()}</p>
      </Show>
      <div class="flex items-center gap-1 border-t border-border/70 pt-2.5">
        <Show when={!Object.hasOwn(BUILTIN_FAMILIES, name())}>
          <Button
            aria-label={`Remove ${name()} family`}
            class="h-7 px-2 text-[0.75rem] text-muted-foreground hover:text-error"
            data-agent-confirm={`Remove ${name()}? Projects without their own definition of this family go back to the Ultimate family.`}
            disabled={pending()}
            onClick={() => apply()}
            size="sm"
            title="Projects without their own definition of this family go back to the Ultimate family"
            variant="ghost"
          >
            Remove
          </Button>
        </Show>
        <Button
          aria-label={`Discard changes to ${name()} family`}
          class="ml-auto h-7 px-2 text-[0.75rem]"
          onClick={() => props.close()}
          size="sm"
          variant="ghost"
        >
          Cancel
        </Button>
        <Button
          aria-label={`Save changes to ${name()} family`}
          class="h-7 px-3 text-[0.75rem]"
          disabled={JSON.stringify(draft()) === JSON.stringify(initial) || pending()}
          onClick={() => apply(draft())}
          title="Conversations following this family use it on their next turn"
          size="sm"
          type="submit"
        >
          {pending() ? 'Saving…' : 'Save'}
        </Button>
      </div>
    </Form>
  )
}

export function AddFamily(props: { view: FamiliesView }) {
  const { refetch } = useFamilyRead()
  const [open, setOpen] = createSignal(false)
  const [input, setInput] = createSignal('')
  const [error, setError] = createSignal<string>()
  const name = () => input().trim().toLowerCase()
  const problem = () => {
    if (!name()) return undefined
    if (!isFamilyName(name())) return 'Lowercase letters, digits and - only'
    if (props.view.families.some((family) => family.name === name() && family.global))
      return 'There is a family of that name'
    return undefined
  }
  async function add() {
    if (!name() || problem()) return
    const view = props.view
    try {
      await api.action(SaveFamiliesAction, {
        family: name(),
        before: null,
        after: { color: colors[view.families.length % colors.length] },
      })
      await refetch()
      setInput('')
      setOpen(false)
    } catch (failure) {
      setError(errorMessage(failure))
    }
  }
  return (
    <Popover open={open()} onOpenChange={setOpen}>
      <PopoverTrigger
        aria-label="Open new model family form"
        class="inline-flex h-5 items-center gap-1 rounded-md px-1.5 font-mono text-[0.6875rem] font-medium text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        title="A new model family"
      >
        <Plus class="size-3" /> Family
      </PopoverTrigger>
      <PopoverContent align="end" class="w-60 p-3">
        <Form class="space-y-2">
          <div class="section-label">New family · Everywhere on this machine</div>
          <Input
            aria-invalid={problem() ? 'true' : undefined}
            aria-label="Family identifier"
            class={control}
            onValueChange={(value) => {
              setInput(value)
              setError(undefined)
            }}
            placeholder="local"
            value={input()}
          />
          <Show when={problem() ?? error()}>
            <p class="text-[0.6875rem] text-error">{problem() ?? error()}</p>
          </Show>
          <Button
            class="h-7 w-full text-[0.75rem]"
            disabled={!name() || !!problem()}
            onClick={add}
            size="sm"
            type="submit"
            variant="outline"
          >
            Add family
          </Button>
        </Form>
      </PopoverContent>
    </Popover>
  )
}
