import { mkdir, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fauxAssistantMessage } from '@earendil-works/pi-ai/providers/faux'
import { chromium } from 'playwright-core'
import type { Page, Route } from 'playwright-core'
import { expect, it } from 'vitest'
import { projectHome } from '../../../../lib/project-paths.ts'
import { context } from '../../../../server/harness.ts'
import { writeProject } from '../../../../server/project.ts'
import { browserPages } from '../../../../test/e2e/browser-pages-helpers.ts'
import { held, post, prebuiltServer, temp } from '../../../../test/helpers.ts'

const newPage = browserPages(chromium)

async function projectLauncher(onTestFinished: (cleanup: () => Promise<void>) => void) {
  const userHome = await temp('ultimate-project-resident-')
  await mkdir(join(userHome, '.ultimate'))
  await writeFile(
    join(userHome, '.ultimate/settings.json'),
    JSON.stringify({ summaryModel: 'unavailable/test', projects: { order: ['alpha', 'beta'] } }),
  )
  return async (name: string) => {
    const root = join(userHome, name)
    await mkdir(root)
    const home = projectHome(root, userHome)
    const server = await prebuiltServer({ home, userHome })
    onTestFinished(() => server.close())
    // The prebuilt servers share source; their supervisor registrations identify separate projects.
    await writeProject(home, root, name)
    const registration = join(home, 'ultimate.lock')
    await writeFile(
      registration,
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
    return { id, name, reply, url: server.url, port: server.port, registration, server }
  }
}

const lowerPort = (a: { port: number }, b: { port: number }) => a.port - b.port
const ready = 'iframe[data-resident-project][data-resident-ready]'
const railLink = (name: string) => `nav[aria-label="Projects"] a[data-project="${name}"]`
const editor = (id: number) => `[data-ui="composer"] textarea[data-conversation="${id}"]`

it('preloads live projects without input, switches in one document, and opens a standalone view on request', async ({
  onTestFinished,
}) => {
  const launch = await projectLauncher(onTestFinished)
  const a = await launch('alpha')
  const b = await launch('beta')
  expect(
    (await post(a, '/api/extensions/projects/actions/pin', { args: { pinned: true } })).status,
  ).toBe(200)
  const page = await newPage({ viewport: { width: 1280, height: 900 } })
  await page.addInitScript(() => {
    if (!location.search.includes('projectView=')) return
    const sample = (event: MessageEvent) => {
      if (event.source !== parent || event.data?.projectView !== 'active' || !event.data.active)
        return
      const rows = document.querySelectorAll('[data-ui="transcript"] > [data-entry-id]')
      document.documentElement.dataset.firstTranscriptOpacity = JSON.stringify(
        [...rows].map((row) => getComputedStyle(row).opacity),
      )
      removeEventListener('message', sample)
    }
    addEventListener('message', sample)
  })
  const aUrl = `${a.url}/?conversation=${a.id}`
  const preload = Promise.withResolvers<Route>()
  await page.route(
    `${b.url}/?conversation=&shell=&projectView=*`,
    (route) => preload.resolve(route),
    {
      times: 1,
    },
  )
  await page.goto(aUrl)
  expect(page.url()).toBe(aUrl)
  const aApp = page.locator('#app')
  const bLink = aApp.locator(railLink(b.name))
  await aApp.getByText(a.reply, { exact: true }).waitFor()
  await bLink.waitFor()
  const mainDocument = await page.evaluateHandle(() => document)
  const sameMainDocument = async () => {
    expect(new URL(page.url()).origin).toBe(a.url)
    expect(await page.evaluate((initial) => document === initial, mainDocument)).toBe(true)
  }

  const resident = 'iframe[data-resident-project]'
  const preloading = await preload.promise
  expect(preloading.request().isNavigationRequest()).toBe(true)
  await page.locator(`${resident}[inert]`).waitFor({ state: 'attached' })
  await bLink.click()
  await sameMainDocument()
  await aApp.getByText(a.reply, { exact: true }).waitFor()
  expect(await page.locator(`${resident}[data-resident-ready]`).count()).toBe(0)
  await preloading.continue()
  await page.locator(`${resident}:not([inert])[data-resident-ready]`).waitFor()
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
  const firstPaint = peer.locator('html[data-first-transcript-opacity]')
  await firstPaint.waitFor({ state: 'attached' })
  const opacity: string[] = JSON.parse(
    (await firstPaint.getAttribute('data-first-transcript-opacity'))!,
  )
  expect(opacity.length).toBeGreaterThan(0)
  expect([...new Set(opacity)]).toEqual(['1'])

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

  const command = async (inPage: Page | typeof peer, title: string) => {
    await inPage.getByRole('button', { name: 'Command palette' }).click()
    const search = inPage.getByRole('combobox', { name: 'Search commands' })
    await search.fill(title)
    await search.press('Enter')
  }
  const opening = page.waitForEvent('popup')
  await command(peer, 'Open this project in its own tab')
  const standalone = await opening
  expect(new URL(standalone.url()).origin).toBe(b.url)
  await standalone.getByText(b.reply, { exact: true }).waitFor()
  const standaloneLink = standalone.locator(railLink(a.name))
  await standaloneLink.waitFor()
  expect(await standalone.locator(resident).count()).toBe(0)
  await standalone.close()

  await page.goBack()
  await showA()
  await bLink.click()
  await showB()
  await command(peer, 'Stop keeping projects ready in this window')
  await page.waitForURL(`${b.url}/**`)
  expect(new URL(page.url()).searchParams.has('projectStandalone')).toBe(true)
  await page.getByText(b.reply, { exact: true }).waitFor()
  await page.goBack()
  await page.waitForURL(`${a.url}/**`)
  await page.getByText(a.reply, { exact: true }).waitFor()
  expect(new URL(page.url()).searchParams.has('projectStandalone')).toBe(true)
  expect(await page.locator(resident).count()).toBe(0)
})

it('keeps a restored project conversation when the rail refreshes', async ({ onTestFinished }) => {
  const launch = await projectLauncher(onTestFinished)
  const a = await launch('alpha')
  const b = await launch('beta')
  expect(
    (await post(a, '/api/extensions/projects/actions/pin', { args: { pinned: true } })).status,
  ).toBe(200)
  const restored = (await post(b, '/api/conversations', {})).data.id as number
  const reply = 'This is the restored conversation, not the project default.'
  b.server.host.faux!.setResponses([fauxAssistantMessage(reply)])
  expect(
    (await post(b, `/api/conversations/${restored}/submit`, { text: 'Open the saved report.' }))
      .status,
  ).toBe(202)
  await b.server.harness.waitForIdle(context)

  const page = await newPage({ viewport: { width: 1280, height: 900 } })
  const url = new URL(`/?conversation=${a.id}`, a.url)
  url.searchParams.set('projectPort', String(b.port))
  url.searchParams.set('projectPath', `/?conversation=${restored}`)
  const resident = `iframe[data-resident-project="${b.url}"]`
  await page.goto(url.href)
  await page.locator(`${resident}[data-resident-ready]:not([inert])`).waitFor()
  const peer = page.frameLocator(resident).locator('#app')
  await peer.getByText(reply, { exact: true }).waitFor()
  await peer.locator(railLink(a.name)).click()

  const host = page.locator('#app:not([inert])')
  await host.waitFor()
  a.server.host.faux!.setResponses([held])
  onTestFinished(async () => {
    await post(a, `/api/conversations/${a.id}/abort`)
  })
  expect(
    (await post(a, `/api/conversations/${a.id}/submit`, { text: 'Start working.' })).status,
  ).toBe(202)
  await host
    .locator(`nav[aria-label="Projects"] [data-project="${a.name}"][aria-label*="working"]`)
    .waitFor()
  await host.locator(railLink(b.name)).click()
  await page.locator(`${resident}:not([inert])[data-resident-ready]`).waitFor()
  expect(await peer.locator('textarea[data-conversation]').getAttribute('data-conversation')).toBe(
    String(restored),
  )
  await peer.getByText(reply, { exact: true }).waitFor()
})

it('keeps one ready window and yields its parked stream before a native tab at capacity', async ({
  onTestFinished,
}) => {
  const launch = await projectLauncher(onTestFinished)
  const [b, a] = [await launch('alpha'), await launch('beta')].toSorted(lowerPort)
  expect(
    (await post(a, '/api/extensions/projects/actions/pin', { args: { pinned: true } })).status,
  ).toBe(200)
  const page = await newPage({ viewport: { width: 1280, height: 900 } })
  const browser = page.context()
  const aUrl = `${a.url}/?conversation=${a.id}`
  const bUrl = `${b.url}/?conversation=${b.id}`
  await page.goto(aUrl)
  await page.locator(ready).waitFor({ state: 'attached' })
  await page.locator(railLink(b.name)).click()
  const shown = page.locator(`${ready}:not([inert])`)
  await shown.waitFor({ state: 'attached' })
  const peer = (await (await shown.elementHandle()).contentFrame())!
  const extra = await browser.newPage()
  await extra.goto(bUrl)
  await extra
    .getByText('Projects are kept ready in another window.', { exact: false })
    .last()
    .waitFor()
  expect(await extra.locator(ready).count()).toBe(0)
  await extra.getByText(b.reply, { exact: true }).waitFor()
  await page.bringToFront()
  const reconnect = page.waitForResponse((response) => response.url() === `${b.url}/api/events`)
  await peer.evaluate(() => location.reload())
  await reconnect
  await shown.waitFor()
  expect(await extra.locator(ready).count()).toBe(0)
  await peer.locator('#resume').waitFor({ state: 'detached' })
  await peer.locator('#app').locator(railLink(a.name)).click()
  await page.locator('#app:not([inert])').waitFor()
  const ordinary = [extra]
  for (let i = 0; i < 2; i++) {
    const tab = await browser.newPage()
    await tab.goto(`${bUrl}&projectStandalone=`)
    await tab.getByText(b.reply, { exact: true }).waitFor()
    ordinary.push(tab)
  }
  expect(await page.locator(ready).count()).toBe(1)
  const last = await browser.newPage()
  await last.goto(`${bUrl}&projectStandalone=`)
  await last.getByText(b.reply, { exact: true }).waitFor()
  await page
    .getByText(/is open in several tabs and will switch normally\./)
    .last()
    .waitFor()
  expect(await page.locator(ready).count()).toBe(0)
  ordinary.push(last)
  expect(
    await Promise.all(
      ordinary.map((tab) => tab.evaluate(async () => (await fetch('/api/models')).status)),
    ),
  ).toEqual([200, 200, 200, 200])

  await last.close()
  await page.bringToFront()
  await page.locator(ready).waitFor({ state: 'attached' })
  await page.locator(railLink(b.name)).click()
  await shown.waitFor()
  const draft = 'Unsent note on the displayed project.'
  await peer.locator(editor(b.id)).fill(draft)
  const pressure = await browser.newPage()
  await pressure.goto(`${bUrl}&projectStandalone=`)
  await page.waitForURL(`${b.url}/**`)
  expect(new URL(page.url()).searchParams.get('conversation')).toBe(String(b.id))
  expect(new URL(page.url()).searchParams.has('projectStandalone')).toBe(true)
  const nativeDraft = page.locator(editor(b.id))
  await nativeDraft.waitFor()
  expect(await nativeDraft.inputValue()).toBe(draft)
  expect(await page.evaluate(async () => (await fetch('/api/models')).status)).toBe(200)
  await extra.locator(ready).waitFor({ state: 'attached' })
})

it('converges on one ready window when a lower project port joins the rail', async ({
  onTestFinished,
}) => {
  const launch = await projectLauncher(onTestFinished)
  const [joining, original, peer] = [
    await launch('alpha'),
    await launch('beta'),
    await launch('gamma'),
  ].toSorted(lowerPort)
  const page = await newPage({ viewport: { width: 1280, height: 900 } })
  const pending = `${joining.registration}.pending`
  await rename(joining.registration, pending)
  try {
    await page.goto(`${original.url}/?conversation=${original.id}`)
    await page
      .locator(`${ready}[data-resident-project="${peer.url}"]`)
      .waitFor({ state: 'attached' })
    expect(await page.locator(railLink(joining.name)).count()).toBe(0)
  } finally {
    await rename(pending, joining.registration)
  }
  const newcomer = await page.context().newPage()
  await newcomer.goto(`${joining.url}/?conversation=${joining.id}`)
  await page.locator(railLink(joining.name)).waitFor()
  const winner = await Promise.any(
    [page, newcomer].map(async (candidate) => {
      await candidate.locator(ready).nth(1).waitFor({ state: 'attached' })
      return candidate
    }),
  )
  const loser = winner === page ? newcomer : page
  await loser
    .getByText('Projects are kept ready in another window.', { exact: false })
    .last()
    .waitFor()
  expect(await loser.locator(ready).count()).toBe(0)
})
