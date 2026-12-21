import type { JSX } from '@solidjs/web'
import { definePoint } from '@/sdk/solid'

export type FastModeProps = {
  model: string
  familyFast?: boolean
  setFamilyFast?: (fast: boolean) => void
  disabled: boolean
}

export const FastMode = definePoint<FastModeProps, JSX.Element>('models.fast-mode')

export type RequestedSpeedInput = { model: string; family: string | undefined }
export type Speed = 'standard' | 'fast' | 'ultra-fast' | 'unknown'

export const RequestedSpeed = definePoint<RequestedSpeedInput, Speed>('models.requested-speed')
