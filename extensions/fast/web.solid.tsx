import { defineWebExtension, provide } from '@/sdk/solid'
import { FastMode } from '../models/ui.solid.tsx'
import { settingsSection } from '../settings/ui.solid.tsx'
import { FastSettings, FastSummary } from './settings.solid.tsx'
import { FastToggle } from './toggle.solid.tsx'
import { UltraFastRocket } from './ultra-fast.solid.tsx'

export default defineWebExtension({
  slots: { 'titlebar.right': [{ component: UltraFastRocket, phone: true }] },
  provides: [
    provide(FastMode, FastToggle),
    settingsSection({
      id: 'fast',
      title: 'Fast mode',
      order: 25,
      summary: FastSummary,
      body: FastSettings,
    }),
  ],
})
