import { createEffect, createMemo, type Accessor } from 'solid-js'
import { useSystem } from '@/sdk/solid'
import type { SystemInfo } from '../../shared/protocol.ts'
import { colourOf } from '../sidebar/ui.solid.tsx'
import type { RunningProject } from './refs.ts'

const checkoutName = (system: SystemInfo) => {
  const worktree = /\/\.ultimate\/projects\/(.+)-[\da-f]{8}\/worktrees\/(\d+)$/.exec(
    system.project.root,
  )
  return worktree ? `${worktree[1]} #${worktree[2]}` : system.project.name
}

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
      return info ? colourOf(checkoutName(info)) : undefined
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
