import { settle } from '@ui-sdk/core/testing'
import { createSignal, flush, Show } from 'solid-js'
import { expect, it } from 'vitest'
import { installShortcuts } from '../../web/src/app/keyboard.ts'
import { allCommands } from '../../web/src/sdk/actions.ts'
import { registry } from '../../web/src/sdk/client.ts'
import { Contribution } from '../../web/src/sdk/contribution.solid.tsx'
import {
  listShortcuts,
  setShortcuts,
  useCommands,
  useCommandsContribution,
} from '../../web/src/sdk/solid.ts'
import { renderSolid } from './solid-dom-setup.ts'

it('shares a mounted contribution’s live commands with readers and key installation, then removes them', async ({
  onTestFinished,
}) => {
  await registry.setLoaders({
    '/extensions/navigation/web.solid.tsx': async () => ({ default: {} }),
  })
  onTestFinished(() => registry.setLoaders({}))
  onTestFinished(() => setShortcuts({}))
  onTestFinished(installShortcuts())
  const [slots, setSlots] = createSignal(['One', 'Two'])
  const [mounted, setMounted] = createSignal(true)
  const ran: string[] = []
  const JumpCommands = () => {
    useCommandsContribution(() =>
      slots().map((title, index) => ({
        id: `navigation.jump.${index + 1}`,
        title: `Jump to ${title}`,
        keys: `alt+${index + 1}`,
        run: () => void ran.push(title),
      })),
    )
    return null
  }
  const commands = useCommands()
  renderSolid(() => (
    <Show when={mounted()}>
      <Contribution
        item={{ extension: 'navigation', version: 1, component: JumpCommands }}
        props={{}}
        fallback={(_extension, error) => {
          throw error
        }}
      />
    </Show>
  ))
  const contributed = () => commands().filter((command) => command.extension === 'navigation')
  expect(contributed().map(({ id, title, defaultKeys }) => ({ id, title, defaultKeys }))).toEqual([
    { id: 'navigation.jump.1', title: 'Jump to One', defaultKeys: 'alt+1' },
    { id: 'navigation.jump.2', title: 'Jump to Two', defaultKeys: 'alt+2' },
  ])
  expect(allCommands()).toEqual(commands())
  const press = (digit: number) => {
    const event = new KeyboardEvent('keydown', {
      key: String(digit),
      code: `Digit${digit}`,
      altKey: true,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      bubbles: true,
      cancelable: true,
    })
    document.body.dispatchEvent(event)
    return event.defaultPrevented
  }
  expect(press(1)).toBe(true)
  await settle()
  expect(ran).toEqual(['One'])

  setSlots(['Two'])
  flush()
  expect(contributed().map((command) => command.title)).toEqual(['Jump to Two'])
  expect(listShortcuts().filter((shortcut) => shortcut.description?.startsWith('Jump to'))).toEqual(
    [{ keys: 'alt+1', description: 'Jump to Two' }],
  )
  expect(press(2)).toBe(false)
  expect(press(1)).toBe(true)
  await settle()
  expect(ran).toEqual(['One', 'Two'])

  setShortcuts({ 'navigation.jump.1': 'alt+3' })
  flush()
  expect(contributed()[0]).toMatchObject({ keys: 'alt+3', defaultKeys: 'alt+1' })
  expect(press(1)).toBe(false)
  expect(press(3)).toBe(true)
  await settle()
  expect(ran).toEqual(['One', 'Two', 'Two'])

  setMounted(false)
  flush()
  expect(contributed()).toEqual([])
  expect(allCommands().some((command) => command.id.startsWith('navigation.jump.'))).toBe(false)
  expect(press(3)).toBe(false)
})
