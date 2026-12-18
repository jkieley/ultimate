import { Portal } from '@solidjs/web'
import {
  createEffect,
  createMemo,
  createSignal,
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
  standaloneProjectHref,
  standaloneProjectParam,
  useAction,
  useCommandsContribution,
  useConnection,
  usePageActive,
  useReady,
  useStore,
  useTabVisible,
  useViewport,
} from '@/sdk/solid'
import { canKeepProjectsReady, claimReadyWindow, readyWindowParam } from '@/sdk/project-stream.ts'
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
const stoppedKey = 'ultimate.projects-stopped'

function post(to: Window | null, origin: string, message: ProjectFrameMessage) {
  to?.postMessage(message, origin)
}

function ResidentView(props: { projects: readonly RunningProject[] }) {
  const parentKnown = createMemo(() =>
    props.projects.some((project) => residentOrigin(project, location) === parentOrigin),
  )
  const ready = useReady()
  const active = usePageActive()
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
  useCommandsContribution(() =>
    parentKnown() && parentOrigin
      ? [
          {
            id: 'projects.open-direct',
            title: 'Open this project in its own tab',
            group: 'Projects',
            run: () => {
              window.open(standaloneProjectHref(), '_blank', 'noopener')
            },
          },
          {
            id: 'projects.keep-ready',
            title: 'Stop keeping projects ready in this window',
            group: 'Projects',
            run: () => post(parent, parentOrigin, { projectView: 'disable' }),
          },
        ]
      : [],
  )
  onSettled(() => {
    if (!parentOrigin) return undefined
    let unpark: (() => void) | undefined = parkBody()
    const restoreFocus = () => {
      if (!active() && parentKnown()) post(parent, parentOrigin, { projectView: 'parked-focus' })
    }
    const receive = (event: MessageEvent) => {
      if (event.source !== parent || event.origin !== parentOrigin || !parentKnown()) return
      const message = projectFrameMessage(event.data)
      if (message?.projectView === 'active') {
        if (message.active) {
          unpark?.()
          unpark = undefined
        } else unpark ??= parkBody()
        setPageActive(message.active)
        openProject(undefined)
      } else if (message?.projectView === 'unavailable') {
        openProject(undefined)
        notify({
          level: 'warning',
          message:
            'This project is not in the running list yet. Open it from the rail when it appears.',
        })
      }
    }
    window.addEventListener('message', receive)
    window.addEventListener('focus', restoreFocus)
    const uninstall = installResidentSwitch((url) => {
      if (!parentKnown()) return false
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
      unpark?.()
      window.removeEventListener('message', receive)
      window.removeEventListener('focus', restoreFocus)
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
type Frame = {
  element: HTMLIFrameElement
  ready: boolean
  capacity: boolean
  title?: string
  path?: string
}

function changeFrame(frame: Frame, origin: string, active: boolean) {
  frame.element.style.opacity = active ? '1' : '0'
  frame.element.inert = !active
  post(frame.element.contentWindow, origin, { projectView: 'active', active })
}

function parkBody(except?: HTMLElement) {
  const elements = new Set<HTMLElement>()
  const park = () => {
    for (const element of document.body.children) {
      if (!(element instanceof HTMLElement) || element === except || element.inert) continue
      element.inert = true
      elements.add(element)
    }
  }
  park()
  if (except) document.body.setAttribute('data-resume-suspended', '')
  const watch = new MutationObserver(park)
  watch.observe(document.body, { childList: true })
  return () => {
    watch.disconnect()
    if (except) document.body.removeAttribute('data-resume-suspended')
    for (const element of elements) element.inert = false
  }
}

function frameUrl(origin: string) {
  const search = new URL(location.href).searchParams
  const saved = search.get(viewKey) === new URL(origin).port ? search.get(pathKey) : null
  const url = new URL((saved && projectFramePath(saved)) || '/?conversation=', origin)
  url.searchParams.set('shell', '')
  url.searchParams.set('projectView', location.origin)
  return url.href
}

type DeckProps = { projects: readonly RunningProject[]; refreshProjects: () => Promise<unknown> }

function HostDeck(props: DeckProps & { anchor: string; stop: () => void }) {
  const own = location.origin
  const frames = new Map<string, Frame>()
  const deck = document.createElement('div')
  const peers = createMemo(() =>
    props.projects.flatMap((project): Peer[] => {
      const origin = residentOrigin(project, location)
      return origin && origin !== own ? [{ origin, project }] : []
    }),
  )
  let witness: HTMLIFrameElement | undefined
  const [ownership, setOwnership] = createSignal<{ anchor: string; held: boolean }>()
  const contended = () => ownership()?.anchor === props.anchor && !ownership()?.held
  const mounted = createMemo<Peer[]>((previous) => {
    const claim = ownership()
    const listed = peers()
    if (claim?.anchor === props.anchor) return claim.held ? listed : []
    return listed.filter((peer) => previous?.some((item) => item.origin === peer.origin))
  })
  function ownershipChanged(anchor: string, held: boolean) {
    setOwnership({ anchor, held })
    if (held) return
    if (active !== own) {
      openNative(active, true)
      return
    }
    notify({
      level: 'info',
      message: 'Projects are kept ready in another window. This window opens projects normally.',
    })
    if (desired !== active) openNative(desired)
  }
  let active = own
  let desired = own
  let selectionVersion = 0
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
    unpark ??= parkBody(deck)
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

  function openNative(origin: string, keepDisplayed = false) {
    const peer = untrack(peers).find((entry) => entry.origin === origin)
    stopWaiting()
    desired = active
    const href = peer && target(peer.project, location)
    if (!href) {
      notify({ level: 'warning', message: 'That project is not running.' })
      return
    }
    const search = new URL(location.href).searchParams
    const saved =
      frames.get(origin)?.path ??
      (search.get(viewKey) === new URL(origin).port ? search.get(pathKey) : null)
    const path = saved && projectFramePath(saved)
    const url = path ? new URL(path, origin).href : href
    if (keepDisplayed) {
      const displayed = frames.get(origin)
      if (displayed) {
        displayed.element.inert = true
        post(displayed.element.contentWindow, origin, { projectView: 'active', active: false })
      }
      location.replace(standaloneProjectHref(url))
    } else location.assign(url)
  }

  function choose(origin: string, remember: boolean) {
    stopWaiting()
    desired = origin
    selectionVersion++
    rememberChoice = remember
    if (origin === own || frames.get(origin)?.ready) {
      selectReady(origin)
      return
    }
    if (contended() || frames.get(origin)?.capacity) {
      openNative(origin)
      return
    }
    const peer = untrack(peers).find((entry) => entry.origin === origin)
    if (!peer) return
    openProject(peer.project.url)
    cancelWait = deadline(5_000, () => openNative(origin))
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
    const peer = peers().find((entry) => new URL(entry.origin).port === port)
    if (port && !peer) history.replaceState(history.state, '', deckUrl(own))
    choose(peer?.origin ?? own, false)
  }

  onSettled(() => {
    deck.tabIndex = -1
    deck.setAttribute('data-resume-ignore', '')
    document.body.append(deck)
    const receive = (event: MessageEvent) => {
      if (!event.source) return
      if (event.source === witness?.contentWindow && event.origin === props.anchor) {
        const message = projectFrameMessage(event.data)
        if (message?.projectView === 'owner' || message?.projectView === 'contended')
          ownershipChanged(event.origin, message.projectView === 'owner')
        return
      }
      const frame = frames.get(event.origin)
      if (!frame || event.source !== frame.element.contentWindow) return
      const message = projectFrameMessage(event.data)
      if (!message) return
      switch (message.projectView) {
        case 'capacity':
          frame.ready = false
          delete frame.element.dataset.residentReady
          if (!frame.capacity) {
            const peer = untrack(peers).find((entry) => entry.origin === event.origin)
            if (peer)
              notify({
                level: 'info',
                message: `${prettyName(peer.project.name)} is open in several tabs and will switch normally.`,
              })
          }
          frame.capacity = true
          if (active === event.origin) openNative(active, true)
          else if (desired === event.origin) openNative(desired)
          return
        case 'loading':
          frame.ready = false
          delete frame.element.dataset.residentReady
          return
        case 'ready':
          frame.ready = true
          frame.capacity = false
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
          if (active !== event.origin) return
          if (!projectSwitch(message.url, true)) {
            const from = event.origin
            const version = selectionVersion
            void props
              .refreshProjects()
              .then(() => {
                if (
                  active === from &&
                  selectionVersion === version &&
                  frames.get(from) === frame &&
                  !projectSwitch(message.url, true)
                )
                  post(frame.element.contentWindow, from, { projectView: 'unavailable' })
              })
              .catch((error: unknown) => notify({ level: 'error', message: String(error) }))
          }
          return
        case 'disable':
          if (active === event.origin) {
            props.stop()
            openNative(active, true)
          }
          return
        case 'parked-focus':
          if (active !== event.origin && document.activeElement === frame.element)
            (frames.get(active)?.element ?? deck).focus({ preventScroll: true })
          return
        case 'owner':
        case 'contended':
        case 'active':
        case 'unavailable':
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

  createEffect(
    () => props.anchor === own,
    (local) => {
      if (!local) return undefined
      let claim: AbortController
      const request = () => {
        claim = new AbortController()
        claimReadyWindow(claim.signal, (held) => ownershipChanged(own, held))
      }
      const release = () => claim.abort()
      const restore = (event: PageTransitionEvent) => {
        if (event.persisted) request()
      }
      request()
      window.addEventListener('pagehide', release)
      window.addEventListener('pageshow', restore)
      return () => {
        release()
        window.removeEventListener('pagehide', release)
        window.removeEventListener('pageshow', restore)
      }
    },
  )

  function mount(element: HTMLIFrameElement, origin: string) {
    frames.set(origin, { element, ready: false, capacity: false })
    onCleanup(() => {
      frames.delete(origin)
      if (active === origin) {
        history.replaceState(history.state, '', deckUrl(own))
        choose(own, false)
      } else if (desired === origin) choose(active, false)
    })
  }

  return (
    <Portal mount={deck}>
      <Show when={props.anchor !== own && props.anchor} keyed>
        {(anchor) => (
          <iframe
            hidden
            ref={(element) => {
              witness = element
            }}
            sandbox="allow-scripts allow-same-origin"
            src={`${anchor}/?${readyWindowParam}=${encodeURIComponent(own)}`}
            title="Project window coordination"
          />
        )}
      </Show>
      <For each={mounted()} keyed={(peer) => peer.origin}>
        {(peer) => (
          <iframe
            allow="microphone 'none'; clipboard-read 'none'; clipboard-write 'none'"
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

function ResidentHost(props: DeckProps) {
  const [enabled, setEnabled] = createSignal(
    !params.has(standaloneProjectParam) && sessionStorage.getItem(stoppedKey) !== '1',
  )
  function keepProjects(keep: boolean) {
    const url = new URL(location.href)
    if (keep) {
      sessionStorage.removeItem(stoppedKey)
      url.searchParams.delete(standaloneProjectParam)
    } else {
      sessionStorage.setItem(stoppedKey, '1')
      url.searchParams.set(standaloneProjectParam, '')
    }
    history.replaceState(history.state, '', url)
    setEnabled(keep)
  }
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
  const eligible = createMemo(
    () =>
      !otherRail() &&
      props.projects.some(
        (project) => project.current && residentOrigin(project, location) === location.origin,
      ),
  )
  function followNativeLink(projects: readonly RunningProject[], standalone: boolean) {
    const url = new URL(location.href)
    if (standalone) url.searchParams.set(standaloneProjectParam, '')
    const port = url.searchParams.get(viewKey)
    if (!port) {
      if (url.href !== location.href) history.replaceState(history.state, '', url)
      return
    }
    if (!projects.some((project) => project.current)) return
    const origin = projects
      .flatMap((project) => residentOrigin(project, location) ?? [])
      .find((candidate) => new URL(candidate).port === port)
    const saved = url.searchParams.get(pathKey)
    if (origin && origin !== location.origin) {
      const href = new URL((saved && projectFramePath(saved)) || '/?conversation=', origin).href
      location.replace(standalone ? standaloneProjectHref(href) : href)
      return
    }
    url.searchParams.delete(viewKey)
    url.searchParams.delete(pathKey)
    history.replaceState(history.state, '', url)
    if (!origin) notify({ level: 'warning', message: 'That project is not running.' })
  }
  const origins = createMemo(() =>
    props.projects.flatMap((project) => residentOrigin(project, location) ?? []),
  )
  const residentEnabled = () =>
    canKeepProjectsReady &&
    enabled() &&
    eligible() &&
    origins().length > 1 &&
    (deckReady() || viewport() !== 'phone')
  const anchor = createMemo(() =>
    residentEnabled() && deckReady()
      ? origins().toSorted((a, b) => Number(new URL(a).port) - Number(new URL(b).port))[0]
      : undefined,
  )
  createEffect(
    () => !residentEnabled() && { projects: props.projects, standalone: !enabled() },
    (native) => {
      if (native) followNativeLink(native.projects, native.standalone)
    },
  )
  onSettled(() => {
    const follow = () => {
      if (!residentEnabled()) followNativeLink(props.projects, !enabled())
    }
    window.addEventListener('popstate', follow)
    return () => window.removeEventListener('popstate', follow)
  })
  useCommandsContribution(() =>
    canKeepProjectsReady && eligible() && viewport() !== 'phone'
      ? [
          {
            id: 'projects.keep-ready',
            title: enabled()
              ? 'Stop keeping projects ready in this window'
              : 'Keep projects ready in this window',
            group: 'Projects',
            run: () => keepProjects(!enabled()),
          },
        ]
      : [],
  )
  return (
    <Show when={anchor()}>
      {(origin) => (
        <HostDeck
          anchor={origin()}
          projects={props.projects}
          refreshProjects={props.refreshProjects}
          stop={() => keepProjects(false)}
        />
      )}
    </Show>
  )
}

export function ProjectDeck(props: DeckProps) {
  return (
    <Switch>
      <Match when={parentOrigin}>
        <ResidentView projects={props.projects} />
      </Match>
      <Match
        when={
          window.parent === window &&
          !params.has('showme') &&
          !params.has('shell') &&
          sessionStorage.getItem('ultimate.driven') !== '1'
        }
      >
        <ResidentHost projects={props.projects} refreshProjects={props.refreshProjects} />
      </Match>
    </Switch>
  )
}
