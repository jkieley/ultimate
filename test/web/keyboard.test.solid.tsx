import { settle } from '@ui-sdk/core/testing'
import { Dialog, DialogContent, DialogTitle } from '@ui-sdk/solid/dialog'
import { createSignal, flush } from 'solid-js'
import { afterEach, expect, it } from 'vitest'
import type { UltimateContext } from '../../web/src/sdk/types.ts'
import { installShortcuts } from '../../web/src/app/keyboard.ts'
import { registry } from '../../web/src/sdk/client.ts'
import { setShortcuts } from '../../web/src/sdk/hooks.ts'
import { registerShortcut } from '../../web/src/sdk/shortcuts.ts'
import { renderSolid } from './solid-dom-setup.ts'

const ran: { id: string; conversation?: number }[] = []
const command = (id: string, keys: string, extra = {}) => ({
  id,
  title: id,
  keys,
  run: (context: UltimateContext) => void ran.push({ id, conversation: context.conversationId }),
  ...extra,
})

afterEach(async () => {
  ran.length = 0
  await registry.setLoaders({})
})

it('runs command keys by where focus is: plain keys never while typing, the composer only for whileTyping, a side chat for itself', async ({
  onTestFinished,
}) => {
  await registry.setLoaders({
    '/extensions/test/web.solid.tsx': async () => ({
      default: {
        commands: [
          command('plain', 'x'),
          command('palette', 'mod+k'),
          command('thinking', 'shift+tab', { whileTyping: true }),
          command('stop', 'escape', { whileTyping: true }),
          command('hidden', 'y', { when: () => false }),
        ],
      },
    }),
  })
  onTestFinished(installShortcuts())
  const page = renderSolid(() => (
    <>
      <input aria-label="Search" />
      <button type="button">Elsewhere</button>
      <div data-composer-target="conversation">
        <textarea aria-label="Main composer" />
      </div>
      <div data-conversation-scope="17" data-composer-target="conversation">
        <textarea aria-label="Side composer" />
        <button type="button">Side button</button>
      </div>
      <div data-composer-target="draft">
        <textarea aria-label="Cold composer" />
      </div>
    </>
  ))
  const at = (selector: string) => page.querySelector<HTMLElement>(selector)!
  const press = (target: HTMLElement, key: string, extra: KeyboardEventInit = {}) => {
    target.focus()
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra })
    target.dispatchEvent(event)
    return event.defaultPrevented
  }
  const ids = () => ran.map((entry) => entry.id)

  expect(press(at('button'), 'x')).toBe(true)
  expect(press(at('input'), 'x')).toBe(false)
  expect(press(at('button'), 'y')).toBe(false)
  expect(press(at('input'), 'k', { ctrlKey: true })).toBe(true)
  expect(press(at('input'), 'Tab', { shiftKey: true })).toBe(false)
  expect(press(at('[aria-label="Main composer"]'), 'x')).toBe(false)
  expect(press(at('[aria-label="Main composer"]'), 'Tab', { shiftKey: true })).toBe(true)
  await settle()
  expect(ids()).toEqual(['plain', 'palette', 'thinking'])

  ran.length = 0
  press(at('[aria-label="Side composer"]'), 'Escape')
  press(at('[data-conversation-scope] button'), 'Escape')
  expect(press(at('[aria-label="Cold composer"]'), 'Escape')).toBe(false)
  press(at('button'), 'Escape')
  await settle()
  expect(ran).toEqual([
    { id: 'stop', conversation: 17 },
    { id: 'stop', conversation: 17 },
    { id: 'stop', conversation: undefined },
  ])
})

it('follows commands as extensions load and leave, and stops listening once uninstalled', async () => {
  const uninstall = installShortcuts()
  const press = () => {
    const event = new KeyboardEvent('keydown', { key: 'x', bubbles: true, cancelable: true })
    document.body.dispatchEvent(event)
    return event.defaultPrevented
  }
  expect(press()).toBe(false)
  await registry.setLoaders({
    '/extensions/test/web.solid.tsx': async () => ({
      default: { commands: [command('late', 'x')] },
    }),
  })
  expect(press()).toBe(true)
  uninstall()
  expect(press()).toBe(false)
})

