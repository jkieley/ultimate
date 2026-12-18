import { equivalentLocalHost } from './links.web.ts'
import type { Page } from './links.web.ts'
import type { RunningProject } from './refs.ts'

function registeredPort(url: unknown) {
  const port = typeof url === 'string' && /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})$/.exec(url)?.[1]
  return port && Number(port) <= 65_535 ? port : undefined
}

export function residentOrigin(project: RunningProject, page: Page): string | undefined {
  if (
    project.machine !== undefined ||
    project.offline ||
    page.protocol !== 'http:' ||
    !equivalentLocalHost(page.hostname)
  )
    return undefined
  const port = registeredPort(project.url)
  if (!port) return undefined
  const url = URL.parse(`http://${page.hostname}:${port}`)
  return url?.hostname === page.hostname ? url.origin : undefined
}

export type ProjectFrameMessage =
  | { projectView: 'ready' | 'loading' | 'owner' | 'contended' | 'capacity' }
  | { projectView: 'parked-focus' }
  | { projectView: 'disable' }
  | { projectView: 'unavailable' }
  | { projectView: 'active'; active: boolean }
  | { projectView: 'switch'; url: string }
  | { projectView: 'title'; title: string }
  | { projectView: 'path'; path: string }

const switchOrigin = (url: string) =>
  /^https?:\/\/[^/?#@\\\s\p{Cc}]+$/u.test(url) && URL.canParse(url)

export function projectFrameMessage(value: unknown): ProjectFrameMessage | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const keys = Object.keys(value)
  if (!keys.includes('projectView')) return undefined
  const { projectView, active, url, title, path } = value as Record<string, unknown>
  if (keys.length === 1) {
    switch (projectView) {
      case 'ready':
      case 'loading':
      case 'owner':
      case 'contended':
      case 'capacity':
      case 'parked-focus':
      case 'disable':
      case 'unavailable':
        return { projectView }
    }
  }
  if (keys.length !== 2) return undefined
  if (projectView === 'path' && keys.includes('path') && typeof path === 'string') {
    const safe = path.length <= 512 && projectFramePath(path)
    return safe ? { projectView, path: safe } : undefined
  }
  if (projectView === 'active' && keys.includes('active') && typeof active === 'boolean')
    return { projectView, active }
  if (
    projectView === 'switch' &&
    keys.includes('url') &&
    typeof url === 'string' &&
    switchOrigin(url)
  )
    return { projectView, url }
  if (
    projectView === 'title' &&
    keys.includes('title') &&
    typeof title === 'string' &&
    title.length > 0 &&
    title.length <= 512
  )
    return { projectView, title }
  return undefined
}

export function projectFramePath(path: string): string | undefined {
  return /^\/(?:[?#]|$)/.test(path) && !/[\p{Cc}\\]/u.test(path) ? path : undefined
}
