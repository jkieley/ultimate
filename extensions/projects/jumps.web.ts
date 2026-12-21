import { target } from './links.web.ts'
import type { Page } from './links.web.ts'
import type { RunningProject } from './refs.ts'

export function projectJumps(projects: readonly RunningProject[], page: Page) {
  const reachable = projects.flatMap((project) => {
    if (project.offline) return []
    const href = target(project, page)
    return project.current || href ? [{ project, href }] : []
  })
  return reachable.slice(0, 9).map((entry, index) => ({
    ...entry,
    id: `projects.jump.${index + 1}`,
    digit: index + 1,
  }))
}