it("runs the user's shortcuts as soon as they change, and never a key a recorder field takes", async ({
  onTestFinished,
}) => {
  await registry.setLoaders({
    '/extensions/test/web.solid.tsx': async () => ({
      default: { commands: [command('palette', 'mod+k'), command('plain', 'x')] },
    }),
  })
  onTestFinished(installShortcuts())
  onTestFinished(() => setShortcuts({}))
  const page = renderSolid(() => (
    <input aria-label="Recorder" onKeyDown={(event) => event.preventDefault()} readonly />
  ))
  const press = (key: string, extra: KeyboardEventInit = {}, target: Element = document.body) => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra })
    target.dispatchEvent(event)
  }
  setShortcuts({ palette: 'mod+j', plain: null })
  press('k', { ctrlKey: true })
  press('x')
  press('j', { ctrlKey: true })
  press('j', { ctrlKey: true }, page.querySelector('input')!)
  await settle()
  expect(ran.map((entry) => entry.id)).toEqual(['palette'])
})

it('lets project jumps take Option digits in composers but not in other editors or popups', async ({
  onTestFinished,
}) => {
  await registry.setLoaders({
    '/extensions/test/web.solid.tsx': async () => ({
      default: {
        commands: [
          command('jump', 'alt+1', { outsideInputs: true, whileTyping: true }),
          command('modified', 'alt+2'),
        ],
      },
    }),
  })
  onTestFinished(installShortcuts())
  onTestFinished(() => setShortcuts({}))
  const [open, setOpen] = createSignal(false)
  const page = renderSolid(() => (
    <>
      <button type="button">Outside</button>
      <input aria-label="Text field" />
      <select aria-label="Choice">
        <option>One</option>
      </select>
      <div contenteditable aria-label="Editor" />
      <textarea aria-label="Notes" />
      <div data-composer-target="conversation">
        <textarea aria-label="Composer" />
      </div>
      <div data-composer-target="draft">
        <textarea aria-label="Draft composer" />
      </div>
      <Dialog open={!open()} modal={false}>
        <DialogContent>
          <DialogTitle>Popup</DialogTitle>
          <button type="button" data-popup-action>
            Popup item
          </button>
          <div data-composer-target="scope">
            <textarea aria-label="Popup composer" />
          </div>
        </DialogContent>
      </Dialog>
      <Dialog open={open()}>
        <DialogContent>
          <DialogTitle>Modal</DialogTitle>
          <button type="button" data-dialog-action>
            Dialog action
          </button>
        </DialogContent>
      </Dialog>
      <input aria-label="Recorder" onKeyDown={(event) => event.preventDefault()} readonly />
    </>
  ))
  const at = (selector: string) => page.querySelector<HTMLElement>(selector)!
  Object.defineProperty(at('[contenteditable]'), 'isContentEditable', { value: true })
  const press = (target: HTMLElement, digit = 1, ctrlKey = false) => {
    target.focus()
    expect(document.activeElement).toBe(target)
    const event = new KeyboardEvent('keydown', {
      key: ctrlKey ? String(digit) : digit === 1 ? '¡' : '™',
      code: `Digit${digit}`,
      altKey: true,
      ctrlKey,
      metaKey: false,
      shiftKey: false,
      bubbles: true,
      cancelable: true,
    })
    target.dispatchEvent(event)
    return event.defaultPrevented
  }
  expect(press(at('button'))).toBe(true)
  expect(press(at('[aria-label="Composer"]'))).toBe(true)
  expect(press(at('[aria-label="Draft composer"]'))).toBe(true)
  for (const selector of [
    'input',
    'select',
    '[contenteditable]',
    '[aria-label="Notes"]',
    '[data-popup-action]',
    '[aria-label="Popup composer"]',
  ])
    expect(press(at(selector))).toBe(false)
  expect(press(at('input'), 2)).toBe(true)
  await settle()
  expect(ran.map((entry) => entry.id)).toEqual(['jump', 'jump', 'jump', 'modified'])

  setOpen(true)
  flush()
  await settle()
  expect(press(at('[data-dialog-action]'))).toBe(false)
  expect(press(at('[data-dialog-action]'), 2)).toBe(false)
  const layerCalls: string[] = []
  onTestFinished(
    registerShortcut(
      'alt+1',
      () => {
        layerCalls.push('dialog')
      },
      {
        layer: at('[data-dialog-action]'),
      },
    ),
  )
  expect(press(at('[data-dialog-action]'))).toBe(true)
  expect(layerCalls).toEqual(['dialog'])
  setOpen(false)
  flush()
  await settle()

  expect(press(at('[aria-label="Recorder"]'), 2)).toBe(true)
  setShortcuts({ jump: 'ctrl+alt+1' })
  expect(press(at('[aria-label="Composer"]'))).toBe(false)
  expect(press(at('[aria-label="Composer"]'), 1, true)).toBe(true)
  expect(press(at('input'), 1, true)).toBe(false)
  await settle()
  expect(ran.map((entry) => entry.id)).toEqual(['jump', 'jump', 'jump', 'modified', 'jump'])
})
