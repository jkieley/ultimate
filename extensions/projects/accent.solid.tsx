import { createEffect, createMemo, type Accessor } from 'solid-js'
import { useSystem } from '@/sdk/solid'
import { colourOf } from '../sidebar/ui.solid.tsx'
import { checkoutName } from './name.shared.ts'
import type { RunningProject } from './refs.ts'

export function useProjectAccent(projects: Accessor<readonly RunningProject[]>): void {
  const system = useSystem()
  const accent = createMemo(
    () => {
      const list = projects()
      const current = list.find((project) => project.current)
      if (current)
        return colourOf(
          current.name,
          list.map((project) => project.name),
        )
      const info = system()
      return info ? colourOf(checkoutName(info.project.name, info.project.root)) : undefined
    },
    {
      equals: (a, b) =>
        a?.hue === b?.hue && a?.chroma === b?.chroma && a?.lightness === b?.lightness,
    },
  )
  createEffect(accent, (colour) => {
    const root = document.documentElement
    if (!colour) return undefined
    root.style.setProperty('--project-h', `${colour.hue}`)
    root.style.setProperty('--project-c', `${colour.chroma}`)
    root.style.setProperty('--project-l', `${colour.lightness}`)
    root.dataset.projectAccent = ''
    return () => {
      delete root.dataset.projectAccent
      for (const name of ['--project-h', '--project-c', '--project-l'])
        root.style.removeProperty(name)
    }
  })
}
