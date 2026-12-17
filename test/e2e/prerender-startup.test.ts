import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { expect, it } from 'vitest'
import { browserPages } from './browser-pages-helpers.ts'
import { post, prebuiltServer, temp } from '../helpers.ts'

const newPage = browserPages(chromium)

it('warms the compiled app without running it before prerender activation', async ({
  onTestFinished,
}) => {
  const userHome = await temp('ultimate-prerender-startup-')
  const server = await prebuiltServer({ userHome, home: join(userHome, 'state') })
  onTestFinished(() => server.close())
  await post(server, '/api/extensions/subagents/actions/standing', { args: { name: 'ultimate' } })
  const page = await newPage()
  await page.addInitScript(() => {
    Object.defineProperty(document, 'prerendering', { configurable: true, value: true })
    localStorage.setItem('ultimate.theme', 'light')
    sessionStorage.setItem('ultimate.web-switch', JSON.stringify({ at: Date.now(), changed: [] }))
  })
  const apiRequests: string[] = []
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.startsWith('/api/')) apiRequests.push(request.method())
  })
  await page.goto(`${server.url}/?conversation=`)
  const preload = page.locator('link[data-ultimate-activation-gated]')
  const path = await preload.getAttribute('href')
  expect(path).toMatch(/^\/assets\/.*\.js$/)
  await page.waitForFunction(
    (href) => performance.getEntriesByName(new URL(href!, location.href).href).length > 0,
    path,
  )
  expect(await page.locator('#app').innerHTML()).toBe('')
  expect(await page.locator('html').getAttribute('class')).not.toContain('dark')
  expect(await page.evaluate(() => sessionStorage.getItem('ultimate.web-switch'))).not.toBeNull()
  expect(server.api.pages()).toBe(0)
  expect(apiRequests).toEqual([])

  await page.evaluate(() => {
    Reflect.deleteProperty(document, 'prerendering')
    document.dispatchEvent(new Event('prerenderingchange'))
  })
  await page.locator('#app textarea').waitFor()
  expect(server.api.pages()).toBe(1)
  expect(await page.evaluate(() => sessionStorage.getItem('ultimate.web-switch'))).toBeNull()
  expect(apiRequests).toContain('GET')
})
