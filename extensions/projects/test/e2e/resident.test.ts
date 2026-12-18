import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fauxAssistantMessage } from '@earendil-works/pi-ai/providers/faux'
import { chromium } from 'playwright-core'
import { expect, it } from 'vitest'
import { projectHome } from '../../../../lib/project-paths.ts'
import { context } from '../../../../server/harness.ts'
import { writeProject } from '../../../../server/project.ts'
import { browserPages } from '../../../../test/e2e/browser-pages-helpers.ts'
import { post, prebuiltServer, temp } from '../../../../test/helpers.ts'

const newPage = browserPages(chromium)

it('switches between live projects in one document and keeps their drafts separate', async ({
  onTestFinished,
}) => {
  const userHome = await temp('ultimate-project-resident-')
  await mkdir(join(userHome, '.ultimate'))
  await writeFile(
    join(userHome, '.ultimate/settings.json'),
    JSON.stringify({ summaryModel: 'unavailable/test', projects: { order: ['alpha', 'beta'] } }),
  )
  const launch = async (name: string) => {
    const root = join(userHome, name)
    await mkdir(root)
    const home = projectHome(root, userHome)
    const server = await prebuiltServer({ home, userHome })
    onTestFinished(() => server.close())
    // The prebuilt servers share source; their supervisor registrations identify separate projects.
    await writeProject(home, root, name)
    await writeFile(
      join(home, 'ultimate.lock'),
      JSON.stringify({ pid: process.pid, port: server.port, project: root }),
    )
    const standing = await post(server, '/api/extensions/subagents/actions/standing', {
      args: { name: 'ultimate' },
    })
    expect(standing.status).toBe(200)
    const id = standing.data.result
    const reply = `This is the ${name} transcript.`
    server.host.faux!.setResponses([fauxAssistantMessage(reply)])
    const submitted = await post(server, `/api/conversations/${id}/submit`, {
      text: `Introduce project ${name}.`,
    })
    expect(submitted.status).toBe(202)
    await server.harness.waitForIdle(context)
    return { id, name, reply, url: server.url }
  }
  const a = await launch('alpha')
  const b = await launch('beta')
  expect(
    (await post(a, '/api/extensions/projects/actions/pin', { args: { pinned: true } })).status,
  ).toBe(200)

  const page = await newPage({ viewport: { width: 1280, height: 900 } })
  const aUrl = `${a.url}/?conversation=${a.id}`
  await page.goto(aUrl)
  expect(page.url()).toBe(aUrl)
  const aApp = page.locator('#app')
  const railLink = (name: string) => `nav[aria-label="Projects"] a[data-project="${name}"]`
  const bLink = aApp.locator(railLink(b.name))
  await aApp.getByText(a.reply, { exact: true }).waitFor()
  await bLink.waitFor()
  const mainDocument = await page.evaluateHandle(() => document)
  const sameMainDocument = async () => {
    expect(new URL(page.url()).origin).toBe(a.url)
    expect(await page.evaluate((initial) => document === initial, mainDocument)).toBe(true)
  }

  const resident = 'iframe[data-resident-project]'
  expect(await page.locator(resident).count()).toBe(0)
  await page.getByRole('button', { name: 'Command palette' }).click()
  const search = page.getByRole('combobox', { name: 'Search commands' })
  await search.fill('Keep projects ready in this window')
  await search.press('Enter')
  await page.locator(`${resident}[inert][data-resident-ready]`).waitFor({ state: 'attached' })
  expect(await page.locator(resident).count()).toBe(1)
  const peer = (await (await page.locator(resident).elementHandle()).contentFrame())!
  expect(new URL(peer.url()).origin).toBe(b.url)
  const peerDocument = await peer.evaluateHandle(() => document)
  const bApp = peer.locator('#app')
  expect(
    await peer.evaluate(() => {
      const policy = (
        document as Document & { featurePolicy: { allowsFeature(name: string): boolean } }
      ).featurePolicy
      return ['microphone', 'clipboard-read', 'clipboard-write'].map((name) =>
        policy.allowsFeature(name),
      )
    }),
  ).toEqual([false, false, false])
  const bReply = bApp.getByText(b.reply, { exact: true })
  await bReply.waitFor({ state: 'attached' })

  const editor = (id: number) => `[data-ui="composer"] textarea[data-conversation="${id}"]`
  const aEditor = aApp.locator(editor(a.id))
  const bEditor = bApp.locator(editor(b.id))
  const showB = async () => {
    await page.locator(`${resident}:not([inert])`).waitFor()
    await page.locator('#app[inert]').waitFor({ state: 'attached' })
    await sameMainDocument()
    await bReply.waitFor()
    await bEditor.waitFor()
    expect(await bApp.getByText(a.reply, { exact: true }).count()).toBe(0)
  }
  const showA = async () => {
    await page.locator(`${resident}[inert]`).waitFor({ state: 'attached' })
    await page.locator('#app:not([inert])').waitFor()
    await sameMainDocument()
    await aApp.getByText(a.reply, { exact: true }).waitFor()
    expect(await aEditor.inputValue()).toBe('')
    expect(await aApp.getByText(b.reply, { exact: true }).count()).toBe(0)
  }

  await bLink.click()
  await showB()
  const draft = 'Unsent draft for beta.'
  await bEditor.pressSequentially(draft)
  expect(await bEditor.inputValue()).toBe(draft)
  await bApp.locator(railLink(a.name)).click()
  await showA()
  await peer.locator('#app[inert]').waitFor({ state: 'attached' })
  const parkedFocus = await peer.evaluate(() => {
    window.focus()
    document.querySelector('textarea')?.focus()
    return document.activeElement?.tagName
  })
  expect(parkedFocus).not.toBe('TEXTAREA')
  await page.waitForFunction(() => document.activeElement?.tagName !== 'IFRAME')

  await bLink.focus()
  await page.keyboard.press(process.platform === 'darwin' ? 'Alt+2' : 'Control+Alt+2')
  await showB()
  expect(await (await page.locator(resident).elementHandle()).contentFrame()).toBe(peer)
  expect(await peer.evaluate((initial) => document === initial, peerDocument)).toBe(true)
  expect(await bEditor.inputValue()).toBe(draft)

  await page.goBack()
  await showA()
})
