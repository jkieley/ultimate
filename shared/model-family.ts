import { defineDoc } from '@earendil-works/pi-durable'
import type { ModelThinkingLevel } from '@earendil-works/pi-ai'
import { checkpointEvery } from './checkpoint.ts'

export type ModelFamily = {
  name: string | null
  pinned?: true
  picked?: true
  thinking?: ModelThinkingLevel
}

export const Family = defineDoc<ModelFamily>({
  kind: 'models.family',
  checkpointWhen: checkpointEvery(100),
  version: 1,
  scope: 'conversation',
  history: 'latest',
  fork: 'current',
  initial: () => ({ name: null }),
})
