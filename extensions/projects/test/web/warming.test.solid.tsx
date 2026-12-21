import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createProjectWarming, warmingTarget } from '../../warming.web.ts'

const page = { hostname: 'ultimate.localhost', protocol: 'http:' }
const project = { name: 'my-app', url: 'http://127.0.0.1:4750', current: false }
const url = 'http://ultimate.localhost:4750/?conversation='
let visibility = 'visible'
const warmer = createProjectWarming(document)
const rail = {}
const picker = {}
const scripts = () => [...document.querySelectorAll('script[type="speculationrules"]')]
const hidden = () => {
  visibility = 'hidden'
  document.dispatchEvent(new Event('visibilitychange'))
}
beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  visibility = 'visible'
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(
    () => visibility as DocumentVisibilityState,
  )
  Object.defineProperty(HTMLScriptElement, 'supports', { configurable: true, value: () => true })
  Object.defineProperty(document, 'prerendering', { configurable: true, value: false })
})
afterEach(() => {
  hidden()
  Reflect.deleteProperty(document, 'prerendering')
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('warms only live local same-host HTTP destinations, with the exact navigation query', () => {
  expect(warmingTarget(project, page)).toBe(url)
  for (const excluded of [
    { ...project, current: true },
    { ...project, offline: true },
    { ...project, machine: 'other' },
    { ...project, url: 'http://other.localhost:4750' },
    undefined,
  ])
    expect(warmingTarget(excluded, page)).toBeUndefined()
  expect(warmingTarget(project, { ...page, protocol: 'https:' })).toBeUndefined()
  expect(warmingTarget(project, { ...page, hostname: 'host.example' })).toBeUndefined()
})

it('shares one delayed candidate across controls and drops changed, abandoned and hidden intents', () => {
  warmer.intent(rail, url)
  vi.advanceTimersByTime(149)
  expect(scripts()).toHaveLength(0)
  warmer.leave(rail)
  vi.advanceTimersByTime(1)
  expect(scripts()).toHaveLength(0)
  warmer.intent(rail, url)
  vi.advanceTimersByTime(150)
  expect(JSON.parse(scripts()[0].textContent)).toEqual({
    prerender: [{ source: 'list', urls: [url], eagerness: 'immediate' }],
  })
  warmer.intent(picker, url.replace('4750', '4751'), true)
  warmer.leave(rail)
  expect(scripts()).toHaveLength(1)
  expect(scripts()[0].textContent).toContain(':4751/?conversation=')
  hidden()
  expect(scripts()).toHaveLength(0)
})

it('keeps the active candidate through picker close and pointer leave during native navigation', () => {
  warmer.intent(picker, url, true)
  warmer.navigate(url)
  warmer.leave(picker)
  warmer.intent(rail, undefined)
  expect(scripts()).toHaveLength(1)
  hidden()
  expect(scripts()).toHaveLength(0)
})

it('does not insert rules without a native activation lifecycle', () => {
  Reflect.deleteProperty(document, 'prerendering')
  warmer.intent(rail, url, true)
  expect(scripts()).toHaveLength(0)
})

it('does not insert rules in unsupported browsers or after hiding a pending hover', () => {
  Object.defineProperty(HTMLScriptElement, 'supports', { configurable: true, value: undefined })
  warmer.intent(rail, url, true)
  expect(scripts()).toHaveLength(0)
  Object.defineProperty(HTMLScriptElement, 'supports', { configurable: true, value: () => true })
  warmer.intent(rail, url)
  hidden()
  vi.advanceTimersByTime(150)
  expect(scripts()).toHaveLength(0)
})
