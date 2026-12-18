import { createRoot, createSignal, flush } from 'solid-js'
import { expect, it, vi } from 'vitest'
import type { RunningProject } from '../../refs.ts'

const harness = vi.hoisted(() => ({
  system: {
    project: { root: '/home/user/code/my-app', name: 'my-app' },
  } as unknown,
}))
vi.mock('@/sdk/solid', async (original) => ({
  ...(await original<object>()),
  useSystem: () => () => harness.system,
}))

const { useProjectAccent } = await import('../../accent.solid.tsx')
const { colourOf } = await import('../../../sidebar/colour.web.ts')

const project = (name: string, current = false): RunningProject => ({
  name,
  url: `http://127.0.0.1/${name}`,
  current,
})
const accent = () => {
  const style = document.documentElement.style
  return {
    on: document.documentElement.dataset.projectAccent !== undefined,
    hue: Number(style.getPropertyValue('--project-h')),
    lightness: Number(style.getPropertyValue('--project-l')),
  }
}

it('colours the page as the rail colours the current project, from the system until the list arrives', () => {
  const [projects, setProjects] = createSignal<readonly RunningProject[]>([])
  const dispose = createRoot((stop) => {
    useProjectAccent(projects)
    return stop
  })
  flush()
  const alone = colourOf('my-app')
  expect(accent()).toEqual({ on: true, hue: alone.hue, lightness: alone.lightness })

  const list = [project('my-app'), project('my-app-docs', true), project('other')]
  setProjects(list)
  flush()
  const shaded = colourOf(
    'my-app-docs',
    list.map((item) => item.name),
  )
  expect(accent()).toEqual({ on: true, hue: shaded.hue, lightness: shaded.lightness })
  expect(shaded.lightness).not.toBe(alone.lightness)

  dispose()
  expect(accent().on).toBe(false)
  expect(document.documentElement.style.getPropertyValue('--project-h')).toBe('')
})
