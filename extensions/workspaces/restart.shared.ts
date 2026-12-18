import type { LanderOutcome } from './types.ts'

export const restartLine = (restartsItself: boolean | undefined) =>
  restartsItself ? 'Restart scheduled for hosts on this clone.' : 'Needs restart.'

export const restartBadge = (outcome: LanderOutcome) =>
  outcome.restartsItself ? 'restart scheduled' : 'needs restart'
