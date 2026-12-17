import { For, Show, createMemo } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { Popover, PopoverContent } from '@/components/ui/popover.solid.tsx'
import { StatusPopoverTrigger } from '@/components/ui/status-trigger.solid.tsx'
import { ROOT, cn, formatAgo, formatDuration, useDocOf, useNow, useViewport } from '@/sdk/solid'
import { ClaudeMark, FireworksMark, OpenAIMark } from './marks.solid.tsx'
import { LimitsDoc } from './refs.ts'
import type { FireworksReading, LimitsState, Reading, Window } from './refs.ts'

export const STALE = 6 * 3600_000

const SUBSCRIPTIONS = [
  {
    id: 'openai-codex',
    name: 'OpenAI Codex',
    short: 'Codex',
    Mark: OpenAIMark,
  },
  { id: 'claude-code', name: 'Claude Code', short: 'Claude', Mark: ClaudeMark },
]

const LABELS: Record<string, string> = {
  seven_day: 'Weekly',
  five_hour: '5 hours',
  seven_day_opus: 'Weekly · Opus',
  seven_day_sonnet: 'Weekly · Sonnet',
}
const label = (name: string) => LABELS[name] ?? name.replaceAll('_', ' ')
const rank = (name: string) => (name.startsWith('seven_day') ? 0 : 1)

const hasReset = (window: Window, now: number) =>
  window.resetsAt !== undefined && window.resetsAt <= now

export const level = (used: number, limited?: boolean) =>
  limited || used >= 95 ? 'error' : used >= 80 ? 'warning' : undefined

const tone = (used: number, limited?: boolean) =>
  ({ error: 'text-error', warning: 'text-warning', none: undefined })[
    level(used, limited) ?? 'none'
  ]

const resetLine = (at: number, now: number) =>
  `resets ${new Date(at).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })} · in ${formatDuration(at - now).replace(/ \d+[ms]$/, '')}`

const usd = (amount: number) =>
  amount.toLocaleString('en-US', { style: 'currency', currency: 'USD' })

const monthStart = (now: number) => {
  const date = new Date(now)
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1)
}

type Usage = {
  id: string
  name: string
  short: string
  Mark: (props: { class?: string }) => JSX.Element
  value: string
  used?: number
  limited?: boolean
  dim: boolean
  section: string
  note: string
  details: () => JSX.Element
}

function Bar(props: { used: number; limited?: boolean }) {
  return (
    <span class="relative h-1.5 w-full overflow-hidden rounded-full bg-muted">
      <span
        class={cn(
          'absolute inset-y-0 left-0 rounded-full bg-current opacity-70',
          !level(props.used, props.limited) && 'text-foreground/60',
        )}
        style={{ width: `${Math.min(100, Math.max(0, props.used))}%` }}
      />
    </span>
  )
}

function Header(props: {
  usage: Usage
  extra?: string
  at?: number
  now: number
  stale?: boolean
}) {
  return (
    <header class="flex items-center gap-1.5 text-[0.75rem] text-foreground">
      {props.usage.Mark({ class: 'size-3.5' })}
      <span>{props.usage.name}</span>
      <Show when={props.extra}>
        {(extra) => <span class="text-muted-foreground capitalize">{extra()}</span>}
      </Show>
      <Show when={props.at}>
        {(at) => (
          <span
            class={cn(
              'ml-auto text-[0.6875rem]',
              props.stale ? 'text-warning' : 'text-muted-foreground/70',
            )}
          >
            {props.stale ? 'stale · ' : ''}
            {formatAgo(at(), props.now, { ago: true })}
          </span>
        )}
      </Show>
    </header>
  )
}

const Problem = (props: { children: JSX.Element }) => (
  <div class="text-[0.6875rem] text-muted-foreground/70">{props.children}</div>
)

