import { deadline } from '../../lib/timers.shared.ts'
import type { Cancel } from '../../lib/timers.shared.ts'
import { demo, demoLength, demoPlayer } from './agents.web.ts'
import type { Happening } from './agents.web.ts'
import type { Variant } from './variants.web.ts'
import type { Band } from './engine.web.ts'
import { engine } from './tones.web.ts'

export type Stage = {
  variant?: Variant
  blocked: boolean
  demoUntil?: number
}

let stage: Stage = { blocked: false }
let band: Band | undefined
let generation = 0
let stopWaiting: Cancel | undefined
let cancels: Cancel[] = []
const listeners = new Set<() => void>()

const set = (next: Partial<Stage>) => {
  stage = { ...stage, ...next }
  for (const listener of listeners) listener()
}
export const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}
export const current = () => stage

function waitForGesture(resume: () => Promise<void>) {
  const stop = () => {
    for (const type of ['pointerdown', 'keydown'] as const) removeEventListener(type, once, true)
  }
  const once = () => {
    stop()
    resume().catch((error: unknown) => console.warn('Audio start failed', error))
  }
  for (const type of ['pointerdown', 'keydown'] as const)
    addEventListener(type, once, { capture: true })
  return stop
}

export async function conduct(variant: Variant | undefined) {
  if (variant === stage.variant) return
  const request = ++generation
  stopWaiting?.()
  stopWaiting = undefined
  band?.dispose()
  band = undefined
  if (!variant) {
    stopDemo()
    set({ variant: undefined, blocked: false })
    return
  }
  set({ variant })
  const tone = await engine()

  if (request !== generation) return

  const browserNeedsAudioGesture = !navigator.userActivation.hasBeenActive
  if (browserNeedsAudioGesture) {
    set({ blocked: true })
    stopWaiting = waitForGesture(async () => {
      await tone.unlock()
      if (request === generation && tone.running()) set({ blocked: false })
    })
  } else await tone.unlock()
  if (request === generation) band = tone.band(variant)
}

export const hit = (happening: Happening) => {
  const tabVisible = !document.hidden
  if (tabVisible) band?.hit(happening)
}

export function startDemo() {
  stopDemo()
  const step = demoPlayer()
  cancels = demo.map((s) =>
    deadline(s.at * 1000, () => {
      const happening = step(s)
      if (happening) hit(happening)
    }),
  )
  cancels.push(deadline(demoLength * 1000, stopDemo))
  set({ demoUntil: Date.now() + demoLength * 1000 })
}
export function stopDemo() {
  for (const cancel of cancels) cancel()
  cancels = []
  if (stage.demoUntil !== undefined) set({ demoUntil: undefined })
}
