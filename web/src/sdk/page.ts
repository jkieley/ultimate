import { createMemo, createRoot, createSignal, onSettled } from 'solid-js'
import { readyWindowParam } from './project-stream.ts'

export function useExternal<T>(get: () => T, subscribe: (notify: () => void) => () => void) {
  const [value, setValue] = createSignal<T>(get)
  onSettled(() => {
    const update = () => setValue(() => get())
    const unsubscribe = subscribe(update)
    update()
    return unsubscribe
  })
  return value
}

export const residentProjectView =
  window.top !== window && new URLSearchParams(location.search).has('projectView')

export const standaloneProjectParam = 'projectStandalone'

export function standaloneProjectHref(href: string = location.href) {
  const url = new URL(href)
  url.searchParams.delete('shell')
  url.searchParams.delete('projectView')
  url.searchParams.delete(readyWindowParam)
  url.searchParams.set(standaloneProjectParam, '')
  return url.href
}

const page = createRoot(() => {
  const [active, setActive] = createSignal(!residentProjectView)
  const documentVisible = useExternal(
    () => document.visibilityState === 'visible',
    (changed) => {
      document.addEventListener('visibilitychange', changed)
      return () => document.removeEventListener('visibilitychange', changed)
    },
  )
  return {
    active,
    setActive,
    documentVisible,
    visible: createMemo(() => active() && documentVisible()),
  }
})

export function setPageActive(active: boolean) {
  page.setActive(active)
}

export const usePageActive = () => page.active
export const usePageVisible = () => page.visible
export const useTabVisible = () => page.documentVisible

export function useConversationWidth(overlay: () => HTMLElement) {
  const [width, setWidth] = createSignal(0)
  onSettled(() => {
    const parent = overlay().closest<HTMLElement>('[data-ui="conversation"]')
    if (!parent) return undefined
    const measure = () => setWidth(parent.clientWidth)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(parent)
    return () => observer.disconnect()
  })
  return width
}