function subscription(
  provider: (typeof SUBSCRIPTIONS)[number],
  reading: Reading,
  now: number,
): Usage {
  const open = reading.windows.filter((window) => !hasReset(window, now))
  const used = open.length ? Math.max(...open.map((window) => window.used)) : undefined
  const limited = open.some((window) => window.limited)
  const stale = reading.at + STALE < now
  const usage: Usage = {
    ...provider,
    value: used !== undefined ? `${Math.round(used)}%` : reading.windows.length ? 'reset' : '—',
    used,
    limited,
    dim: stale || reading.error !== undefined,
    section: `${provider.name} limits`,
    note: 'Subscription usage · not API limits',
    details: () => {
      const windows = reading.windows.toSorted(
        (a, b) => rank(a.name) - rank(b.name) || b.used - a.used,
      )
      return (
        <>
          <Header
            usage={usage}
            extra={reading.plan}
            at={reading.windows.length ? reading.at : undefined}
            now={now}
            stale={stale}
          />
          <For each={windows} keyed={(window) => window.name}>
            {(window) => {
              const reset = () => hasReset(window(), now)
              return (
                <div class="space-y-1 text-[0.6875rem]">
                  <div class="flex items-baseline justify-between">
                    <span class="text-muted-foreground">{label(window().name)}</span>
                    <span
                      class={cn(
                        'tabular-nums',
                        reset() ? 'text-muted-foreground' : tone(window().used, window().limited),
                      )}
                    >
                      {reset() ? 'reset' : `${Math.round(window().used)}%`}
                    </span>
                  </div>
                  <span class={cn('flex', !reset() && tone(window().used, window().limited))}>
                    <Bar used={reset() ? 0 : window().used} limited={window().limited} />
                  </span>
                  <Show when={!reset() && window().resetsAt}>
                    {(at) => <div class="text-muted-foreground/70">{resetLine(at(), now)}</div>}
                  </Show>
                </div>
              )
            }}
          </For>
          <Show when={reading.error}>
            {(error) => (
              <Problem>
                {reading.windows.length ? 'Last refresh failed' : 'Limits unavailable'}: {error()}
              </Problem>
            )}
          </Show>
        </>
      )
    },
  }
  return usage
}

function fireworks(state: FireworksReading, now: number): Usage {
  const { at, spentUsd, budgetUsd, error } = state
  const read = at !== undefined && spentUsd !== undefined && Number.isFinite(spentUsd)
  const current = read && at >= monthStart(now)
  const budget = budgetUsd !== undefined && budgetUsd > 0 ? budgetUsd : undefined
  const used = current && budget ? (spentUsd / budget) * 100 : undefined
  const stale = current && at + STALE < now
  const usage: Usage = {
    id: 'fireworks',
    name: 'Fireworks',
    short: 'Fireworks',
    Mark: FireworksMark,
    value: !current ? '—' : used !== undefined ? `${Math.round(used)}%` : usd(spentUsd),
    used,
    dim: !current || stale || error !== undefined,
    section: 'Fireworks spend',
    note: 'Account-wide spend · this UTC month',
    details: () => (
      <>
        <Header usage={usage} now={now} />
        <Show
          when={current}
          fallback={
            <Show when={read || !error}>
              <Problem>Awaiting this month’s reading</Problem>
            </Show>
          }
        >
          <div class="space-y-1 text-[0.6875rem]">
            <div class="flex items-baseline justify-between">
              <span class="text-muted-foreground">Spent this month</span>
              <span class={cn('tabular-nums', used !== undefined && tone(used))}>
                {usd(spentUsd!)}
              </span>
            </div>
            <Show when={used !== undefined && budget}>
              {(limit) => (
                <>
                  <span class={cn('flex', tone(used!))}>
                    <Bar used={used!} />
                  </span>
                  <div class="text-muted-foreground/70">
                    {Math.round(used!)}% of {usd(limit())} display budget · not a Fireworks limit
                  </div>
                </>
              )}
            </Show>
            <div class={stale ? 'text-warning' : 'text-muted-foreground/70'}>
              {stale ? 'Stale · updated' : 'Updated'} {formatAgo(at!, now, { ago: true })}
            </div>
          </div>
        </Show>
        <Show when={error}>
          {(message) => (
            <Problem>
              {current ? 'Last refresh failed' : 'Spend unavailable'}: {message()}
            </Problem>
          )}
        </Show>
      </>
    ),
  }
  return usage
}

export function usages(state: Readonly<LimitsState> | null | undefined, now: number): Usage[] {
  const readings = state?.readings ?? {}
  return [
    ...SUBSCRIPTIONS.flatMap((provider) => {
      const reading = readings[provider.id]
      return reading && (reading.windows.length || reading.error)
        ? [subscription(provider, reading, now)]
        : []
    }),
    ...(state?.fireworks ? [fireworks(state.fireworks, now)] : []),
  ]
}

