import { defineWebExtension, provide } from '@/sdk/solid'
import { PickerItems, RailEnd, RailKeepOpen, RowActions } from '../projects/ui.solid.tsx'
import { LaunchDialog, launchDialog } from './modal.solid.tsx'
import { RestartAllDialog, restartAllDialog } from './restart-all.solid.tsx'
import { pickerItems, RailEnd as LauncherRailEnd, RowMenu } from './rail.solid.tsx'

export default defineWebExtension({
  slots: { overlay: [LaunchDialog, RestartAllDialog] },
  commands: [
    {
      id: 'launcher.new',
      title: 'New project…',
      run: (context) => context.open(launchDialog),
    },
    {
      id: 'launcher.restart-all',
      title: 'Restart all Ultimate hosts…',
      group: 'Ultimate',
      run: (context) => context.open(restartAllDialog),
    },
  ],
  provides: [
    provide(RailKeepOpen, () => () => true),
    provide(RailEnd, LauncherRailEnd),
    provide(RowActions, RowMenu),
    provide(PickerItems, pickerItems),
  ],
})
