import { expect, it } from 'vitest'
import { projectJumps } from '../jumps.web.ts'
import type { RunningProject } from '../refs.ts'

const local = { protocol: 'http:', hostname: 'ultimate.localhost' }
const tailnet = { protocol: 'https:', hostname: 'local.tail.test' }
const project = (name: string, port: number, rest?: Partial<RunningProject>): RunningProject => ({
  name,
  url: `http://127.0.0.1:${port}`,
  current: false,
  ...rest,
})

it('numbers the reachable project rows in display order, reserving a place for this tab', () => {
  const projects = [
    project('writer', 4751),
    project('reader', 4750, { current: true }),
    project('editor', 4748),
    ...Array.from({ length: 9 }, (_, index) => project(`app-${index}`, 4800 + index)),
  ]
  const jumps = projectJumps(projects, local)
  expect(jumps).toHaveLength(9)
  expect(jumps.slice(0, 3)).toEqual([
    {
      id: 'projects.jump.1',
      digit: 1,
      project: projects[0],
      href: 'http://ultimate.localhost:4751/?conversation=',
    },
    { id: 'projects.jump.2', digit: 2, project: projects[1], href: undefined },
    {
      id: 'projects.jump.3',
      digit: 3,
      project: projects[2],
      href: 'http://ultimate.localhost:4748/?conversation=',
    },
  ])
  expect(jumps[8].project.name).toBe('app-5')
})

it('does not give offline rows or unpublished tailnet destinations a shortcut', () => {
  const remote = (name: string, offline: boolean) =>
    project(name, 4750, {
      machine: 'laptop',
      url: `https://laptop.tail.test:${offline ? 4750 : 4751}`,
      offline,
    })
  const projects = [
    project('local only', 4747),
    project('published', 4748, { tailnetPort: 4749 }),
    remote('offline', true),
    remote('online', false),
  ]
  expect(projectJumps(projects, tailnet).map(({ id, href }) => [id, href])).toEqual([
    ['projects.jump.1', 'https://local.tail.test:4749/?conversation='],
    ['projects.jump.2', 'https://laptop.tail.test:4751/?conversation='],
  ])
})