const levelOf = (usage: Usage) =>
  usage.dim || usage.used === undefined ? undefined : level(usage.used, usage.limited)

const toneOf = (usage: Usage) =>
  usage.dim
    ? 'text-muted-foreground/60'
    : usage.used === undefined
      ? undefined
      : tone(usage.used, usage.limited)

const trigger = 'mx-0 h-8 shrink-0 px-1.5 font-mono text-[0.6875rem] text-muted-foreground lg:h-6'
const content =
  'max-h-(--available-height) w-72 max-w-[calc(100vw-1rem)] divide-y divide-border/70 overflow-y-auto p-0 font-mono'

function Section(props: { usage: Usage }) {
  return (
    <section class="space-y-2 px-2 py-2" aria-label={props.usage.section}>
      {props.usage.details()}
    </section>
  )
}

function Single(props: { usage: Usage }) {
  return (
    <Popover>
      <StatusPopoverTrigger
        aria-label={`${props.usage.name} usage`}
        class={trigger}
        data-limits={levelOf(props.usage) ?? 'ok'}
        data-provider={props.usage.id}
      >
        <span class={cn('flex items-center gap-1', toneOf(props.usage))}>
          <span>{props.usage.short}</span>
          <Show when={props.usage.used !== undefined}>
            <span class="hidden w-6 xl:flex">
              <Bar used={props.usage.used!} limited={props.usage.limited} />
            </span>
          </Show>
          <span class="tabular-nums">{props.usage.value}</span>
        </span>
      </StatusPopoverTrigger>
      <PopoverContent
        align="end"
        aria-label={`${props.usage.name} usage`}
        class={content}
        collisionPadding={8}
        side="bottom"
      >
        <div class="px-2 py-2 text-[0.6875rem] text-muted-foreground">{props.usage.note}</div>
        <Section usage={props.usage} />
      </PopoverContent>
    </Popover>
  )
}

function Compact(props: { usages: Usage[] }) {
  const lead = () => props.usages[0]
  const others = () => props.usages.slice(1)
  const alert = () =>
    others()
      .map(levelOf)
      .reduce<string | undefined>(
        (worst, next) => (worst === 'error' ? worst : (next ?? worst)),
        undefined,
      )
  return (
    <Popover>
      <StatusPopoverTrigger
        aria-label={`Usage: ${props.usages.map((usage) => usage.name).join(', ')}`}
        class={trigger}
        data-limits={levelOf(lead()) ?? 'ok'}
        data-provider={lead().id}
      >
        <span class={cn('flex items-center gap-1', toneOf(lead()))}>
          {lead().Mark({ class: 'size-3' })}
          <span class="tabular-nums">{lead().value}</span>
        </span>
        <Show when={others().length}>
          <span
            class={cn(
              'tabular-nums',
              alert() === 'error'
                ? 'text-error'
                : alert() === 'warning'
                  ? 'text-warning'
                  : 'text-muted-foreground/70',
            )}
          >
            +{others().length}
          </span>
        </Show>
      </StatusPopoverTrigger>
      <PopoverContent
        align="end"
        aria-label={`Usage: ${props.usages.map((usage) => usage.name).join(', ')}`}
        class={content}
        collisionPadding={8}
        side="bottom"
      >
        <div class="px-2 py-2 text-[0.6875rem] text-muted-foreground">
          Subscriptions are not API limits · Fireworks is account spend
        </div>
        <For each={props.usages} keyed={(usage) => usage.id}>
          {(usage) => <Section usage={usage()} />}
        </For>
      </PopoverContent>
    </Popover>
  )
}

export function Chip() {
  const doc = useDocOf(() => ROOT, LimitsDoc)
  const now = useNow(60_000)
  const viewport = useViewport()
  const shown = createMemo(() => usages(doc(), now()))
  return (
    <Show when={shown().length}>
      <Show when={viewport() === 'desktop'} fallback={<Compact usages={shown()} />}>
        <span class="flex items-center gap-2">
          <For each={shown()} keyed={(usage) => usage.id}>
            {(usage) => <Single usage={usage()} />}
          </For>
        </span>
      </Show>
    </Show>
  )
}
