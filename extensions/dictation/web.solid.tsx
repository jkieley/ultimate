import {
  defineWebExtension,
  Dictation,
  DictationShortcut,
  provide,
  residentProjectView,
} from '@/sdk/solid'
import { VoiceButton } from './button.solid.tsx'
import { DictationShortcuts, shortcutHint } from './routing.solid.tsx'

export default defineWebExtension({
  slots: residentProjectView ? {} : { overlay: DictationShortcuts },
  provides: [
    provide(Dictation, VoiceButton),
    provide(DictationShortcut, () => (residentProjectView ? () => undefined : shortcutHint)),
  ],
})
