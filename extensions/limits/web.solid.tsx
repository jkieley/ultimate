import { defineWebExtension } from '@/sdk/solid'
import { Chip } from './chip.solid.tsx'

export default defineWebExtension({
  slots: { 'titlebar.right': [{ component: Chip, order: -1, phone: true }] },
})
