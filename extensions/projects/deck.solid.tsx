import { Portal } from '@solidjs/web'
import {
  createEffect,
  createMemo,
  For,
  Match,
  onCleanup,
  onSettled,
  Show,
  Switch,
  untrack,
} from 'solid-js'
import {
  keepLast,
  notify,
  prettyName,
  ROOT,
  setPageActive,
  useAction,
  useConnection,
  useReady,
  useStore,
  useTabVisible,
  useViewport,
} from '@/sdk/solid'
import { deadline } from '../../lib/timers.shared.ts'
import { target } from './links.web.ts'
import { installResidentSwitch } from './navigation.web.ts'
import { useAnotherRail } from './rail.solid.tsx'
import { PinAction } from './refs.ts'
import type { RunningProject } from './refs.ts'
import { projectFrameMessage, projectFramePath, residentOrigin } from './resident.web.ts'
import type { ProjectFrameMessage } from './resident.web.ts'
import { openProject } from './ui.solid.tsx'

const params = new URLSearchParams(location.search)
const parentOrigin = window.parent !== window ? params.get('projectView') : null
const viewKey = 'projectPort'
const pathKey = 'projectPath'

function post(to: Window | null, origin: string, message: ProjectFrameMessage) {
  to?.postMessage(message, origin)
}

function ResidentView(props: { projects: readonly RunningProject[] }) {
  const parentKnown = createMemo(() =>
    props.projects.some((project) => residentOrigin(project, location) === parentOrigin),
  )
  const ready = useReady()
  const connection = useConnection()
  const viewed = useStore((state) => state.view !== undefined && state.ui.surface !== undefined)
  const conversation = useStore((state) => state.requested)
  const pin = useAction(PinAction, {}, { conversation: ROOT, onError: keepLast })
  const canShow = createMemo(
    () =>
      parentKnown() &&
      ready().ready &&
      viewed() &&
      !pin.loading() &&
      connection().status === 'open',
  )
  onSettled(() => {
    if (!parentOrigin) return undefined
    const receive = (event: MessageEvent) => {
      if (event.source !== parent || event.origin !== parentOrigin || !parentKnown()) return
      const message = projectFrameMessage(event.data)
      if (message?.projectView === 'active') {
        setPageActive(message.active)
        openProject(undefined)
      }
    }
    window.addEventListener('message', receive)
    const uninstall = installResidentSwitch((url) => {
      if (!props.projects.some((project) => project.url === url) || !parentKnown()) return false
      openProject(url)
      post(parent, parentOrigin, { projectView: 'switch', url })
      return true
    })
    const title = () => post(parent, parentOrigin, { projectView: 'title', title: document.title })
    const watchTitle = new MutationObserver(title)
    const titleNode = document.querySelector('title')
    if (titleNode) watchTitle.observe(titleNode, { childList: true, subtree: true })
    return () => {
      uninstall()
      watchTitle.disconnect()
      window.removeEventListener('message', receive)
    }
  })
  createEffect(
    () => parentKnown() && conversation(),
    (id) => {
      if (id && parentOrigin)
        post(parent, parentOrigin, { projectView: 'path', path: `/?conversation=${id}` })
    },
  )
  createEffect(canShow, (show) => {
    if (!parentOrigin) return undefined
    const host = parentOrigin
    if (!show) {
      post(parent, host, { projectView: 'loading' })
      return undefined
    }
    let frame: number | undefined
    let current = true
    void document.fonts.ready.then(() => {
      if (!current) return
      frame = requestAnimationFrame(() => {
        post(parent, host, { projectView: 'ready' })
        post(parent, host, { projectView: 'title', title: document.title })
      })
    })
    return () => {
      current = false
      if (frame !== undefined) cancelAnimationFrame(frame)
    }
  })
  return null
}

type Peer = { origin: string; project: RunningProject }
type Frame = { element: HTMLIFrameElement; ready: boolean; title?: string; path?: string }

