import { createMemo } from 'solid-js'
import {
  ROOT,
  isMac,
  keepLast,
  prettyName,
  useAction,
  useCommandsContribution,
  usePageVisible,
  useTabVisible,
  useViewport,
} from '@/sdk/solid'
import { useProjectAccent } from './accent.solid.tsx'
import { ProjectDeck } from './deck.solid.tsx'
import { projectJumps } from './jumps.web.ts'
import { ListAction } from './refs.ts'
import { navigateProject } from './ui.solid.tsx'

const DESKTOP_PROJECTS_POLL_MS = 4_000
const PHONE_PROJECTS_POLL_MS = 30_000

export function ProjectBindings() {
  const pageVisible = usePageVisible()
  const tabVisible = useTabVisible()
  const visible = window.parent === window ? tabVisible : pageVisible
  const viewport = useViewport()
  const showCount = createMemo<number>((previous) => (previous ?? 0) + Number(visible()))
  const list = useAction(ListAction, null, {
    conversation: ROOT,
    on: showCount,
    onError: keepLast,
    every: () =>
      !visible()
        ? undefined
        : viewport() === 'phone'
          ? PHONE_PROJECTS_POLL_MS
          : DESKTOP_PROJECTS_POLL_MS,
  })
  const projects = () => list.data() ?? []
  useProjectAccent(projects)
  useCommandsContribution(() =>
    projectJumps(projects(), location).map(({ project, href, id, digit }) => ({
      id,
      title: `Go to ${prettyName(project.name)}${project.current ? ' (this project)' : project.machine ? ` · ${project.machine}` : ''}`,
      keys: `${isMac ? 'alt' : 'ctrl+alt'}+${digit}`,
      group: 'Projects',
      outsideInputs: true,
      whileTyping: true,
      run: () => {
        if (href) navigateProject(project.url, href)
      },
    })),
  )
  return <ProjectDeck projects={projects()} refreshProjects={list.refetch} />
}
