import { join } from 'node:path'
import { fauxProvider } from '@earendil-works/pi-ai/providers/faux'
import { chromium } from 'playwright-core'
import { expect, it } from 'vitest'
import { browserPages } from '../../../../test/e2e/browser-pages-helpers.ts'
import { held, prebuiltServer, post, temp } from '../../../../test/helpers.ts'

const newPage = browserPages(chromium)

it('keeps the model, thinking and speed readable on a phone while Stop and Send are visible', async ({
  onTestFinished,
}) => {
  const home = await temp('ultimate-composer-chip-')
  const modelId = 'gpt-test-sol'
  const faux = fauxProvider({ models: [{ id: modelId, reasoning: true }] })
  const server = await prebuiltServer({ userHome: home, home: join(home, 'state'), faux })
  onTestFinished(() => server.close())
  const { data } = await post(server, '/api/conversations', {})
  const id = data.id as number
  const configured = await post(server, `/api/conversations/${id}/configure`, {
    thinkingLevel: 'medium',
  })
  expect(configured.status).toBe(200)

  const page = await newPage({
    viewport: { width: 375, height: 812 },
    isMobile: true,
    hasTouch: true,
  })
  await page.goto(`${server.url}/?conversation=${id}`)
  const composer = page.locator('#app [data-ui="prompt-box"]')
  const editor = composer.locator(`textarea[data-conversation="${id}"]`)
  const chip = composer.getByRole('button', { name: 'Model and thinking', exact: true })
  await chip.getByText('Standard', { exact: true }).waitFor()
  faux.setResponses([held])
  await editor.fill('Start a run')
  const send = composer.getByRole('button', { name: `Send prompt to conversation #${id}` })
  await send.click()
  await composer.getByRole('button', { name: `Stop the run in conversation #${id}` }).waitFor()
  await editor.fill('Unsent follow-up')
  await send.waitFor()
  await composer
    .getByRole('button', { name: new RegExp(`^Dictate into conversation #${id}`) })
    .waitFor()

  const insideChip = (text: string) =>
    chip.getByText(text, { exact: true }).evaluate((part) => {
      const bounds = part.getBoundingClientRect()
      const outer = part.closest('button')!.getBoundingClientRect()
      return (
        part.clientWidth > 0 && part.scrollWidth <= part.clientWidth && bounds.right <= outer.right
      )
    })
  expect(await insideChip(modelId)).toBe(true)
  expect(await insideChip('medium')).toBe(true)
  expect(await insideChip('Standard')).toBe(true)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375)
})