function changeFrame(frame: Frame, origin: string, active: boolean) {
  frame.element.style.opacity = active ? '1' : '0'
  frame.element.inert = !active
  post(frame.element.contentWindow, origin, { projectView: 'active', active })
}

function parkShell(deck: HTMLElement) {
  const elements = new Set<HTMLElement>()
  const park = () => {
    for (const element of document.body.children) {
      if (!(element instanceof HTMLElement) || element === deck || element.inert) continue
      element.inert = true
      elements.add(element)
    }
  }
  park()
  document.body.setAttribute('data-resume-suspended', '')
  const watch = new MutationObserver(park)
  watch.observe(document.body, { childList: true })
  return () => {
    watch.disconnect()
    document.body.removeAttribute('data-resume-suspended')
    for (const element of elements) element.inert = false
  }
}

function frameUrl(origin: string) {
  const saved = params.get(viewKey) === new URL(origin).port ? params.get(pathKey) : null
  const url = new URL((saved && projectFramePath(saved)) || '/?conversation=', origin)
  url.searchParams.set('shell', '')
  url.searchParams.set('projectView', location.origin)
  return url.href
}

function HostDeck(props: { projects: readonly RunningProject[] }) {
  const own = location.origin
  const frames = new Map<string, Frame>()
  const deck = document.createElement('div')
  const peers = createMemo(() =>
    props.projects.flatMap((project): Peer[] => {
      const origin = residentOrigin(project, location)
      return origin && origin !== own ? [{ origin, project }] : []
    }),
  )
  let active = own
  let desired = own
  let rememberChoice = false
  let cancelWait: (() => void) | undefined
  let unpark: (() => void) | undefined

  function apply(origin: string) {
    if (origin === active) return
    const next = frames.get(origin)
    if (origin !== own && !next?.ready) return
    const previous = frames.get(active)
    if (previous) changeFrame(previous, active, false)
    active = origin
    if (!next) {
      unpark?.()
      unpark = undefined
      setPageActive(true)
      deck.focus({ preventScroll: true })
      return
    }
    unpark ??= parkShell(deck)
    setPageActive(false)
    changeFrame(next, origin, true)
    if (next.title) document.title = next.title
    next.element.focus({ preventScroll: true })
  }

  function stopWaiting() {
    cancelWait?.()
    cancelWait = undefined
    openProject(undefined)
  }

  function deckUrl(origin: string) {
    const url = new URL(location.href)
    const path = frames.get(origin)?.path
    if (origin === own) url.searchParams.delete(viewKey)
    else url.searchParams.set(viewKey, new URL(origin).port)
    if (path) url.searchParams.set(pathKey, path)
    else url.searchParams.delete(pathKey)
    return url
  }

  function selectReady(origin: string) {
    if (rememberChoice) {
      const url = deckUrl(origin)
      if (url.href !== location.href) history.pushState(history.state, '', url)
    }
    stopWaiting()
    if (active === origin) {
      const frame = frames.get(origin)
      if (frame) changeFrame(frame, origin, true)
    } else apply(origin)
  }

  function choose(origin: string, remember: boolean) {
    stopWaiting()
    desired = origin
    rememberChoice = remember
    if (origin === own || frames.get(origin)?.ready) {
      selectReady(origin)
      return
    }
    const peer = peers().find((entry) => entry.origin === origin)
    if (!peer) return
    openProject(peer.project.url)
    cancelWait = deadline(5_000, () => {
      const stillRunning = untrack(peers).find((entry) => entry.origin === origin)
      stopWaiting()
      desired = active
      const href = stillRunning && target(stillRunning.project, location)
      if (href) location.assign(href)
      else notify({ level: 'warning', message: `${prettyName(peer.project.name)} is not running.` })
    })
  }

  function projectSwitch(url: string, fromView: boolean) {
    const project = props.projects.find((entry) => entry.url === url)
    if (!project) return false
    const origin = residentOrigin(project, location)
    if (origin) {
      choose(origin, true)
      return true
    }
    const href = target(project, location)
    if (fromView && href) {
      location.assign(href)
      return true
    }
    return false
  }

  function followHistory() {
    const port = new URL(location.href).searchParams.get(viewKey)
    choose(peers().find((peer) => new URL(peer.origin).port === port)?.origin ?? own, false)
  }

  onSettled(() => {
    deck.tabIndex = -1
    deck.setAttribute('data-resume-ignore', '')
    document.body.append(deck)
    const receive = (event: MessageEvent) => {
      const frame = frames.get(event.origin)
      if (!frame || !event.source || event.source !== frame.element.contentWindow) return
      const message = projectFrameMessage(event.data)
      if (!message) return
      switch (message.projectView) {
        case 'loading':
          frame.ready = false
          delete frame.element.dataset.residentReady
          return
        case 'ready':
          frame.ready = true
          frame.element.dataset.residentReady = ''
          if (desired === event.origin) selectReady(event.origin)
          return
        case 'path':
          frame.path = message.path
          if (active === event.origin) history.replaceState(history.state, '', deckUrl(active))
          return
        case 'title':
          frame.title = message.title
          if (active === event.origin) document.title = message.title
          return
        case 'switch':
          if (active === event.origin) projectSwitch(message.url, true)
          return
        case 'active':
          return
      }
    }
    const uninstall = installResidentSwitch((url) => projectSwitch(url, false))
    window.addEventListener('message', receive)
    window.addEventListener('popstate', followHistory)
    followHistory()
    return () => {
      window.removeEventListener('message', receive)
      window.removeEventListener('popstate', followHistory)
      uninstall()
      stopWaiting()
      unpark?.()
      setPageActive(true)
      deck.remove()
    }
  })

  function mount(element: HTMLIFrameElement, origin: string) {
    frames.set(origin, { element, ready: false })
    onCleanup(() => {
      frames.delete(origin)
      if (desired === origin || active === origin) choose(own, true)
    })
  }

  return (
    <Portal mount={deck}>
      <For each={peers()} keyed={(peer) => peer.origin}>
        {(peer) => (
          <iframe
            allow={`microphone ${peer().origin}; clipboard-read ${peer().origin}; clipboard-write ${peer().origin}`}
            class="pointer-events-auto fixed inset-0 z-[2147483645] size-full border-0 bg-background opacity-0"
            data-resident-project={peer().origin}
            inert
            ref={(element) => mount(element, peer().origin)}
            sandbox="allow-scripts allow-same-origin allow-forms allow-downloads allow-popups allow-popups-to-escape-sandbox"
            src={frameUrl(peer().origin)}
            title={prettyName(peer().project.name)}
          />
        )}
      </For>
    </Portal>
  )
}

function ResidentHost(props: { projects: readonly RunningProject[] }) {
  const viewport = useViewport()
  const otherRail = useAnotherRail()
  const visible = useTabVisible()
  const ready = useReady()
  const rendered = useStore(
    (state) => !!state.ui.surface && (state.ui.surface.id !== 'agent' || state.view !== undefined),
  )
  const deckReady = createMemo<boolean>(
    (started) => started || (visible() && ready().ready && rendered() && viewport() !== 'phone'),
  )
  return (
    <Show
      when={
        deckReady() &&
        !otherRail() &&
        props.projects.some(
          (project) => project.current && residentOrigin(project, location) === location.origin,
        )
      }
    >
      <HostDeck projects={props.projects} />
    </Show>
  )
}

export function ProjectDeck(props: { projects: readonly RunningProject[] }) {
  return (
    <Switch>
      <Match when={parentOrigin}>
        <ResidentView projects={props.projects} />
      </Match>
      <Match when={window.parent === window && !params.has('showme') && !params.has('shell')}>
        <ResidentHost projects={props.projects} />
      </Match>
    </Switch>
  )
}
