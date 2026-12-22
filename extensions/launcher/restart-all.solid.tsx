import { Check, Circle, Copy, LoaderCircle, X } from '@lucide/solid'
import { createEffect, createMemo, createSignal, For, Show } from 'solid-js'
import { Button } from '@/components/ui/button.solid.tsx'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog.solid.tsx'
import {
  ROOT,
  api,
  cn,
  errorMessage,
  keepLast,
  prettyName,
  useAction,
  useConnection,
  useCopy,
  useDialog,
  useSystem,
  writerNow,
  writingAs,
} from '@/sdk/solid'
import { deadline } from '../../lib/timers.shared.ts'
import { ListAction } from '../projects/refs.ts'
import type { RunningProject } from '../projects/refs.ts'
import { RestartAction } from './refs.ts'

export const restartAllDialog = 'launcher.restart-all'
const LATE_MS = 30_000

type Phase = 'pending' | 'running' | 'done' | 'failed'
const phaseIcon = {
  pending: () => <Circle class="size-2 text-muted-foreground/40" />,
  running: () => <LoaderCircle class="size-3.5 text-brand motion-safe:animate-spin" />,
  done: () => <Check class="size-3.5 text-success" />,
  failed: () => <X class="size-3.5 text-error" />,
}
const quoted = (path: string) => `'${path.replaceAll("'", `'\\''`)}'`

export function RestartAllDialog() {
  const [open, setOpen] = useDialog(restartAllDialog)
  const [locked, setLocked] = createSignal(false)
  return (
    <Dialog onOpenChange={(next) => (next || !locked()) && setOpen(next)} open={open()}>
      <DialogContent
        class="grid-cols-[minmax(0,1fr)] gap-0 p-0 sm:max-w-[28rem]"
        data-launcher-restart-all
        showCloseButton={false}
      >
        <Show when={open()}>
          <RestartAll close={() => setOpen(false)} lock={setLocked} />
        </Show>
      </DialogContent>
    </Dialog>
  )
}

function RestartAll(props: { close: () => void; lock: (locked: boolean) => void }) {
  const list = useAction(ListAction, null, { conversation: ROOT, onError: keepLast })
  const system = useSystem()
  const connection = useConnection()
  const [started, setStarted] = createSignal<RunningProject[]>()
  const [at, setAt] = createSignal(0)
  const [failure, setFailure] = createSignal<string>()
  const [oldPid, setOldPid] = createSignal<number>()
  const [late, setLate] = createSignal(false)

  const running = createMemo(() =>
    (list.data() ?? [])
      .filter((project) => !project.machine && !project.offline)
      .toSorted((a, b) => Number(a.current) - Number(b.current)),
  )
  const hosts = () => started() ?? running()
  const back = createMemo(
    () =>
      oldPid() !== undefined &&
      connection().status === 'open' &&
      system()?.process.pid !== oldPid(),
  )
  const waiting = () => oldPid() !== undefined && !back()
  const busy = () => started() !== undefined && !back() && !failure()

  createEffect(
    () => busy() && !late(),
    (locked) => {
      props.lock(locked)
      return () => props.lock(false)
    },
  )
  createEffect(waiting, (active) => (active ? deadline(LATE_MS, () => setLate(true)) : undefined))

  const phase = (index: number): Phase => {
    if (!started() || index > at()) return 'pending'
    if (index < at() || back()) return 'done'
    return failure() ? 'failed' : 'running'
  }
  const detail = (project: RunningProject, index: number) => {
    if (started())
      return {
        pending: failure() ? 'not restarted' : 'waiting',
        running: 'restarting…',
        done: 'restarted',
        failed: 'failed',
      }[phase(index)]
    return project.busy ? `${project.busy} running` : project.busy === 0 ? 'idle' : ''
  }

  const title = () => {
    if (back()) return 'All Ultimate hosts restarted'
    if (failure()) return `The restart ended at ${prettyName(hosts()[at()].name)}`
    return started() ? 'Restarting all Ultimate hosts…' : 'Restart all Ultimate hosts?'
  }

  async function restart() {
    const source = writerNow()
    const targets = running()
    const pid = system()?.process.pid
    setStarted(targets)
    for (const [index, project] of targets.entries()) {
      setAt(index)
      try {
        await writingAs(source, () =>
          api.action(RestartAction, { url: project.url, hard: true }, { conversationId: ROOT }),
        )
      } catch (error) {
        setFailure(errorMessage(error))
        return
      }
      if (project.current) setOldPid(pid)
    }
  }

  return (
    <>
      <div class="space-y-3.5 px-5 pt-5 pb-4">
        <DialogTitle class="text-[0.9375rem]">{title()}</DialogTitle>
        <ul class="space-y-1.5" data-restart-hosts>
          <For each={hosts()} keyed={(project) => project.url}>
            {(project, index) => (
              <li class="flex min-w-0 items-center gap-2.5 text-[0.8125rem]">
                <span class="flex w-3.5 shrink-0 justify-center">
                  {phaseIcon[phase(index())]()}
                </span>
                <span class="truncate">{prettyName(project().name)}</span>
                <Show when={project().current}>
                  <span class="shrink-0 text-[0.7188rem] text-muted-foreground">this window</span>
                </Show>
                <span
                  class={cn(
                    'ml-auto shrink-0 font-mono text-[0.6875rem] text-muted-foreground',
                    phase(index()) === 'failed' && 'text-error',
                  )}
                >
                  {detail(project(), index())}
                </span>
              </li>
            )}
          </For>
        </ul>
        <Show when={!back() && !failure() && !late()}>
          <DialogDescription class="text-[0.7813rem] leading-relaxed">
            Running steps are interrupted; conversations resume afterwards. Background commands,
            such as dev servers started by agents, stop and don’t restart. This window reconnects by
            itself.
          </DialogDescription>
        </Show>
        <Show when={failure()}>
          {(message) => (
            <div class="space-y-1.5 text-[0.75rem]" role="alert">
              <p class="break-words whitespace-pre-line text-error">{message()}</p>
              <p class="text-muted-foreground">
                If {prettyName(hosts()[at()].name)} is stopped now, start it again from the project
                list. Hosts marked “not restarted” kept running.
              </p>
            </div>
          )}
        </Show>
        <Show when={waiting() && late()}>
          <Late down={connection().status !== 'open'} />
        </Show>
      </div>
      <footer class="flex items-center justify-end gap-2 border-t border-border/60 bg-muted/30 px-5 py-3">
        <Show
          when={!started()}
          fallback={
            <Button
              disabled={busy() && !late()}
              onClick={() => props.close()}
              size="sm"
              variant="ghost"
            >
              {busy() && !late() ? 'Restarting…' : 'Close'}
            </Button>
          }
        >
          <Button onClick={() => props.close()} size="sm" variant="ghost">
            Cancel
          </Button>
          <Button
            data-agent-confirm="Stops and restarts every Ultimate host on this machine, interrupting running work."
            disabled={running().length === 0}
            onClick={() => void restart()}
            size="sm"
            variant="destructive"
          >
            Restart all
          </Button>
        </Show>
      </footer>
    </>
  )
}

function Late(props: { down: boolean }) {
  const system = useSystem()
  const { copied, copy } = useCopy()
  const command = () => {
    const info = system()
    return info
      ? `node ${quoted(`${info.code.ultimateRoot}/bin/ultimate.ts`)} ${quoted(info.project.root)} --no-open --port ${new URL(info.process.url).port}`
      : ''
  }
  return (
    <Show
      when={props.down}
      fallback={
        <p class="text-[0.75rem] text-error" role="alert">
          This host is still running its old process. The notice in this window says why.
        </p>
      }
    >
      <div class="space-y-2 text-[0.75rem]" role="alert">
        <p class="text-error">
          This host isn’t back yet. Start it from a terminal; if that says it is already running,
          reload this page to see its error.
        </p>
        <Button
          aria-label="Copy the start command"
          class="group flex h-auto w-full items-center gap-2 rounded-md border border-border/80 bg-background px-2 py-1.5 text-left font-mono text-[0.6875rem] font-normal whitespace-normal hover:bg-accent/50"
          onClick={() => copy(command())}
          size={null}
          variant={null}
        >
          <code class="min-w-0 flex-1 break-all">{command()}</code>
          <Show
            when={copied()}
            fallback={<Copy class="size-3.5 shrink-0 text-muted-foreground/60" />}
          >
            <Check class="size-3.5 shrink-0 text-success" />
          </Show>
        </Button>
      </div>
    </Show>
  )
}
