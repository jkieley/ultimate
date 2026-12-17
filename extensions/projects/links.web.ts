import type { RunningProject } from './refs.ts'

export type Page = { hostname: string; protocol: string }

export const onLoopback = ({ hostname }: Page) =>
  /^(127\.0\.0\.1|localhost|\[::1\])$|\.localhost$/.test(hostname)

export const equivalentLocalHost = (hostname: string) =>
  /^(127\.0\.0\.1|localhost)$|\.localhost$/.test(hostname)

const port = (url: string) => {
  const { port: explicit, protocol } = new URL(url)
  return explicit || (protocol === 'https:' ? '443' : '80')
}

export function target(project: RunningProject, page: Page) {
  if (project.current) return undefined
  const home = '/?conversation='
  if (project.machine) return project.url + home
  if (onLoopback(page)) {
    const url = new URL(project.url)
    if (
      page.protocol === 'http:' &&
      url.protocol === 'http:' &&
      url.hostname === '127.0.0.1' &&
      equivalentLocalHost(page.hostname)
    ) {
      url.hostname = page.hostname
      return url.origin + home
    }
    return project.url + home
  }
  return project.tailnetPort
    ? `${page.protocol}//${page.hostname}:${project.tailnetPort}${home}`
    : undefined
}

export const shownPort = (project: RunningProject, page: Page) =>
  project.machine || onLoopback(page)
    ? `:${port(project.url)}`
    : project.tailnetPort
      ? `:${project.tailnetPort}`
      : '—'
